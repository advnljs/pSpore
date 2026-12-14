import { randomUUID } from "node:crypto";

import { previewArticleEdits } from "../articles/edits.js";
import { MAX_ARTICLE_CHARS, type ArticleStore } from "../articles/store.js";
import { AgentDeleteError, type AgentSessionHost } from "../agents/agent-manager.js";
import type { AgentDeletion, AgentMessage, AgentMessageMode, AgentRecord, AgentSpawnRequest } from "../agents/types.js";
import { runSessionId } from "../automation/run-session.js";
import type { JobDefinition, RunActivity, RunBudget, RunRecord } from "../automation/types.js";
import type {
  AgentHandle,
  AgentRuntimePort,
  AgentSessionSpec,
  ArticleDraftView,
  PinnedContextFiles,
  RootSessionMetadata,
  RuntimeEvent,
  SessionForkPoint,
  SessionId,
  SessionMetadata,
  SessionView,
} from "../domain/runtime.js";
import type { KernelLoop } from "../kernel/loop.js";
import type { KernelEvent } from "../kernel/state.js";
import type { McpHealthRecord, McpToolDescriptor } from "../mcp/types.js";
import type { NotificationService } from "../notifications/notification-service.js";
import type { ApprovalService } from "../policy/approval-service.js";
import type {
  ResourceCatalogEntry,
  ResourceKind,
  SkillCatalogEntry,
  StagedResourceInspection,
} from "../plugins/types.js";
import { CommandError } from "../protocol/errors.js";
import { MAX_PUBLISHED_STRING_CHARS } from "../protocol/limits.js";
import { boundSnapshotTranscripts, boundTranscriptWindow } from "../protocol/transcript-budget.js";
import type { CommandEnvelope } from "../protocol/schema.js";
import type { RootSessionRecord, SessionCatalog } from "../sessions/session-catalog.js";
import { MAX_SESSION_CONTEXT_WINDOW, MIN_SESSION_CONTEXT_WINDOW } from "../settings/compaction-settings.js";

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
  builtinTools: readonly { name: string; label?: string; description?: string }[];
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
  registerRoot(input: { id: string; budget?: RunBudget; jobId?: string; agentPath?: readonly string[] }): void;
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

/**
 * Runtime events whose broadcast carries the transcript tail. A finished item
 * already carries its own text, so clients append it themselves; the tail rides
 * along only where the transcript needs re-establishing wholesale — the end of a
 * run, a replaced session, a compaction that rewrote the history.
 */
const TRANSCRIPT_BEARING_EVENTS = new Set<RuntimeEvent["type"]>([
  "run.settled",
  "session.replaced",
  "runtime.error",
  "compaction.completed",
]);

/**
 * How much of a transcript rides along with a broadcast session view. Enough to
 * render a conversation on arrival, bounded so the payload never grows with the
 * length of the session; older history comes from `session.transcript`.
 */
const SESSION_VIEW_TAIL_MESSAGES = 200;

/** Largest transcript page one `session.transcript` command may return. */
const MAX_TRANSCRIPT_PAGE = 500;

/**
 * Largest slice of one message `session.message` may return. It matches the
 * daemon's per-string publishing ceiling, so a slice is never cut a second time
 * on its way out — a client asking for a long message pages through it instead.
 */
const MAX_MESSAGE_SLICE = MAX_PUBLISHED_STRING_CHARS;
/** Saved versions kept for updates still being streamed. One call is normal; a few cover parallel calls. */
const DRAFT_BASE_CACHE = 4;

export class AgentRunBudgetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentRunBudgetError";
  }
}

export class AgentApplication implements AgentSessionHost {
  readonly #createRuntime: () => Promise<AgentRuntimePort>;
  #loadedRuntime: AgentRuntimePort | undefined;
  #loadingRuntime: Promise<AgentRuntimePort> | undefined;
  readonly #kernel: KernelLoop;
  readonly #approvals: ApprovalService;
  readonly #notifications: Pick<NotificationService, "list">;
  readonly #sessionCatalog: SessionCatalog;
  readonly #sessionTemplate: Omit<AgentSessionSpec, "sessionId">;
  readonly #loadContextFiles: AgentApplicationOptions["loadContextFiles"];
  readonly #modelConfigured: boolean;
  readonly #builtinTools: readonly BuiltinToolSummary[];
  readonly #onShutdownRequested: (() => void) | undefined;
  readonly #clock: () => Date;
  readonly #idFactory: () => string;
  readonly #onError: (error: Error) => void;
  readonly #sessions = new Set<SessionId>();
  readonly #rootSessions = new Map<SessionId, RootSessionMetadata>();
  /**
   * Listed root sessions whose runtime is not loaded, with the view clients were
   * given. Opening one, or sending it a message, loads it.
   */
  readonly #dormant = new Map<SessionId, SessionView>();
  readonly #childTranscripts = new Map<SessionId, { path: string; closed: boolean }>();
  readonly #deletingSessions = new Set<SessionId>();
  readonly #unsubscribers = new Map<SessionId, () => void>();
  readonly #sessionTails = new Map<SessionId, Promise<void>>();
  #automation: AutomationControl | undefined;
  #articles: ArticleStore | undefined;
  /** The saved version each streaming `update` revises, by tool call. */
  readonly #draftBases = new Map<string, { id: string; version: number; text: string }>();
  #agents: AgentControl | undefined;
  #mcp: McpControl | undefined;
  #resources: ResourceControl | undefined;

