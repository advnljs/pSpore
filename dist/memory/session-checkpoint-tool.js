import { Type } from "typebox";
import { defineTool } from "../pi/define-tool.js";
import { SESSION_PROGRESS_MAX_CHARS } from "../sessions/working-memory.js";
export const SESSION_CHECKPOINT_TOOL_NAME = "session_checkpoint";
const parameters = Type.Object({
    action: Type.Union([Type.Literal("read"), Type.Literal("replace")]),
    revision: Type.Optional(Type.String({ pattern: "^(?:new|[a-f0-9]{64})$", description: "Current revision, or new when absent." })),
    text: Type.Optional(Type.String({ maxLength: SESSION_PROGRESS_MAX_CHARS, description: "Complete replacement. Empty clears it on user request." })),
}, { additionalProperties: false });
export function createSessionCheckpointTool(memory) {
    return defineTool({
        name: SESSION_CHECKPOINT_TOOL_NAME,
        label: "Session Checkpoint",
        description: "Read or replace this session's goal, constraints, decisions, completed work and next steps.",
        parameters,
        executionMode: "sequential",
        execute: async (_toolCallId, params, signal) => {
            signal?.throwIfAborted();
            if (!memory)
                throw new Error("This session has no persistent checkpoint");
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