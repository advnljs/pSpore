import { applyCoworkActivityEvent } from "../shared/activity.js";
import { applyProtocolEvent, applyTranscriptPage as mergeTranscriptPage, initialProtocolUiState, replaceProtocolSnapshot, selectProtocolSession, } from "../shared/protocol-state.js";
/** Matches the desktop settle window so both shells report outages alike. */
export const TUI_CONNECTION_SETTLE_MS = 2_000;
export function canSubmitTuiInput(state) {
    const phase = state.kernel.daemon.phase;
    return state.connected && !state.reconnecting && !state.gap && (phase === "ready" || phase === "degraded");
}
export class TuiStore {
    #now;
    #unsettledSince;
    #everConnected = false;
    #restoringSelection;
    #state = {
        connected: false,
        reconnecting: false,
        ...initialProtocolUiState(),
        activities: [],
        notice: "Connecting to daemon…",
    };
    constructor(now = () => Date.now()) {
        this.#now = now;
    }
    /**
     * Re-checks the settle window from a timer so a real outage still surfaces
     * once the masking window expires. Returns true when the view changed.
     */
    settleConnection() {
        if (!this.#state.reconnecting)
            return false;
        if (this.#unsettledSince !== undefined && this.#now() - this.#unsettledSince < TUI_CONNECTION_SETTLE_MS)
            return false;
        this.#state = { ...this.#state, connected: false, reconnecting: false };
        return true;
    }
    snapshot() {
        // Protocol reducers replace state immutably and clone IPC payloads at the
        // boundary. Avoid copying every historical message on each terminal frame.
        return this.#state;
    }
    applyHello(hello) {
        const cursors = { ...this.#state.cursors, [hello.streamId]: hello.latestSeq };
        const activities = this.#state.instanceId && this.#state.instanceId !== hello.instanceId ? [] : this.#state.activities;
        const selected = this.#restoringSelection ?? this.#state.selectedSessionId;
        const protocol = replaceProtocolSnapshot({ ...protocolState(this.#state), selectedSessionId: selected }, hello.snapshot, cursors);
        this.#restoringSelection = hello.snapshot.daemon.phase === "starting" && selected !== protocol.selectedSessionId
            ? selected : undefined;
        this.#state = {
            ...this.#state,
            ...protocol,
            activities,
            connected: true,
            reconnecting: false,
            instanceId: hello.instanceId,
            notice: "Connected",
        };
        delete this.#state.gap;
        this.#everConnected = true;
        this.#unsettledSince = undefined;
    }
    disconnected(message) {
        if (this.#unsettledSince === undefined)
            this.#unsettledSince = this.#now();
        // Long runs briefly drop and re-establish the socket. Masking that for the
        // settle window keeps the status line steady instead of flapping.
        const masked = this.#everConnected && this.#now() - this.#unsettledSince < TUI_CONNECTION_SETTLE_MS;
        this.#state = {
            ...this.#state,
            connected: masked,
            reconnecting: masked,
            ...(masked ? {} : { notice: message }),
        };
    }
    setNotice(notice) {
        this.#state = { ...this.#state, notice };
    }
    setConfiguredModel(model) {
        if (model)
            this.#state = { ...this.#state, configuredModel: { ...model } };
        else {
            const next = { ...this.#state };
            delete next.configuredModel;
            this.#state = next;
        }
    }
    setPanel(title, lines) {
        this.#state = { ...this.#state, panel: { title, lines: [...lines] }, notice: `${title} opened; use /back or Esc to return` };
    }
    clearPanel() {
        if (!this.#state.panel)
            return;
        const next = { ...this.#state };
        delete next.panel;
        this.#state = { ...next, notice: "Conversation view" };
    }
    selectSession(id) {
        const protocol = selectProtocolSession(protocolState(this.#state), id);
        this.#restoringSelection = undefined;
        this.#state = { ...this.#state, ...protocol, notice: `Selected ${id}` };
        return protocol.selectedSessionId;
    }
    /** Merges an older page of history fetched by the scrollback request. */
    applyTranscriptPage(page) {
        const current = protocolState(this.#state);
        const next = mergeTranscriptPage(current, page);
        if (next === current)
            return false;
        this.#state = { ...this.#state, ...next };
        return true;
    }
    applyEvent(event) {
        const result = applyProtocolEvent(protocolState(this.#state), event);
        let protocol = result.state;
        if (this.#restoringSelection && protocol.kernel.sessions[this.#restoringSelection]) {
            protocol = selectProtocolSession(protocol, this.#restoringSelection);
            this.#restoringSelection = undefined;
        }
        else if (protocol.kernel.daemon.phase === "ready" || protocol.kernel.daemon.phase === "degraded") {
            this.#restoringSelection = undefined;
        }
        const activities = result.applied
            ? applyCoworkActivityEvent(this.#state.activities, event)
            : this.#state.activities;
        this.#state = {
            ...this.#state,
            ...protocol,
            activities,
            ...(result.notificationNotice ? { notice: result.notificationNotice } : {}),
            ...(result.state.gap ? { notice: `Event gap detected on ${result.state.gap.streamId}; reconnecting for a snapshot` } : {}),
        };
    }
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
//# sourceMappingURL=store.js.map