  constructor(options: AgentApplicationOptions) {
    const runtime = options.runtime;
    this.#createRuntime = typeof runtime === "function" ? runtime : () => Promise.resolve(runtime);
    this.#loadedRuntime = typeof runtime === "function" ? undefined : runtime;
    this.#kernel = options.kernel;
    this.#approvals = options.approvals;
    this.#notifications = options.notifications;
    this.#sessionCatalog = options.sessionCatalog;
    this.#sessionTemplate = options.sessionTemplate;
    this.#loadContextFiles = options.loadContextFiles;
    this.#modelConfigured = options.modelConfigured;
    this.#builtinTools = options.builtinTools.map((tool) => ({
      name: tool.name,
      ...(tool.label === undefined ? {} : { label: tool.label }),
      ...(tool.description === undefined ? {} : { description: tool.description }),
    }));
    this.#onShutdownRequested = options.onShutdownRequested;
    this.#articles = options.articles;
    this.#clock = options.clock ?? (() => new Date());
    this.#idFactory = options.idFactory ?? randomUUID;
    this.#onError = options.onError ?? (() => undefined);
  }

  async handleCommand(command: CommandEnvelope): Promise<unknown> {
    switch (command.type) {
      case "status.get":
        exactPayload(command.payload, [], command.type);
        return boundSnapshotTranscripts(this.#kernel.snapshot());
      case "session.snapshot": {
        const payload = exactPayload(command.payload, ["interruptedOnly"], command.type);
        const interruptedOnly = payload["interruptedOnly"];
        if (interruptedOnly !== undefined && typeof interruptedOnly !== "boolean") throw new Error("payload.interruptedOnly must be boolean");
        const sessionId = requiredSessionId(command);
        if (!this.#sessions.has(sessionId)) return null;
        const requests = await this.#runtime.interruptedRequests?.(sessionId) ?? [];
        if (!this.#sessions.has(sessionId)) return null;
        const view = interruptedOnly ? undefined : this.#view(sessionId);
        return interruptedOnly ? { interruptedRequests: requests }
          : requests.length ? { ...view, interruptedRequests: requests } : view;
      }
      case "session.interrupted.dismiss": {
        const payload = exactPayload(command.payload, ["id"], command.type);
        const id = nonEmptyString(payload["id"], "payload.id");
        const sessionId = requiredSessionId(command);
        return this.#serializeSession(sessionId, async () => {
          this.#assertRootSession(sessionId);
          const dismissed = await this.#runtime.dismissInterruptedRequest?.(sessionId, id) ?? false;
          if (dismissed) await this.#publishSnapshot(this.#view(sessionId));
          return { dismissed };
        });
      }
      case "session.transcript": {
        // Broadcasts carry only a bounded tail, so scrolling back through a long
        // conversation asks for the range it needs instead of making every
        // client pay for the whole history on every update.
        const payload = exactPayload(command.payload, ["from", "limit"], command.type);
        const sessionId = requiredSessionId(command);
        if (!this.#sessions.has(sessionId)) return null;
        const limit = optionalBoundedIndex(payload["limit"], "payload.limit", MAX_TRANSCRIPT_PAGE) ?? MAX_TRANSCRIPT_PAGE;
        const from = optionalBoundedIndex(payload["from"], "payload.from");
        const page = this.#runtime.transcript(sessionId, { limit, ...(from === undefined ? {} : { from }) });
        // A page of long tool output can outgrow a frame. Its oldest messages
        // are dropped and `from` moves with them, so the client asks again for
        // what it is still missing instead of filing the page under the wrong
        // positions.
        const window = boundTranscriptWindow({ messageOffset: page.from, messages: page.messages });
        return { sessionId, from: window.messageOffset, count: page.count, messages: window.messages };
      }
      case "session.message": {
        // A message longer than the publishing ceiling reaches clients cut, with
        // a marker saying so. This returns the original in slices, so the reader
        // can ask for the whole of one message without every broadcast paying
        // for the possibility.
        const payload = exactPayload(command.payload, ["id", "index", "offset", "limit"], command.type);
        const sessionId = requiredSessionId(command);
        if (!this.#sessions.has(sessionId)) return null;
        const id = optionalIdentifier(payload["id"], "payload.id");
        const index = optionalBoundedIndex(payload["index"], "payload.index");
        if (id === undefined && index === undefined) {
          throw new CommandError("invalid_payload", "payload.id or payload.index is required");
        }
        const limit = optionalBoundedIndex(payload["limit"], "payload.limit", MAX_MESSAGE_SLICE) ?? MAX_MESSAGE_SLICE;
        const offset = optionalBoundedIndex(payload["offset"], "payload.offset");
        const slice = this.#runtime.transcriptMessage(sessionId, {
          ...(id === undefined ? {} : { id }),
          ...(index === undefined ? {} : { index }),
          ...(offset === undefined ? {} : { offset }),
          limit,
        });
        return { sessionId, ...slice };
      }
      case "session.open": {
        // A listed session that is not loaded yet loads here; one already loaded is returned as is.
        exactPayload(command.payload, [], command.type);
        const sessionId = requiredSessionId(command);
        return this.#serializeSession(sessionId, async () => {
          if (this.#deletingSessions.has(sessionId)) throw new CommandError("session_busy", `Session is being deleted: ${sessionId}`);
          if (!this.#sessions.has(sessionId) && !this.#sessionCatalog.get(sessionId)) {
            throw new CommandError("session_not_found", `Root session does not exist: ${sessionId}`);
          }
          await this.#ensureRootSession(sessionId);
          return this.#view(sessionId);
        });
      }
      case "session.create": {
        const payload = exactPayload(command.payload, ["title"], command.type);
        const title = optionalSessionTitle(payload["title"], "payload.title");
        const sessionId = generatedRootSessionId(this.#idFactory());
        return this.#serializeSession(sessionId, async () => {
          await this.#createRootSession(sessionId, title);
          return this.#view(sessionId);
        });
      }
      case "session.rename":
      case "session.pin": {
        const sessionId = requiredSessionId(command);
        this.#assertSavedRootSession(sessionId);
        if (this.#deletingSessions.has(sessionId)) throw new CommandError("session_busy", `Session is being deleted: ${sessionId}`);
        const change = command.type === "session.rename"
          ? { title: sessionTitle(exactPayload(command.payload, ["title"], command.type)["title"], "payload.title"), source: "user" as const }
          : { pinned: booleanValue(exactPayload(command.payload, ["pinned"], command.type)["pinned"], "payload.pinned") };
        // Catalog mutations are serialized independently of the model work.
        const record = await this.#sessionCatalog.updateMetadata(sessionId, change);
        if (!record) throw new CommandError("session_not_found", `Session is not in the persistent catalog: ${sessionId}`);
        await this.#publishRootSession(sessionId);
        return rootMetadata(record);
      }
      case "session.context-window": {
        const sessionId = requiredSessionId(command);
        this.#assertSavedRootSession(sessionId);
        if (this.#deletingSessions.has(sessionId)) throw new CommandError("session_busy", `Session is being deleted: ${sessionId}`);
        const raw = exactPayload(command.payload, ["tokens"], command.type)["tokens"];
        const tokens = raw === null ? null : contextWindowValue(raw, "payload.tokens");
        const record = await this.#sessionCatalog.updateMetadata(sessionId, { contextWindow: tokens });
        if (!record) throw new CommandError("session_not_found", `Session is not in the persistent catalog: ${sessionId}`);
        // Child tasks under this conversation follow its cap, so refresh them too.
        const children = (this.#agents?.list() ?? []).filter((agent) => agent.rootId === sessionId).map((agent) => agent.sessionId);
        await this.#publishRootSession(sessionId);
        for (const id of children) {
          if (this.#sessions.has(id)) await this.#publishSnapshot(this.#view(id));
        }
        return rootMetadata(record);
      }
      case "session.memory.init": {
        exactPayload(command.payload, [], command.type);
        const sessionId = requiredSessionId(command);
        return this.#serializeSession(sessionId, async () => {
          if (this.#deletingSessions.has(sessionId)) throw new CommandError("session_busy", `Session is being deleted: ${sessionId}`);
          const directory = await this.#sessionCatalog.initializeNotes(sessionId);
          if (!directory) throw new CommandError("session_not_found", `Session is not in the persistent catalog: ${sessionId}`);
          return { directory };
        });
      }
      case "session.delete": {
        exactPayload(command.payload, [], command.type);
        const sessionId = requiredSessionId(command);
        if (this.#deletingSessions.has(sessionId)) {
          throw new CommandError("session_busy", `Session is already being deleted: ${sessionId}`);
        }
        // Reserve deletion before queueing it. A child finishing during
        // cancellation must not wait to deliver its result on the parent's queue.
        this.#deletingSessions.add(sessionId);
        try {
          return await this.#serializeSession(sessionId, async () => this.#deleteRootSession(sessionId));
        } finally {
          this.#deletingSessions.delete(sessionId);
          if (this.#sessions.has(sessionId)) await this.#agents?.sessionAvailable(sessionId);
        }
      }
      case "session.prompt": {
        const payload = exactPayload(command.payload, ["text", "mode"], command.type);
        const text = nonEmptyString(payload["text"], "payload.text");
        const mode = optionalEnum(payload["mode"], ["auto", "prompt", "steer", "follow_up"], "payload.mode") ?? "auto";
        const sessionId = requiredSessionId(command);
        return this.#serializeSession(sessionId, async () => {
          await this.#ensureRootSession(sessionId);
          await this.#sessionCatalog.touch(sessionId, { prompt: text });
          const automaticMode = mode === "auto"
            ? this.#runtime.snapshot(sessionId).status === "running" ? "follow_up" : "prompt"
            : mode;
          const accepted =
            automaticMode === "steer"
              ? await this.#runtime.steer(sessionId, text, command.id, "user")
              : automaticMode === "follow_up"
                ? await this.#runtime.followUp(sessionId, text, command.id, "user")
                : await this.#runtime.prompt(sessionId, text, command.id, "user");
          setImmediate(() => void this.#agents?.sessionAvailable(sessionId));
          return accepted;
        });
      }
      case "session.queue.send-now": {
        const payload = exactPayload(command.payload, ["index"], command.type);
        const index = nonNegativeIntegerValue(payload["index"], "payload.index", 10_000);
        const sessionId = requiredSessionId(command);
        return this.#serializeSession(sessionId, async () => {
          this.#assertRootSession(sessionId);
          return this.#runtime.promoteFollowUp(sessionId, index);
        });
      }
      case "session.queue.cancel": {
        const payload = exactPayload(command.payload, ["mode", "index", "revision"], command.type);
        const mode = optionalEnum(payload["mode"], ["steering", "followUp"], "payload.mode");
        if (!mode) throw new Error("payload.mode is required");
        const index = nonNegativeIntegerValue(payload["index"], "payload.index", 10_000);
        const revision = nonNegativeIntegerValue(payload["revision"], "payload.revision", Number.MAX_SAFE_INTEGER);
        const sessionId = requiredSessionId(command);
        this.#assertRootSession(sessionId);
        // Cancellation must not wait behind a long manual compact command.
        // The runtime validates and removes the entry before its first await.
        return this.#runtime.cancelQueued(sessionId, mode, index, revision);
      }
      case "session.prompt.cancel": {
        const payload = exactPayload(command.payload, ["commandId"], command.type);
        const commandId = nonEmptyString(payload["commandId"], "payload.commandId");
        const sessionId = requiredSessionId(command);
        const reason = "CLI interrupted";
        return this.#serializeSession(sessionId, async () => {
          this.#assertRootSession(sessionId);
          const cancellation = await this.#runtime.cancelPrompt(sessionId, commandId, reason);
          if (cancellation.status === "aborted") {
            // Child agents are scoped to the session and may belong to a
            // different prompt. Only the session-wide Stop ends them all.
            await Promise.all([cancellation.completed, this.#approvals.cancelSession(sessionId)]);
          }
          return { status: cancellation.status };
        });
      }
      case "session.abort": {
        const payload = exactPayload(command.payload, ["reason"], command.type);
        const reason = optionalString(payload["reason"], "payload.reason") ?? "user requested abort";
        const sessionId = requiredSessionId(command);
        // A manual compaction holds this session's lock while the model writes
        // the summary. Stop has to reach it now, not after the summary it is
        // meant to cancel; the serialized abort below then finds nothing left.
        if (this.#sessions.has(sessionId) && (this.#runtime.snapshot(sessionId).compaction?.status === "running"
          || this.#runtime.isAdmittingPrompt?.(sessionId))) {
          await this.#runtime.abort(sessionId, reason, true);
        }
        return this.#serializeSession(sessionId, async () => {
          this.#assertSession(sessionId);
          await this.#stopDependents(sessionId, reason);
          await this.#runtime.abort(sessionId, reason, true);
          return { aborted: true };
        });
      }
      case "session.compact": {
        const payload = exactPayload(command.payload, ["instructions"], command.type);
        const instructions = optionalString(payload["instructions"], "payload.instructions");
        const sessionId = requiredSessionId(command);
        return this.#serializeSession(sessionId, async () => {
          this.#assertSession(sessionId);
          if (instructions === undefined) await this.#runtime.compact(sessionId);
          else await this.#runtime.compact(sessionId, instructions);
          return { compacted: true };
        });
      }
      case "approval.resolve": {
        const payload = exactPayload(command.payload, ["approvalId", "approved", "scope"], command.type);
        const approvalId = nonEmptyString(payload["approvalId"], "payload.approvalId");
        const approved = booleanValue(payload["approved"], "payload.approved");
        const scope = optionalEnum(payload["scope"], ["once", "session", "job"], "payload.scope") ?? "once";
        return this.#approvals.resolve(approvalId, { approved, scope, actor: command.clientId });
      }
      case "jobs.list":
        exactPayload(command.payload, [], command.type);
        return this.#requireAutomation().listJobs();
      case "runs.list":
        exactPayload(command.payload, [], command.type);
        return this.#requireAutomation().listRuns();
      case "notifications.list":
        exactPayload(command.payload, [], command.type);
        return this.#notifications.list();
      case "agents.list":
        exactPayload(command.payload, [], command.type);
        return this.#requireAgents().list();
      case "agent.messages":
        exactPayload(command.payload, [], command.type);
        return this.#requireAgents().listMessages();
      case "agent.spawn": {
        const payload = exactPayload(command.payload, ["parentId", "objective", "cwd", "workspaceMode", "budget"], command.type);
        return this.#requireAgents().spawn({
          parentId: optionalString(payload["parentId"], "payload.parentId") ?? "main",
          origin: "user",
          objective: nonEmptyString(payload["objective"], "payload.objective"),
          cwd: optionalString(payload["cwd"], "payload.cwd") ?? this.#sessionTemplate.cwd,
          workspaceMode: requiredEnum(payload["workspaceMode"], ["shared-read", "shared-write"], "payload.workspaceMode"),
          budget: parseRunBudget(payload["budget"], "payload.budget"),
        });
      }
      case "agent.send": {
        const payload = exactPayload(command.payload, ["agentId", "message", "mode"], command.type);
        return this.#requireAgents().send({
          senderId: "user",
          recipientId: nonEmptyString(payload["agentId"], "payload.agentId"),
          text: nonEmptyString(payload["message"], "payload.message"),
          mode: requiredEnum(payload["mode"], ["steer", "follow_up", "next"], "payload.mode"),
          priority: "high",
        });
      }
      case "agent.join": {
        const payload = exactPayload(command.payload, ["agentIds", "timeoutMs"], command.type);
        return this.#requireAgents().join(
          stringArray(payload["agentIds"], "payload.agentIds", 32),
          positiveIntegerValue(payload["timeoutMs"], "payload.timeoutMs", 600_000),
        );
      }
      case "agent.cancel": {
        const payload = exactPayload(command.payload, ["agentId", "reason"], command.type);
        return this.#requireAgents().cancel(
          nonEmptyString(payload["agentId"], "payload.agentId"),
          optionalString(payload["reason"], "payload.reason"),
        );
      }
      case "agent.delete": {
        const payload = exactPayload(command.payload, ["agentId"], command.type);
        const agentId = nonEmptyString(payload["agentId"], "payload.agentId");
        try {
          return await this.#requireAgents().delete(agentId);
        } catch (error) {
          if (error instanceof AgentDeleteError) throw new CommandError(error.code, error.message);
          throw error;
        }
      }
      case "mcp.servers":
        exactPayload(command.payload, [], command.type);
        return this.#requireMcp().listServers();
      case "tools.list":
        exactPayload(command.payload, [], command.type);
        // Fixed tools, not MCP ones: these are what this build ships with, and
        // they exist whether or not any server has been discovered.
        return this.#builtinTools.map((tool) => ({ ...tool }));
      case "mcp.tools":
        exactPayload(command.payload, [], command.type);
        return this.#requireMcp().listTools();
      case "mcp.discover": {
        const payload = exactPayload(command.payload, ["serverId"], command.type);
        return this.#requireMcp().discover(nonEmptyString(payload["serverId"], "payload.serverId"));
      }
      case "mcp.ping": {
        const payload = exactPayload(command.payload, ["serverId"], command.type);
        return this.#requireMcp().ping(nonEmptyString(payload["serverId"], "payload.serverId"));
      }
      case "resources.list":
        exactPayload(command.payload, [], command.type);
        return this.#requireResources().list();
      case "skills.list":
        exactPayload(command.payload, [], command.type);
        return this.#requireResources().list().filter((entry) => entry.record.kind === "skill");
      case "skills.catalog":
        exactPayload(command.payload, [], command.type);
        // Every skill a new session is offered, whatever its source, and the
        // ones that were found but not offered with the reason.
        return this.#requireResources().skillCatalog();
      case "plugins.list":
        exactPayload(command.payload, [], command.type);
        return this.#requireResources().list().filter((entry) => entry.record.kind === "host-plugin");
      case "resources.inspect": {
        const payload = exactPayload(command.payload, ["stagingPath"], command.type);
        return this.#requireResources().inspect(nonEmptyString(payload["stagingPath"], "payload.stagingPath"));
      }
      case "resources.install": {
        const payload = exactPayload(command.payload, ["stagingPath", "expectedDigest"], command.type);
        return this.#requireResources().install(
          nonEmptyString(payload["stagingPath"], "payload.stagingPath"),
          sha256Value(payload["expectedDigest"], "payload.expectedDigest"),
        );
      }
      case "resources.disable": {
        const payload = exactPayload(command.payload, ["kind", "name", "expectedDigest"], command.type);
        return this.#requireResources().disable(
          requiredEnum(payload["kind"], ["skill", "host-plugin"], "payload.kind"),
          nonEmptyString(payload["name"], "payload.name"),
          sha256Value(payload["expectedDigest"], "payload.expectedDigest"),
        );
      }
      case "job.put": {
        const payload = exactPayload(command.payload, ["job", "expectedSha256"], command.type);
        return this.#requireAutomation().putJob(
          payload["job"],
          nullableSha256(payload["expectedSha256"], "payload.expectedSha256"),
        );
      }
      case "job.run": {
        const payload = exactPayload(command.payload, ["jobId"], command.type);
        return this.#requireAutomation().triggerJob(nonEmptyString(payload["jobId"], "payload.jobId"), this.#clock(), "user");
      }
      case "run.cancel": {
        const payload = exactPayload(command.payload, ["runId", "reason"], command.type);
        return this.#requireAutomation().cancel(
          nonEmptyString(payload["runId"], "payload.runId"),
          optionalString(payload["reason"], "payload.reason"),
        );
      }
      case "daemon.shutdown":
        exactPayload(command.payload, [], command.type);
        this.#onShutdownRequested?.();
        return { draining: true };
      case "article.list": {
        exactPayload(command.payload, [], command.type);
        const sessionId = requiredSessionId(command);
        return { articles: await this.#requireArticles().list(sessionId) };
      }
      case "article.get": {
        const payload = exactPayload(command.payload, ["id", "version", "offset", "limit"], command.type);
        const sessionId = requiredSessionId(command);
        const version = optionalBoundedIndex(payload["version"], "payload.version", 100);
        const offset = optionalBoundedIndex(payload["offset"], "payload.offset");
        const limit = optionalBoundedIndex(payload["limit"], "payload.limit", MAX_MESSAGE_SLICE) ?? MAX_MESSAGE_SLICE;
        const document = await this.#requireArticles().read({
          sessionId,
          id: nonEmptyString(payload["id"], "payload.id"),
          ...(version === undefined || version < 1 ? {} : { version }),
          ...(offset === undefined ? {} : { offset }),
          limit,
        });
        return document ?? null;
      }
      case "article.preview": {
        const payload = exactPayload(command.payload, ["toolCallId", "offset", "limit"], command.type);
        const sessionId = requiredSessionId(command);
        const toolCallId = nonEmptyString(payload["toolCallId"], "payload.toolCallId");
        const draft = this.#loadedRuntime?.articlePreview?.(toolCallId);
        if (!draft || draft.sessionId !== sessionId) return null;
        const offset = optionalBoundedIndex(payload["offset"], "payload.offset") ?? 0;
        const limit = optionalBoundedIndex(payload["limit"], "payload.limit", MAX_MESSAGE_SLICE) ?? MAX_MESSAGE_SLICE;
        const body = await this.#draftBody(draft);
        if (!body) return null;
        const start = Math.min(Math.max(0, offset), body.text.length);
        return {
          toolCallId: draft.toolCallId,
          ...(draft.title === undefined ? {} : { title: draft.title }),
          ...(draft.articleId === undefined ? {} : { articleId: draft.articleId }),
          whole: body.whole,
          ...(body.baseVersion === undefined ? {} : { baseVersion: body.baseVersion }),
          ...(body.whole ? { edits: body.edits } : {}),
          offset: start,
          length: body.text.length,
          text: body.text.slice(start, start + limit),
        };
      }
      default:
        throw new CommandError("unknown_command", `Unknown command type: ${command.type}`);
    }
  }

  /**
   * What the panel shows for a draft. A full draft is the start of the next
   * version and goes out as written. Edits are applied to the version they
   * revise, so what goes out is that whole document as it will read (`whole`).
   * An update also names the version it starts from, so a panel showing
   * something else can put that version up first and draw the draft over it.
   */
  async #draftBody(draft: ArticleDraftView): Promise<{ text: string; whole: boolean; baseVersion?: number; edits: number } | undefined> {
    const base = draft.action === "update" && draft.articleId !== undefined
      ? await this.#draftBase(draft.toolCallId, draft.sessionId, draft.articleId)
      : undefined;
    const edits = draft.edits ?? [];
    if (draft.action === "create" || (draft.content !== undefined && edits.length === 0)) {
      return { text: draft.content ?? "", whole: false, edits: 0, ...(base ? { baseVersion: base.version } : {}) };
    }
    if (!base) return undefined;
    const preview = previewArticleEdits(draft.content ?? base.text, edits, draft.editOpen === true);
    return { text: preview.text, whole: true, baseVersion: base.version, edits: preview.applied };
  }

  /**
   * The saved version an update revises. Tools run only after the model stops
   * streaming, so it cannot change under a call still being written and one
   * read serves every preview of that call.
   */
  async #draftBase(toolCallId: string, sessionId: SessionId, id: string): Promise<{ version: number; text: string } | undefined> {
    const cached = this.#draftBases.get(toolCallId);
    if (cached?.id === id) return cached;
    const document = await this.#requireArticles().read({ sessionId, id, limit: MAX_ARTICLE_CHARS });
    if (!document) return undefined;
    const base = { id, version: document.version, text: document.text };
    this.#draftBases.set(toolCallId, base);
    while (this.#draftBases.size > DRAFT_BASE_CACHE) {
      const oldest = this.#draftBases.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.#draftBases.delete(oldest);
    }
    return base;
  }

  #requireArticles(): ArticleStore {
    if (!this.#articles) throw new CommandError("unavailable", "Article store is not configured");
    return this.#articles;
  }

  setAutomation(automation: AutomationControl): void {
    if (this.#automation) throw new Error("Automation control is already configured");
    this.#automation = automation;
  }

  setAgents(agents: AgentControl): void {
    if (this.#agents) throw new Error("Agent control is already configured");
    this.#agents = agents;
    for (const sessionId of this.#rootSessions.keys()) {
      agents.registerRoot({ id: sessionId, agentPath: [sessionId] });
    }
  }

  /**
   * Reopens the sessions the user is most likely to return to: every pinned one and
   * the RESTORED_ROOT_SESSIONS most recently used. The rest of the newest
   * LISTED_ROOT_SESSIONS are listed without loading, and load when opened. Older
   * ones stay saved; nothing is deleted. Startup cost and the published snapshot so
   * stay bounded however many sessions the catalog holds.
   */
  async restoreRootSessions(): Promise<Error[]> {
    const failures: Error[] = [];
    const ranked = this.#sessionCatalog.list().sort(recentFirst);
    const pinned = ranked.filter((record) => record.pinned === true);
    const unpinned = ranked.filter((record) => record.pinned !== true);
    const restored = [...pinned, ...unpinned.slice(0, RESTORED_ROOT_SESSIONS)];
    for (const record of restored) {
      try {
        await this.#serializeSession(record.id, async () => this.#resumeRootSession(record));
      } catch (error) {
        const failure = toError(error);
        failures.push(failure);
        this.#onError(failure);
      }
    }
    const listed = Math.max(0, LISTED_ROOT_SESSIONS - restored.length);
    for (const record of unpinned.slice(RESTORED_ROOT_SESSIONS, RESTORED_ROOT_SESSIONS + listed)) {
      if (this.#sessions.has(record.id)) continue;
      await this.#publishDormant(this.#dormantView(record));
    }
    return failures;
  }

  setMcp(mcp: McpControl): void {
    if (this.#mcp) throw new Error("MCP control is already configured");
    this.#mcp = mcp;
  }

  setResources(resources: ResourceControl): void {
    if (this.#resources) throw new Error("Resource control is already configured");
    this.#resources = resources;
  }

  /**
   * Runs an automation prompt. A scheduled job's run works in a new root session that
   * stays listed for the user: they can read it, continue it, pin it or delete it. It
   * compacts its context like any other session, so a job needs no token budget; one it
   * does set still ends the run when exceeded. A run without a job, such as the BOOT
   * checklist, keeps a temporary session that closes when the run ends.
   */
  executeAgentRun(run: RunRecord, signal: AbortSignal): Promise<SessionView> {
    const activity = run.activity;
    if (activity.kind !== "agent") throw new Error(`Run ${run.id} is not an agent activity`);
    const sessionId = runSessionId(run);
    return sessionId === undefined
      ? this.#executeTemporaryRun(run, activity, signal)
      : this.#executeScheduledRun(run, activity, sessionId, signal);
  }

  #executeTemporaryRun(run: RunRecord, activity: AgentRunActivity, signal: AbortSignal): Promise<SessionView> {
    const sessionId = `run:${run.id}`;
    return this.#serializeSession(sessionId, async () => {
      const agentPath = ["automation", run.jobId ?? run.source, run.id];
      this.#agents?.registerRoot({
        id: sessionId,
        ...(run.budget === undefined ? {} : { budget: run.budget }),
        ...(run.jobId === undefined ? {} : { jobId: run.jobId }),
        agentPath,
      });
      const stop = this.#runStopper(sessionId);
      const removeAbort = onAbort(signal, () => void stop.abort("automation run aborted"));
      let budget: RunBudgetWatch | undefined;
      try {
        await this.#ensureSession(sessionId, activity.cwd, runAuthorization(run, agentPath));
        budget = this.#watchRunBudget(sessionId, run.budget, (reason) => void stop.abort(reason));
        throwIfAborted(signal);
        await this.#runtime.prompt(sessionId, activity.prompt);
        await this.#runtime.waitForIdle(sessionId);
        budget.throwIfExceeded();
        throwIfAborted(signal);
        return this.#view(sessionId);
      } finally {
        removeAbort();
        budget?.stop();
        await stop.settled();
        await this.#agents?.cancelChildren(sessionId, `automation run ${run.id} stopped`).catch(() => undefined);
        await this.#disposeSession(sessionId);
        this.#agents?.unregisterRoot(sessionId);
      }
    });
  }

  async #executeScheduledRun(
    run: RunRecord,
    activity: AgentRunActivity,
    sessionId: SessionId,
    signal: AbortSignal,
  ): Promise<SessionView> {
    const jobId = run.jobId;
    if (jobId === undefined) throw new Error(`Run ${run.id} has no scheduled job`);
    const stop = this.#runStopper(sessionId);
    const removeAbort = onAbort(signal, () => void stop.abort("automation run aborted"));
    let budget: RunBudgetWatch | undefined;
    let opened = false;
    try {
      await this.#serializeSession(sessionId, async () => {
        throwIfAborted(signal);
        await this.#openScheduledSession(sessionId, run, jobId, activity);
        opened = true;
        budget = this.#watchRunBudget(sessionId, run.budget, (reason) => void stop.abort(reason));
        await this.#runtime.prompt(sessionId, activity.prompt);
      });
      void this.#pruneScheduledSessions(sessionId).catch((error: unknown) => this.#onError(toError(error)));
      // Not under the session lock: the user may open the session, send it a
      // message or stop it while the run is working.
      await this.#runtime.waitForIdle(sessionId).catch((error: unknown) => {
        // Deleting the session ends the run; that is reported below.
        if (this.#sessions.has(sessionId)) throw error;
      });
      if (!this.#sessions.has(sessionId)) throw new Error(`Session ${sessionId} was deleted before the run finished`);
      budget?.throwIfExceeded();
      throwIfAborted(signal);
      return this.#view(sessionId);
    } finally {
      removeAbort();
      budget?.stop();
      await stop.settled();
      if (opened) {
        await this.#agents?.cancelChildren(sessionId, `automation run ${run.id} stopped`).catch(() => undefined);
        // The conversation outlives the run; once nothing is running in it, it
        // continues as an ordinary root session rather than as the job.
        void this.#releaseScheduledSession(sessionId).catch((error: unknown) => this.#onError(toError(error)));
      }
    }
  }

  async #openScheduledSession(sessionId: SessionId, run: RunRecord, jobId: string, activity: AgentRunActivity): Promise<void> {
    if (this.#sessions.has(sessionId) || this.#sessionCatalog.get(sessionId)) {
      throw new Error(`Session ${sessionId} already exists for run ${run.id}`);
    }
    this.#assertModelConfigured();
    const runtime = await this.#readyRuntime();
    const agentPath = ["automation", jobId, run.id];
    const scheduled = { jobId, runId: run.id };
    this.#agents?.registerRoot({
      id: sessionId,
      ...(run.budget === undefined ? {} : { budget: run.budget }),
      jobId,
      agentPath,
    });
    let created = false;
    try {
      const handle = await runtime.create({
        ...await this.#sessionSpec(sessionId),
        cwd: activity.cwd,
        authorization: runAuthorization(run, agentPath),
      });
      created = true;
      const now = this.#clock().toISOString();
      let metadata: RootSessionMetadata = { title: jobId, titleSource: "user", scheduled, createdAt: now, updatedAt: now };
      if (handle.sessionFile) {
        metadata = rootMetadata(await this.#sessionCatalog.add({
          id: sessionId,
          sessionFile: handle.sessionFile,
          cwd: activity.cwd,
          title: jobId,
          scheduled,
        }));
      }
      this.#rootSessions.set(sessionId, metadata);
      await this.#attachSession(sessionId);
    } catch (error) {
      this.#rootSessions.delete(sessionId);
      this.#agents?.unregisterRoot(sessionId);
      if (created) await this.#runtime.dispose(sessionId).catch(() => undefined);
      throw error;
    }
    await this.#unlistOldestDormant();
  }

  /**
   * Ends the run's hold on its session. It stays listed with what it showed, unloaded,
   * and loads as an ordinary root session, without the job's authority, when the user
   * opens it or replies. A message the user already sent it keeps the run's
   * authorization until it settles.
   */
  async #releaseScheduledSession(sessionId: SessionId): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      const released = await this.#serializeSession(sessionId, async () => {
        if (!this.#sessions.has(sessionId)) {
          if (!this.#sessionCatalog.get(sessionId)) this.#agents?.unregisterRoot(sessionId);
          return true;
        }
        if (this.#runtime.snapshot(sessionId).status === "running") return false;
        const record = this.#sessionCatalog.get(sessionId);
        // Without a saved transcript there is nothing to load again, so it closes.
        if (!record) {
          await this.#disposeSession(sessionId);
          this.#agents?.unregisterRoot(sessionId);
          return true;
        }
        const { interruptedRequests: _requests, compaction: _compaction, modelRetry: _retry, ...shown } = this.#view(sessionId);
        const view = this.#dormantView(record, shown);
        this.#dormant.set(sessionId, view);
        await this.#disposeSession(sessionId, view);
        this.#agents?.unregisterRoot(sessionId);
        return true;
      });
      if (released) return;
      await this.#runtime.waitForIdle(sessionId).catch(() => undefined);
      // Waiting again finds the session idle unless the user keeps it busy.
      if (attempt >= 3) await new Promise((resolve) => setTimeout(resolve, 1_000).unref());
    }
  }

  /**
   * Keeps the sessions of scheduled runs within bounds: the newest
   * SCHEDULED_SESSIONS_PER_JOB of each job and SCHEDULED_SESSIONS_TOTAL overall, so a
   * frequent job neither crowds out the user's own sessions nor fills the disk with
   * transcripts. Sessions the user pinned or replied to are theirs and never removed,
   * and one still working is left until a later run. Run records are kept.
   */
  async #pruneScheduledSessions(current: SessionId): Promise<void> {
    const prunable = (record: RootSessionRecord | undefined) =>
      record?.scheduled !== undefined && record.pinned !== true && record.scheduled.replied !== true;
    const newest = this.#sessionCatalog.list()
      .filter((record) => prunable(record))
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id));
    const perJob = new Map<string, number>();
    let total = 0;
    const doomed: SessionId[] = [];
    for (const record of newest) {
      const jobId = record.scheduled?.jobId ?? "";
      const kept = perJob.get(jobId) ?? 0;
      if (record.id !== current && (kept >= SCHEDULED_SESSIONS_PER_JOB || total >= SCHEDULED_SESSIONS_TOTAL)) {
        doomed.push(record.id);
        continue;
      }
      perJob.set(jobId, kept + 1);
      total += 1;
    }
    for (const sessionId of doomed) {
      if (this.#deletingSessions.has(sessionId)) continue;
      this.#deletingSessions.add(sessionId);
      try {
        await this.#serializeSession(sessionId, async () => {
          if (!prunable(this.#sessionCatalog.get(sessionId))) return;
          if (this.#sessions.has(sessionId) && this.#runtime.snapshot(sessionId).status === "running") return;
          await this.#deleteRootSession(sessionId);
        });
      } catch (error) {
        this.#onError(toError(error));
      } finally {
        this.#deletingSessions.delete(sessionId);
      }
    }
  }

  /** Stops a run's session once, whether the signal, a budget or both ask. */
  #runStopper(sessionId: SessionId): { abort(reason: string): Promise<void>; settled(): Promise<void> } {
    let task: Promise<void> | undefined;
    return {
      abort: (reason) => {
        task ??= Promise.allSettled([
          this.#approvals.cancelSession(sessionId),
          this.#loadedRuntime?.abort(sessionId, reason),
        ]).then(() => undefined);
        return task;
      },
      settled: async () => {
        if (task) await task;
      },
    };
  }

  #watchRunBudget(sessionId: SessionId, budget: RunBudget | undefined, exceeded: (reason: string) => void): RunBudgetWatch {
    if (budget === undefined) return { stop: () => undefined, throwIfExceeded: () => undefined };
    let turns = 0;
    let toolCalls = 0;
    let violation: AgentRunBudgetError | undefined;
    const current = () => {
      const usage = this.#runtime.snapshot(sessionId).usage;
      return budgetViolation(budget, { turns, toolCalls, input: usage.input, output: usage.output, cost: usage.costUsd });
    };
    const unsubscribe = this.#runtime.subscribe(sessionId, (event) => {
      if (event.type === "run.started") turns += 1;
      if (event.type === "tool.started") toolCalls += 1;
      const reason = current();
      if (!reason || violation) return;
      violation = new AgentRunBudgetError(reason);
      exceeded(reason);
    });
    return {
      stop: unsubscribe,
      throwIfExceeded: () => {
        if (violation) throw violation;
        const reason = current();
        if (reason) throw new AgentRunBudgetError(reason);
      },
    };
  }

  agentForkPoint(sessionId: string): SessionForkPoint | undefined {
    if (!this.hasAgentSession(sessionId)) return undefined;
    return this.#loadedRuntime?.forkPoint?.(sessionId);
  }

  async createAgentSession(
    sessionId: string,
    cwd: string,
    authorization: NonNullable<AgentSessionSpec["authorization"]>,
    fork?: SessionForkPoint,
  ): Promise<{ forked: boolean }> {
    let forked = false;
    await this.#serializeSession(sessionId, async () => {
      // A parent closed since the spawn leaves nothing to copy: the task starts fresh.
      const forkFrom = fork && this.hasAgentSession(fork.sessionId) ? fork : undefined;
      const handle = await this.#ensureSession(sessionId, cwd, authorization, forkFrom);
      forked = handle?.forkedFrom !== undefined;
      const { sessionFile } = this.#runtime.snapshot(sessionId);
      if (sessionFile) {
        const path = await this.#sessionCatalog.resolveTranscript(sessionFile);
        this.#childTranscripts.set(sessionId, { path, closed: false });
      }
    });
    return { forked };
  }

  hasAgentSession(sessionId: string): boolean {
    return this.#sessions.has(sessionId) && !this.#deletingSessions.has(sessionId);
  }

  async startAgentPrompt(sessionId: string, text: string): Promise<void> {
    await this.#serializeSession(sessionId, async () => {
      this.#assertSession(sessionId);
      await this.#runtime.prompt(sessionId, text);
    });
    await this.#agents?.sessionAvailable(sessionId);
  }

  async sendAgentMessage(sessionId: string, text: string, mode: AgentMessageMode): Promise<void> {
    await this.#serializeSession(sessionId, async () => {
      this.#assertSession(sessionId);
      if (mode === "steer") await this.#runtime.steer(sessionId, text);
      else if (mode === "follow_up") await this.#runtime.followUp(sessionId, text);
      else if (this.#runtime.snapshot(sessionId).status === "running") await this.#runtime.followUp(sessionId, text);
      else await this.#runtime.prompt(sessionId, text);
    });
  }

  async waitForAgentIdle(sessionId: string): Promise<void> {
    this.#assertSession(sessionId);
    await this.#runtime.waitForIdle(sessionId);
  }

  async abortAgentSession(sessionId: string, reason: string): Promise<void> {
    if (!this.#sessions.has(sessionId)) return;
    await this.#stopDependents(sessionId, reason);
    await this.#runtime.abort(sessionId, reason);
  }

  async #stopDependents(sessionId: SessionId, reason: string): Promise<void> {
    await this.#approvals.cancelSession(sessionId);
    await this.#agents?.cancelChildren(this.#agents.parentIdForSession(sessionId), reason);
  }

  snapshotAgentSession(sessionId: string): SessionView {
    this.#assertSession(sessionId);
    return this.#view(sessionId);
  }

  subscribeAgentSession(sessionId: string, sink: (event: RuntimeEvent) => void): () => void {
    this.#assertSession(sessionId);
    return this.#runtime.subscribe(sessionId, sink);
  }

  async closeAgentSession(sessionId: string): Promise<void> {
    if (!this.#sessions.has(sessionId)) return;
    // A finished child stays readable in its own session after its runtime
    // closes; deleting the task is what removes the view.
    let retained: SessionView | undefined;
    try {
      retained = retiredView(this.#view(sessionId));
    } catch {
      retained = undefined;
    }
    await this.#disposeSession(sessionId, retained);
    const transcript = this.#childTranscripts.get(sessionId);
    if (transcript) transcript.closed = true;
  }

  async deleteAgentSession(sessionId: string): Promise<void> {
    await this.#serializeSession(sessionId, async () => {
      if (this.#sessions.has(sessionId)) throw new Error("Child task session is still attached");
      const transcript = this.#childTranscripts.get(sessionId);
      if (!transcript) return;
      if (!transcript.closed) throw new Error("Child task transcript is still open");
      if ([...this.#childTranscripts].some(([owner, other]) => owner !== sessionId && other.path === transcript.path)) {
        throw new Error("Child task transcript is shared with another task");
      }
      await this.#sessionCatalog.removeChildTranscript(transcript.path);
      this.#childTranscripts.delete(sessionId);
    });
  }

  async dispose(): Promise<void> {
    await Promise.allSettled([...this.#sessionTails.values()]);
    await Promise.all([...this.#sessions].map(async (sessionId) => this.#disposeSession(sessionId)));
    await this.#sessionCatalog.idle();
  }

  async #ensureSession(
    sessionId: SessionId,
    cwd?: string,
    authorization?: AgentSessionSpec["authorization"],
    forkFrom?: SessionForkPoint,
  ): Promise<AgentHandle | undefined> {
    if (this.#sessions.has(sessionId)) return undefined;
    this.#assertModelConfigured();
    const runtime = await this.#readyRuntime();
    const handle = await runtime.create({
      ...await this.#sessionSpec(sessionId),
      ...(cwd === undefined ? {} : { cwd }),
      ...(authorization === undefined ? {} : { authorization }),
      ...(forkFrom === undefined ? {} : { forkFrom }),
    });
    await this.#attachSession(sessionId);
    return handle;
  }

  async #ensureRootSession(sessionId: SessionId): Promise<void> {
    if (this.#sessions.has(sessionId)) {
      this.#assertRootSession(sessionId);
      return;
    }
    const record = this.#sessionCatalog.get(sessionId);
    if (record) {
      await this.#resumeRootSession(record);
      return;
    }
    if (sessionId !== "main") {
      throw new CommandError("session_not_found", `Root session does not exist: ${sessionId}`);
    }
    await this.#createRootSession(sessionId);
  }

  async #createRootSession(sessionId: SessionId, title?: string): Promise<void> {
    if (this.#sessions.has(sessionId) || this.#sessionCatalog.get(sessionId)) {
      throw new CommandError("session_exists", `Root session already exists: ${sessionId}`);
    }
    this.#assertModelConfigured();
    const runtime = await this.#readyRuntime();
    const handle = await runtime.create(await this.#sessionSpec(sessionId));
    let rootRegistered = false;
    try {
      const now = this.#clock().toISOString();
      let metadata: RootSessionMetadata = {
        title: title ?? (sessionId === "main" ? "Main session" : "New session"),
        titleSource: title === undefined ? "default" : "user",
        createdAt: now,
        updatedAt: now,
      };
      if (handle.sessionFile) {
        metadata = rootMetadata(await this.#sessionCatalog.add({
          id: sessionId,
          sessionFile: handle.sessionFile,
          cwd: this.#sessionTemplate.cwd,
          ...(title === undefined ? {} : { title }),
        }));
      }
      this.#rootSessions.set(sessionId, metadata);
      this.#agents?.registerRoot({ id: sessionId, agentPath: [sessionId] });
      rootRegistered = Boolean(this.#agents);
      await this.#attachSession(sessionId);
    } catch (error) {
      this.#rootSessions.delete(sessionId);
      if (rootRegistered) this.#agents?.unregisterRoot(sessionId);
      await this.#runtime.dispose(sessionId).catch(() => undefined);
      throw error;
    }
    await this.#unlistOldestDormant();
  }

  /**
   * Removes a root session for good: any run is stopped, the runtime session is
   * disposed, the catalog entry is dropped and the transcript is deleted.
   *
   * A record that exists only in the catalog is deleted the same way, so a
   * client can clear history the daemon never restored — and so a session whose
   * restore failed can still be cleaned up. Child agents belonging to the
   * session are cancelled first, because their transcripts would otherwise keep
   * writing into a session that no longer exists.
   */
  async #deleteRootSession(
    sessionId: SessionId,
  ): Promise<{ deleted: true; sessionId: string; title?: string; transcriptRemoved: boolean }> {
    const attached = this.#sessions.has(sessionId);
    if (attached) this.#assertRootSession(sessionId);
    else if (!this.#sessionCatalog.get(sessionId)) {
      throw new CommandError("session_not_found", `Root session does not exist: ${sessionId}`);
    }

    if (attached) {
      const reason = `root session ${sessionId} deleted`;
      await this.#approvals.cancelSession(sessionId);
      await this.#agents?.cancelChildren(this.#agents.parentIdForSession(sessionId), reason).catch(() => undefined);
      // A running session has to stop before its runtime can be torn down; the
      // abort is best-effort because an already-idle session rejects it.
      await this.#runtime.abort(sessionId, reason).catch(() => undefined);
      await this.#disposeSession(sessionId);
      this.#agents?.unregisterRoot(sessionId);
    }
    const removed = await this.#sessionCatalog.remove(sessionId);
    if (!attached && this.#dormant.delete(sessionId)) {
      await this.#kernel.dispatch({ id: this.#idFactory(), ts: this.#clock().toISOString(), type: "session.closed", sessionId });
    }
    return {
      deleted: true,
      sessionId,
      ...(removed?.record.title === undefined ? {} : { title: removed.record.title }),
      transcriptRemoved: removed?.transcriptRemoved ?? false,
    };
  }

  async #resumeRootSession(record: RootSessionRecord): Promise<void> {
    if (this.#sessions.has(record.id)) return;
    this.#assertModelConfigured();
    const runtime = await this.#readyRuntime();
    await runtime.resume({
      ...await this.#sessionSpec(record.id),
      cwd: record.cwd,
      sessionFile: record.sessionFile,
    });
    let rootRegistered = false;
    try {
      // A rename or pin may have landed while the transcript loaded.
      this.#rootSessions.set(record.id, rootMetadata(this.#sessionCatalog.get(record.id) ?? record));
      this.#agents?.registerRoot({ id: record.id, agentPath: [record.id] });
      rootRegistered = Boolean(this.#agents);
      await this.#attachSession(record.id);
    } catch (error) {
      this.#rootSessions.delete(record.id);
      if (rootRegistered) this.#agents?.unregisterRoot(record.id);
      await this.#runtime.dispose(record.id).catch(() => undefined);
      throw error;
    }
  }

  async #sessionSpec(sessionId: SessionId): Promise<AgentSessionSpec> {
    const spec = { sessionId, ...this.#sessionTemplate };
    if (this.#loadContextFiles) {
      const { files, refreshMemory } = await this.#loadContextFiles();
      spec.contextFiles = files;
      if (refreshMemory) spec.refreshPinnedMemory = refreshMemory;
    }
    return spec;
  }

  get #runtime(): AgentRuntimePort {
    if (!this.#loadedRuntime) throw new Error("Agent runtime has no loaded sessions");
    return this.#loadedRuntime;
  }

  #readyRuntime(): Promise<AgentRuntimePort> {
    if (this.#loadedRuntime) return Promise.resolve(this.#loadedRuntime);
    this.#loadingRuntime ??= this.#createRuntime().then((runtime) => {
      this.#loadedRuntime = runtime;
      return runtime;
    }).finally(() => { this.#loadingRuntime = undefined; });
    return this.#loadingRuntime;
  }

  async #attachSession(sessionId: SessionId): Promise<void> {
    this.#dormant.delete(sessionId);
    this.#sessions.add(sessionId);
    this.#unsubscribers.set(sessionId, this.#runtime.subscribe(sessionId, (event) => this.#onRuntimeEvent(event)));
    await this.#publishSnapshot(this.#view(sessionId));
  }

  #onRuntimeEvent(event: RuntimeEvent): void {
    // Transient events arrive per streamed token. Rebuilding and cloning the
    // whole session for each one makes streaming cost grow with the length of
    // the conversation, which stalls the daemon's event loop on long runs until
    // clients are dropped for falling behind. They carry no snapshot anyway.
    const snapshot = event.transient ? undefined : this.#view(event.sessionId);
    void this.#dispatch({
      id: event.id,
      ts: event.ts,
      ...(event.correlationId === undefined ? {} : { correlationId: event.correlationId }),
      type: "runtime.received",
      event,
      ...(snapshot === undefined ? {} : { snapshot, publishTranscript: TRANSCRIPT_BEARING_EVENTS.has(event.type) }),
    });
    if (snapshot && this.#rootSessions.has(event.sessionId) && (event.type === "run.settled" || event.type === "session.replaced")) {
      void this.#sessionCatalog.touch(event.sessionId, {
        ...(snapshot.sessionFile === undefined ? {} : { sessionFile: snapshot.sessionFile }),
      }).catch((error: unknown) => this.#onError(toError(error)));
    }
  }

  /**
   * A rejected dispatch must never become an unhandled rejection: that ends the
   * daemon process, and repeated restarts trip the service start limit, which
   * leaves clients unable to reconnect at all.
   */
  #dispatch(event: KernelEvent): Promise<unknown> {
    return this.#kernel.dispatch(event).catch((error: unknown) => {
      this.#onError(toError(error));
      return undefined;
    });
  }

  #metadata(sessionId: SessionId): SessionMetadata {
    const snapshot = this.#runtime.snapshot(sessionId);
    const fallback = this.#rootSessions.get(sessionId);
    if (!fallback) return snapshot;
    const record = this.#sessionCatalog.get(sessionId);
    return { ...snapshot, rootSession: record ? rootMetadata(record) : structuredClone(fallback) };
  }

  /** The broadcast shape: session metadata plus a bounded transcript tail. */
  #view(sessionId: SessionId): SessionView {
    const metadata = this.#metadata(sessionId);
    const page = this.#runtime.transcript(sessionId, { limit: SESSION_VIEW_TAIL_MESSAGES });
    return boundTranscriptWindow({ ...metadata, messageOffset: page.from, messages: page.messages });
  }

  async #publishSnapshot(snapshot: SessionView): Promise<void> {
    await this.#kernel.dispatch({
      id: this.#idFactory(),
      ts: this.#clock().toISOString(),
      type: "session.snapshot",
      snapshot,
    });
  }

  async #disposeSession(sessionId: SessionId, retained?: SessionView): Promise<void> {
    if (!this.#sessions.has(sessionId)) return;
    this.#unsubscribers.get(sessionId)?.();
    this.#unsubscribers.delete(sessionId);
    this.#sessions.delete(sessionId);
    this.#rootSessions.delete(sessionId);
    let failure: unknown;
    try {
      await this.#runtime.dispose(sessionId);
    } catch (error) {
      failure = error;
    }
    await this.#kernel.dispatch(retained
      ? { id: this.#idFactory(), ts: this.#clock().toISOString(), type: "session.snapshot", snapshot: retained }
      : { id: this.#idFactory(), ts: this.#clock().toISOString(), type: "session.closed", sessionId });
    if (failure !== undefined) throw failure;
  }

  #assertSession(sessionId: SessionId): void {
    if (!this.#sessions.has(sessionId)) throw new CommandError("session_not_found", `Session does not exist: ${sessionId}`);
  }

  #assertRootSession(sessionId: SessionId): void {
    this.#assertSession(sessionId);
    if (!this.#rootSessions.has(sessionId)) {
      throw new CommandError("invalid_session", `Session is not an interactive root session: ${sessionId}`);
    }
  }

  /** A loaded root session, or a saved one that is not loaded. */
  #assertSavedRootSession(sessionId: SessionId): void {
    if (this.#sessions.has(sessionId)) {
      this.#assertRootSession(sessionId);
      return;
    }
    if (!this.#sessionCatalog.get(sessionId)) throw new CommandError("session_not_found", `Session does not exist: ${sessionId}`);
  }

  /** Republishes a root session after its saved metadata changed, loaded or not. */
  async #publishRootSession(sessionId: SessionId): Promise<void> {
    if (this.#sessions.has(sessionId)) {
      await this.#publishSnapshot(this.#view(sessionId));
      return;
    }
    const record = this.#sessionCatalog.get(sessionId);
    const listed = this.#dormant.get(sessionId);
    if (!record) return;
    // Pinned sessions are always listed, including one pinned from outside the list.
    if (listed || record.pinned === true) await this.#publishDormant(this.#dormantView(record, listed));
  }

  /**
   * The listing of a saved session that is not loaded. A session that was loaded
   * keeps the transcript tail it showed; one listed at startup shows none until opened.
   */
  #dormantView(record: RootSessionRecord, previous?: SessionView): SessionView {
    if (previous) return { ...previous, rootSession: rootMetadata(record), dormant: true };
    return {
      sessionId: record.id,
      // The runtime's own id is known only once the session loads.
      upstreamSessionId: record.id,
      sessionFile: record.sessionFile,
      cwd: record.cwd,
      status: "idle",
      thinking: this.#sessionTemplate.thinking ?? "off",
      messageCount: 0,
      ...(record.titleSource === "prompt" ? { firstUserText: record.title } : {}),
      queue: { steering: [], followUp: [] },
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, costUsd: 0 },
      rootSession: rootMetadata(record),
      dormant: true,
      messageOffset: 0,
      messages: [],
    };
  }

  async #publishDormant(view: SessionView): Promise<void> {
    this.#dormant.set(view.sessionId, view);
    await this.#publishSnapshot(view);
  }

  /** New sessions push the oldest unloaded, unpinned ones out of the list once it is full. */
  async #unlistOldestDormant(): Promise<void> {
    let excess = this.#rootSessions.size + this.#dormant.size - LISTED_ROOT_SESSIONS;
    if (excess <= 0) return;
    const oldest = [...this.#dormant.keys()]
      .map((id) => this.#sessionCatalog.get(id))
      .filter((record): record is RootSessionRecord => record !== undefined && record.pinned !== true)
      .sort(recentFirst)
      .reverse();
    for (const record of oldest) {
      if (excess <= 0) break;
      this.#dormant.delete(record.id);
      await this.#kernel.dispatch({ id: this.#idFactory(), ts: this.#clock().toISOString(), type: "session.closed", sessionId: record.id });
      excess -= 1;
    }
  }

  #assertModelConfigured(): void {
    if (!this.#modelConfigured) {
      throw new CommandError(
        "model_not_configured",
        "No model is configured. Set config.model.provider, config.model.model, and credentials before prompting.",
      );
    }
  }

  #requireAutomation(): AutomationControl {
    if (!this.#automation) throw new CommandError("automation_unavailable", "Scheduler is not initialized");
    return this.#automation;
  }

  #requireAgents(): AgentControl {
    if (!this.#agents) throw new CommandError("agents_unavailable", "Agent manager is not initialized");
    return this.#agents;
  }

  #requireMcp(): McpControl {
    if (!this.#mcp) throw new CommandError("mcp_unavailable", "MCP manager is not initialized");
    return this.#mcp;
  }

  #requireResources(): ResourceControl {
    if (!this.#resources) throw new CommandError("resources_unavailable", "Resource manager is not initialized");
    return this.#resources;
  }

  #serializeSession<T>(sessionId: SessionId, operation: () => Promise<T>): Promise<T> {
    const previous = this.#sessionTails.get(sessionId) ?? Promise.resolve();
    const result = previous.then(operation, operation);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.#sessionTails.set(sessionId, tail);
    void tail.finally(() => {
      if (this.#sessionTails.get(sessionId) === tail) this.#sessionTails.delete(sessionId);
    });
    return result;
  }
}

