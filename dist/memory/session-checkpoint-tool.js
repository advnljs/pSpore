import { Type } from "typebox";
import { defineTool } from "../pi/define-tool.js";
import { sanitizeEvidenceText } from "../sessions/session-evidence.js";
import { SESSION_FACT_REF } from "../sessions/session-facts.js";
import { SESSION_FACT_STORAGE_BYTES, SESSION_PROGRESS_MAX_CHARS } from "../sessions/working-memory.js";
import { tokenize } from "./tokenizer.js";
export const SESSION_CHECKPOINT_TOOL_NAME = "session_checkpoint";
const REVISION_PATTERN = "^(?:new|[a-f0-9]{64})$";
const REVISION = new RegExp(REVISION_PATTERN);
const CHECKPOINT_ACTIONS = ["read", "append", "replace", "replace_facts", "read_facts", "edit_fact", "clear", "recall"];
const parameters = Type.Object({
    action: Type.Enum(CHECKPOINT_ACTIONS, { type: "string" }),
    revision: Type.Optional(Type.String({ pattern: REVISION_PATTERN })),
    text: Type.Optional(Type.String({ maxLength: SESSION_PROGRESS_MAX_CHARS })),
    query: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
    role: Type.Optional(Type.Enum(["assistant", "user"], { type: "string" })),
    ref: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
    offset: Type.Optional(Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })),
}, { additionalProperties: false });
const interruptedParameters = Type.Object({
    ...parameters.properties,
    action: Type.Enum([...CHECKPOINT_ACTIONS, "interrupted"], { type: "string" }),
}, { additionalProperties: false });
const SOURCE_REF = /^[a-f0-9]{16}:\S{1,111}$/;
const BROWSE_HINT = "Use recall without query or ref to browse this session's sources. Open a returned ref or try a more specific query.";
const INVALID_ACTION = `Invalid session_checkpoint parameters. Supply one of: ${CHECKPOINT_ACTIONS.join(", ")}, interrupted.`;
const FACTS_MORE_HINT = "Use read_facts to find saved facts and edit_fact to correct or withdraw them.";
export function createSessionCheckpointTool(memory, evidence, inspectInterrupted) {
    return defineTool({
        name: SESSION_CHECKPOINT_TOOL_NAME,
        label: "Session Checkpoint",
        description: [
            "Checkpoint multi-stage work within this session, including facts for later in the task. Skip routine checkpoints. Omit credentials.",
            "read returns milestones, visible facts and revision. append saves one distinct fact. replace changes only milestones. replace_facts replaces all facts.",
            "read_facts searches or pages by query, ref or offset. edit_fact uses revision and ref. Empty text withdraws the fact.",
            `Facts store up to ${SESSION_FACT_STORAGE_BYTES} UTF-8 bytes. Per write: 3,000 UTF-16, 4,000 UTF-8 bytes and 850 estimated tokens. Capacity units count ASCII as 1 and other code points as 4.`,
            "Reuse the current revision or read on conflict. Use new only when progress is absent. Use clear with the saved revision and omit text. It removes all milestones and facts, including facts outside the current view.",
            'recall history by query or ref. Use role "assistant" for earlier answers or "user" for user text. Browse without query/ref, newest first with role. Page by offset. Report missing evidence.',
            ...(inspectInterrupted ? [
                "interrupted looks up previously received requests with unconfirmed execution. Use it only when the current user asks to continue interrupted work.",
            ] : []),
        ].join(" "),
        parameters: inspectInterrupted ? interruptedParameters : parameters,
        prepareArguments: parseIntent,
        executionMode: "sequential",
        execute: async (_toolCallId, input, signal) => {
            signal?.throwIfAborted();
            const params = parseIntent(input);
            if (params.action === "interrupted") {
                const available = await inspectInterrupted?.() ?? false;
                return { content: [{ type: "text", text: available
                                ? "Available interrupted requests will be provided in temporary context. Their execution is unconfirmed."
                                : "No interrupted request preview is available for this turn." }], details: {} };
            }
            if (params.action === "recall") {
                const result = recallSession(params, evidence);
                return { content: [{ type: "text", text: JSON.stringify({ historical: true, ...result }) }], details: {} };
            }
            if (!memory)
                throw new Error("This session has no persistent checkpoint");
            if (params.action === "read_facts") {
                const result = await memory.readFacts(params);
                return { content: [{ type: "text", text: JSON.stringify(result) }], details: { revision: result.revision } };
            }
            if (params.action === "read") {
                const { text, facts, capacity, ...metadata } = await memory.readProgress(true);
                const hint = metadata.factsIncomplete ? FACTS_MORE_HINT : undefined;
                return { content: [{ type: "text", text: JSON.stringify({ ...metadata, text, ...(facts ? { facts } : {}), capacity, hint }) }], details: metadata };
            }
            if (params.action === "append") {
                return sessionFactAppendResult(await memory.appendProgress(params.text, signal));
            }
            const updated = params.action === "clear"
                ? await memory.clearProgress(params.revision, signal)
                : params.action === "replace_facts"
                    ? await memory.replaceProgressFacts(params.revision, params.text, signal)
                    : params.action === "edit_fact"
                        ? await memory.editFact(params.revision, params.ref, params.text, signal)
                        : await memory.replaceProgress(params.revision, params.text, signal);
            const { revision: savedRevision, updatedAt, capacity } = updated;
            const details = { revision: savedRevision, ...(updatedAt ? { updatedAt } : {}) };
            return { content: [{ type: "text", text: JSON.stringify({ ...details, capacity }) }], details };
        },
    });
}
export function sessionFactAppendResult({ added, revision, updatedAt, capacity, factsIncomplete }, scope) {
    const details = { added, revision, ...(updatedAt ? { updatedAt } : {}), ...(scope ? { scope } : {}) };
    const hint = factsIncomplete ? FACTS_MORE_HINT : undefined;
    return { content: [{ type: "text", text: JSON.stringify({ ...details, capacity, factsIncomplete, hint }) }], details };
}
// Normalize before Pi's schema validation and coercion. Calling execute
// directly uses the same checks and never infers a write from optional fields.
function parseIntent(input) {
    if (typeof input !== "object" || input === null || Array.isArray(input) || !("action" in input)) {
        throw new Error(INVALID_ACTION);
    }
    if (input.action === "read")
        return { action: "read" };
    if (input.action === "interrupted") {
        if (Object.keys(input).some((key) => key !== "action"))
            throw new Error("Interrupted request review takes only action.");
        return { action: "interrupted" };
    }
    if (input.action === "read_facts" || input.action === "edit_fact") {
        const revision = "revision" in input ? input.revision : undefined;
        const ref = "ref" in input ? input.ref : undefined;
        const text = "text" in input ? input.text : undefined;
        if (revision != null && (typeof revision !== "string" || !REVISION.test(revision))) {
            throw new Error("Use the revision returned by read_facts.");
        }
        if (ref != null && (typeof ref !== "string" || !SESSION_FACT_REF.test(ref))) {
            throw new Error("Use the saved fact reference returned by read_facts.");
        }
        const query = "query" in input ? input.query : undefined;
        const suppliedOffset = "offset" in input ? input.offset : undefined;
        if (input.action === "edit_fact") {
            if (typeof revision !== "string" || revision === "new" || typeof ref !== "string" || typeof text !== "string"
                || query != null || suppliedOffset != null) {
                throw new Error("Edit a saved fact with revision, ref, and text. Send empty text to withdraw it.");
            }
            return { action: "edit_fact", revision, ref, text };
        }
        if (text != null || (query != null && (typeof query !== "string" || query.length > 512 || typeof ref === "string"))) {
            throw new Error("Read saved facts by query or ref, with optional offset and revision.");
        }
        const safeQuery = typeof query === "string" ? sanitizeEvidenceText(query) : "";
        if (typeof query === "string" && query.trim() && !safeQuery)
            throw new Error("Use a safe query to look up saved facts.");
        return { action: "read_facts", ...(typeof revision === "string" ? { revision } : {}),
            ...(typeof ref === "string" ? { ref } : {}), ...(safeQuery ? { query: safeQuery } : {}), ...recallOffset(suppliedOffset) };
    }
    if (input.action === "append") {
        const text = "text" in input ? input.text : undefined;
        if (typeof text !== "string")
            throw new Error("Append requires one confirmed fact as text.");
        if (text.length > SESSION_PROGRESS_MAX_CHARS) {
            throw new Error(`Session progress is too long for ${input.action} (${text.length}/${SESSION_PROGRESS_MAX_CHARS} UTF-16). Shorten the submitted text.`);
        }
        return { action: "append", text };
    }
    if (input.action === "clear") {
        const revision = "revision" in input ? input.revision : undefined;
        const text = "text" in input ? input.text : undefined;
        if (typeof revision !== "string" || revision === "new" || !REVISION.test(revision)) {
            throw new Error("Read progress to obtain its saved revision before clearing it.");
        }
        if (text !== undefined && text !== null && text !== "")
            throw new Error("Clear uses the saved revision and takes no replacement text.");
        return { action: "clear", revision };
    }
    if (input.action === "replace" || input.action === "replace_facts") {
        const revision = "revision" in input ? input.revision : undefined;
        const text = "text" in input ? input.text : undefined;
        if (typeof revision !== "string" || !REVISION.test(revision) || typeof text !== "string") {
            throw new Error("Replace requires the current revision and text as strings. Read progress to get its revision.");
        }
        if (text.length > SESSION_PROGRESS_MAX_CHARS) {
            throw new Error(`Session progress is too long for ${input.action} (${text.length}/${SESSION_PROGRESS_MAX_CHARS} UTF-16). Shorten the submitted text.`);
        }
        if (text === "" && Object.keys(input).some((key) => key !== "action" && key !== "revision" && key !== "text")) {
            throw new Error("To clear progress, send only action, the current revision and empty text.");
        }
        if (text !== "" && !text.replace(/\u0085/g, "\n").trim()) {
            throw new Error("Replace requires nonblank progress. To clear, send empty text explicitly.");
        }
        return { action: input.action, revision, text };
    }
    if (input.action !== "recall") {
        throw new Error(INVALID_ACTION);
    }
    const ref = "ref" in input && typeof input.ref === "string" ? input.ref.trim() : "";
    const query = "query" in input && typeof input.query === "string" ? sanitizeEvidenceText(input.query) : "";
    const offset = "offset" in input ? input.offset : undefined;
    const roleInput = "role" in input ? input.role : undefined;
    const role = typeof roleInput === "string" ? roleInput.trim() : roleInput;
    if (role != null && role !== "" && role !== "assistant" && role !== "user") {
        throw new Error('Recall role must be "assistant" or "user". Omit role for mixed sources.');
    }
    const sourceRole = role ? { role } : {};
    if (SOURCE_REF.test(ref)) {
        const fallback = query && query.length <= 512 && tokenize(query).length ? { query } : {};
        return { action: "recall", ref, ...sourceRole, ...recallOffset(offset), ...fallback };
    }
    if (query.length > 512)
        throw new Error("Use a recall query of up to 512 characters or browse without a query.");
    if (query && tokenize(query).length)
        return { action: "recall", query, ...sourceRole };
    return { action: "recall", ...sourceRole, ...recallOffset(offset) };
}
function recallSession({ query, ref, offset, role }, evidence) {
    const sourceRole = role === undefined ? {} : { role };
    const recall = (request) => evidence?.recall({ ...request, ...sourceRole }) ?? { status: "unavailable" };
    const browseHint = role === undefined ? BROWSE_HINT
        : `Use recall with role "${role}" and no query or ref to browse, or try a more specific query.`;
    if (ref !== undefined) {
        const result = recall({ ref, ...(offset === undefined ? {} : { offset }) });
        if (result.status === "source")
            return result;
    }
    if (query !== undefined) {
        const result = recall({ query });
        if (result.status === "no_match" || result.status === "unavailable")
            return { ...result, hint: browseHint };
        return ref ? { ...result, hint: "The requested ref is unavailable. These matches are from this session's query." } : result;
    }
    if (ref !== undefined)
        return { status: "unavailable", hint: browseHint };
    return recall(offset === undefined ? {} : { offset });
}
function recallOffset(value) {
    if (value === undefined || value === null || (typeof value === "string" && !value.trim()))
        return {};
    const offset = typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value) : value;
    if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0) {
        throw new Error("Invalid session_checkpoint parameters. Offset must be a nonnegative integer.");
    }
    return { offset };
}
//# sourceMappingURL=session-checkpoint-tool.js.map