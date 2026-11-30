import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { open, readFile, realpath, unlink } from "node:fs/promises";
import { createServer } from "node:net";
import { basename, dirname, join } from "node:path";
import { assertWindowsPrivateDirectory } from "../platform/windows-private-storage.js";
import { atomicWriteJson } from "./atomic.js";
export class DaemonAlreadyRunningError extends Error {
    pid;
    constructor(pid) {
        super(pid > 0 ? `pSpore daemon is already running with PID ${pid}` : "A pSpore daemon is already starting or running");
        this.name = "DaemonAlreadyRunningError";
        this.pid = pid;
    }
}
export async function acquireDaemonLock(path, now = new Date()) {
    if (process.platform === "win32")
        return acquireWindowsDaemonLock(path, now);
    const current = {
        version: 1,
        pid: process.pid,
        processStart: await linuxProcessStart(process.pid),
        instanceId: randomUUID(),
        createdAt: now.toISOString(),
    };
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const file = await open(path, "wx", 0o600);
            try {
                await file.writeFile(`${JSON.stringify(current, null, 2)}\n`, "utf8");
                await file.sync();
            }
            finally {
                await file.close();
            }
            return {
                instanceId: current.instanceId,
                release: async () => {
                    const existing = await readLock(path);
                    if (existing?.instanceId === current.instanceId)
                        await unlink(path);
                },
            };
        }
        catch (error) {
            if (!isNodeError(error) || error.code !== "EEXIST")
                throw error;
            const existing = await readLock(path);
            if (existing && (await isSameProcess(existing))) {
                throw new DaemonAlreadyRunningError(existing.pid);
            }
            await unlink(path).catch((unlinkError) => {
                if (!isNodeError(unlinkError) || unlinkError.code !== "ENOENT")
                    throw unlinkError;
            });
        }
    }
    throw new Error("Could not acquire daemon lock after stale-lock recovery");
}
async function acquireWindowsDaemonLock(path, now) {
    await assertWindowsPrivateDirectory(dirname(path));
    const canonicalPath = join(await realpath(dirname(path)), basename(path)).toLowerCase();
    const name = createHash("sha256").update(canonicalPath).digest("hex");
    const guard = createServer((socket) => socket.destroy());
    // libuv opens the first pipe with FILE_FLAG_FIRST_PIPE_INSTANCE. Only the
    // winning process publishes lock metadata. The OS releases the guard after a
    // crash, regardless of stale files or PID reuse. No protocol uses this pipe.
    try {
        guard.listen({ path: `\\\\.\\pipe\\pspore-daemon-${name}`, exclusive: true });
        await once(guard, "listening");
    }
    catch (error) {
        if (!isNodeError(error) || error.code !== "EADDRINUSE")
            throw error;
        const running = await readWindowsLockMetadata(path);
        throw new DaemonAlreadyRunningError(running?.pid ?? 0);
    }
    const instanceId = randomUUID();
    const close = () => new Promise((resolve, reject) => {
        guard.close((error) => error ? reject(error) : resolve());
    });
    try {
        await atomicWriteJson(path, {
            version: 1,
            pid: process.pid,
            instanceId,
            createdAt: now.toISOString(),
        });
    }
    catch (error) {
        await close();
        throw error;
    }
    let released;
    const release = async () => {
        try {
            if ((await readWindowsLockMetadata(path))?.instanceId === instanceId)
                await unlink(path);
        }
        finally {
            await close();
        }
    };
    return { instanceId, release: () => released ??= release() };
}
async function readWindowsLockMetadata(path) {
    try {
        const value = JSON.parse(await readFile(path, "utf8"));
        if (!isRecord(value) || typeof value["instanceId"] !== "string" || typeof value["pid"] !== "number")
            return undefined;
        return { pid: value["pid"], instanceId: value["instanceId"] };
    }
    catch {
        return undefined;
    }
}
export async function writeEndpoint(path, value) {
    await atomicWriteJson(path, { version: 1, ...value }, 0o600);
}
async function readLock(path) {
    try {
        const value = JSON.parse(await readFile(path, "utf8"));
        if (!isRecord(value))
            return undefined;
        if (value["version"] !== 1 ||
            typeof value["pid"] !== "number" ||
            typeof value["processStart"] !== "string" ||
            typeof value["instanceId"] !== "string" ||
            typeof value["createdAt"] !== "string") {
            return undefined;
        }
        return value;
    }
    catch {
        return undefined;
    }
}
async function isSameProcess(record) {
    try {
        return (await linuxProcessStart(record.pid)) === record.processStart;
    }
    catch {
        return false;
    }
}
async function linuxProcessStart(pid) {
    const stat = await readFile(`/proc/${pid}/stat`, "utf8");
    const tail = stat.slice(stat.lastIndexOf(")") + 2).trim().split(/\s+/);
    const startTime = tail[19];
    if (!startTime)
        throw new Error(`Could not read process start identity for PID ${pid}`);
    return startTime;
}
function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isNodeError(error) {
    return error instanceof Error && "code" in error;
}
//# sourceMappingURL=daemon-lock.js.map