import type { ResolvedEditPath } from "../platform/edit-path.js";
export type SessionId = string;
export type PromptOrigin = "user" | "internal";
export interface ModelRef {
    provider: string;
    model: string;
}
export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export interface PinnedContextFile {
    path: string;
    content: string;
}
export interface PinnedContextFiles {
    files: readonly PinnedContextFile[];
    refreshMemory?: () => Promise<{
        files: readonly PinnedContextFile[];
        warning?: string;
    }>;
}
export interface AgentSessionSpec {
    sessionId: SessionId;
    workspaceId: string;
    cwd: string;
    model?: ModelRef;
    thinking?: ThinkingLevel;
    systemPrompt?: string;
    contextFiles?: readonly PinnedContextFile[];
    refreshPinnedMemory?: PinnedContextFiles["refreshMemory"];
    enabledTools?: readonly string[];
    authorization?: {
        agentPath: readonly string[];
        runId?: string;
        jobId?: string;
        allowedApprovalScopes: readonly ("once" | "session" | "job")[];
        deniedCapabilities?: readonly string[];
    };
    /**
     * Start from a copy of another live session's conversation as it stood at
     * `entryId`, the way a forked child task inherits its parent's context. A
     * runtime that cannot fork, or no longer holds that conversation, starts the
     * session empty and leaves `AgentHandle.forkedFrom` unset.
     */
    forkFrom?: SessionForkPoint;
}
/** A position in a live session's conversation that a new session can start from. */
export interface SessionForkPoint {
    sessionId: SessionId;
    entryId: string;
    /** Transcript messages the source shows up to the fork point. */
    messageCount?: number;
}
export interface ResumeSessionSpec extends AgentSessionSpec {
    sessionFile: string;
}
export interface AgentHandle {
    sessionId: SessionId;
    upstreamSessionId: string;
    sessionFile?: string;
    /** Set when the session started from a copy of this session's conversation. */
    forkedFrom?: SessionId;
}
export interface Accepted {
    accepted: true;
    commandId: string;
    acceptedAt: string;
}
export type PromptCancellation = {
    status: "cancelled" | "detached";
} | {
    status: "aborted";
    completed: Promise<void>;
};
export interface RuntimeUsage {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
    costUsd: number;
}
export interface RuntimeMessage {
    id?: string;
    role: string;
    text: string;
    /** Model-provided reasoning kept separate from the final answer. */
    thinking?: string;
    toolCalls?: readonly RuntimeToolCall[];
    toolCallId?: string;
    toolName?: string;
    isError?: boolean;
}
export interface RuntimeToolCall {
    id: string;
    name: string;
    /** Display-only JSON; article bodies retain their existing publication policy. */
    input: string;
}
export interface RuntimeQueueSnapshot {
    steering: readonly string[];
    followUp: readonly string[];
}
/** A received request whose execution was not confirmed before the daemon stopped. */
export interface InterruptedRequest {
    id: string;
    mode: "prompt" | "steering" | "followUp";
    receivedAt: string;
    preview?: string;
    omitted?: "sensitive" | "too-long" | "restricted";
}
/** Snapshot-backed so reconnecting clients can recover an in-flight compaction. */
export interface RuntimeCompaction {
    id: string;
    status: "running" | "succeeded" | "failed" | "aborted";
    reason: string;
    startedAt: string;
    completedAt?: string;
    tokensBefore?: number;
    tokensAfter?: number;
    error?: string;
}
/** Model request retry state, included in snapshots for reconnecting clients. */
export type ModelRetry = {
    status: "retrying";
    attempt: number;
    maxAttempts: number;
    retryAt: number;
} | {
    status: "failed";
    attempt: number;
};
export type RootSessionTitleSource = "default" | "user" | "prompt" | "compaction";
export interface RootSessionMetadata {
    title: string;
    titleSource?: RootSessionTitleSource;
    pinned?: boolean;
    /** Context window cap in tokens; unset follows the model's own window. */
    contextWindow?: number;
    /** Set when a run of a scheduled job opened this session. */
    scheduled?: ScheduledSessionOrigin;
    createdAt: string;
    updatedAt: string;
}
export interface ScheduledSessionOrigin {
    jobId: string;
    runId: string;
}
/**
 * Everything about a session except its transcript. Clients need this for every
 * session they know about, so it must not grow with the length of a
 * conversation — a snapshot that carries every session's full history is the
 * one frame a reconnect cannot avoid.
 */
