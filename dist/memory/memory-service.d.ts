import { PinnedContextLoader } from "./context-loader.js";
import { type MemoryPatchEdit } from "./curated-memory-patch.js";
export interface MemorySource {
    sessionId: string;
    runId?: string;
}
interface SourcedFact {
    fact: string;
    sources: readonly string[];
}
export type CuratedEntry = (SourcedFact & {
    operation?: "add";
}) | (SourcedFact & {
    operation: "replace";
    entryId: string;
    replaceSources?: boolean;
    wholeEntryInstruction?: string;
}) | {
    operation: "patch";
    entryId: string;
    edits: readonly MemoryPatchEdit[];
    supplement?: string;
    expectedSources?: readonly string[];
} | {
    operation: "remove";
    entryId: string;
};
export type InlineLiteralDraft = {
    fact: string;
    edit: MemoryPatchEdit;
};
export declare class InlineLiteralReviewRequired extends Error {
    readonly draft: InlineLiteralDraft;
    readonly rejection: Error;
    constructor(draft: InlineLiteralDraft, rejection: Error);
}
interface CuratedFactVerifier {
    (fact: string, candidates?: readonly string[]): string | Promise<string>;
    confirmSource?(): void;
    verifyPatch?(fragments: readonly string[], supplements: readonly string[]): Promise<void>;
    verifiesWholePatchStatement?(statement: string): boolean;
    inlineLiteralReview?(draft: InlineLiteralDraft): "review" | "approved" | undefined;
    confirmInlineLiteral?(): Promise<void>;
}
export interface MemoryServiceOptions {
    workspaceRoot: string;
    pinnedContext?: PinnedContextLoader;
    clock?: () => Date;
    idFactory?: () => string;
    timeZone?: string;
}
export declare const ENTRY_ID_PATTERN = "^[a-f0-9]{64}$";
export declare const SOURCE_REFERENCE_PATTERN = "^(?:session|run|file):[A-Za-z0-9._/:@-]{1,240}$";
export declare class MemoryService {
    #private;
    constructor(options: MemoryServiceOptions);
    append(fact: string, source: MemorySource): Promise<{
        path: string;
        id: string;
        sha256: string;
    }>;
    curate(expectedSha256: string, entries: readonly CuratedEntry[], recordedIn?: string, verifyFact?: CuratedFactVerifier, signal?: AbortSignal): Promise<{
        recordedIn?: string;
        changeSummary?: string;
        metadataOnlyUpdated?: number;
        path: string;
        previousSha256: string;
        sha256: string;
        added: number;
        replaced: number;
        removed: number;
    }>;
    checkRevision(expectedSha256: string): Promise<void>;
    rememberFact(fact: string, sessionId: string, signal?: AbortSignal, verifyFact?: (fact: string) => string, confirmSource?: () => void): Promise<{
        recordedIn?: string;
        changeSummary?: string;
        metadataOnlyUpdated?: number;
        path: string;
        previousSha256: string;
        sha256: string;
        added: number;
        replaced: number;
        removed: number;
    }>;
}
export declare function validateMemorySources(values: readonly string[]): string[];
export {};
//# sourceMappingURL=memory-service.d.ts.map