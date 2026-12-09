import type { RunBudget } from "../automation/types.js";
import type { AgentSessionSpec, RuntimeEvent, SessionForkPoint, SessionView } from "../domain/runtime.js";
import type { AgentDeletion, AgentMessage, AgentMessageMode, AgentRecord, AgentSpawnRequest } from "./types.js";
export interface AgentSessionHost {
    /** Where a child forked from this session now would start; absent when the host cannot fork it. */
    agentForkPoint?(sessionId: string): SessionForkPoint | undefined;
    /**
     * Opens a child task's session. Given a fork point the session should start
     * from a copy of that conversation; `forked` reports whether it did.
     */
    createAgentSession(sessionId: string, cwd: string, authorization: NonNullable<AgentSessionSpec["authorization"]>, fork?: SessionForkPoint): Promise<{
        forked: boolean;
    } | void>;
    hasAgentSession(sessionId: string): boolean;
    startAgentPrompt(sessionId: string, text: string): Promise<void>;
    sendAgentMessage(sessionId: string, text: string, mode: AgentMessageMode): Promise<void>;
    waitForAgentIdle(sessionId: string): Promise<void>;
    abortAgentSession(sessionId: string, reason: string): Promise<void>;
    snapshotAgentSession(sessionId: string): SessionView;
    subscribeAgentSession(sessionId: string, sink: (event: RuntimeEvent) => void): () => void;
    closeAgentSession(sessionId: string): Promise<void>;
    deleteAgentSession(sessionId: string): Promise<void>;
}
export interface AgentManagerOptions {
    workspaceRoot: string;
    host: AgentSessionHost;
    maxConcurrentAgents: number;
    maxDepth?: number;
    maxChildrenPerParent?: number;
    defaultRootBudget?: RunBudget;
    clock?: () => Date;
    idFactory?: () => string;
    onAgent?: (agent: AgentRecord) => void;
    onDeleted?: (deletion: AgentDeletion) => void | Promise<void>;
    onMessage?: (message: AgentMessage) => void;
    onError?: (error: Error) => void;
}
export declare class AgentDeleteError extends Error {
    readonly code: "agent_active" | "agent_not_found";
    constructor(code: "agent_active" | "agent_not_found", message: string);
}
export declare class AgentManager {
    #private;
    private constructor();
    static create(options: AgentManagerOptions): Promise<AgentManager>;
    registerRoot(input: {
        id: string;
        budget?: RunBudget;
        jobId?: string;
        agentPath?: readonly string[];
    }): void;
    unregisterRoot(id: string): void;
    /** The root a child task's session belongs to, or undefined for any other session. */
    rootIdForSession(sessionId: string): string | undefined;
    parentIdForSession(sessionId: string): string;
    spawn(input: AgentSpawnRequest): Promise<AgentRecord>;
    send(input: {
        senderId: string;
        recipientId: string;
        text: string;
        mode: AgentMessageMode;
        priority?: "normal" | "high";
        correlationId?: string;
    }): Promise<AgentMessage>;
    join(agentIds: readonly string[], timeoutMs: number, signal?: AbortSignal): Promise<AgentRecord[]>;
    cancel(agentId: string, reason?: string): Promise<AgentRecord>;
    delete(agentId: string): Promise<AgentDeletion>;
    cancelChildren(parentId: string, reason: string): Promise<void>;
    sessionAvailable(sessionId: string): Promise<void>;
    list(): AgentRecord[];
    listMessages(): AgentMessage[];
    stop(): Promise<void>;
}
//# sourceMappingURL=agent-manager.d.ts.map