function requiredSessionId(command: CommandEnvelope): string {
  if (!command.sessionId) throw new CommandError("invalid_command", `${command.type} requires sessionId`);
  return command.sessionId;
}

function exactPayload(value: unknown, allowed: readonly string[], type: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new CommandError("invalid_command", `${type} payload must be an object`);
  }
  const record = value as Record<string, unknown>;
  const accepted = new Set(allowed);
  const unknown = Object.keys(record).filter((key) => !accepted.has(key));
  if (unknown.length > 0) {
    throw new CommandError("invalid_command", `${type} payload contains unknown fields: ${unknown.join(", ")}`);
  }
  return record;
}

function nonEmptyString(value: unknown, path: string): string {
  if (typeof value !== "string" || !value.trim()) throw new CommandError("invalid_command", `${path} must be non-empty`);
  return value;
}

function optionalString(value: unknown, path: string): string | undefined {
  if (value === undefined) return undefined;
  return nonEmptyString(value, path);
}

function optionalSessionTitle(value: unknown, path: string): string | undefined {
  return value === undefined ? undefined : sessionTitle(value, path);
}

function sessionTitle(value: unknown, path: string): string {
  const title = nonEmptyString(value, path).replace(/\s+/g, " ").trim();
  if (title.length > 120 || /[\u0000-\u001f\u007f]/.test(title)) {
    throw new CommandError("invalid_command", `${path} must contain at most 120 characters without controls`);
  }
  return title;
}

