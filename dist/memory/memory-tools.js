import { Type } from "typebox";
import { Value } from "typebox/value";
import { defineTool } from "../pi/define-tool.js";
import { ENTRY_ID_PATTERN, SOURCE_REFERENCE_PATTERN } from "./memory-service.js";
const appendParameters = Type.Object({
    fact: Type.String({
        minLength: 1,
        maxLength: 2_000,
        description: "One concise durable fact. Never include credentials or raw tool output.",
    }),
    runId: Type.Optional(Type.String({ minLength: 1, maxLength: 128, description: "Current run ID, only when one exists." })),
}, { additionalProperties: false });
const curateParameters = Type.Object({
    expectedSha256: Type.String({
        pattern: ENTRY_ID_PATTERN,
        description: "SHA-256 from reading MEMORY.md immediately before this call.",
    }),
    entries: Type.Array(Type.Object({
        operation: Type.Optional(Type.Enum(["add", "replace", "remove"], {
            type: "string",
            description: "Default add. Add requires fact and sources. Replace also requires entryId. Remove requires entryId only.",
        })),
        entryId: Type.Optional(Type.String({
            pattern: ENTRY_ID_PATTERN,
            description: "Exact 64-character hash in pSpore-memory-entry below the fact.",
        })),
        fact: Type.Optional(Type.String({ minLength: 1, maxLength: 2_000 })),
        sources: Type.Optional(Type.Array(Type.String({ pattern: SOURCE_REFERENCE_PATTERN }), { minItems: 1, maxItems: 20 })),
        replaceSources: Type.Optional(Type.Boolean({
            description: "On replace, true uses only supplied sources. Default merges prior sources.",
        })),
    }, { additionalProperties: false }), { minItems: 1, maxItems: 50 }),
}, { additionalProperties: false });
export function createMemoryTools(sessionId, memory) {
    const append = defineTool({
        name: "memory_append",
        label: "Append Memory",
        description: "Append one sourced observation to today's historical log. Use memory_curate for current cross-session facts. Omit credentials and raw tool output.",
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
        description: "Keep only durable cross-session facts in MEMORY.md. Leave one-off details and temporary progress in the session. Correct outdated facts with replace or remove. Sources are session:ID, run:ID, or file:workspace/path.md.",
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
            const { expectedSha256, entries } = parseCurateParameters(params);
            const result = await memory.curate(expectedSha256, entries);
            return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }], details: result };
        },
    });
    return [append, curate];
}
function parseCurateParameters(input) {
    if (!Value.Check(curateParameters, input)) {
        throw new Error("Invalid memory_curate parameters. Use the exact expectedSha256 from reading MEMORY.md and 1 to 50 entry objects with the documented fields and types.");
    }
    const entries = input.entries.map((entry, index) => {
        const { operation = "add", entryId, fact, sources, replaceSources } = entry;
        const invalid = (message) => new Error(`memory_curate entries[${index}]: ${message}`);
        if (operation === "remove") {
            if (entryId === undefined || fact !== undefined || sources !== undefined || replaceSources !== undefined) {
                throw invalid("remove requires entryId only");
            }
            return { operation, entryId };
        }
        if (fact === undefined || sources === undefined)
            throw invalid(`${operation} requires fact and sources`);
        if (operation === "add") {
            if (entryId !== undefined || replaceSources !== undefined)
                throw invalid("add takes fact and sources only");
            return { operation, fact, sources };
        }
        if (entryId === undefined)
            throw invalid("replace requires entryId");
        return { operation, entryId, fact, sources, ...(replaceSources === undefined ? {} : { replaceSources }) };
    });
    return { expectedSha256: input.expectedSha256, entries };
}
function throwIfAborted(signal) {
    if (signal?.aborted)
        throw signal.reason instanceof Error ? signal.reason : new Error("Operation aborted");
}
//# sourceMappingURL=memory-tools.js.map