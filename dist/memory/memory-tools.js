import { defineTool } from "../pi/define-tool.js";
import { Type } from "typebox";
import { ENTRY_ID_PATTERN, SOURCE_REFERENCE_PATTERN } from "./memory-service.js";
const appendParameters = Type.Object({
    fact: Type.String({
        minLength: 1,
        maxLength: 2_000,
        description: "One concise durable fact. Never include credentials or raw tool output.",
    }),
    runId: Type.Optional(Type.String({ minLength: 1, maxLength: 128, description: "Current run ID, only when one exists." })),
}, { additionalProperties: false });
const entryId = Type.String({
    pattern: ENTRY_ID_PATTERN,
    description: "The exact 64-character pSpore-memory-entry marker on the line below the entry to change.",
});
const sourcedFact = {
    fact: Type.String({ minLength: 1, maxLength: 2_000 }),
    sources: Type.Array(Type.String({
        minLength: 1,
        maxLength: 255,
        pattern: SOURCE_REFERENCE_PATTERN,
        description: "Source reference as session:ID, run:ID, or file:path/from/workspace.md.",
    }), { minItems: 1, maxItems: 20 }),
};
const curateParameters = Type.Object({
    expectedSha256: Type.String({
        pattern: ENTRY_ID_PATTERN,
        description: "Exact SHA-256 returned by reading MEMORY.md immediately before this call.",
    }),
    entries: Type.Array(Type.Union([
        Type.Object({ operation: Type.Optional(Type.Literal("add")), ...sourcedFact }, { additionalProperties: false }),
        Type.Object({
            operation: Type.Literal("replace"),
            entryId,
            ...sourcedFact,
            replaceSources: Type.Optional(Type.Boolean({ description: "Use only the supplied sources. Defaults to preserving prior sources." })),
        }, { additionalProperties: false }),
        Type.Object({ operation: Type.Literal("remove"), entryId }, { additionalProperties: false }),
    ]), { minItems: 1, maxItems: 50 }),
}, { additionalProperties: false });
export function createMemoryTools(sessionId, memory) {
    const append = defineTool({
        name: "memory_append",
        label: "Append Memory",
        description: "Append one brief sourced fact to today's durable memory log. Never store credentials or raw tool output.",
        promptSnippet: "Save a concise fact to today's durable memory log",
        promptGuidelines: ["Use memory_append for a durable fact worth logging with its source. Keep temporary work progress in the session."],
        parameters: appendParameters,
        executionMode: "sequential",
        execute: async (_toolCallId, params, signal) => {
            throwIfAborted(signal);
            const result = await memory.append(params.fact, {
                sessionId,
                ...(params.runId === undefined ? {} : { runId: params.runId }),
            });
            return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }], details: result };
        },
    });
    const curate = defineTool({
        name: "memory_curate",
        label: "Curate Memory",
        description: "Maintain durable cross-session facts in MEMORY.md. Read it for the SHA-256 and use the entry marker to correct or withdraw outdated facts. Sources are session:ID, run:ID, or file:workspace/path.md.",
        promptSnippet: "Curate high-value sourced facts into MEMORY.md",
        promptGuidelines: [
            "Read MEMORY.md immediately before calling memory_curate and use its exact SHA-256.",
            "Replace an outdated entry using its exact marker as entryId. Remove a withdrawn entry by the same marker.",
            "Keep temporary progress and one-off details in the session. Record only enduring facts supported by a source.",
        ],
        parameters: curateParameters,
        executionMode: "sequential",
        execute: async (_toolCallId, params, signal) => {
            throwIfAborted(signal);
            const result = await memory.curate(params.expectedSha256, params.entries);
            return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }], details: result };
        },
    });
    return [append, curate];
}
function throwIfAborted(signal) {
    if (signal?.aborted)
        throw signal.reason instanceof Error ? signal.reason : new Error("Operation aborted");
}
//# sourceMappingURL=memory-tools.js.map