import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { requiresAgentToolUpgrade } from "../platform/agent-tool-contract.js";
import { ProtocolClient } from "../protocol/client.js";
import { ACTIVE_TRANSCRIPTS_CAPABILITY, ActiveTranscripts } from "../protocol/active-transcripts.js";
import { applyProtocolEvent, initialProtocolUiState } from "../ui/shared/protocol-state.js";
import { agentBusyForUpgrade } from "./agent-upgrade.js";
import { mt } from "./main-i18n.js";
import { DAEMON_NOT_CONNECTED_MESSAGE, decodeDesktopCommand, toProtocolInvocation, } from "./ipc-contract.js";
import { validateEventEnvelope, validateKernelState, validateProtocolResult, validateServerHello } from "./validation.js";
import { waitFor } from "./renderer-diagnostics.js";
// Bootstrap keeps the same bounded transcript tail as the daemon's SessionView.
const BOOTSTRAP_TAIL_MESSAGES = 200;
export class DaemonBridge {
    #versions;
    #reconnectDelay;
    #clientFactory;
    #stagingRoot;
    #platform;
    #startAgent;
    #listeners = new Set();
    #activeTranscripts = new ActiveTranscripts();
    #connection = { phase: "disconnected", attempt: 0, message: "Daemon connection has not started" };
    #snapshot = null;
    #cursors = {};
    #client;
    #running = false;
    #upgradingAgent = false;
    #agentStartup;
    #loop;
    #wakeDisconnect;
    #wakeRetry;
    #pendingDelta;
    #deltaTimer;
    /** Why this bridge tore the last connection down, for the offline banner. */
    #protocolFailure;
    constructor(options) {
        this.#versions = structuredClone(options.versions);
        this.#stagingRoot = options.stagingRoot;
        this.#platform = options.platform ?? process.platform;
        this.#startAgent = options.startAgent;
        this.#reconnectDelay = options.reconnectDelay ?? ((attempt) => Math.min(5_000, 250 * 2 ** Math.min(attempt - 1, 5)));
        const clientId = options.clientId ?? `electron-${process.pid}-${randomUUID()}`;
        this.#clientFactory =
            options.clientFactory ??
                ((cursors) => new ProtocolClient({
                    socketPath: options.socketPath,
                    clientId,
                    capabilities: ["desktop.v1", "delta.coalescing", ACTIVE_TRANSCRIPTS_CAPABILITY],
                    cursors,
                }));
    }
    start() {
        if (this.#running)
            return;
        this.#running = true;
        this.#loop = this.#connectLoop();
    }
    async stop() {
        if (!this.#running && !this.#loop)
            return;
        this.#running = false;
        this.#flushDelta();
        this.#wakeDisconnect?.();
        this.#wakeRetry?.();
        await this.#client?.close().catch(() => undefined);
        await this.#loop;
        this.#loop = undefined;
        this.#setConnection({ phase: "disconnected", attempt: 0, message: "Desktop bridge stopped" });
    }
    bootstrap() {
        return {
            version: 1,
            connection: structuredClone(this.#connection),
            snapshot: this.#snapshot ? structuredClone(this.#snapshotWithActiveTranscripts(this.#snapshot)) : null,
            cursors: { ...this.#cursors },
            versions: structuredClone(this.#versions),
        };
    }
    #snapshotWithActiveTranscripts(snapshot) {
        const activeTranscripts = this.#activeTranscripts.snapshot(snapshot.sessions);
        return activeTranscripts.length === 0 ? snapshot : { ...snapshot, activeTranscripts };
    }
    /** Keep the reconnect loop active even if restarting the daemon fails. */
    async restartAndReconnect(restart) {
        const previous = this.#connection.instanceId ?? this.#snapshot?.daemon.instanceId;
        await restart();
        await waitFor(() => this.#connection.phase === "connected" && this.#connection.instanceId !== previous, 10_000);
    }
    startAgent() {
        const start = this.#startAgent;
        if (this.#agentStartup)
            return this.#agentStartup;
        const online = this.#connection.phase === "connected" && this.#snapshot?.daemon.phase !== "draining";
        if (!start || !this.#running || online || this.#upgradingAgent)
            return Promise.resolve();
        this.#agentStartup = Promise.resolve().then(start).finally(() => {
            this.#agentStartup = undefined;
            this.#wakeRetry?.();
        });
        if (this.#connection.phase !== "connected") {
            this.#setConnection({ phase: "connecting", attempt: this.#connection.attempt, message: mt("正在唤醒本地助手") });
        }
        return this.#agentStartup;
    }
    get canRestartToApplySettings() {
        return !requiresAgentToolUpgrade(undefined, this.#platform)
            || (this.#connection.phase === "connected" && !this.#connection.agentUpgradeRequired);
    }
    get upgradingAgent() { return this.#upgradingAgent; }
    async upgradeAgent(instanceId, restart) {
        if (this.#upgradingAgent)
            throw new Error(mt("正在切换后台，请稍候。"));
        const client = this.#client;
        const current = () => this.#running && this.#client === client && this.#connection.phase === "connected"
            && this.#connection.instanceId === instanceId && this.#connection.agentUpgradeRequired === true;
        if (!client || !current())
            throw new Error(mt("后台连接已变化，请重新确认。"));
        this.#upgradingAgent = true;
        try {
            const state = validateKernelState(await client.command("status.get", {}));
            if (!current() || state.daemon.instanceId !== instanceId)
                throw new Error(mt("后台连接已变化，请重新确认。"));
            // Durable events received since the status reply may already describe newer work.
            const latest = this.#snapshot;
            if (agentBusyForUpgrade(state) || (latest && latest.revision >= state.revision && agentBusyForUpgrade(latest))) {
                throw new Error(mt("后台正在处理任务，空闲后可切换。"));
            }
            await this.restartAndReconnect(restart);
            if (this.#connection.agentUpgradeRequired)
                throw new Error(mt("重新连接的后台仍需升级。"));
        }
        finally {
            this.#upgradingAgent = false;
        }
    }
    subscribe(listener) {
        this.#listeners.add(listener);
        return () => this.#listeners.delete(listener);
    }
    async dispatch(value) {
        const command = decodeDesktopCommand(value);
        const client = this.#client;
        if (!client || this.#connection.phase !== "connected")
            throw new Error(DAEMON_NOT_CONNECTED_MESSAGE);
        const invocation = toProtocolInvocation(command, {
            stagingPath: (name) => join(this.#stagingRoot, name),
        });
        const result = await client.command(invocation.type, invocation.payload, {
            ...(invocation.sessionId === undefined ? {} : { sessionId: invocation.sessionId }),
        });
        return validateProtocolResult(result, invocation.type);
    }
    async #connectLoop() {
        let attempt = 0;
        while (this.#running) {
            if (this.#agentStartup) {
                // The service start probes its own readiness. Avoid repeated private
                // transport checks until the new Agent has had a chance to start.
                await this.#sleep(this.#reconnectDelay(Math.max(1, attempt)));
                continue;
            }
            attempt += 1;
            this.#setConnection({ phase: "connecting", attempt, message: attempt === 1 ? "Connecting to daemon…" : `Reconnect attempt ${attempt}` });
            const client = this.#clientFactory({ ...this.#cursors });
            this.#client = client;
            const bufferedEvents = [];
            let helloApplied = false;
            let disconnectError;
            let resolveDisconnect;
            const disconnected = new Promise((resolve) => {
                resolveDisconnect = resolve;
            });
            this.#wakeDisconnect = resolveDisconnect;
            const unsubscribeEvents = client.subscribe((event) => {
                if (!helloApplied) {
                    if (bufferedEvents.length >= 2_048)
                        void client.close();
                    else
                        bufferedEvents.push(event);
                }
                else
                    this.#handleEvent(client, event);
            });
            const unsubscribeConnection = client.subscribeConnection((connected, error) => {
                if (!connected) {
                    disconnectError = error;
                    resolveDisconnect();
                }
            });
            try {
                const hello = validateServerHello(await client.connect());
                const { activeTranscripts, ...snapshot } = hello.snapshot;
                this.#snapshot = snapshot;
                this.#activeTranscripts.replace(activeTranscripts);
                this.#cursors = { ...this.#cursors, [hello.streamId]: hello.latestSeq };
                helloApplied = true;
                attempt = 0;
                const agentUpgradeRequired = requiresAgentToolUpgrade(hello.capabilities, this.#platform);
                this.#setConnection({ phase: "connected", attempt: 0, instanceId: hello.instanceId,
                    ...(agentUpgradeRequired ? { agentUpgradeRequired: true } : {}) });
                this.#emit({ version: 1, kind: "snapshot", snapshot: this.#snapshotWithActiveTranscripts(snapshot), cursors: { ...this.#cursors } });
                for (const event of bufferedEvents)
                    this.#handleEvent(client, event);
                bufferedEvents.length = 0;
                await disconnected;
            }
            catch (error) {
                disconnectError = toError(error);
            }
            finally {
                this.#flushDelta();
                unsubscribeEvents();
                unsubscribeConnection();
                this.#wakeDisconnect = undefined;
                if (this.#client === client)
                    this.#client = undefined;
                await client.close().catch(() => undefined);
            }
            if (!this.#running)
                break;
            if (this.#agentStartup)
                continue;
            // A frame this bridge rejected closes the socket from the client side, so
            // the socket error says nothing useful. Reporting the real reason is what
            // makes an otherwise silent reconnect loop diagnosable.
            const failure = this.#protocolFailure;
            this.#protocolFailure = undefined;
            const transportMissing = this.#startAgent && disconnectError && Reflect.get(disconnectError, "code") === "ENOENT";
            const message = failure ?? (transportMissing ? mt("本地助手尚未发布连接信息。") : disconnectError?.message ?? "Daemon connection closed");
            this.#setConnection({ phase: "disconnected", attempt: Math.max(1, attempt), message });
            // Shutdown must not have to outwait a backoff timer: a quitting window
            // would otherwise hang for as long as the next retry is scheduled.
            await this.#sleep(this.#reconnectDelay(Math.max(1, attempt)));
        }
    }
    #handleEvent(client, candidate) {
        let event;
        try {
            event = validateEventEnvelope(candidate);
        }
        catch (error) {
            const type = String(candidate.type).slice(0, 64);
            this.#protocolFailure = `Rejected a ${type} event from the daemon: ${toError(error).message}`;
            void client.close();
            return;
        }
        const previous = this.#cursors[event.streamId] ?? 0;
        if (event.seq <= previous)
            return;
        // `skipped` counts transient events the daemon deliberately shed under
        // backpressure. Only a jump beyond that is a real loss worth reconnecting for.
        const expected = previous + 1 + (event.skipped ?? 0);
        if (event.seq !== expected) {
            this.#protocolFailure = `Event gap on ${event.streamId}: expected ${expected}, received ${event.seq}`;
            void client.close();
            return;
        }
        // A renderer reload (including a language switch) starts from bootstrap,
        // not from hello again. Keep its snapshot at the same cursor as the events
        // it has already received, so an in-flight queue/compaction cannot vanish.
        // Transient deltas need no second copy in the bridge's snapshot cache.
        if (this.#snapshot && event.durable) {
            this.#snapshot = applyProtocolEvent({ ...initialProtocolUiState(), kernel: this.#snapshot, cursors: this.#cursors }, event).state.kernel;
            const payload = event.payload;
            const metadata = payload["session"];
            const sessionId = metadata?.sessionId ?? (typeof payload["sessionId"] === "string" ? payload["sessionId"] : undefined);
            const session = sessionId ? this.#snapshot.sessions[sessionId] : undefined;
            if (session && session.messages.length > BOOTSTRAP_TAIL_MESSAGES) {
                const dropped = session.messages.length - BOOTSTRAP_TAIL_MESSAGES;
                this.#snapshot = { ...this.#snapshot, sessions: { ...this.#snapshot.sessions,
                        [session.sessionId]: { ...session, messages: session.messages.slice(dropped), messageOffset: session.messageOffset + dropped },
                    } };
            }
        }
        this.#activeTranscripts.accept(event);
        this.#cursors = { ...this.#cursors, [event.streamId]: event.seq };
        const payload = event.payload;
        if (event.type === "transcript.delta"
            && typeof payload["sessionId"] === "string"
            && typeof payload["itemId"] === "string"
            && typeof payload["delta"] === "string") {
            const channel = payload["kind"] === "thinking" ? "thinking" : "text";
            this.#queueDelta({
                streamId: event.streamId,
                seq: event.seq,
                skipped: event.skipped ?? 0,
                sessionId: payload["sessionId"],
                itemId: payload["itemId"],
                channel,
                text: payload["delta"],
            });
            return;
        }
        this.#flushDelta();
        this.#emit({ version: 1, kind: "event", event });
    }
    #queueDelta(delta) {
        const pending = this.#pendingDelta;
        if (pending
            && pending.streamId === delta.streamId
            && pending.sessionId === delta.sessionId
            && pending.itemId === delta.itemId
            && pending.channel === delta.channel
            && delta.seq === pending.seq + 1 + delta.skipped) {
            pending.seq = delta.seq;
            pending.text += delta.text;
        }
        else {
            this.#flushDelta();
            this.#pendingDelta = { ...delta, fromSeq: delta.seq };
        }
        if (!this.#deltaTimer)
            this.#deltaTimer = setTimeout(() => this.#flushDelta(), 30);
    }
    #flushDelta() {
        if (this.#deltaTimer)
            clearTimeout(this.#deltaTimer);
        this.#deltaTimer = undefined;
        const delta = this.#pendingDelta;
        this.#pendingDelta = undefined;
        if (!delta)
            return;
        const { skipped, ...frame } = delta;
        this.#emit({ version: 1, kind: "delta", ...frame, ...(skipped > 0 ? { skipped } : {}) });
    }
    #setConnection(connection) {
        this.#connection = this.#startAgent && this.#running && connection.phase !== "connected"
            ? { ...connection, canStartAgent: true } : connection;
        this.#emit({ version: 1, kind: "connection", connection: this.#connection });
    }
    #emit(frame) {
        for (const listener of this.#listeners)
            listener(structuredClone(frame));
    }
    async #sleep(milliseconds) {
        await new Promise((resolve) => {
            const timer = setTimeout(() => {
                this.#wakeRetry = undefined;
                resolve();
            }, milliseconds);
            this.#wakeRetry = () => {
                clearTimeout(timer);
                this.#wakeRetry = undefined;
                resolve();
            };
        });
    }
}
function toError(error) {
    return error instanceof Error ? error : new Error(String(error));
}
//# sourceMappingURL=daemon-bridge.js.map