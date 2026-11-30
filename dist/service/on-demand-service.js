import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, open, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ProtocolClient } from "../protocol/client.js";
import { psporePaths } from "../storage/home.js";
const START_TIMEOUT_MS = 30_000;
const LOG_TAIL_BYTES = 512 * 1024;
/** Per-user, on-demand service. The current installation supplies the launch spec on every invocation. */
export class OnDemandService {
    unitName = "pSpore (on demand)";
    #paths;
    #marker;
    #log;
    #launch;
    constructor(home, launch) {
        this.#paths = psporePaths(home);
        this.#marker = join(this.#paths.run, "on-demand.service");
        this.#log = join(this.#paths.run, "daemon.log");
        this.#launch = launch;
    }
    async ensureRunning(spec) {
        if (!(await this.#instance()))
            await this.#launchAndWait(spec);
        let unitChanged = false;
        try {
            const marker = await open(this.#marker, "wx", 0o600);
            await marker.close();
            unitChanged = true;
        }
        catch (error) {
            if (!hasCode(error, "EEXIST"))
                throw error;
        }
        return { ...this.#status(true, true), unitChanged };
    }
    async status() {
        const installed = await access(this.#marker).then(() => true, error => {
            if (hasCode(error, "ENOENT"))
                return false;
            throw error;
        });
        return this.#status(installed, !!(await this.#instance()));
    }
    async stop() {
        const instance = await this.#instance(true);
        if (!instance)
            return;
        const deadline = Date.now() + START_TIMEOUT_MS;
        while (Date.now() < deadline) {
            if ((await this.#record())?.instanceId !== instance && !(await this.#lockHeld(instance)))
                return;
            await delay(100);
        }
        throw new Error("Timed out waiting for the pSpore daemon to stop");
    }
    async restart() {
        await this.stop();
        await this.ensureRunning(this.#launch);
    }
    async uninstall() {
        await this.stop();
        await unlink(this.#marker).catch(error => {
            if (!hasCode(error, "ENOENT"))
                throw error;
        });
    }
    async logs(lines = 100) {
        if (!Number.isSafeInteger(lines) || lines < 1 || lines > 2_000)
            throw new Error("Service log line count must be between 1 and 2000");
        const log = await open(this.#log, "r").catch(error => {
            if (hasCode(error, "ENOENT"))
                return undefined;
            throw error;
        });
        if (!log)
            return "";
        try {
            const { size } = await log.stat();
            const length = Math.min(size, LOG_TAIL_BYTES);
            const tail = Buffer.alloc(length);
            const { bytesRead } = await log.read(tail, 0, length, size - length);
            const entries = tail.toString("utf8", 0, bytesRead).trimEnd().split(/\r?\n/);
            if (size > length)
                entries.shift();
            return entries.slice(-lines).join("\n") + "\n";
        }
        finally {
            await log.close();
        }
    }
    #status(installed, active) {
        return { unitName: this.unitName, unitPath: this.#marker, installed, enabled: false, active, linger: false };
    }
    async #record() {
        try {
            const record = JSON.parse(await readFile(this.#paths.endpoint, "utf8"));
            if (typeof record?.instanceId !== "string" || typeof record.state !== "string")
                throw new Error("Invalid daemon endpoint record");
            return { instanceId: record.instanceId, state: record.state };
        }
        catch (error) {
            if (hasCode(error, "ENOENT"))
                return undefined;
            throw error;
        }
    }
    async #lockHeld(instance) {
        try {
            const lock = JSON.parse(await readFile(this.#paths.lock, "utf8"));
            return lock?.instanceId === instance;
        }
        catch (error) {
            if (hasCode(error, "ENOENT"))
                return false;
            throw error;
        }
    }
    async #instance(shutdown = false) {
        const record = await this.#record();
        if (!record)
            return undefined;
        const client = new ProtocolClient({ socketPath: this.#paths.socket, clientId: `service-${randomUUID()}`, connectTimeoutMs: 2_500 });
        try {
            let instanceId;
            try {
                ({ instanceId } = await client.connect());
            }
            catch (error) {
                const code = error instanceof Error && "code" in error ? String(error.code) : "";
                if (["ENOENT", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT"].includes(code) || /^ERR_(?:SSL|TLS)_/.test(code))
                    return undefined;
                throw error;
            }
            if (record.instanceId !== instanceId)
                return undefined;
            if (shutdown) {
                if (record.state !== "draining")
                    await client.command("daemon.shutdown", {});
            }
            else if (record.state !== "ready" && record.state !== "degraded")
                return undefined;
            return instanceId;
        }
        finally {
            await client.close();
        }
    }
    async #launchAndWait(spec) {
        const log = await open(this.#log, "a", 0o600);
        let failure;
        let exitedAt;
        try {
            const child = spawn(spec.executable, [...spec.args], {
                cwd: spec.workingDirectory, env: { ...process.env, ...spec.environment },
                stdio: ["ignore", log.fd, log.fd], windowsHide: true, detached: true, shell: false,
            });
            child.once("error", error => { failure = error; });
            child.once("exit", () => { exitedAt = Date.now(); });
            child.unref();
        }
        finally {
            await log.close();
        }
        const deadline = Date.now() + START_TIMEOUT_MS;
        while (Date.now() < deadline) {
            if (await this.#instance())
                return;
            if (failure)
                throw failure;
            // A concurrent client may have launched the winning daemon, which still needs to publish its endpoint.
            if (exitedAt && Date.now() - exitedAt > 5_000)
                break;
            await delay(125);
        }
        throw new Error(`Daemon failed to become ready. See ${this.#log}`);
    }
}
function hasCode(error, code) {
    return error instanceof Error && "code" in error && error.code === code;
}
//# sourceMappingURL=on-demand-service.js.map