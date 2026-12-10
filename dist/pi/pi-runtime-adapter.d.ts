import type { Model } from "@earendil-works/pi-ai";
import { ModelRuntime, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { Accepted, AgentHandle, AgentRuntimePort, AgentSessionSpec, ModelRef, ResumeSessionSpec, InterruptedRequest, PromptCancellation, ArticleDraftView, RuntimeEvent, RuntimeMessage, SessionForkPoint, SessionId, SessionMetadata, ToolGate, TranscriptMessageSlice, TranscriptPage, PromptOrigin } from "../domain/runtime.js";
import type { ArticleWriterModels } from "../articles/writer.js";
import type { AutoCompactionConfig } from "../config/config.js";
import type { InlineLiteralPreview } from "../memory/inline-literal-review.js";
import type { UserFactSource } from "../memory/user-fact-source.js";
import type { SessionSkill } from "../plugins/types.js";
import { SessionEvidence } from "../sessions/session-evidence.js";
import { SessionWorkingMemory } from "../sessions/working-memory.js";
type Clock = () => Date;
type IdFactory = () => string;
export interface PiSessionToolContext {
    currentUserCommand: () => string | undefined;
    recordingSession: () => UserFactSource | undefined;
    authorization: AgentSessionSpec["authorization"];
    workingMemory: SessionWorkingMemory | undefined;
    evidence: SessionEvidence | undefined;
    inspectInterrupted?: () => Promise<boolean>;
    offerInlineLiteralReview?: (preview: InlineLiteralPreview) => void;
}
export interface PiRuntimeAdapterOptions {
    agentDir: string;
    sessionRoot: string;
    modelRuntime?: ModelRuntime;
    resolveModel?: (ref: ModelRef | undefined, runtime: ModelRuntime) => Model<string> | undefined;
    createTools?: (sessionId: SessionId, models: ArticleWriterModels, currentUserInput: () => string | undefined, context: PiSessionToolContext) => readonly ToolDefinition[];
    validateToolCall?: (toolName: string, input: Readonly<Record<string, unknown>>, currentUserInput: string | undefined) => string | undefined;
    canRecallHistory?: (sessionId: SessionId) => boolean | Promise<boolean>;
    createSkillPaths?: (sessionId: SessionId) => readonly string[] | Promise<readonly string[]>;
    /**
     * Skills already resolved outside Pi — the user's own workspace skills, which
     * Pi's strict loader would drop for loose frontmatter. They join the path-based
     * skills, which win any name collision.
     */
    createSkills?: (sessionId: SessionId) => readonly SessionSkill[] | Promise<readonly SessionSkill[]>;
    toolGate?: ToolGate;
    clock?: Clock;
    idFactory?: IdFactory;
    onWarning?: (message: string) => void;
    autoCompaction?: AutoCompactionConfig;
    /** A session's context window cap in tokens; undefined follows the model. */
    sessionContextWindow?: (sessionId: SessionId) => number | undefined;
    sessionNaming?: {
        fields(sessionId: SessionId): "summary" | "title-and-summary" | undefined;
        saveFromSummary(sessionId: SessionId, summary: string): Promise<void>;
    };
}
export declare class PiRuntimeAdapter implements AgentRuntimePort {
    #private;
    private constructor();
    static create(options: PiRuntimeAdapterOptions): Promise<PiRuntimeAdapter>;
    articlePreview(toolCallId: string): ArticleDraftView | undefined;
    create(spec: AgentSessionSpec): Promise<AgentHandle>;
    forkPoint(sessionId: SessionId): SessionForkPoint | undefined;
    resume(spec: ResumeSessionSpec): Promise<AgentHandle>;
    prompt(sessionId: SessionId, input: string, commandId?: string, origin?: PromptOrigin): Promise<Accepted>;
    steer(sessionId: SessionId, input: string, commandId?: string, origin?: PromptOrigin): Promise<Accepted>;
    followUp(sessionId: SessionId, input: string, commandId?: string, origin?: PromptOrigin): Promise<Accepted>;
    isAdmittingPrompt(sessionId: SessionId): boolean;
    interruptedRequests(sessionId: SessionId): Promise<readonly InterruptedRequest[]>;
    dismissInterruptedRequest(sessionId: SessionId, id: string): Promise<boolean>;
    promoteFollowUp(sessionId: SessionId, index: number): Promise<Accepted>;
    abort(sessionId: SessionId, _reason: string, withdrawUnstarted?: boolean): Promise<void>;
    cancelQueued(sessionId: SessionId, mode: "steering" | "followUp", index: number, revision: number): Promise<Accepted>;
    cancelPrompt(sessionId: SessionId, commandId: string, reason: string): Promise<PromptCancellation>;
    compact(sessionId: SessionId, instructions?: string): Promise<void>;
    snapshot(sessionId: SessionId): SessionMetadata;
    subscribe(sessionId: SessionId, sink: (event: RuntimeEvent) => void): () => void;
    waitForIdle(sessionId: SessionId): Promise<void>;
    newSession(sessionId: SessionId): Promise<AgentHandle>;
    switchSession(sessionId: SessionId, sessionFile: string): Promise<AgentHandle>;
    /**
     * A slice of the persisted branch, which keeps entries a compaction has
     * already dropped from the model's context. Only the requested slice is
     * rendered to text: doing that for the whole branch is what made every
     * streamed token cost as much as the conversation was long.
     */
    transcript(sessionId: SessionId, options: {
        from?: number;
        limit: number;
    }): TranscriptPage;
    /**
     * One message's full text, sliced. The transcript on the wire is bounded per
     * string, so a message longer than that ceiling arrives cut; this is how a
     * client asks for the rest of it without widening the ceiling for everything.
     */
    transcriptMessage(sessionId: SessionId, options: {
        id?: string;
        index?: number;
        offset?: number;
        limit: number;
    }): TranscriptMessageSlice;
    /** The persisted branch's message entries, unrendered. */
    branch(sessionId: SessionId): readonly RuntimeMessage[];
    fork(sessionId: SessionId, entryId: string, position?: "before" | "at"): Promise<AgentHandle>;
    dispose(sessionId: SessionId): Promise<void>;
    disposeAll(): Promise<void>;
}
export {};
//# sourceMappingURL=pi-runtime-adapter.d.ts.map