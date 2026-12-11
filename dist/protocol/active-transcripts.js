export const ACTIVE_TRANSCRIPTS_CAPABILITY = "active-transcripts.v1";
export const MAX_ACTIVE_TRANSCRIPTS = 16;
export const MAX_ACTIVE_TRANSCRIPT_CHARS = 32_768;
/** Keep the newest part of a long live item, including output during an outage. */
export function appendActiveTranscriptText(previous, delta) {
    const text = previous + delta;
    if (text.length <= MAX_ACTIVE_TRANSCRIPT_CHARS)
        return text;
    const start = text.length - MAX_ACTIVE_TRANSCRIPT_CHARS + 1;
    const first = text.charCodeAt(start);
    return "…" + text.slice(start + (first >= 0xdc00 && first <= 0xdfff ? 1 : 0));
}
/** One ephemeral item per session. Only transcript deltas are retained. */
export class ActiveTranscripts {
    #items = new Map();
    replace(items = []) {
        this.#items.clear();
        for (const item of items.slice(-MAX_ACTIVE_TRANSCRIPTS))
            this.#items.set(item.sessionId, item);
    }
    accept(event) {
        const { type } = event;
        if (typeof event.payload !== "object" || event.payload === null)
            return;
        const payload = event.payload;
        const sessionId = payload["sessionId"];
        if (typeof sessionId !== "string")
            return;
        if (type === "transcript.delta") {
            const { itemId, delta, kind } = payload;
            if (typeof itemId !== "string" || typeof delta !== "string" || (kind !== "text" && kind !== "thinking"))
                return;
            const existing = this.#items.get(sessionId);
            const item = existing?.itemId === itemId ? existing : { sessionId, itemId, text: "", thinking: "" };
            // Reinsert on activity so an idle entry is the first one evicted.
            this.#items.delete(sessionId);
            this.#items.set(sessionId, { ...item, [kind]: appendActiveTranscriptText(item[kind], delta) });
            if (this.#items.size > MAX_ACTIVE_TRANSCRIPTS)
                this.#items.delete(this.#items.keys().next().value);
            return;
        }
        if (type === "transcript.item.started" || type === "transcript.item.finished" || type === "run.started"
            || (type === "retry.started" && typeof payload["discardedItemId"] === "string")
            || type === "run.settled" || type === "runtime.error" || type === "session.replaced" || type === "session.closed") {
            this.#items.delete(sessionId);
        }
    }
    snapshot(sessions) {
        return Array.from(this.#items.values()).filter(({ sessionId }) => Object.hasOwn(sessions, sessionId) && sessions[sessionId]?.status === "running");
    }
}
//# sourceMappingURL=active-transcripts.js.map