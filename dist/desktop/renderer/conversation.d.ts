import type { RuntimeMessage, RuntimeToolCall } from "../../domain/runtime.js";
export interface ConversationEntry {
    message: RuntimeMessage;
    index: number;
}
export type ConversationRow = {
    kind: "message";
    key: string;
    entry: ConversationEntry;
} | {
    kind: "process";
    key: string;
    entries: ConversationEntry[];
    active: boolean;
}
/** A child task's opening message: the objective its parent dispatched. */
 | {
    kind: "brief";
    key: string;
    entry: ConversationEntry;
    agentId: string;
    text: string;
}
/**
 * A child task this conversation started: one record that links to it. A
 * result whose task is no longer known keeps the status its delivery named.
 */
 | {
    kind: "dispatch";
    key: string;
    agentId: string;
    text: string;
    status?: string;
};
/** The child tasks a conversation shows as records rather than as messages. */
export interface ChildTaskRows {
    /** This is the session of a child task; its first message is the parent's brief. */
    brief?: {
        agentId: string;
        objective: string;
    };
    /** Tasks this conversation dispatched, oldest first, each after the message it followed (without one, at its delivered result). */
    dispatched?: readonly {
        agentId: string;
        objective: string;
        after?: number;
    }[];
}
export declare function isToolMessage(message: RuntimeMessage): boolean;
/** Group only consecutive work; user messages and final answers are boundaries. */
export declare function conversationRows(messages: readonly RuntimeMessage[], offset: number, running: boolean, tasks?: ChildTaskRows): ConversationRow[];
/** The same source strings the renderer makes searchable, in display order. */
export declare function conversationRowText(row: ConversationRow): string;
/** Prefer the action's target over generic byte counts; preserve full input below. */
export declare function toolCallSummary(call: RuntimeToolCall): string;
//# sourceMappingURL=conversation.d.ts.map