function generatedRootSessionId(value: string): string {
  const id = `session-${value}`;
  if (id.length > 128 || !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(id)) {
    throw new Error("Generated root session id is invalid");
  }
  return id;
}

function optionalIdentifier(value: unknown, path: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value.trim() || value.length > 200) {
    throw new CommandError("invalid_payload", `${path} must be a bounded non-empty string`);
  }
  return value;
}

function optionalBoundedIndex(value: unknown, path: string, maximum = Number.MAX_SAFE_INTEGER): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || Number(value) < 0 || Number(value) > maximum) {
    throw new CommandError("invalid_payload", `${path} must be an integer from 0 to ${maximum}`);
  }
  return Number(value);
}

function rootMetadata(record: RootSessionRecord): RootSessionMetadata {
  return {
    title: record.title,
    titleSource: record.titleSource,
    ...(record.pinned ? { pinned: true } : {}),
    ...(record.contextWindow === undefined ? {} : { contextWindow: record.contextWindow }),
    ...(record.scheduled === undefined ? {} : { scheduled: { jobId: record.scheduled.jobId, runId: record.scheduled.runId } }),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function optionalEnum<const T extends string>(value: unknown, allowed: readonly T[], path: string): T | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    throw new CommandError("invalid_command", `${path} must be one of: ${allowed.join(", ")}`);
  }
  return value as T;
}

