export interface MemoryPatchEdit {
    before: string;
    after: string;
}
export declare class MemoryPatchEditError extends Error {
    readonly editIndex?: number | undefined;
    constructor(message: string, editIndex?: number | undefined);
}
export declare class MemoryPatchSourceError extends Error {
    readonly invalid: boolean;
    readonly fragments: readonly number[];
    readonly supplements: readonly number[];
    constructor(invalid: boolean, fragments: readonly number[], supplements: readonly number[]);
}
export declare const MAX_MEMORY_PATCH_PARTS = 50;
export declare const MAX_MEMORY_PATCH_TEXT = 2000;
export declare function mayContainMultipleFacts(fact: string): boolean;
export declare function preservesFactStructure(before: string, after: string): boolean;
/** Recover a narrow edit when both versions retain the same literal frame around one value. */
export declare function narrowWholeEntryEdit({ before, after }: MemoryPatchEdit): MemoryPatchEdit | undefined;
/** Isolate one typed value while preserving every byte around it. The caller must verify the entire new statement. */
export declare function narrowFramedLiteralEdit({ before, after }: MemoryPatchEdit): MemoryPatchEdit | undefined;
export declare function applyMemoryPatch(fact: string, edits: readonly MemoryPatchEdit[], supplement: string | undefined): string;
export declare function verifyMemoryPatchSource(input: string, fragments: readonly string[], supplements: readonly string[], signal?: AbortSignal): Promise<void>;
//# sourceMappingURL=curated-memory-patch.d.ts.map