import { randomUUID } from "node:crypto";
import { open, readFile, unlink } from "node:fs/promises";
import { assertWindowsPrivateFile } from "../platform/windows-private-storage.js";
import { acquireWindowsRuntimeGuard } from "../platform/windows-runtime-guard.js";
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
    let close;
    try {
        close = await acquireWindowsRuntimeGuard(path);
    }
    catch (error) {
        if (!isNodeError(error) || error.code !== "EADDRINUSE")
            throw error;
        const running = await readWindowsLockMetadata(path);
        throw new DaemonAlreadyRunningError(running?.pid ?? 0);
    }
    const instanceId = randomUUID();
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
/** Windows clients always discover the transport inside their selected private home. */
export async function readEndpoint(paths) {
    await assertWindowsPrivateFile(paths.endpoint);
    const record = JSON.parse(await readFile(paths.endpoint, "utf8"));
    if (!record || typeof record !== "object" || !("version" in record) || record.version !== 1 ||
        !("state" in record) || typeof record.state !== "string" || !("socket" in record) || typeof record.socket !== "string") {
        throw new Error(`Invalid daemon endpoint file: ${paths.endpoint}`);
    }
    return { socket: process.platform === "win32" ? paths.socket : record.socket, state: record.state };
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