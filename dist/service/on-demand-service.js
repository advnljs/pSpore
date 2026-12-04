import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, lstat, open, readFile, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { localConnectTimeoutMs } from "../platform/local-transport.js";
import { acquireWindowsRuntimeGuard } from "../platform/windows-runtime-guard.js";
import { ProtocolClient } from "../protocol/client.js";
import { psporePaths } from "../storage/home.js";
import { adoptOnDemandChild, agentStartupGuardPath, managedWorkspaceEnv, startupClaim, startupContended, startupPermit } from "./on-demand-ownership.js";
import { createAgentStartupDeadline, isStartupProgress } from "./on-demand-startup.js";
import { WindowsLogonTask } from "./windows-logon-task.js";
const START_TIMEOUT_MS = process.platform === "win32" ? 300_000 : 30_000;
const WINDOWS_START_MAX_MS = 600_000;
const STOP_TIMEOUT_MS = process.platform === "win32" ? 120_000 : 30_000;
const PROBE_TIMEOUT_MS = localConnectTimeoutMs ?? 2_500;
const CONCURRENT_START_GRACE_MS = process.platform === "win32" ? 120_000 : 5_000;
const COMPETING_GUARD_PROBE_MS = 10_000;
const STARTUP_IPC_DRAIN_MS = 1_000;
const ENDPOINT_POLL_MS = 125;
const FIRST_PROBE_RETRY_MS = 250;
const MAX_PROBE_RETRY_MS = 2_000;
const CHILD_CLEANUP_TIMEOUT_MS = 10_000;
const LOG_TAIL_BYTES = 512 * 1024;
const LOGIN_TASK_DISABLED = "The pSpore login task is disabled. Run pspore service start to enable it.";
/** A per-user Agent started on demand or by an explicitly registered Windows login task. */
export class OnDemandService {
    unitName = "pSpore (on demand)";
    #paths;
    #marker;
    #log;
    #launch;
    #task;
    constructor(home, launch) {
        this.#paths = psporePaths(home);
        this.#marker = join(this.#paths.run, "on-demand.service");
        this.#log = this.#paths.daemonLog;
        this.#launch = launch;
        this.#task = process.platform === "win32" ? new WindowsLogonTask(this.#paths, launch) : undefined;
    }
    async ensureRunning(spec, start = "automatic") {
        return this.#withLifecycleGuard(START_TIMEOUT_MS, () => this.#ensureRunning(spec, start));
    }
    async #ensureRunning(spec, start) {
        const task = await this.#task?.status();
        // Opening the desktop can use an on-demand Agent while a login task is
        // disabled or still points at another portable installation.
        const desktop = start === "desktop";
        if (this.#task && (start === "enable" || (task && (!desktop || (task.enabled && task.matchesLaunch))))) {
            return this.#ensureTask(this.#task, task, spec, desktop ? "automatic" : start);
        }
        const deadline = performance.now() + START_TIMEOUT_MS;
        const existing = await this.#record();
        const active = await this.#instance(existing, deadline);
        if (!active) {
            await this.#launchAndWait(spec, deadline);
        }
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
        return { ...this.#status(true, true, task, Boolean(active && existing?.scheduled)), unitChanged };
    }
    async status() {
        const task = await this.#task?.status();
        const installed = await access(this.#marker).then(() => true, error => {
            if (hasCode(error, "ENOENT"))
                return false;
            throw error;
        });
        const record = await this.#record();
        const active = !!(await this.#instance(record, performance.now() + PROBE_TIMEOUT_MS));
        return this.#status(installed, active, task, record?.scheduled);
    }
    async stop() {
        await this.#withLifecycleGuard(STOP_TIMEOUT_MS, () => this.#disableAndStop(false, true));
    }
    async #disableAndStop(discover, restoreEnabled = false) {
        const scheduler = this.#task;
        const task = await scheduler?.disable(discover);
        try {
            await this.#stopAgent(task !== undefined);
            // Task Scheduler also owns any starting process that has not published its endpoint.
            if (scheduler && task)
                await scheduler.stop(restoreEnabled && task.wasEnabled);
        }
        catch (stopError) {
            if (scheduler && task?.wasEnabled) {
                try {
                    await scheduler.restoreEnabled();
                }
                catch (restoreError) {
                    const stopMessage = stopError instanceof Error ? stopError.message : String(stopError);
                    const restoreMessage = restoreError instanceof Error ? restoreError.message : String(restoreError);
                    throw new AggregateError([stopError, restoreError], `${stopMessage}. Could not restore the enabled pSpore login task: ${restoreMessage}`);
                }
            }
            throw stopError;
        }
    }
    async #stopAgent(schedulerOwnsProcess) {
        const deadline = performance.now() + STOP_TIMEOUT_MS;
        const instance = await this.#instance(await this.#record(), deadline, true);
        if (!instance) {
            if (process.platform === "win32" && !schedulerOwnsProcess) {
                await this.#assertWindowsAgentInactive("Cannot stop the pSpore Agent while its authenticated endpoint is unavailable");
            }
            return;
        }
        while (performance.now() < deadline) {
            if ((await this.#record())?.instanceId !== instance && !(await this.#lockHeld(instance)))
                return;
            await delay(100);
        }
        throw new Error("Timed out waiting for the pSpore daemon to stop");
    }
    async #assertWindowsAgentInactive(message) {
        try {
            const release = await acquireWindowsRuntimeGuard(this.#paths.lock);
            await release();
        }
        catch (error) {
            if (!hasCode(error, "EADDRINUSE"))
                throw error;
            throw new Error(message, { cause: error });
        }
    }
    async restart(start = "automatic") {
        await this.#withLifecycleGuard(STOP_TIMEOUT_MS, async () => {
            if (start === "automatic") {
                const task = await this.#task?.status();
                if (task && !task.enabled)
                    throw new Error(LOGIN_TASK_DISABLED);
            }
            await this.#disableAndStop(false);
            await this.#ensureRunning(this.#launch, "start");
        });
    }
    async uninstall() {
        await this.#withLifecycleGuard(STOP_TIMEOUT_MS, async () => {
            await this.#disableAndStop(true);
            await this.#task?.remove();
            await unlink(this.#marker).catch(error => {
                if (!hasCode(error, "ENOENT"))
                    throw error;
            });
        });
    }
    async #withLifecycleGuard(waitMs, operation) {
        if (process.platform !== "win32")
            return operation();
        const deadline = performance.now() + waitMs;
        const release = await acquireWindowsRuntimeGuard(join(this.#paths.run, "on-demand-lifecycle.lock"), deadline);
        try {
            // A previous launcher may have crashed while its child was still entering the Agent.
            const releaseStartup = await acquireWindowsRuntimeGuard(agentStartupGuardPath(this.#paths.run), deadline);
            await releaseStartup();
            return await operation();
        }
        finally {
            await release();
        }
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
    #status(installed, active, task, scheduled) {
        if (!task)
            return { unitName: this.unitName, unitPath: this.#marker, installed, enabled: false, active, linger: false };
        let detail;
        if (!task.enabled) {
            detail = "The login task is disabled. Run service start to enable it.";
        }
        else if (!task.matchesLaunch) {
            detail = "The login task uses another launch command. Run service enable to update it.";
        }
        else if (!active && task.running) {
            detail = "Task Scheduler has started the login task. Waiting for Agent readiness.";
        }
        else if (!active) {
            const result = (task.lastResult >>> 0).toString(16).padStart(8, "0");
            detail = `Login task enabled for this user. Last task result: 0x${result}.`;
        }
        else if (!scheduled) {
            detail = "The login task is enabled. Run service restart to bring the active Agent under Task Scheduler.";
        }
        else {
            detail = "Starts at this user's sign-in.";
        }
        return { unitName: task.name, unitPath: `\\${task.name}`, installed: true, enabled: task.enabled, active, linger: false, detail };
    }
    async #ensureTask(scheduler, task, spec, start) {
        if (start === "automatic" && !task?.enabled) {
            throw new Error(LOGIN_TASK_DISABLED);
        }
        const existing = await this.#record();
        const deadline = performance.now() + PROBE_TIMEOUT_MS;
        const enablingOnDemand = start === "enable" && existing !== undefined && !existing.scheduled;
        if (enablingOnDemand) {
            if (await this.#instance(existing, deadline)) {
                // The enable command can be running inside this Agent's own shell.
                // Register the next login without stopping the shell or its Agent.
                const current = task?.enabled && task.matchesLaunch ? task : await scheduler.enable(spec, { runNow: false });
                return { ...this.#status(true, true, current, false), unitChanged: current !== task };
            }
            await this.#assertWindowsAgentInactive("Cannot enable the pSpore login task while the running Agent is unreachable");
        }
        if (existing && (start === "automatic" || (existing.scheduled && task?.matchesLaunch))) {
            if (await this.#instance(existing, deadline)) {
                const current = task?.enabled ? task : await scheduler.enable(spec);
                return { ...this.#status(true, true, current, existing.scheduled), unitChanged: !task?.enabled };
            }
        }
        const replacing = !enablingOnDemand && start !== "automatic" && ((task && !task.matchesLaunch) || (existing && !existing.scheduled));
        if (replacing) {
            await this.#disableAndStop(false);
        }
        const current = start === "automatic" ? await scheduler.start() : await scheduler.enable(spec);
        if (!current?.enabled)
            throw new Error("The pSpore login task is no longer enabled");
        await this.#waitForAgent(performance.now() + START_TIMEOUT_MS, replacing ? existing?.instanceId : undefined, true);
        return {
            ...this.#status(true, true, current, true),
            unitChanged: !task?.enabled || !task.matchesLaunch,
        };
    }
    async #record() {
        try {
            const record = JSON.parse(await readFile(this.#paths.endpoint, "utf8"));
            if (typeof record?.instanceId !== "string" || typeof record.state !== "string" ||
                !Number.isSafeInteger(record.pid) || record.pid <= 0)
                throw new Error("Invalid daemon endpoint record");
            return { instanceId: record.instanceId, pid: record.pid, state: record.state, scheduled: record.scheduled === true };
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
    async #instance(record, deadline, shutdown = false, signal) {
        if (!record || (!shutdown && record.state !== "ready" && record.state !== "degraded"))
            return undefined;
        // Service callers initialize the private run directory before probing it.
        // A missing entry needs no connection; an existing entry still receives
        // the complete path, DACL and TLS validation before any secret is read.
        try {
            await lstat(this.#paths.socket);
        }
        catch (error) {
            if (hasCode(error, "ENOENT"))
                return undefined;
            throw error;
        }
        const remaining = deadline - performance.now();
        if (remaining <= 0 || signal?.aborted)
            return undefined;
        const client = new ProtocolClient({
            socketPath: this.#paths.socket,
            clientId: `service-${randomUUID()}`,
            connectTimeoutMs: Math.min(PROBE_TIMEOUT_MS, remaining),
        });
        const interrupt = () => { void client.close(); };
        signal?.addEventListener("abort", interrupt, { once: true });
        try {
            let hello;
            try {
                hello = await client.connect();
            }
            catch (error) {
                if (signal?.aborted)
                    return undefined;
                const code = error instanceof Error && "code" in error ? String(error.code) : "";
                if (["ENOENT", "ECONNREFUSED", "ECONNRESET", "EPIPE", "ETIMEDOUT"].includes(code) || /^ERR_(?:SSL|TLS)_/.test(code))
                    return undefined;
                throw error;
            }
            const { instanceId, snapshot } = hello;
            const phase = snapshot.daemon.phase;
            if (record.instanceId !== instanceId || (!shutdown && phase !== "ready" && phase !== "degraded"))
                return undefined;
            if (shutdown && record.state !== "draining" && phase !== "draining") {
                const timer = new AbortController();
                try {
                    await Promise.race([
                        client.command("daemon.shutdown", {}),
                        delay(Math.max(0, deadline - performance.now()), undefined, { signal: timer.signal }).then(() => {
                            throw new Error("Timed out requesting pSpore daemon shutdown");
                        }),
                    ]);
                }
                finally {
                    timer.abort();
                }
            }
            return instanceId;
        }
        finally {
            signal?.removeEventListener("abort", interrupt);
            await client.close();
        }
    }
    async #launchAndWait(spec, deadline) {
        const log = await open(this.#log, "a", 0o600);
        const managed = process.platform === "win32";
        const progress = managed ? createAgentStartupDeadline(deadline - START_TIMEOUT_MS, START_TIMEOUT_MS, WINDOWS_START_MAX_MS) : undefined;
        const probeInterrupt = managed ? new AbortController() : undefined;
        let child;
        let exited;
        let closed;
        let failure;
        let exit;
        let competing;
        let cleanupStarted = false;
        let claimed = false;
        let lockContended = false;
        let ownEndpointPublished = false;
        const startupDeadline = () => progress?.deadline ?? deadline;
        const startupStage = () => ownEndpointPublished
            ? "authenticating the published Agent endpoint"
            : progress?.stage ?? (claimed ? "waiting for the permitted Agent to enter its workspace" : "waiting for the Agent startup claim");
        const earlyExitDeadline = () => exit ? exit.at + CONCURRENT_START_GRACE_MS : Infinity;
        const launch = {
            deadline: () => Math.min(startupDeadline(), managed ? earlyExitDeadline() : Infinity),
            ended: async () => {
                if (failure) {
                    if (!managed)
                        throw failure;
                    throw new Error(`Unable to start the pSpore Agent while ${startupStage()}: ${failure.message}. See ${this.#log}`, { cause: failure });
                }
                if (!exit)
                    return false;
                if (managed) {
                    try {
                        if (competing === undefined) {
                            if (!lockContended && closed) {
                                // Node can report process exit before delivering the last IPC message.
                                const timer = new AbortController();
                                try {
                                    await Promise.race([
                                        closed,
                                        delay(Math.min(STARTUP_IPC_DRAIN_MS, Math.max(0, launch.deadline() - performance.now())), undefined, { signal: timer.signal }),
                                    ]);
                                }
                                finally {
                                    timer.abort();
                                }
                            }
                            competing = lockContended || await hasCompetingDaemon(this.#paths.lock, launch.deadline());
                        }
                    }
                    catch (error) {
                        const reason = error instanceof Error ? error.message : String(error);
                        throw new Error(`${launch.error().message}. Could not verify another Agent: ${reason}`, { cause: error });
                    }
                    if (!competing)
                        return true;
                }
                return performance.now() > earlyExitDeadline();
            },
            error: () => {
                if (!progress)
                    return new Error(`Daemon failed to become ready. See ${this.#log}`);
                if (exit) {
                    const result = exit.signal ? `signal ${exit.signal}` : `exit code ${exit.code}`;
                    return new Error(`The pSpore Agent exited before becoming ready while ${startupStage()} (${result}). See ${this.#log}`);
                }
                return new Error(`Daemon failed to become ready while ${startupStage()}. See ${this.#log}`);
            },
            ...(probeInterrupt === undefined ? {} : {
                probeSignal: probeInterrupt.signal,
                probing: (record) => { if (record.pid === child?.pid)
                    ownEndpointPublished = true; },
            }),
        };
        try {
            try {
                const launched = spawn(spec.executable, [...spec.args], {
                    cwd: managed ? dirname(spec.executable) : spec.workingDirectory,
                    env: { ...process.env, ...spec.environment, ...(managed ? { [managedWorkspaceEnv]: spec.workingDirectory } : {}) },
                    stdio: managed ? ["ignore", log.fd, log.fd, "ipc"] : ["ignore", log.fd, log.fd],
                    windowsHide: true, detached: true, shell: false,
                });
                child = launched;
                child.on("error", error => { failure = error; });
                exited = new Promise(resolve => {
                    launched.once("exit", (code, signal) => {
                        exit = { at: performance.now(), code, signal };
                        probeInterrupt?.abort();
                        resolve();
                    });
                });
                if (managed)
                    closed = new Promise(resolve => { launched.once("close", () => resolve()); });
                if (managed)
                    child.on("message", message => {
                        if (message === startupClaim && !claimed && !exit) {
                            claimed = true;
                            launched.send(startupPermit, error => { if (error)
                                failure = error; });
                        }
                        else if (claimed) {
                            if (message === startupContended)
                                lockContended = true;
                            else if (!exit && isStartupProgress(message))
                                progress?.observe(message, performance.now());
                        }
                    });
            }
            finally {
                await log.close();
            }
            const ready = await this.#waitForAgent(deadline, undefined, false, launch);
            if (ready.pid !== child.pid) {
                cleanupStarted = true;
                await stopLaunchedChild(child, exited);
            }
            else if (managed) {
                try {
                    await adoptOnDemandChild(child, AbortSignal.timeout(Math.max(1, Math.ceil(startupDeadline() - performance.now()))));
                }
                catch (error) {
                    const reason = error instanceof Error ? error.message : String(error);
                    throw new Error(`Could not complete the pSpore Agent startup handoff: ${reason}. See ${this.#log}`, { cause: error });
                }
            }
        }
        catch (startError) {
            if (child && exited && !cleanupStarted) {
                try {
                    await stopLaunchedChild(child, exited);
                }
                catch (stopError) {
                    throw new AggregateError([startError, stopError], `${String(startError)}. ${String(stopError)}`);
                }
            }
            throw startError;
        }
        finally {
            child?.channel?.unref();
            child?.unref();
        }
    }
    async #waitForAgent(deadline, replacedInstance, scheduled, launch) {
        let lastProbedInstance;
        let probeRetryMs = FIRST_PROBE_RETRY_MS;
        const deadlineAt = () => launch?.deadline() ?? deadline;
        while (performance.now() < deadlineAt()) {
            const ownedChildExited = launch?.probeSignal?.aborted;
            if (ownedChildExited && await launch?.ended())
                break;
            const record = await this.#record();
            let waitMs = ENDPOINT_POLL_MS;
            if (record && (!scheduled || record.scheduled) && record.instanceId !== replacedInstance &&
                (record.state === "ready" || record.state === "degraded")) {
                launch?.probing?.(record);
                if (await this.#instance(record, deadlineAt(), false, ownedChildExited ? undefined : launch?.probeSignal))
                    return record;
                if (record.instanceId !== lastProbedInstance)
                    probeRetryMs = FIRST_PROBE_RETRY_MS;
                lastProbedInstance = record.instanceId;
                waitMs = probeRetryMs;
                probeRetryMs = Math.min(probeRetryMs * 2, MAX_PROBE_RETRY_MS);
            }
            if (!ownedChildExited && await launch?.ended())
                break;
            await delay(Math.min(waitMs, Math.max(0, deadlineAt() - performance.now())));
        }
        throw launch?.error() ?? new Error(`Daemon failed to become ready. See ${this.#log}`);
    }
}
async function hasCompetingDaemon(lock, deadline) {
    if (performance.now() >= deadline)
        return false;
    try {
        await lstat(lock);
    }
    catch (error) {
        if (hasCode(error, "ENOENT"))
            return false;
        throw error;
    }
    const verificationDeadline = Math.min(deadline, performance.now() + COMPETING_GUARD_PROBE_MS);
    try {
        const release = await acquireWindowsRuntimeGuard(lock, verificationDeadline, "try");
        await release();
        return false;
    }
    catch (error) {
        if (hasCode(error, "EADDRINUSE"))
            return true;
        throw error;
    }
}
async function stopLaunchedChild(child, exited) {
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null)
        return;
    const timer = new AbortController();
    try {
        child.kill("SIGKILL");
        if (child.connected)
            child.disconnect();
        await Promise.race([
            exited,
            delay(CHILD_CLEANUP_TIMEOUT_MS, undefined, { signal: timer.signal }).then(() => {
                throw new Error("Timed out waiting for the pSpore Agent started by this request to exit");
            }),
        ]);
    }
    finally {
        timer.abort();
    }
}
function hasCode(error, code) {
    return error instanceof Error && "code" in error && error.code === code;
}
//# sourceMappingURL=on-demand-service.js.map