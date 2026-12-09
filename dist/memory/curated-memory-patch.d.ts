export interface MemoryPatchEdit {
    before: string;
    after: string;
}
export declare const MAX_MEMORY_PATCH_PARTS = 50;
export declare const MAX_MEMORY_PATCH_TEXT = 2000;
export declare function mayContainMultipleFacts(fact: string): boolean;
export declare function preservesFactStructure(before: string, after: string): boolean;
export declare function applyMemoryPatch(fact: string, edits: readonly MemoryPatchEdit[], supplement: string | undefined): string;
export declare function verifyMemoryPatchSource(input: string, fragments: readonly string[], supplements: readonly string[], signal?: AbortSignal): Promise<void>;
//# sourceMappingURL=curated-memory-patch.d.ts.map