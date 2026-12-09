import { defineTool } from "../pi/define-tool.js";
import { Type } from "typebox";
const budget = Type.Object({
    maxTurns: Type.Integer({ minimum: 1, maximum: 10_000 }),
    maxToolCalls: Type.Integer({ minimum: 1, maximum: 100_000 }),
    maxInputTokens: Type.Integer({ minimum: 1, maximum: 100_000_000 }),
    maxOutputTokens: Type.Integer({ minimum: 1, maximum: 100_000_000 }),
    maxChildren: Type.Integer({ minimum: 0, maximum: 1_000 }),
    maxCostUsd: Type.Optional(Type.Number({ exclusiveMinimum: 0 })),
}, { additionalProperties: false });
const spawnParameters = Type.Object({
    objective: Type.String({ minLength: 1, maxLength: 8_000 }),
    cwd: Type.String({ minLength: 1, maxLength: 4_096 }),
    workspaceMode: Type.Union([Type.Literal("shared-read"), Type.Literal("shared-write")]),
    budget,
}, { additionalProperties: false });
const sendParameters = Type.Object({
    agentId: Type.String({ minLength: 1, maxLength: 128 }),
    message: Type.String({ minLength: 1, maxLength: 8_000 }),
    mode: Type.Union([Type.Literal("steer"), Type.Literal("follow_up"), Type.Literal("next")]),
}, { additionalProperties: false });
const joinParameters = Type.Object({
    agentIds: Type.Array(Type.String({ minLength: 1, maxLength: 128 }), { minItems: 1, maxItems: 32 }),
    timeoutMs: Type.Integer({ minimum: 1, maximum: 600_000 }),
}, { additionalProperties: false });
const cancelParameters = Type.Object({
    agentId: Type.String({ minLength: 1, maxLength: 128 }),
    reason: Type.Optional(Type.String({ minLength: 1, maxLength: 1_000 })),
}, { additionalProperties: false });
export function createAgentTools(sessionId, manager) {
    const spawn = defineTool({
        name: "agent_spawn",
        label: "Spawn Agent",
        description: "Fork this conversation into a bounded child agent and return immediately. The child starts with a copy of "
            + "the conversation so far, so the objective can be a short directive: what to do, its scope, and what to report. "
            + "It works in the background within the explicit budget and workspace mode; only its final result comes back to "
            + "you as a message, never its tool output.",
        promptSnippet: "Dispatch an independent part of the task to a child agent that works in parallel",
        promptGuidelines: [
            "When a task has parts that can proceed independently, such as checking several modules, directories or sources, "
                + "dispatch each one with agent_spawn instead of doing them one after another, and keep working on what remains.",
            "Keep small, sequential or tightly coupled work in this conversation. Give each child a self-contained objective "
                + "and the result you need back; its result arrives later as a message, so do not wait idly for it.",
        ],
        parameters: spawnParameters,
        executionMode: "sequential",
        execute: async (_toolCallId, params, signal) => {
            throwIfAborted(signal);
            const agents = manager();
            const agent = await agents.spawn({
                parentId: agents.parentIdForSession(sessionId),
                origin: "agent",
                objective: params.objective,
                cwd: params.cwd,
                workspaceMode: params.workspaceMode,
                budget: params.budget,
            });
            return { content: [{ type: "text", text: JSON.stringify(agent, null, 2) }], details: { agent } };
        },
    });
    const send = defineTool({
        name: "agent_send",
        label: "Send Agent Message",
        description: "Send steer/follow-up/next input to a direct child, or use agentId=parent from a child.",
        parameters: sendParameters,
        executionMode: "sequential",
        execute: async (_toolCallId, params, signal) => {
            throwIfAborted(signal);
            const agents = manager();
            const message = await agents.send({
                senderId: agents.parentIdForSession(sessionId),
                recipientId: params.agentId,
                text: params.message,
                mode: params.mode,
            });
            return { content: [{ type: "text", text: JSON.stringify(message, null, 2) }], details: { message } };
        },
    });
    const join = defineTool({
        name: "agent_join",
        label: "Join Agents",
        description: "Wait for direct child agents and return their bounded structured results, without copying full transcripts.",
        parameters: joinParameters,
        executionMode: "sequential",
        execute: async (_toolCallId, params, signal) => {
            throwIfAborted(signal);
            const agents = manager();
            const parentId = agents.parentIdForSession(sessionId);
            const records = agents.list();
            for (const id of params.agentIds) {
                if (records.find((record) => record.id === id)?.parentId !== parentId) {
                    throw new Error(`Agent ${id} is not a direct child of ${parentId}`);
                }
            }
            const joined = await agents.join(params.agentIds, params.timeoutMs, signal);
            return { content: [{ type: "text", text: JSON.stringify(joined, null, 2) }], details: { agents: joined } };
        },
    });
    const cancel = defineTool({
        name: "agent_cancel",
        label: "Cancel Agent",
        description: "Cancel a direct child agent and cascade cancellation to its descendants.",
        parameters: cancelParameters,
        executionMode: "sequential",
        execute: async (_toolCallId, params, signal) => {
            throwIfAborted(signal);
            const agents = manager();
            const parentId = agents.parentIdForSession(sessionId);
            if (agents.list().find((record) => record.id === params.agentId)?.parentId !== parentId) {
                throw new Error(`Agent ${params.agentId} is not a direct child of ${parentId}`);
            }
            const agent = await agents.cancel(params.agentId, params.reason ?? `cancelled by parent ${parentId}`);
            return { content: [{ type: "text", text: JSON.stringify(agent, null, 2) }], details: { agent } };
        },
    });
    return [spawn, send, join, cancel];
}
function throwIfAborted(signal) {
    if (signal?.aborted)
        throw signal.reason instanceof Error ? signal.reason : new Error("Agent tool aborted");
}
//# sourceMappingURL=agent-tools.js.map