function requiredEnum<const T extends string>(value: unknown, allowed: readonly T[], path: string): T {
  const parsed = optionalEnum(value, allowed, path);
  if (parsed === undefined) throw new CommandError("invalid_command", `${path} is required`);
  return parsed;
}

function booleanValue(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") throw new CommandError("invalid_command", `${path} must be boolean`);
  return value;
}

function nullableSha256(value: unknown, path: string): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/i.test(value)) {
    throw new CommandError("invalid_command", `${path} must be null or a 64-character SHA-256`);
  }
  return value.toLowerCase();
}

function sha256Value(value: unknown, path: string): string {
  const parsed = nullableSha256(value, path);
  if (parsed === null) throw new CommandError("invalid_command", `${path} must be a 64-character SHA-256`);
  return parsed;
}

function parseRunBudget(value: unknown, path: string): RunBudget {
  const budget = exactPayload(
    value,
    ["maxTurns", "maxToolCalls", "maxInputTokens", "maxOutputTokens", "maxChildren", "maxCostUsd"],
    path,
  );
  const maxCostUsd = budget["maxCostUsd"];
  if (maxCostUsd !== undefined && (typeof maxCostUsd !== "number" || !Number.isFinite(maxCostUsd) || maxCostUsd <= 0)) {
    throw new CommandError("invalid_command", `${path}.maxCostUsd must be positive`);
  }
  return {
    maxTurns: positiveIntegerValue(budget["maxTurns"], `${path}.maxTurns`, 10_000),
    maxToolCalls: positiveIntegerValue(budget["maxToolCalls"], `${path}.maxToolCalls`, 100_000),
    maxInputTokens: positiveIntegerValue(budget["maxInputTokens"], `${path}.maxInputTokens`, 100_000_000),
    maxOutputTokens: positiveIntegerValue(budget["maxOutputTokens"], `${path}.maxOutputTokens`, 100_000_000),
    maxChildren: nonNegativeIntegerValue(budget["maxChildren"], `${path}.maxChildren`, 1_000),
    ...(maxCostUsd === undefined ? {} : { maxCostUsd }),
  };
}