export interface SessionMetadata {
    sessionId: SessionId;
    upstreamSessionId: string;
    sessionFile?: string;
    cwd: string;
    status: "idle" | "running" | "failed";
    model?: ModelRef;
    thinking: ThinkingLevel;
    /** Active model context, distinct from cumulative billing/usage totals. */
    /**
     * `window` is the effective window. `modelWindow` is present only when a
     * session cap makes it smaller than the model's own window. With automatic
     * compaction on, `triggerTokens` is where this session compacts and
     * `configuredTriggerTokens` is the trigger set in settings, before any cap.
     */
    context?: {
        tokens: number;
        window: number;
        estimated: boolean;
        triggerTokens?: number;
        configuredTriggerTokens?: number;
        modelWindow?: number;
    };
    /** Total transcript messages the daemon holds, independent of what is sent. */
    messageCount: number;
    /** Opening message preview, available without fetching the transcript. */
    firstUserText?: string;
    /** One-line preview from the latest completed compaction. */
    compactionSummary?: string;
    queue: RuntimeQueueSnapshot;
    /** Changes on every queue mutation, including removal of identical text. */
    queueRevision?: number;
    interruptedRequestCount?: number;
    compaction?: RuntimeCompaction;
    modelRetry?: ModelRetry;
    usage: RuntimeUsage;
    rootSession?: RootSessionMetadata;
    lastError?: string;
    /** A finished child task: its runtime is closed and this view is kept for reading. */
    retired?: true;
    /** A saved root session that is not loaded; opening it or sending it a message loads it. */
    dormant?: true;
}
/**
 * What the daemon broadcasts: session metadata plus a bounded tail of the
 * transcript, enough for a client to render immediately. Older history is
 * fetched on demand with the `session.transcript` command.
 */
export interface SessionView extends SessionMetadata {
    /** Requested only for the inspected session; omitted from broadcasts. */
    interruptedRequests?: readonly InterruptedRequest[];
    /** Index of `messages[0]` within the full transcript. */
    messageOffset: number;
    messages: readonly RuntimeMessage[];
}
/** A bounded live assistant item carried alongside a reconnect snapshot. */
export interface ActiveTranscript {
    sessionId: SessionId;
    itemId: string;
    text: string;
    thinking: string;
}
/** One requested slice of a session's persisted transcript. */
export interface TranscriptPage {
    /** Index of `messages[0]` within the full transcript. */
    from: number;
    /** Total transcript messages available. */
    count: number;
    messages: readonly RuntimeMessage[];
}
/**
 * One message's text, sliced. A message can be far longer than the daemon will
 * publish in a single string, so reading one in full is a paged request rather
 * than one oversized frame.
 */
export interface TranscriptMessageSlice {
    /** Persisted branch entry id, when the message has one. */
    id?: string;
    /** Index of the message within the full transcript. */
    index: number;
    role: string;
    /** Character offset of `text` within the whole message. */
    offset: number;
    /** Total characters the message holds. */
    length: number;
    text: string;
}
/**
 * One addressable entry of a conversation. Streaming updates name the item they
 * belong to, so a delta never has to be described by re-sending the transcript
 * around it. Pi's own client/server protocol, Codex and OpenClaw all address
 * conversation state this way.
 */
