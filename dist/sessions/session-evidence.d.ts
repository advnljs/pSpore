import type { SessionEntry, SessionManager } from "@earendil-works/pi-coding-agent";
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
export interface ProjectedEvidenceSpan {
    ref: string;
    start: number;
    end: number;
}
export interface PromptEvidence {
    text: string;
    spans: readonly ProjectedEvidenceSpan[];
    openingRef?: string;
}
interface PromptEvidenceOptions {
    covered?: readonly ProjectedEvidenceSpan[];
    includeOpening?: boolean;
    canQuoteOpening?: (timestamp: number) => boolean;
    afterEntryId?: string | null;
    fitsProjection?: (text: string) => boolean;
}
export type RecallRequest = {
    query?: string;
    ref?: string;
    offset?: number;
    role?: EvidenceRole;
};
type RecallResult = {
    status: "matched";
    sources: Quote[];
    hint?: string;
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
    constructor(branch: Branch, identity: string, firstEntryId?: string);
    refForEntry(entryId: string): string;
    recall({ query, ref, offset, role }: RecallRequest): RecallResult;
    forPrompt(query: string, firstKeptEntryId: string, currentMemory: string): string;
    selectForPrompt(query: string, firstKeptEntryId: string, currentMemory: string, options?: PromptEvidenceOptions): PromptEvidence;
}
export declare function visibleEvidence(entry: SessionEntry | undefined): {
    role: EvidenceRole;
    text: string;
} | undefined;
export declare function isDirectUserSource(message: object, content: string): boolean;
export declare function visibleMessageText(content: unknown): string;
export declare function sanitizeEvidenceText(text: string): string;
export {};
//# sourceMappingURL=session-evidence.d.ts.map