function stringArray(value: unknown, path: string, maximum: number): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > maximum) {
    throw new CommandError("invalid_command", `${path} must contain between 1 and ${maximum} strings`);
  }
  return value.map((item, index) => nonEmptyString(item, `${path}[${index}]`));
}

function contextWindowValue(value: unknown, path: string): number {
  if (!Number.isSafeInteger(value) || Number(value) < MIN_SESSION_CONTEXT_WINDOW || Number(value) > MAX_SESSION_CONTEXT_WINDOW) {
    throw new CommandError(
      "invalid_command",
      `${path} must be null or an integer between ${MIN_SESSION_CONTEXT_WINDOW} and ${MAX_SESSION_CONTEXT_WINDOW}`,
    );
  }
  return Number(value);
}

function positiveIntegerValue(value: unknown, path: string, maximum: number): number {
  if (!Number.isSafeInteger(value) || Number(value) < 1 || Number(value) > maximum) {
    throw new CommandError("invalid_command", `${path} must be an integer between 1 and ${maximum}`);
  }
  return Number(value);
}

function nonNegativeIntegerValue(value: unknown, path: string, maximum: number): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0 || Number(value) > maximum) {
    throw new CommandError("invalid_command", `${path} must be an integer between 0 and ${maximum}`);
  }
  return Number(value);
}

