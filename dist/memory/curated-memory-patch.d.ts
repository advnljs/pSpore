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
    readonly fragmentFailures?: ReadonlyMap<number, PatchFragmentFailure> | undefined;
    constructor(invalid: boolean, fragments: readonly number[], supplements: readonly number[], fragmentFailures?: ReadonlyMap<number, PatchFragmentFailure> | undefined);
    describeFragment(index: number, derived: boolean): string;
}
export declare const MAX_MEMORY_PATCH_PARTS = 50;
export declare const MAX_MEMORY_PATCH_TEXT = 2000;
export declare const PATCH_VALUE_UNVERIFIED = "Patch after value unverified.";
declare const PATCH_FRAGMENT_GUIDANCE: {
    readonly absent: "No exact match in the current direct user message. Use its exact new value or ask the user to state it.";
    readonly excluded: "The literal is outside eligible user prose, such as quotes or code. Ask for the user's own standalone correction.";
    readonly clause: "The literal crosses a sentence or clause boundary. Use one complete value from a single clause per edit.";
    readonly token: "The literal cuts a word or token boundary. Use the complete changed value.";
    readonly unverified: "Use an exact unquoted new value within the existing scope, or ask the user to state it.";
};
type PatchFragmentFailure = keyof typeof PATCH_FRAGMENT_GUIDANCE;
export declare function mayContainMultipleFacts(fact: string): boolean;
/** Recover a narrow edit when both versions retain the same literal frame around one value. */
export declare function narrowWholeEntryEdit({ before, after }: MemoryPatchEdit): MemoryPatchEdit | undefined;
/** Isolate one typed value while preserving every byte around it. The caller must verify the entire new statement. */
export declare function narrowFramedLiteralEdit({ before, after }: MemoryPatchEdit): MemoryPatchEdit | undefined;
export declare function hasStandaloneInlineValue(input: string, { before, after }: MemoryPatchEdit): boolean;
export declare function applyMemoryPatch(fact: string, edits: readonly MemoryPatchEdit[], supplement: string | undefined): string;
export declare function applyMemoryPatchWithChanges(fact: string, edits: readonly MemoryPatchEdit[], supplement: string | undefined): {
    text: string;
    edited: boolean;
    appended: boolean;
};
export declare function verifyMemoryPatchSource(input: string, fragments: readonly string[], supplements: readonly string[], signal?: AbortSignal): Promise<void>;
export {};
//# sourceMappingURL=curated-memory-patch.d.ts.map