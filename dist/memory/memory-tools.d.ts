import { Type, type Static } from "typebox";
import { type ToolDefinition } from "../pi/define-tool.js";
import type { SessionWorkingMemory } from "../sessions/working-memory.js";
import type { InlineLiteralReviewAccess } from "./inline-literal-review.js";
import { type MemoryService } from "./memory-service.js";
import { type UserFactSource } from "./user-fact-source.js";
declare const revisionParameters: Type.TObject<{
    expectedSha256: Type.TString;
    entries: Type.TArray<Type.TObject<{
        operation: Type.TOptional<Type.TEnum<["add", "replace", "patch", "remove"]>>;
        entryId: Type.TOptional<Type.TString>;
        fact: Type.TOptional<Type.TString>;
        sources: Type.TOptional<Type.TArray<Type.TString>>;
        replaceSources: Type.TOptional<Type.TBoolean>;
        wholeEntryInstruction: Type.TOptional<Type.TString>;
        edits: Type.TOptional<Type.TArray<Type.TObject<{
            before: Type.TString;
            after: Type.TString;
        }>>>;
        supplement: Type.TOptional<Type.TString>;
    }>>;
}>;
declare const factParameters: Type.TObject<{
    fact: Type.TString;
}>;
export declare const curateLiteralReviewParameters: Type.TObject<{
    literalReview: Type.TOptional<Type.TString>;
    fact: Type.TOptional<Type.TString>;
    expectedSha256: Type.TOptional<Type.TString>;
    entries: Type.TOptional<Type.TArray<Type.TObject<{
        operation: Type.TOptional<Type.TEnum<["add", "replace", "patch", "remove"]>>;
        entryId: Type.TOptional<Type.TString>;
        fact: Type.TOptional<Type.TString>;
        sources: Type.TOptional<Type.TArray<Type.TString>>;
        replaceSources: Type.TOptional<Type.TBoolean>;
        wholeEntryInstruction: Type.TOptional<Type.TString>;
        edits: Type.TOptional<Type.TArray<Type.TObject<{
            before: Type.TString;
            after: Type.TString;
        }>>>;
        supplement: Type.TOptional<Type.TString>;
    }>>>;
}>;
export declare function createMemoryTools(sessionId: string, memory: MemoryService, recordingSession?: () => UserFactSource | undefined, workingMemory?: SessionWorkingMemory, inlineReview?: InlineLiteralReviewAccess): readonly ToolDefinition[];
export declare function prepareCurateParameters(input: unknown): Static<typeof factParameters> | (Static<typeof revisionParameters> & {
    literalReview?: string;
});
export {};
//# sourceMappingURL=memory-tools.d.ts.map