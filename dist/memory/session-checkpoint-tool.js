import { Type } from "typebox";
import { defineTool } from "../pi/define-tool.js";
import { sanitizeEvidenceText } from "../sessions/session-evidence.js";
import { SESSION_PROGRESS_MAX_CHARS } from "../sessions/working-memory.js";
import { tokenize } from "./tokenizer.js";
export const SESSION_CHECKPOINT_TOOL_NAME = "session_checkpoint";
const REVISION_PATTERN = "^(?:new|[a-f0-9]{64})$";
const REVISION = new RegExp(REVISION_PATTERN);
const parameters = Type.Object({
    action: Type.Enum(["read", "append", "replace", "replace_facts", "clear", "recall"], { type: "string" }),
    revision: Type.Optional(Type.String({ pattern: REVISION_PATTERN })),
    text: Type.Optional(Type.String({ maxLength: SESSION_PROGRESS_MAX_CHARS })),
    query: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
    ref: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
    offset: Type.Optional(Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })),
}, { additionalProperties: false });
const interruptedParameters = Type.Object({
    ...parameters.properties,
    action: Type.Enum(["read", "append", "replace", "replace_facts", "clear", "recall", "interrupted"], { type: "string" }),
}, { additionalProperties: false });
const SOURCE_REF = /^[a-f0-9]{16}:\S{1,111}$/;
const BROWSE_HINT = "Use recall without query or ref to browse this session's sources. Open a returned ref or try a more specific query.";
const INVALID_ACTION = "Invalid session_checkpoint parameters. Supply action read, append, replace, replace_facts, clear, recall, or interrupted.";
export function createSessionCheckpointTool(memory, evidence, inspectInterrupted) {
    return defineTool({
        name: SESSION_CHECKPOINT_TOOL_NAME,
        label: "Session Checkpoint",
        description: [
            "Checkpoint multi-stage work within this session, including facts for later in the task. Skip routine checkpoints. Omit credentials.",
            "read returns milestones, facts and revision. append saves one evidenced fact that stays true as work advances.",
            "replace keeps a short current stage and next steps. replace_facts edits saved facts. Empty text clears that part.",
            "Both parts and formatting share 3,000 UTF-16 units, 4,000 UTF-8 bytes and 850 estimated tokens. Capacity counts ASCII as 1 unit and other code points as 4 (4 units per token).",
            "For replacements reuse a known current revision from the checkpoint or write result. Use new only when progress is absent. Read when unknown or on conflict. To clear both, use clear with the current saved revision and omit text.",
            "recall verifies history by query or ref, or browses with neither. Page by integer offset. Use recall when context does not support a requested exact value or relationship. Report missing evidence.",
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
            if (params.action === "read") {
                const { text, facts, capacity, ...metadata } = await memory.readProgress(true);
                return { content: [{ type: "text", text: JSON.stringify({ ...metadata, text, ...(facts ? { facts } : {}), capacity }) }], details: metadata };
            }
            if (params.action === "append") {
                return sessionFactAppendResult(await memory.appendProgress(params.text, signal));
            }
            const updated = params.action === "clear"
                ? await memory.clearProgress(params.revision, signal)
                : params.action === "replace_facts"
                    ? await memory.replaceProgressFacts(params.revision, params.text, signal)
                    : await memory.replaceProgress(params.revision, params.text, signal);
            const { revision: savedRevision, updatedAt, capacity } = updated;
            const details = { revision: savedRevision, ...(updatedAt ? { updatedAt } : {}) };
            return { content: [{ type: "text", text: JSON.stringify({ ...details, capacity }) }], details };
        },
    });
}
export function sessionFactAppendResult({ added, revision, updatedAt, capacity }, scope) {
    const details = { added, revision, ...(updatedAt ? { updatedAt } : {}), ...(scope ? { scope } : {}) };
    return { content: [{ type: "text", text: JSON.stringify({ ...details, capacity }) }], details };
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
    if (SOURCE_REF.test(ref)) {
        const fallback = query && query.length <= 512 && tokenize(query).length ? { query } : {};
        return { action: "recall", ref, ...recallOffset(offset), ...fallback };
    }
    if (query.length > 512)
        throw new Error("Use a recall query of up to 512 characters or browse without a query.");
    if (query && tokenize(query).length)
        return { action: "recall", query };
    return { action: "recall", ...recallOffset(offset) };
}
function recallSession({ query, ref, offset }, evidence) {
    const recall = (request) => evidence?.recall(request) ?? { status: "unavailable" };
    if (ref !== undefined) {
        const result = recall({ ref, ...(offset === undefined ? {} : { offset }) });
        if (result.status === "source")
            return result;
    }
    if (query !== undefined) {
        const result = recall({ query });
        if (result.status === "no_match" || result.status === "unavailable")
            return { ...result, hint: BROWSE_HINT };
        return ref ? { ...result, hint: "The requested ref is unavailable. These matches are from this session's query." } : result;
    }
    if (ref !== undefined)
        return { status: "unavailable", hint: BROWSE_HINT };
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