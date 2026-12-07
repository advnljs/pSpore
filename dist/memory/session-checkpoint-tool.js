import { Type } from "typebox";
import { Value } from "typebox/value";
import { defineTool } from "../pi/define-tool.js";
import { SESSION_PROGRESS_MAX_CHARS } from "../sessions/working-memory.js";
export const SESSION_CHECKPOINT_TOOL_NAME = "session_checkpoint";
const parameters = Type.Object({
    action: Type.Enum(["read", "replace", "recall"], { type: "string" }),
    revision: Type.Optional(Type.String({ pattern: "^(?:new|[a-f0-9]{64})$" })),
    text: Type.Optional(Type.String({ maxLength: SESSION_PROGRESS_MAX_CHARS })),
    query: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
    ref: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
    offset: Type.Optional(Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })),
}, { additionalProperties: false });
export function createSessionCheckpointTool(memory, evidence) {
    return defineTool({
        name: SESSION_CHECKPOINT_TOOL_NAME,
        label: "Session Checkpoint",
        description: [
            "Save milestones and corrections during multi-stage work. Skip routine checkpoints and omit credentials.",
            "Read returns current progress and revision (new if absent).",
            "Replace takes revision and full text. Empty clears on request.",
            "Recall verifies wording or decisions against original history. Search by query, open by ref, or omit both to list sources. Use offset to page a list or source. Report missing evidence.",
        ].join(" "),
        parameters,
        executionMode: "sequential",
        execute: async (_toolCallId, params, signal) => {
            signal?.throwIfAborted();
            if (!Value.Check(parameters, params)) {
                throw new Error("Invalid session_checkpoint parameters. Use read, replace, or recall with the documented fields and types.");
            }
            if (params.action === "recall") {
                const { query, ref, offset, revision, text } = params;
                if (revision !== undefined || text !== undefined || (query !== undefined && (ref !== undefined || offset !== undefined))) {
                    throw new Error("Recall accepts a query, a ref with optional offset, or an offset for the directory");
                }
                const result = evidence?.recall(params) ?? { status: "unavailable" };
                const hint = result.status === "no_match" ? { hint: "Use recall without query to browse this session's sources, then open a ref." } : {};
                return { content: [{ type: "text", text: JSON.stringify({ historical: true, ...result, ...hint }) }], details: {} };
            }
            if (!memory)
                throw new Error("This session has no persistent checkpoint");
            if (params.query !== undefined || params.ref !== undefined || params.offset !== undefined)
                throw new Error("Use recall with query, ref or offset");
            if (params.action === "read") {
                if (params.revision !== undefined || params.text !== undefined)
                    throw new Error("Read takes only the action");
                const { text, ...metadata } = await memory.readProgress();
                return { content: [{ type: "text", text: JSON.stringify({ ...metadata, text }) }], details: metadata };
            }
            if (params.revision === undefined || params.text === undefined)
                throw new Error("Replace requires the current revision and text");
            const { revision, updatedAt } = await memory.replaceProgress(params.revision, params.text, signal);
            const details = { revision, ...(updatedAt ? { updatedAt } : {}) };
            return { content: [{ type: "text", text: JSON.stringify(details) }], details };
        },
    });
}
//# sourceMappingURL=session-checkpoint-tool.js.map