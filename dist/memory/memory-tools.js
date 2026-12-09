import { Type } from "typebox";
import { Value } from "typebox/value";
import { defineTool } from "../pi/define-tool.js";
import { MAX_MEMORY_PATCH_TEXT, verifyMemoryPatchSource } from "./curated-memory-patch.js";
import { ENTRY_ID_PATTERN, SOURCE_REFERENCE_PATTERN, validateMemorySources } from "./memory-service.js";
import { MEMORY_REMEMBER_TOOL_NAME, REMEMBER_BOUNDARY_MAX_LENGTH, REMEMBER_BOUNDARY_MIN_LENGTH, REMEMBER_FACT_MAX_LENGTH, REMEMBER_INPUT_ERROR, rememberIntent, } from "./remember-intent.js";
import { sessionFactAppendResult } from "./session-checkpoint-tool.js";
import { createUserFactVerifier, userProse, selectUserFact, verifyUserFact } from "./user-fact-source.js";
const appendParameters = Type.Object({
    fact: Type.String({ minLength: 1, maxLength: 2_000 }),
    runId: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
}, { additionalProperties: false });
const revisionParameters = Type.Object({
    expectedSha256: Type.String({ pattern: ENTRY_ID_PATTERN }),
    entries: Type.Array(Type.Object({
        operation: Type.Optional(Type.Enum(["add", "replace", "patch", "remove"], { type: "string" })),
        entryId: Type.Optional(Type.String({ pattern: ENTRY_ID_PATTERN })),
        fact: Type.Optional(Type.String({ minLength: 1, maxLength: 2_000 })),
        sources: Type.Optional(Type.Array(Type.String({ pattern: SOURCE_REFERENCE_PATTERN }), { minItems: 1, maxItems: 20 })),
        replaceSources: Type.Optional(Type.Boolean()),
        wholeEntryInstruction: Type.Optional(Type.String()),
        edits: Type.Optional(Type.Array(Type.Object({
            before: Type.String(),
            after: Type.String(),
        }, { additionalProperties: false }), { maxItems: 20 })),
        supplement: Type.Optional(Type.String()),
    }, { additionalProperties: false }), { minItems: 1, maxItems: 50 }),
}, { additionalProperties: false });
const factParameters = Type.Object({ fact: Type.String({ minLength: 1, maxLength: 2_000 }) }, { additionalProperties: false });
const rememberParameters = Type.Object({
    sessionFact: Type.Optional(Type.String({ minLength: 1, maxLength: REMEMBER_FACT_MAX_LENGTH,
        description: "Default for task or project facts, including later work." })),
    crossSessionFact: Type.Optional(Type.Union([
        Type.String({ minLength: 1, maxLength: REMEMBER_FACT_MAX_LENGTH }),
        Type.Object({
            start: Type.String({ minLength: REMEMBER_BOUNDARY_MIN_LENGTH, maxLength: REMEMBER_BOUNDARY_MAX_LENGTH }),
            end: Type.String({ minLength: REMEMBER_BOUNDARY_MIN_LENGTH, maxLength: REMEMBER_BOUNDARY_MAX_LENGTH }),
        }, { additionalProperties: false }),
    ], { description: "Workspace memory for authorized reuse in separate conversations or a general standing preference. Copy the user's complete sentence or select its exact {start, end}, including final punctuation." })),
}, { additionalProperties: false, minProperties: 1, maxProperties: 1 });
const curateParameters = Type.Object({
    fact: Type.Optional(Type.String({ minLength: 1, maxLength: REMEMBER_FACT_MAX_LENGTH, deprecated: true,
        description: "Legacy global field. Use memory_remember for a new fact." })),
    expectedSha256: Type.Optional(revisionParameters.properties.expectedSha256),
    entries: Type.Optional(revisionParameters.properties.entries),
}, { additionalProperties: false });
export function createMemoryTools(sessionId, memory, recordingSession, workingMemory) {
    const requireRecording = () => {
        const recording = recordingSession?.();
        if (!recording)
            throw new Error("Global memory needs the current user's direct request or statement. Ask for the exact fact and intended reuse if unclear.");
        return recording;
    };
    const saveFact = async (fact, signal) => {
        const recording = requireRecording();
        const result = typeof fact === "string"
            ? await memory.rememberFact(fact, recording.recording, signal, (value) => verifyUserFact(recording, value))
            : await memory.rememberFact(selectUserFact(recording, fact), recording.recording, signal, undefined, () => {
                const source = recordingSession?.();
                if (source?.recording !== recording.recording || source.text !== recording.text) {
                    throw new Error("The current user's source statement changed before saving memory.");
                }
            });
        return curationResult(result, `session:${recording.recording}`);
    };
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
    const remember = defineTool({
        name: MEMORY_REMEMBER_TOOL_NAME,
        label: "Remember Fact",
        description: "Save one fact using only sessionFact or crossSessionFact. Session is the default scope. No read or hash needed, even when MEMORY.md is missing. Omit credentials.",
        parameters: rememberParameters,
        prepareArguments: prepareRememberParameters,
        executionMode: "sequential",
        execute: async (_toolCallId, params, signal) => {
            throwIfAborted(signal);
            const intent = rememberIntent(params);
            if (!intent)
                throw new Error(REMEMBER_INPUT_ERROR);
            if (intent.target === "global")
                return saveFact(intent.fact, signal);
            if (!workingMemory)
                throw new Error("This session has no persistent checkpoint.");
            return sessionFactAppendResult(await workingMemory.appendProgress(intent.fact, signal), "session");
        },
    });
    const curate = defineTool({
        name: "memory_curate",
        label: "Curate Memory",
        description: [
            "Curate durable cross-session facts with entries and the expectedSha256 from reading MEMORY.md. Use memory_remember for one new fact.",
            "Workspace additions follow the same scope as crossSessionFact.",
            "Add or replace with the complete current user's original wording. Use the pSpore-memory-entry hash as entryId for changes.",
            "Patch with exact edits.before, user wording in edits.after or a scoped supplement. A patch ignores fact and keeps existing sources. wholeEntryInstruction quotes a separate request to replace the entire entry.",
            "The runtime records the session. Optional file:workspace/path.md or run:ID sources are declarations. On replace, merge sources by default or set replaceSources.",
        ].join(" "),
        parameters: curateParameters,
        prepareArguments: prepareCurateParameters,
        executionMode: "sequential",
        execute: async (_toolCallId, params, signal) => {
            throwIfAborted(signal);
            const prepared = prepareCurateParameters(params);
            if ("fact" in prepared)
                return saveFact(prepared.fact, signal);
            const recording = requireRecording();
            const recordedIn = `session:${recording.recording}`;
            const assertCurrentSource = () => {
                const current = requireRecording();
                if (current.recording !== recording.recording || current.text !== recording.text) {
                    throw new Error("The current user source changed while verifying the memory edit. Check the source and try again.");
                }
            };
            const verify = createUserFactVerifier(recording, assertCurrentSource, signal);
            const confirmFactSource = verify.confirmSource;
            let patchVerified = false;
            const result = await memory.curate(prepared.expectedSha256, parseCurateEntries(prepared.entries, recordedIn), recordedIn, Object.assign(verify, {
                verifiesWholePatchStatement: (statement) => {
                    const input = recording.text.trim();
                    if (statement !== input || /[?？؟]$/u.test(input))
                        return false;
                    const paragraphs = [...userProse(recording.text)];
                    return paragraphs.length === 1 && paragraphs[0] === statement;
                },
                verifyPatch: async (fragments, supplements) => {
                    await verifyMemoryPatchSource(recording.text, fragments, supplements, signal);
                    assertCurrentSource();
                    patchVerified = true;
                },
                confirmSource: () => {
                    confirmFactSource();
                    if (patchVerified)
                        assertCurrentSource();
                },
            }), signal);
            return curationResult(result);
        },
    });
    return [append, remember, curate];
}
function curationResult(result, recordedIn) {
    const details = { ...result, ...(recordedIn && (result.added || result.replaced) ? { recordedIn } : {}) };
    return { content: [{ type: "text", text: JSON.stringify(details, null, 2) }], details };
}
function parseCurateEntries(entries, recordedIn) {
    return entries.map((entry, index) => {
        const { operation = "add", entryId, fact, sources: supplied, replaceSources, wholeEntryInstruction, edits, supplement } = entry;
        const invalid = (message) => new Error(`Nothing was saved for this batch. memory_curate entries[${index}]. ${message}`);
        if (operation === "patch") {
            if (entryId === undefined || (!edits?.length && !supplement))
                throw invalid("patch requires entryId and edits or supplement");
            if (replaceSources) {
                throw invalid("patch preserves sources. Omit replaceSources for a local change, or use replace with the unchanged fact to edit sources separately.");
            }
            if (wholeEntryInstruction !== undefined) {
                throw invalid("Omit wholeEntryInstruction for a patch. Use replace for an explicit whole-entry replacement.");
            }
            return { operation, entryId, edits: edits ?? [], ...(supplement === undefined ? {} : { supplement }),
                ...(supplied === undefined ? {} : { expectedSources: supplied }) };
        }
        if (edits !== undefined || supplement !== undefined) {
            throw invalid("edits and supplement require operation patch. Use patch for local changes, or omit those fields for another operation.");
        }
        if (operation === "remove") {
            if (entryId === undefined)
                throw invalid("remove requires entryId");
            return { operation, entryId };
        }
        const declarations = supplied ? validateMemorySources(supplied) : [];
        const sources = [recordedIn, ...declarations.filter((source) => !source.startsWith("session:"))];
        if (fact === undefined)
            throw invalid(`${operation} requires fact`);
        if (operation === "add")
            return { operation, fact, sources };
        if (entryId === undefined)
            throw invalid("replace requires entryId");
        if (wholeEntryInstruction !== undefined && (!wholeEntryInstruction.trim() || wholeEntryInstruction.length > MAX_MEMORY_PATCH_TEXT)) {
            throw invalid("wholeEntryInstruction requires a concise, separate user request");
        }
        return { operation, entryId, fact, sources, ...(replaceSources === undefined ? {} : { replaceSources }),
            ...(wholeEntryInstruction === undefined ? {} : { wholeEntryInstruction }) };
    });
}
function prepareRememberParameters(input) {
    const intent = rememberIntent(input);
    if (!intent)
        throw new Error(REMEMBER_INPUT_ERROR);
    return intent.target === "session" ? { sessionFact: intent.fact } : { crossSessionFact: intent.fact };
}
export function prepareCurateParameters(input) {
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
    throw new Error("Invalid memory_curate parameters. For entry changes, read MEMORY.md and use its exact expectedSha256 with 1 to 50 entry objects. A patch uses entryId and exact edits.before and edits.after or a nonempty supplement. Use memory_remember with crossSessionFact for a new global fact.");
}
function projectCurateEntry(entry) {
    if (!isRecord(entry))
        return entry;
    const projected = { ...entry };
    for (const key of ["supplement", "wholeEntryInstruction"]) {
        const value = projected[key];
        if (value === null || (typeof value === "string" && !value.trim()))
            delete projected[key];
    }
    const edits = projected["edits"];
    if (edits === null || (Array.isArray(edits) && !edits.length))
        delete projected["edits"];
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
    else if (operation === "patch") {
        delete projected["fact"];
        const sources = projected["sources"];
        if (sources === null || (Array.isArray(sources) && !sources.length))
            delete projected["sources"];
        if (projected["replaceSources"] === null || projected["replaceSources"] === false)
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