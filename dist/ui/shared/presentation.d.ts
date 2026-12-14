import type { KernelState } from "../../kernel/state.js";
import type { AgentRecord } from "../../agents/types.js";
import type { RootSessionMetadata } from "../../domain/runtime.js";
export interface SessionListItem {
    id: string;
    sessionId: string;
    name?: string;
    summary?: string;
    status: string;
    depth: number;
    selected: boolean;
    active: boolean;
    /** A `group` row heads the sessions of scheduled runs; its `sessionId` is not a session. */
    kind: "main" | "agent" | "group";
    pinned?: boolean;
    /** When the session was created, for display and ordering; absent for a placeholder. */
    createdAt?: string;
    /** Set on the scheduled group's header, on its sessions and on their child tasks. */
    group?: "scheduled";
    /** On a group header: how many sessions it holds, and whether they are listed. */
    count?: number;
    expanded?: boolean;
}
export interface SessionListOptions {
    /** The scheduled group starts collapsed; the selected session stays listed either way. */
    scheduledExpanded?: boolean;
}
export declare const SCHEDULED_GROUP_ID = "group:scheduled";
export interface KernelMetrics {
    sessions: number;
    runningSessions: number;
    runningTasks: number;
    pendingApprovals: number;
    runs: number;
    activeRuns: number;
    readyMcpServers: number;
    mcpServers: number;
    activeResources: number;
    resources: number;
}
export type ComposerMode = "auto" | "prompt" | "steer" | "follow_up";
export type ConversationIntent = {
    target: "main";
    sessionId: string;
    text: string;
    mode: ComposerMode;
} | {
    target: "agent";
    agentId: string;
    sessionId: string;
    text: string;
    mode: "next" | "steer" | "follow_up";
};
export declare function presentSessions(kernel: KernelState, selectedSessionId: string, options?: SessionListOptions): SessionListItem[];
export declare function kernelMetrics(kernel: KernelState): KernelMetrics;
export declare function selectedAgent(kernel: KernelState, selectedSessionId: string): AgentRecord | undefined;
export declare function conversationIntent(kernel: KernelState, selectedSessionId: string, text: string, mode: ComposerMode): ConversationIntent;
export declare function rootSessionName(root: RootSessionMetadata | undefined): string | undefined;
export declare function terminalAgentStatus(value: string): boolean;
export declare function shortId(value: string): string;
export declare function formatTokens(value: number): string;
export declare function formatBytes(value: number): string;
/**
 * A timestamp for a list row, where the column is narrow and the reader mostly
 * wants to know "how recent". Today shows the time, this year the date, and
 * anything older the year as well, so no two rows are ambiguous.
 */
export declare function listTime(value: string, now?: Date): string;
export declare function clockTime(value: string): string;
//# sourceMappingURL=presentation.d.ts.map