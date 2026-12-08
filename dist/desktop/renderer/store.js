import { applyProtocolDelta, applyProtocolEvent, applyTranscriptPage as mergeTranscriptPage, initialProtocolUiState, replaceProtocolSnapshot, selectProtocolSession, } from "../../ui/shared/protocol-state.js";
import { applyCoworkActivityEvent, } from "../../ui/shared/activity.js";
import { t } from "./i18n.js";
/**
 * A reconnect that resolves inside this window is invisible to the user. Long
 * runs briefly drop and re-establish the socket; showing every one of those made
 * the header badge, banner and every connection-gated button flicker.
 */
export const CONNECTION_SETTLE_MS = 2_000;
export class DesktopStore {
    #now;
    /** Timestamp the current non-connected phase began, or undefined while connected. */
    #unsettledSince;
    #lastConnected;
    #state = {
        connection: { phase: "disconnected", attempt: 0, message: "Desktop is starting" },
        stableConnection: { phase: "disconnected", attempt: 0, message: "Desktop is starting" },
        reconnecting: false,
        ...initialProtocolUiState(),
        activities: [],
        notice: t("正在启动 pSpore…"),
    };
    constructor(now = () => Date.now()) {
        this.#now = now;
    }
    /**
     * Re-evaluates the settle window. The renderer calls this on a timer so a
     * genuine outage still surfaces even when no further frames arrive.
     * Returns true when the presented state changed.
     */
    settleConnection() {
        const stable = this.#stableConnection(this.#state.connection);
        const reconnecting = this.#isReconnecting(this.#state.connection);
        if (stable.phase === this.#state.stableConnection.phase
            && stable.message === this.#state.stableConnection.message
            && stable.instanceId === this.#state.stableConnection.instanceId
            && reconnecting === this.#state.reconnecting) {
            return false;
        }
        this.#state = { ...this.#state, stableConnection: stable, reconnecting };
        if (stable.phase !== "connected")
            this.#state = { ...this.#state, notice: connectionNotice(stable) };
        return true;
    }
    snapshot() {
        // Reducers replace state immutably and already clone untrusted IPC payloads.
        // Returning the current read model avoids cloning the complete transcript on
        // every streaming delta; renderer code treats this value as read-only.
        return this.#state;
    }
    applyBootstrap(bootstrap) {
        const protocol = bootstrap.snapshot
            ? selectParentOfClosedChild(this.#state, replaceProtocolSnapshot(protocolState(this.#state), bootstrap.snapshot, bootstrap.cursors))
            : { ...protocolState(this.#state), cursors: { ...bootstrap.cursors } };
        this.#state = { ...this.#state, ...protocol };
        delete this.#state.gap;
        this.#setConnection(bootstrap.connection);
    }
    applyFrame(frame) {
        if (frame.kind === "notification.open") {
            if (frame.sessionId && Object.hasOwn(this.#state.kernel.sessions, frame.sessionId))
                this.selectSession(frame.sessionId);
            return;
        }
        if (frame.kind === "connection") {
            this.#setConnection(frame.connection);
            return;
        }
        if (frame.kind === "snapshot") {
            this.#state = {
                ...this.#state,
                ...selectParentOfClosedChild(this.#state, replaceProtocolSnapshot(protocolState(this.#state), frame.snapshot, frame.cursors)),
                notice: t("已加载守护进程权威快照"),
            };
            delete this.#state.gap;
            return;
        }
        if (frame.kind === "delta") {
            const result = applyProtocolDelta(protocolState(this.#state), frame);
            this.#state = { ...this.#state, ...result.state, ...(result.state.gap ? { notice: gapNotice(result.state.gap) } : {}) };
            return;
        }
        this.#applyEvent(frame.event);
    }
    /** Merges an older page of history fetched by the transcript backfill. */
    applyTranscriptPage(page) {
        const next = mergeTranscriptPage(protocolState(this.#state), page);
        if (next === protocolState(this.#state))
            return false;
        this.#state = { ...this.#state, ...next };
        return true;
    }
    selectSession(id) {
        this.#state = { ...this.#state, ...selectProtocolSession(protocolState(this.#state), id), notice: t("已切换到 {id}", { id }) };
    }
    restoreComposerTarget(target) {
        if (!canRestoreComposerTarget(this.#state, target))
            return false;
        this.#state = { ...this.#state, ...selectProtocolSession(protocolState(this.#state), target.sessionId) };
        return true;
    }
    setNotice(notice) {
        this.#state = { ...this.#state, notice };
    }
    #setConnection(connection) {
        const next = structuredClone(connection);
        if (next.phase === "connected") {
            this.#unsettledSince = undefined;
            this.#lastConnected = next;
        }
        else if (this.#unsettledSince === undefined) {
            this.#unsettledSince = this.#now();
        }
        const stable = this.#stableConnection(next);
        const reconnecting = this.#isReconnecting(next);
        this.#state = {
            ...this.#state,
            connection: next,
            stableConnection: stable,
            reconnecting,
            // A blip inside the settle window keeps the previous notice, so the status
            // line does not flash "disconnected" and back during a long run.
            ...(reconnecting ? {} : { notice: connectionNotice(stable) }),
        };
    }
    #stableConnection(connection) {
        if (!this.#isReconnecting(connection))
            return connection;
        return structuredClone(this.#lastConnected);
    }
    /** True while a short outage is still being presented as a live connection. */
    #isReconnecting(connection) {
        if (connection.phase === "connected")
            return false;
        if (!this.#lastConnected || this.#unsettledSince === undefined)
            return false;
        return this.#now() - this.#unsettledSince < CONNECTION_SETTLE_MS;
    }
    #applyEvent(event) {
        const result = applyProtocolEvent(protocolState(this.#state), event);
        if (!result.applied) {
            this.#state = { ...this.#state, ...result.state, ...(result.state.gap ? { notice: gapNotice(result.state.gap) } : {}) };
            return;
        }
        const activities = applyCoworkActivityEvent(this.#state.activities, event);
        this.#state = {
            ...this.#state,
            ...(event.type === "session.closed" ? selectParentOfClosedChild(this.#state, result.state) : result.state),
            activities,
            ...(result.notificationNotice ? { notice: result.notificationNotice } : {}),
        };
    }
}
function selectParentOfClosedChild(previous, incoming) {
    if (Object.hasOwn(incoming.kernel.sessions, previous.selectedSessionId))
        return incoming;
    const closed = Object.values(previous.kernel.agents).find(({ sessionId }) => sessionId === previous.selectedSessionId);
    if (!closed)
        return incoming;
    const parent = incoming.kernel.agents[closed.parentId]?.sessionId ?? closed.parentId;
    const available = [parent, closed.rootId].find((id) => Object.hasOwn(incoming.kernel.sessions, id));
    return available ? { ...incoming, selectedSessionId: available } : incoming;
}
export function canRestoreComposerTarget(snapshot, target) {
    const { sessionId, upstreamSessionId } = target;
    const session = Object.hasOwn(snapshot.kernel.sessions, sessionId) ? snapshot.kernel.sessions[sessionId] : undefined;
    // A placeholder main created before the first Agent snapshot may acquire its
    // first transcript. An existing transcript must always keep its identity.
    if (upstreamSessionId === undefined)
        return sessionId === "main" && (session !== undefined || snapshot.selectedSessionId === "main");
    return session?.upstreamSessionId === upstreamSessionId;
}
function protocolState(state) {
    return {
        kernel: state.kernel,
        cursors: state.cursors,
        streamingText: state.streamingText,
        streamingThinking: state.streamingThinking,
        streamingItems: state.streamingItems,
        selectedSessionId: state.selectedSessionId,
        ...(state.gap ? { gap: state.gap } : {}),
    };
}
function gapNotice(gap) {
    return t("事件流 {streamId} 出现缺口：期望 {expected}，收到 {received}；正在等待新的权威快照", { streamId: gap.streamId, expected: gap.expected, received: gap.received });
}
function connectionNotice(connection) {
    if (connection.phase === "connected")
        return t("已连接本地守护进程");
    return connection.message ?? (connection.phase === "connecting" ? t("正在连接守护进程…") : t("守护进程已断开"));
}
//# sourceMappingURL=store.js.map