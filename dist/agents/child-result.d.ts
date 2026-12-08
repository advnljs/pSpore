import type { AgentResult } from "./types.js";
/** Longest message the agent mailbox carries. */
export declare const MAX_AGENT_MESSAGE_CHARS = 8000;
export interface ChildResultReference {
    agentId: string;
    status: AgentResult["status"];
}
/**
 * The message that hands a finished child task's result to the agent that
 * started it. The tag names the task, so a client can show the delivery as a
 * link to the child rather than as text the user wrote.
 */
export declare function childResultMessage(agentId: string, result: AgentResult): string;
/** Recognizes a delivered child result by its opening tag; the body may arrive cut. */
export declare function parseChildResultMessage(text: string): ChildResultReference | undefined;
//# sourceMappingURL=child-result.d.ts.map