/** Root sessions loaded when the daemon starts, besides pinned ones; others load when opened. */
export const RESTORED_ROOT_SESSIONS = 50;
/** Root sessions listed to clients, pinned ones included; older ones stay saved, unlisted. */
export const LISTED_ROOT_SESSIONS = 1_000;

function recentFirst(left: RootSessionRecord, right: RootSessionRecord): number {
  return right.updatedAt.localeCompare(left.updatedAt) || right.createdAt.localeCompare(left.createdAt) || left.id.localeCompare(right.id);
}

/** Sessions of scheduled runs kept for each job, and for all jobs together. */
export const SCHEDULED_SESSIONS_PER_JOB = 20;
export const SCHEDULED_SESSIONS_TOTAL = 100;

type AgentRunActivity = Extract<RunActivity, { kind: "agent" }>;

interface RunBudgetWatch {
  stop(): void;
  throwIfExceeded(): void;
}

function runAuthorization(run: RunRecord, agentPath: readonly string[]): NonNullable<AgentSessionSpec["authorization"]> {
  return {
    agentPath,
    runId: run.id,
    ...(run.jobId === undefined ? {} : { jobId: run.jobId }),
    allowedApprovalScopes: run.jobId === undefined ? ["once", "session"] : ["once", "session", "job"],
  };
}

