import { MAX_PUBLISHED_VALUE_CHARS, measurePublishedValue, PUBLISHED_VALUE_BOUNDS } from "./limits.js";
/**
 * How much of one published value the transcripts of a whole snapshot may use.
 * The rest is left for session metadata and the other collections, which the
 * whole-value bound would otherwise empty once the transcripts had spent it.
 */
export const MAX_SNAPSHOT_TRANSCRIPT_CHARS = Math.floor(MAX_PUBLISHED_VALUE_CHARS * 0.75);
/** How much transcript one published session view or history page may carry. */
export const MAX_VIEW_TRANSCRIPT_CHARS = Math.floor(MAX_PUBLISHED_VALUE_CHARS / 2);
/** Per-entry JSON delimiter overhead, matching the whole-value bound's accounting. */
const ENTRY_OVERHEAD = 2;
/**
 * Keeps the newest messages that fit in `maxChars` and moves `messageOffset`
 * past the ones it drops, so a client still knows exactly which part of the
 * conversation it holds and can ask for the rest. Trimming an array without
 * moving the offset — what the generic bound does — hands the client a window
 * that claims to start somewhere it does not, and an empty one that claims
 * there is nothing before it.
 *
 * `minimum` messages are kept even when they alone exceed the budget: a
 * history page that came back empty could never make progress. The generic
 * bound still cuts the strings inside them afterwards.
 */
export function boundTranscriptWindow(window, maxChars = MAX_VIEW_TRANSCRIPT_CHARS, minimum = 1) {
    const costs = newestFirstCosts(window.messages);
    const keep = keptWithin(costs, maxChars, minimum);
    return trimmed(window, keep);
}
/**
 * Shares one transcript budget across every session in a snapshot. A session
 * whose tail fits in an even share keeps all of it, and what it leaves unused
 * is split among the rest, so one long conversation cannot starve the others.
 * Without this, sessions were bounded in the order the daemon restored them:
 * the first few spent the whole budget and every later one reached clients
 * with no messages and an offset saying it had no history either.
 *
 * A session may keep no messages at all when there are very many of them; its
 * offset then equals its message count and clients fetch the tail on demand.
 */
export function boundSnapshotTranscripts(state, maxChars = MAX_SNAPSHOT_TRANSCRIPT_CHARS) {
    const entries = Object.entries(state.sessions).map(([id, session]) => ({ id, session, costs: newestFirstCosts(session.messages) }));
    const demand = (costs) => costs.at(-1) ?? 0;
    if (entries.reduce((total, entry) => total + demand(entry.costs), 0) <= maxChars)
        return state;
    // Water-filling: settle the smallest demands first, then give everyone still
    // unsettled the same share of what is left.
    const ascending = [...entries].sort((left, right) => demand(left.costs) - demand(right.costs));
    const allowance = new Map();
    let remaining = maxChars;
    for (const [index, entry] of ascending.entries()) {
        const share = remaining / (ascending.length - index);
        const granted = Math.min(demand(entry.costs), share);
        allowance.set(entry.id, granted);
        remaining -= granted;
    }
    const sessions = {};
    for (const { id, session, costs } of entries) {
        sessions[id] = trimmed(session, keptWithin(costs, allowance.get(id) ?? 0, 0));
    }
    return { ...state, sessions };
}
/** Cumulative published cost of the newest 1, 2, … messages. */
function newestFirstCosts(messages) {
    const unlimited = { ...PUBLISHED_VALUE_BOUNDS, maxTotalChars: Number.POSITIVE_INFINITY };
    const costs = [];
    let total = 0;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
        total += measurePublishedValue(messages[index], unlimited).cost + ENTRY_OVERHEAD;
        costs.push(total);
    }
    return costs;
}
function keptWithin(costs, maxChars, minimum) {
    let keep = 0;
    while (keep < costs.length && (costs[keep] ?? Number.POSITIVE_INFINITY) <= maxChars)
        keep += 1;
    return Math.max(keep, Math.min(minimum, costs.length));
}
function trimmed(window, keep) {
    const dropped = window.messages.length - keep;
    if (dropped <= 0)
        return window;
    return { ...window, messageOffset: window.messageOffset + dropped, messages: window.messages.slice(dropped) };
}
//# sourceMappingURL=transcript-budget.js.map