import { type ArticleStore } from "../articles/store.js";
import { type AgentSessionHost } from "../agents/agent-manager.js";
import type { AgentDeletion, AgentMessage, AgentMessageMode, AgentRecord, AgentSpawnRequest } from "../agents/types.js";
import type { JobDefinition, RunBudget, RunRecord } from "../automation/types.js";
import type { AgentRuntimePort, AgentSessionSpec, PinnedContextFiles, RuntimeEvent, SessionForkPoint, SessionView } from "../domain/runtime.js";
import type { KernelLoop } from "../kernel/loop.js";
import type { McpHealthRecord, McpToolDescriptor } from "../mcp/types.js";
import type { NotificationService } from "../notifications/notification-service.js";
import type { ApprovalService } from "../policy/approval-service.js";
import type { ResourceCatalogEntry, ResourceKind, SkillCatalogEntry, StagedResourceInspection } from "../plugins/types.js";
import type { CommandEnvelope } from "../protocol/schema.js";
import type { SessionCatalog } from "../sessions/session-catalog.js";
/** What a client is told about one fixed tool. */
export interface BuiltinToolSummary {
    name: string;
    label?: string;
    description?: string;
}
export interface AgentApplicationOptions {
    runtime: AgentRuntimePort | (() => Promise<AgentRuntimePort>);
    kernel: KernelLoop;
    approvals: ApprovalService;
    notifications: Pick<NotificationService, "list">;
    sessionCatalog: SessionCatalog;
    sessionTemplate: Omit<AgentSessionSpec, "sessionId">;
    loadContextFiles?: () => Promise<PinnedContextFiles>;
    modelConfigured: boolean;
    /**
     * The fixed tools every session is given. Supplied as a list rather than read
     * off a session, because a client asks what this build can do before it has
     * created one.
     */
    builtinTools: readonly {
        name: string;
        label?: string;
        description?: string;
    }[];
    onShutdownRequested?: () => void;
    /** Article panel storage. Commands that read it fail closed when it was not wired. */
    articles?: ArticleStore;
    clock?: () => Date;
    idFactory?: () => string;
    onError?: (error: Error) => void;
}
export interface AutomationControl {
    listJobs(): JobDefinition[];
    listRuns(): RunRecord[];
    putJob(value: unknown, expectedSha256: string | null): Promise<JobDefinition>;
    triggerJob(jobId: string, scheduledFor: Date, source: "user"): Promise<RunRecord>;
    cancel(runId: string, reason?: string): Promise<RunRecord>;
}
export interface AgentControl {
    registerRoot(input: {
        id: string;
        budget?: RunBudget;
        jobId?: string;
        agentPath?: readonly string[];
    }): void;
    unregisterRoot(id: string): void;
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
}
export interface McpControl {
    listServers(): McpHealthRecord[];
    listTools(): McpToolDescriptor[];
    discover(serverId: string, signal?: AbortSignal): Promise<McpToolDescriptor[]>;
    ping(serverId: string, signal?: AbortSignal): Promise<McpHealthRecord>;
}
export interface ResourceControl {
    inspect(stagingPath: string): Promise<StagedResourceInspection>;
    install(stagingPath: string, expectedDigest: string): Promise<ResourceCatalogEntry>;
    disable(kind: ResourceKind, name: string, expectedDigest: string): Promise<ResourceCatalogEntry>;
    list(): ResourceCatalogEntry[];
    skillCatalog(): Promise<SkillCatalogEntry[]>;
}
export declare class AgentRunBudgetError extends Error {
    constructor(message: string);
}
export declare class AgentApplication implements AgentSessionHost {
    #private;
    constructor(options: AgentApplicationOptions);
    handleCommand(command: CommandEnvelope): Promise<unknown>;
    setAutomation(automation: AutomationControl): void;
    setAgents(agents: AgentControl): void;
    /**
     * Reopens the sessions the user is most likely to return to: every pinned one and
     * the RESTORED_ROOT_SESSIONS most recently used. The rest of the newest
     * LISTED_ROOT_SESSIONS are listed without loading, and load when opened. Older
     * ones stay saved; nothing is deleted. Startup cost and the published snapshot so
     * stay bounded however many sessions the catalog holds.
     */
    restoreRootSessions(): Promise<Error[]>;
    setMcp(mcp: McpControl): void;
    setResources(resources: ResourceControl): void;
    /**
     * Runs an automation prompt. A scheduled job's run works in a new root session that
     * stays listed for the user: they can read it, continue it, pin it or delete it. It
     * compacts its context like any other session, so a job needs no token budget; one it
     * does set still ends the run when exceeded. A run without a job, such as the BOOT
     * checklist, keeps a temporary session that closes when the run ends.
     */
    executeAgentRun(run: RunRecord, signal: AbortSignal): Promise<SessionView>;
    agentForkPoint(sessionId: string): SessionForkPoint | undefined;
    createAgentSession(sessionId: string, cwd: string, authorization: NonNullable<AgentSessionSpec["authorization"]>, fork?: SessionForkPoint): Promise<{
        forked: boolean;
    }>;
    hasAgentSession(sessionId: string): boolean;
    startAgentPrompt(sessionId: string, text: string): Promise<void>;
    sendAgentMessage(sessionId: string, text: string, mode: AgentMessageMode): Promise<void>;
    waitForAgentIdle(sessionId: string): Promise<void>;
    abortAgentSession(sessionId: string, reason: string): Promise<void>;
    snapshotAgentSession(sessionId: string): SessionView;
    subscribeAgentSession(sessionId: string, sink: (event: RuntimeEvent) => void): () => void;
    closeAgentSession(sessionId: string): Promise<void>;
    deleteAgentSession(sessionId: string): Promise<void>;
    dispose(): Promise<void>;
}
/** Root sessions loaded when the daemon starts, besides pinned ones; others load when opened. */
export declare const RESTORED_ROOT_SESSIONS = 50;
/** Root sessions listed to clients, pinned ones included; older ones stay saved, unlisted. */
export declare const LISTED_ROOT_SESSIONS = 1000;
/** Sessions of scheduled runs kept for each job, and for all jobs together. */
export declare const SCHEDULED_SESSIONS_PER_JOB = 20;
export declare const SCHEDULED_SESSIONS_TOTAL = 100;
//# sourceMappingURL=agent-application.d.ts.map