function onAbort(signal: AbortSignal, abort: () => void): () => void {
  signal.addEventListener("abort", abort, { once: true });
  return () => signal.removeEventListener("abort", abort);
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw signal.reason instanceof Error ? signal.reason : new Error("Automation run aborted");
}

function budgetViolation(
  budget: RunBudget,
  usage: { turns: number; toolCalls: number; input: number; output: number; cost: number },
): string | undefined {
  if (usage.turns > budget.maxTurns) return `maxTurns exceeded: ${usage.turns}/${budget.maxTurns}`;
  if (usage.toolCalls > budget.maxToolCalls) return `maxToolCalls exceeded: ${usage.toolCalls}/${budget.maxToolCalls}`;
  if (usage.input > budget.maxInputTokens) return `maxInputTokens exceeded: ${usage.input}/${budget.maxInputTokens}`;
  if (usage.output > budget.maxOutputTokens) return `maxOutputTokens exceeded: ${usage.output}/${budget.maxOutputTokens}`;
  if (budget.maxCostUsd !== undefined && usage.cost > budget.maxCostUsd) {
    return `maxCostUsd exceeded: ${usage.cost}/${budget.maxCostUsd}`;
  }
  return undefined;
}

/** The last view of a closed child session: nothing in it is still in progress. */
function retiredView(view: SessionView): SessionView {
  const { compaction, modelRetry, ...rest } = view;
  return {
    ...rest,
    ...(compaction && compaction.status !== "running" ? { compaction } : {}),
    ...(modelRetry?.status === "failed" ? { modelRetry } : {}),
    status: view.status === "failed" ? "failed" : "idle",
    queue: { steering: [], followUp: [] },
    retired: true,
  };
}