export interface TranscriptItem extends RuntimeMessage {
    id: string;
    role: string;
    text: string;
    status: "streaming" | "complete" | "error" | "aborted";
    ts: string;
}
export type TranscriptDeltaKind = "text" | "thinking";
export type RuntimeEventType = "session.replaced" | "run.started" | "run.settled" | "transcript.item.started" | "transcript.delta" | "transcript.item.finished" | "tool.started" | "tool.updated" | "tool.completed" | "article.preview" | "queue.updated" | "compaction.started" | "compaction.completed" | "retry.started" | "retry.completed" | "runtime.error";
export interface RuntimeEvent {
    id: string;
    correlationId?: string;
    sessionId: SessionId;
    upstreamSessionId: string;
    type: RuntimeEventType;
    ts: string;
    transient: boolean;
    payload: Readonly<Record<string, unknown>>;
}
export interface ToolAuthorizationRequest {
    sessionId: SessionId;
    toolCallId: string;
    toolName: string;
    input: Readonly<Record<string, unknown>>;
    currentUserInput?: string;
    agentPath?: readonly string[];
    runId?: string;
    jobId?: string;
    allowedApprovalScopes?: readonly ("once" | "session" | "job")[];
    deniedCapabilities?: readonly string[];
}
export type ToolAuthorizationResult = {
    decision: "allow";
    editPath?: ResolvedEditPath;
} | {
    decision: "deny";
    reason: string;
    terminate?: boolean;
};
export interface ToolGate {
    authorize(request: ToolAuthorizationRequest): Promise<ToolAuthorizationResult>;
}
export interface AgentRuntimePort {
    create(spec: AgentSessionSpec): Promise<AgentHandle>;
    resume(spec: ResumeSessionSpec): Promise<AgentHandle>;
    /**
     * The newest entry of a live session's conversation: where a fork taken now
     * would start. Absent on runtimes that cannot fork sessions.
     */
    forkPoint?(sessionId: SessionId): SessionForkPoint | undefined;
    prompt(sessionId: SessionId, input: string, commandId?: string, origin?: PromptOrigin): Promise<Accepted>;
    steer(sessionId: SessionId, input: string, commandId?: string, origin?: PromptOrigin): Promise<Accepted>;
    followUp(sessionId: SessionId, input: string, commandId?: string, origin?: PromptOrigin): Promise<Accepted>;
    promoteFollowUp(sessionId: SessionId, index: number): Promise<Accepted>;
    cancelQueued(sessionId: SessionId, mode: "steering" | "followUp", index: number, revision: number): Promise<Accepted>;
    cancelPrompt(sessionId: SessionId, commandId: string, reason: string): Promise<PromptCancellation>;
    abort(sessionId: SessionId, reason: string, withdrawUnstarted?: boolean): Promise<void>;
    isAdmittingPrompt?(sessionId: SessionId): boolean;
    interruptedRequests?(sessionId: SessionId): Promise<readonly InterruptedRequest[]>;
    dismissInterruptedRequest?(sessionId: SessionId, id: string): Promise<boolean>;
    compact(sessionId: SessionId, instructions?: string): Promise<void>;
    /** Session state without its transcript: never grows with the conversation. */
    snapshot(sessionId: SessionId): SessionMetadata;
    /**
     * A slice of the persisted transcript, newest-first by default. Reading from
     * the persisted branch rather than the model's context means history stays
     * visible after a compaction rewrites what the model sees.
     */
    transcript(sessionId: SessionId, options: {
        from?: number;
        limit: number;
    }): TranscriptPage;
    /**
     * One transcript message's untruncated text, in slices. Addressed by branch
     * entry id when the caller has one, because an index shifts as a run appends
     * to the transcript underneath it.
     */
    transcriptMessage(sessionId: SessionId, options: {
        id?: string;
        index?: number;
        offset?: number;
        limit: number;
    }): TranscriptMessageSlice;
    subscribe(sessionId: SessionId, sink: (event: RuntimeEvent) => void): () => void;
    waitForIdle(sessionId: SessionId): Promise<void>;
    dispose(sessionId: SessionId): Promise<void>;
    /**
     * Markdown the model is still streaming into an `article` tool call.
     * Absent on runtimes that do not host that tool.
     */
    articlePreview?(toolCallId: string): ArticleDraftView | undefined;
}
/**
 * A not-yet-saved article, addressed by the tool call that is writing it: a
 * full draft from the top, edits to the saved version, or — at the very start
 * of the call — neither yet.
 */
export interface ArticleDraftView {
    toolCallId: string;
    sessionId: string;
    action: "create" | "update";
    title?: string;
    articleId?: string;
    content?: string;
    edits?: readonly {
        find: string;
        replace: string;
    }[];
    /** The last edit's replacement is still arriving. */
    editOpen?: boolean;
}
//# sourceMappingURL=runtime.d.ts.map