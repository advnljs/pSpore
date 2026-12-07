import { Type } from "typebox";
import { defineTool } from "../pi/define-tool.js";
import { SESSION_PROGRESS_MAX_CHARS } from "../sessions/working-memory.js";
export const SESSION_CHECKPOINT_TOOL_NAME = "session_checkpoint";
const parameters = Type.Object({
    action: Type.Union([Type.Literal("read"), Type.Literal("replace"), Type.Literal("recall")]),
    revision: Type.Optional(Type.String({ pattern: "^(?:new|[a-f0-9]{64})$", description: "Current revision, or new when absent." })),
    text: Type.Optional(Type.String({ maxLength: SESSION_PROGRESS_MAX_CHARS, description: "Complete replacement. Empty clears it on user request." })),
    query: Type.Optional(Type.String({ minLength: 1, maxLength: 512, description: "Recall matching transcript text." })),
    ref: Type.Optional(Type.String({ minLength: 1, maxLength: 128, description: "Open a recall source by its ref." })),
    offset: Type.Optional(Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER, description: "Page a recall source or the source directory." })),
}, { additionalProperties: false });
export function createSessionCheckpointTool(memory, evidence) {
    return defineTool({
        name: SESSION_CHECKPOINT_TOOL_NAME,
        label: "Session Checkpoint",
        description: "Read or replace session progress. Recall original history by query, ref, or omit both for sources. History does not establish current facts.",
        parameters,
        executionMode: "sequential",
        execute: async (_toolCallId, params, signal) => {
            signal?.throwIfAborted();
            if (params.action === "recall") {
                const { query, ref, offset, revision, text } = params;
                if (revision !== undefined || text !== undefined || (query !== undefined && (ref !== undefined || offset !== undefined))) {
                    throw new Error("Recall accepts a query, a ref with optional offset, or an offset for the directory");
                }
                const result = evidence?.recall(params) ?? { status: "unavailable" };
                return { content: [{ type: "text", text: JSON.stringify({ historical: true, ...result }) }], details: {} };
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