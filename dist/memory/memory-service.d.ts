import { PinnedContextLoader } from "./context-loader.js";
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
}) | {
    operation: "remove";
    entryId: string;
};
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
    curate(expectedSha256: string, entries: readonly CuratedEntry[], recordedIn?: string, verifyFact?: (fact: string) => string, signal?: AbortSignal): Promise<{
        recordedIn?: string;
        path: string;
        previousSha256: string;
        sha256: string;
        added: number;
        replaced: number;
        removed: number;
    }>;
    rememberFact(fact: string, sessionId: string, signal?: AbortSignal, verifyFact?: (fact: string) => string): Promise<{
        recordedIn?: string;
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