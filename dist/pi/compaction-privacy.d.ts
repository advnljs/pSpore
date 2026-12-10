import type { sessionEntryToContextMessages } from "@earendil-works/pi-coding-agent";
type CompactionMessage = ReturnType<typeof sessionEntryToContextMessages>[number];
/** Match the SDK's serialization boundaries without changing stored messages. */
export declare function filterCompactionOutput(message: CompactionMessage): CompactionMessage;
export {};
//# sourceMappingURL=compaction-privacy.d.ts.map