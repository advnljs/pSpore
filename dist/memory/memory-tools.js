import { Type } from "typebox";
import { Value } from "typebox/value";
import { defineTool } from "../pi/define-tool.js";
import { ENTRY_ID_PATTERN, SOURCE_REFERENCE_PATTERN, validateMemorySources } from "./memory-service.js";
const appendParameters = Type.Object({
    fact: Type.String({ minLength: 1, maxLength: 2_000 }),
    runId: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
}, { additionalProperties: false });
const revisionParameters = Type.Object({
    expectedSha256: Type.String({ pattern: ENTRY_ID_PATTERN }),
    entries: Type.Array(Type.Object({
        operation: Type.Optional(Type.Enum(["add", "replace", "remove"], { type: "string" })),
        entryId: Type.Optional(Type.String({ pattern: ENTRY_ID_PATTERN })),
        fact: Type.Optional(Type.String({ minLength: 1, maxLength: 2_000 })),
        sources: Type.Optional(Type.Array(Type.String({ pattern: SOURCE_REFERENCE_PATTERN }), { minItems: 1, maxItems: 20 })),
        replaceSources: Type.Optional(Type.Boolean()),
    }, { additionalProperties: false }), { minItems: 1, maxItems: 50 }),
}, { additionalProperties: false });
const factParameters = Type.Object({ fact: Type.String({ minLength: 1, maxLength: 2_000 }) }, { additionalProperties: false });
const curateParameters = Type.Object({
    fact: Type.Optional(factParameters.properties.fact),
    expectedSha256: Type.Optional(revisionParameters.properties.expectedSha256),
    entries: Type.Optional(revisionParameters.properties.entries),
}, { additionalProperties: false });
export function createMemoryTools(sessionId, memory, recordingSession) {
    const append = defineTool({
        name: "memory_append",
        label: "Append Memory",
        description: "Log a concise sourced observation as history. Supply runId only for a current run. Omit credentials and raw output.",
        parameters: appendParameters,
        executionMode: "sequential",
        execute: async (_toolCallId, params, signal) => {
            throwIfAborted(signal);
            if (!Value.Check(appendParameters, params)) {
                throw new Error("Invalid memory_append parameters. Supply fact text and an optional runId.");
            }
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
        description: [
            "Curate durable cross-session facts and preferences in MEMORY.md. Keep one-off details in the session. Unspecified requests to remember task facts for later stay in the session.",
            "Send only fact for one new fact sourced to this session. For entries, read MEMORY.md for the exact expectedSha256.",
            "Default add takes fact. Replace also takes entryId, the pSpore-memory-entry hash. Remove takes entryId only.",
            "The runtime records the session. Optional file:workspace/path.md or run:ID sources are declarations. On replace, merge sources by default or set replaceSources.",
        ].join(" "),
        parameters: curateParameters,
        prepareArguments: prepareCurateParameters,
        executionMode: "sequential",
        execute: async (_toolCallId, params, signal) => {
            throwIfAborted(signal);
            const prepared = prepareCurateParameters(params);
            const writesFact = "fact" in prepared || prepared.entries.some((entry) => entry.operation !== "remove");
            const recording = writesFact ? recordingSession?.() : undefined;
            if (writesFact && recordingSession && !recording)
                throw new Error("Global memory needs a persistent session recording source.");
            const recordedIn = recording ? `session:${recording}` : undefined;
            const result = "fact" in prepared ? await memory.rememberFact(prepared.fact, recording ?? sessionId, signal)
                : await memory.curate(prepared.expectedSha256, parseCurateEntries(prepared.entries, recordedIn), recordedIn);
            const details = { ...result, ...(recordedIn && (result.added || result.replaced) ? { recordedIn } : {}) };
            return { content: [{ type: "text", text: JSON.stringify(details, null, 2) }], details };
        },
    });
    return [append, curate];
}
function parseCurateEntries(entries, recordedIn) {
    return entries.map((entry, index) => {
        const { operation = "add", entryId, fact, sources: supplied, replaceSources } = entry;
        const invalid = (message) => new Error(`memory_curate entries[${index}]: ${message}`);
        if (operation === "remove") {
            if (entryId === undefined)
                throw invalid("remove requires entryId");
            return { operation, entryId };
        }
        const declarations = supplied && recordedIn ? validateMemorySources(supplied) : supplied;
        const sources = recordedIn ? [recordedIn, ...(declarations ?? []).filter((source) => !source.startsWith("session:"))] : declarations;
        if (fact === undefined || sources === undefined)
            throw invalid(`${operation} requires fact and sources`);
        if (operation === "add")
            return { operation, fact, sources };
        if (entryId === undefined)
            throw invalid("replace requires entryId");
        return { operation, entryId, fact, sources, ...(replaceSources === undefined ? {} : { replaceSources }) };
    });
}
function prepareCurateParameters(input) {
    // A filled top-level fact cannot turn a requested entry change into an add.
    if (isRecord(input) && ("expectedSha256" in input || "entries" in input)) {
        const { fact: _unused, ...revision } = input;
        const entries = revision["entries"];
        if (Array.isArray(entries) && entries.length <= 50)
            revision["entries"] = entries.map(projectCurateEntry);
        if (Value.Check(revisionParameters, revision))
            return revision;
    }
    else if (Value.Check(factParameters, input)) {
        return input;
    }
    throw new Error("Invalid memory_curate parameters. Send only fact for a new fact. For entry changes, read MEMORY.md and use its exact expectedSha256 with 1 to 50 entry objects.");
}
function projectCurateEntry(entry) {
    if (!isRecord(entry))
        return entry;
    const projected = { ...entry };
    const operation = projected["operation"];
    if (operation === undefined || operation === "add") {
        delete projected["entryId"];
        delete projected["replaceSources"];
    }
    else if (operation === "remove") {
        delete projected["fact"];
        delete projected["sources"];
        delete projected["replaceSources"];
    }
    return projected;
}
function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
function throwIfAborted(signal) {
    if (signal?.aborted)
        throw signal.reason instanceof Error ? signal.reason : new Error("Operation aborted");
}
//# sourceMappingURL=memory-tools.js.map