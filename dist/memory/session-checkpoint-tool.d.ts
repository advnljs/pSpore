import { type ToolDefinition } from "../pi/define-tool.js";
import { type SessionEvidence } from "../sessions/session-evidence.js";
import { type SessionProgress, type SessionWorkingMemory } from "../sessions/working-memory.js";
export declare const SESSION_CHECKPOINT_TOOL_NAME = "session_checkpoint";
export declare function createSessionCheckpointTool(memory?: SessionWorkingMemory, evidence?: SessionEvidence, inspectInterrupted?: () => boolean | Promise<boolean>): ToolDefinition;
export declare function sessionFactAppendResult({ added, revision, updatedAt, capacity, factsIncomplete }: SessionProgress & {
    added: boolean;
}, scope?: "session"): {
    content: {
        type: "text";
        text: string;
    }[];
    details: {
        scope?: "session";
        updatedAt?: string;
        added: boolean;
        revision: string;
    };
};
//# sourceMappingURL=session-checkpoint-tool.d.ts.map