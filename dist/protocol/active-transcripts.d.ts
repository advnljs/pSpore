import type { ActiveTranscript } from "../domain/runtime.js";
import type { KernelState } from "../kernel/state.js";
import type { EventEnvelope } from "./schema.js";
export declare const ACTIVE_TRANSCRIPTS_CAPABILITY = "active-transcripts.v1";
export declare const MAX_ACTIVE_TRANSCRIPTS = 16;
export declare const MAX_ACTIVE_TRANSCRIPT_CHARS = 32768;
/** Keep the newest part of a long live item, including output during an outage. */
export declare function appendActiveTranscriptText(previous: string, delta: string): string;
/** One ephemeral item per session. Only transcript deltas are retained. */
export declare class ActiveTranscripts {
    #private;
    replace(items?: readonly ActiveTranscript[]): void;
    accept(event: Pick<EventEnvelope, "type" | "payload">): void;
    snapshot(sessions: KernelState["sessions"]): ActiveTranscript[];
}
//# sourceMappingURL=active-transcripts.d.ts.map