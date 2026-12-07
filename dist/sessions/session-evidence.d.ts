import type { SessionManager } from "@earendil-works/pi-coding-agent";
type Branch = Pick<SessionManager, "getLeafId" | "getEntry">;
type EvidenceRole = "user" | "assistant";
type Location = {
    ref: string;
    role: EvidenceRole;
    position: number;
};
type Quote = Location & {
    text: string;
    offset: number;
    nextOffset: number | null;
    timestamp?: string;
    partial?: true;
    omitted?: "oversized_grapheme";
};
export type RecallRequest = {
    query?: string;
    ref?: string;
    offset?: number;
};
type RecallResult = {
    status: "matched";
    sources: Quote[];
} | {
    status: "source";
    source: Quote;
} | {
    status: "directory";
    total: number;
    nextOffset: number | null;
    sources: Quote[];
} | {
    status: "no_match" | "unavailable";
};
/** A live projection of the active branch. Full source text stays in the native transcript. */
export declare class SessionEvidence {
    #private;
    constructor(branch: Branch, identity: string);
    refForEntry(entryId: string): string;
    recall({ query, ref, offset }: RecallRequest): RecallResult;
    forPrompt(query: string, firstKeptEntryId: string, currentMemory: string): string;
}
export declare function isDirectUserSource(message: object, content: string): boolean;
export declare function visibleMessageText(content: unknown): string;
export declare function sanitizeEvidenceText(text: string): string;
export {};
//# sourceMappingURL=session-evidence.d.ts.map