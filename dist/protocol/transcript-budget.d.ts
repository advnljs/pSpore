/**
 * How much of one published value the transcripts of a whole snapshot may use.
 * The rest is left for session metadata and the other collections, which the
 * whole-value bound would otherwise empty once the transcripts had spent it.
 */
export declare const MAX_SNAPSHOT_TRANSCRIPT_CHARS: number;
/** How much transcript one published session view or history page may carry. */
export declare const MAX_VIEW_TRANSCRIPT_CHARS: number;
/** Anything that carries a contiguous run of transcript messages and where it starts. */
export interface TranscriptWindow<Message = unknown> {
    messageOffset: number;
    messages: readonly Message[];
}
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
export declare function boundTranscriptWindow<T extends TranscriptWindow>(window: T, maxChars?: number, minimum?: number): T;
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
export declare function boundSnapshotTranscripts<S extends {
    sessions: Readonly<Record<string, TranscriptWindow>>;
}>(state: S, maxChars?: number): S;
//# sourceMappingURL=transcript-budget.d.ts.map