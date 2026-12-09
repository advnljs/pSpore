import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

import type { RunBudget } from "../automation/types.js";
import type { AgentSessionSpec, RuntimeEvent, RuntimeUsage, SessionForkPoint, SessionView } from "../domain/runtime.js";
import { estimateTokens } from "../memory/tokenizer.js";
import { childResultMessage, MAX_AGENT_MESSAGE_CHARS } from "./child-result.js";
import type {
  AgentDeletion,
  AgentMessage,
  AgentMessageMode,
  AgentRecord,
  AgentResult,
  AgentSpawnRequest,
  AgentStatus,
} from "./types.js";

export interface AgentSessionHost {
  /** Where a child forked from this session now would start; absent when the host cannot fork it. */
  agentForkPoint?(sessionId: string): SessionForkPoint | undefined;
  /**
   * Opens a child task's session. Given a fork point the session should start
   * from a copy of that conversation; `forked` reports whether it did.
   */
  createAgentSession(
    sessionId: string,
    cwd: string,
    authorization: NonNullable<AgentSessionSpec["authorization"]>,
    fork?: SessionForkPoint,
  ): Promise<{ forked: boolean } | void>;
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

interface RootContext {
  id: string;
  budget: RunBudget;
  spawnedChildren: number;
  jobId?: string;
  agentPath: string[];
}

interface ActiveAgent {
  controller: AbortController;
  completion: Promise<AgentRecord>;
}

interface DeferredRecord {
  promise: Promise<AgentRecord>;
  resolve: (record: AgentRecord) => void;
}

interface BudgetCounters {
  turns: number;
  toolCalls: number;
  input: number;
  output: number;
  cost: number;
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

const TERMINAL = new Set<AgentStatus>(["succeeded", "failed", "cancelled", "budget_exhausted"]);
const READ_ONLY_DENIED_CAPABILITIES = [
  "fs.write",
  "fs.delete",
  "process.exec",
  "process.pty",
  "network.connect",
  "network.publish",
  "privilege.escalate",
  "schedule.write",
  "memory.write",
  "external.side_effect",
] as const;

export class AgentDeleteError extends Error {
  constructor(readonly code: "agent_active" | "agent_not_found", message: string) {
    super(message);
  }
}

class AgentBudgetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentBudgetError";
  }
}

export class AgentManager {
  readonly #workspaceRoot: string;
  readonly #host: AgentSessionHost;
  readonly #maxConcurrentAgents: number;
  readonly #maxDepth: number;
  readonly #maxChildrenPerParent: number;
  readonly #defaultRootBudget: RunBudget;
  readonly #clock: () => Date;
  readonly #idFactory: () => string;
  readonly #onAgent: AgentManagerOptions["onAgent"];
  readonly #onDeleted: AgentManagerOptions["onDeleted"];
  readonly #onMessage: AgentManagerOptions["onMessage"];
  readonly #onError: AgentManagerOptions["onError"];
  readonly #agents = new Map<string, AgentRecord>();
  readonly #roots = new Map<string, RootContext>();
  readonly #active = new Map<string, ActiveAgent>();
  readonly #deletions = new Map<string, Promise<AgentDeletion>>();
  readonly #deferred = new Map<string, DeferredRecord>();
  /** Where each queued child forks its parent's conversation, fixed when it is spawned. */
  readonly #forkPoints = new Map<string, SessionForkPoint>();
  readonly #queue: string[] = [];
  readonly #recipientSequences = new Map<string, number>();
  readonly #mailboxes = new Map<string, AgentMessage[]>();
  readonly #messageHistory: AgentMessage[] = [];
  readonly #mailboxTails = new Map<string, Promise<void>>();
  #stopping = false;

  private constructor(options: AgentManagerOptions, workspaceRoot: string) {
    this.#workspaceRoot = workspaceRoot;
    this.#host = options.host;
    this.#maxConcurrentAgents = positiveInteger(options.maxConcurrentAgents, "maxConcurrentAgents");
    this.#maxDepth = positiveInteger(options.maxDepth ?? 2, "maxDepth");
    this.#maxChildrenPerParent = positiveInteger(options.maxChildrenPerParent ?? 4, "maxChildrenPerParent");
    this.#defaultRootBudget = structuredClone(
      options.defaultRootBudget ?? {
        maxTurns: 64,
        maxToolCalls: 256,
        maxInputTokens: 500_000,
        maxOutputTokens: 100_000,
        maxChildren: 32,
      },
    );
    validateBudget(this.#defaultRootBudget, "defaultRootBudget");
    this.#clock = options.clock ?? (() => new Date());
    this.#idFactory = options.idFactory ?? randomUUID;
    this.#onAgent = options.onAgent;
    this.#onDeleted = options.onDeleted;
    this.#onMessage = options.onMessage;
    this.#onError = options.onError;
  }

  static async create(options: AgentManagerOptions): Promise<AgentManager> {
    return new AgentManager(options, await realpath(options.workspaceRoot));
  }

  registerRoot(input: { id: string; budget?: RunBudget; jobId?: string; agentPath?: readonly string[] }): void {
    if (this.#roots.has(input.id)) throw new Error(`Agent root is already registered: ${input.id}`);
    const budget = input.budget ?? this.#defaultRootBudget;
    validateBudget(budget, `root ${input.id} budget`);
    this.#roots.set(input.id, {
      id: input.id,
      budget: structuredClone(budget),
      spawnedChildren: 0,
      ...(input.jobId === undefined ? {} : { jobId: input.jobId }),
      agentPath: [...(input.agentPath ?? [input.id])],
    });
  }

  unregisterRoot(id: string): void {
    if (this.list().some((agent) => agent.rootId === id && !TERMINAL.has(agent.status))) {
      throw new Error(`Cannot unregister agent root with active children: ${id}`);
    }
    this.#roots.delete(id);
    // A new conversation may reuse the id "main". Keep message history but
    // never deliver a deleted conversation's pending results to its successor.
    this.#mailboxes.delete(id);
  }

  /** The root a child task's session belongs to, or undefined for any other session. */
  rootIdForSession(sessionId: string): string | undefined {
    for (const agent of this.#agents.values()) {
      if (agent.sessionId === sessionId) return agent.rootId;
    }
    return undefined;
  }

  parentIdForSession(sessionId: string): string {
    return [...this.#agents.values()].find((agent) => agent.sessionId === sessionId)?.id ?? sessionId;
  }

  async spawn(input: AgentSpawnRequest): Promise<AgentRecord> {
    const cwd = await this.#canonicalWorkspaceDirectory(input.cwd);
    if (this.#stopping) throw new Error("Agent manager is stopping");
    const parent = this.#parentContext(input.parentId);
    const depth = parent.depth + 1;
    if (depth > this.#maxDepth) throw new Error(`Agent depth ${depth} exceeds maximum ${this.#maxDepth}`);
    validateBudget(input.budget, "agent budget");
    assertBudgetWithin(input.budget, parent.budget, `parent ${input.parentId}`);
    const siblings = this.list().filter((agent) => agent.parentId === input.parentId && !TERMINAL.has(agent.status));
    if (siblings.length >= Math.min(this.#maxChildrenPerParent, parent.budget.maxChildren)) {
      throw new Error(`Parent ${input.parentId} active child limit is exhausted`);
    }
    const root = this.#rootContext(parent.rootId);
    if (root.spawnedChildren >= root.budget.maxChildren) throw new Error(`Root ${root.id} child budget is exhausted`);
    assertBudgetWithin(input.budget, root.budget, `root ${root.id}`);
    const id = this.#idFactory();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id)) throw new Error(`Generated agent id is invalid: ${id}`);
    // Like a fork, the child inherits the parent's conversation as it stands at
    // the spawn, even if it waits in the queue while the parent moves on.
    const fork = this.#host.agentForkPoint?.(this.#agents.get(input.parentId)?.sessionId ?? input.parentId);
    const origin = input.origin ?? "agent";
    const record: AgentRecord = {
      version: 1,
      id,
      sessionId: `agent:${id}`,
      parentId: input.parentId,
      rootId: root.id,
      objective: boundedText(input.objective, "agent objective", 8_000),
      cwd,
      depth,
      workspaceMode: input.workspaceMode,
      budget: structuredClone(input.budget),
      status: "queued",
      createdAt: this.#clock().toISOString(),
      origin,
      ...(fork?.messageCount === undefined ? {} : { parentMessageCount: fork.messageCount }),
    };
    this.#agents.set(id, record);
    if (fork) this.#forkPoints.set(id, fork);
    root.spawnedChildren += 1;
    this.#deferred.set(id, deferredRecord());
    this.#queue.push(id);
    this.#publishAgent(record);
    this.#pump();
    return structuredClone(record);
  }

  async send(input: {
    senderId: string;
    recipientId: string;
    text: string;
    mode: AgentMessageMode;
    priority?: "normal" | "high";
    correlationId?: string;
  }): Promise<AgentMessage> {
    const recipientId = this.#resolveRecipient(input.senderId, input.recipientId);
    this.#assertMessageRoute(input.senderId, recipientId);
    const sequence = (this.#recipientSequences.get(recipientId) ?? 0) + 1;
    this.#recipientSequences.set(recipientId, sequence);
    const message: AgentMessage = {
      version: 1,
      id: this.#idFactory(),
      senderId: input.senderId,
      recipientId,
      sequence,
      correlationId: input.correlationId ?? this.#idFactory(),
      priority: input.priority ?? "normal",
      mode: input.mode,
      text: boundedText(input.text, "agent message", MAX_AGENT_MESSAGE_CHARS),
      tokenEstimate: estimateTokens(input.text),
      ts: this.#clock().toISOString(),
    };
    const mailbox = this.#mailboxes.get(recipientId) ?? [];
    mailbox.push(message);
    this.#mailboxes.set(recipientId, mailbox);
    this.#messageHistory.push(message);
    this.#publishMessage(message);
    await this.#flushMailbox(recipientId);
    return structuredClone(message);
  }

  async join(agentIds: readonly string[], timeoutMs: number, signal?: AbortSignal): Promise<AgentRecord[]> {
    if (agentIds.length === 0 || agentIds.length > 32) throw new Error("agent_join requires between 1 and 32 agent IDs");
    const unique = [...new Set(agentIds)];
    const waits = unique.map((id) => {
      const record = this.#agents.get(id);
      if (!record) throw new Error(`Unknown agent: ${id}`);
      if (TERMINAL.has(record.status)) return Promise.resolve(structuredClone(record));
      const deferred = this.#deferred.get(id);
      if (!deferred) throw new Error(`Agent completion is unavailable: ${id}`);
      return deferred.promise.then((finished) => structuredClone(finished));
    });
    return withDeadline(Promise.all(waits), timeoutMs, signal);
  }

  async cancel(agentId: string, reason = "cancelled by user"): Promise<AgentRecord> {
    const record = this.#agents.get(agentId);
    if (!record) throw new Error(`Unknown agent: ${agentId}`);
    if (TERMINAL.has(record.status)) return structuredClone(record);
    const descendants = this.list()
      .filter((candidate) => candidate.parentId === agentId && !TERMINAL.has(candidate.status))
      .map((candidate) => candidate.id);
    await Promise.all(descendants.map(async (id) => this.cancel(id, `parent ${agentId} cancelled`)));
    const active = this.#active.get(agentId);
    if (active) {
      active.controller.abort(new Error(reason));
      return active.completion;
    }
    const queueIndex = this.#queue.indexOf(agentId);
    if (queueIndex >= 0) this.#queue.splice(queueIndex, 1);
    return this.#finish(record, "cancelled", { summary: reason, error: reason, counters: emptyCounters() });
  }

  async delete(agentId: string): Promise<AgentDeletion> {
    const previous = this.#deletions.get(agentId);
    if (previous) return previous;
    if (this.#stopping) throw new Error("Agent manager is stopping");
    const agent = this.#agents.get(agentId);
    if (!agent) throw new AgentDeleteError("agent_not_found", `Unknown agent: ${agentId}`);
    if (!TERMINAL.has(agent.status)) {
      throw new AgentDeleteError("agent_active", "Wait for the child task to finish or cancel it before deleting it.");
    }
    if ([...this.#agents.values()].some((child) => child.id !== agentId &&
      (!TERMINAL.has(child.status) || this.#active.has(child.id)) && this.#ancestry(child.id).includes(agentId))) {
      throw new AgentDeleteError("agent_active", "Wait for the task's active descendants to finish or cancel them before deleting it.");
    }

    const operation = Promise.resolve().then(async () => {
      // A terminal status is published before the final delivery and runtime close.
      await this.#active.get(agentId)?.completion;
      await this.#mailboxTails.get(agentId);
      await this.#host.deleteAgentSession(agent.sessionId);
      this.#agents.delete(agentId);
      this.#deferred.delete(agentId);
      this.#mailboxes.delete(agentId);
      this.#recipientSequences.delete(agentId);
      for (let index = this.#messageHistory.length - 1; index >= 0; index--) {
        const message = this.#messageHistory[index];
        if (message?.senderId === agentId || message?.recipientId === agentId) this.#messageHistory.splice(index, 1);
      }
      const deletion: AgentDeletion = { deleted: true, agentId, sessionId: agent.sessionId };
      await this.#onDeleted?.(deletion);
      return deletion;
    }).finally(() => {
      this.#deletions.delete(agentId);
    });
    this.#deletions.set(agentId, operation);
    return operation;
  }

  async cancelChildren(parentId: string, reason: string): Promise<void> {
    const children = this.list().filter((agent) => agent.parentId === parentId && !TERMINAL.has(agent.status));
    await Promise.all(children.map(async (agent) => this.cancel(agent.id, reason)));
  }

  async sessionAvailable(sessionId: string): Promise<void> {
    await this.#flushMailbox(this.parentIdForSession(sessionId));
  }

  list(): AgentRecord[] {
    return [...this.#agents.values()]
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id))
      .map((agent) => structuredClone(agent));
  }

  listMessages(): AgentMessage[] {
    return this.#messageHistory.map((message) => structuredClone(message));
  }

  async stop(): Promise<void> {
    if (this.#stopping) {
      await Promise.allSettled([...this.#active.values()].map((active) => active.completion));
      await Promise.allSettled(this.#deletions.values());
      return;
    }
    this.#stopping = true;
    const pending = this.list().filter((agent) => !TERMINAL.has(agent.status));
    await Promise.allSettled(pending.map(async (agent) => this.cancel(agent.id, "agent manager shutdown")));
    await Promise.allSettled(this.#deletions.values());
  }

  #pump(): void {
    if (this.#stopping) return;
    while (this.#active.size < this.#maxConcurrentAgents && this.#queue.length > 0) {
      const id = this.#queue.shift();
      if (!id) continue;
      const record = this.#agents.get(id);
      if (!record || record.status !== "queued") continue;
      const controller = new AbortController();
      let completion!: Promise<AgentRecord>;
      completion = this.#run(record, controller.signal).finally(() => {
        const active = this.#active.get(id);
        if (active?.completion === completion) this.#active.delete(id);
        this.#pump();
      });
      this.#active.set(id, { controller, completion });
      void completion.catch((error: unknown) => this.#error(error));
    }
  }

  async #run(initial: AgentRecord, signal: AbortSignal): Promise<AgentRecord> {
    const running = this.#updateAgent(initial.id, { status: "running", startedAt: this.#clock().toISOString() });
    const root = this.#rootContext(running.rootId);
    const agentPath = [...root.agentPath, ...this.#ancestry(running.id)];
    const fork = this.#forkPoints.get(running.id);
    this.#forkPoints.delete(running.id);
    let counters = emptyCounters();
    let violation: Error | undefined;
    let unsubscribe: () => void = () => undefined;
    const abort = () => void this.#host.abortAgentSession(running.sessionId, "agent task aborted");
    try {
      const opened = await this.#host.createAgentSession(running.sessionId, running.cwd, {
        agentPath,
        ...(root.jobId === undefined ? {} : { jobId: root.jobId }),
        allowedApprovalScopes: root.jobId === undefined ? ["once", "session"] : ["once", "session", "job"],
        ...(running.workspaceMode === "shared-read"
          ? { deniedCapabilities: [...READ_ONLY_DENIED_CAPABILITIES] }
          : {}),
      }, fork);
      const forked = opened?.forked === true;
      // A fork starts with the parent's messages and their usage. Budgets,
      // results and the summary only count what the child itself does.
      const start = this.#host.snapshotAgentSession(running.sessionId);
      const baseline = start.usage;
      const firstOwnMessage = start.messageOffset + start.messages.length;
      unsubscribe = this.#host.subscribeAgentSession(running.sessionId, (event) => {
        if (event.type === "run.started") counters.turns += 1;
        if (event.type === "tool.started") counters.toolCalls += 1;
        const usage = usageSince(this.#host.snapshotAgentSession(running.sessionId).usage, baseline);
        counters = { ...counters, input: usage.input, output: usage.output, cost: usage.costUsd };
        const reason = budgetViolation(running.budget, counters);
        if (!reason || violation) return;
        violation = new AgentBudgetError(reason);
        void this.#host.abortAgentSession(running.sessionId, reason);
      });
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) throw signal.reason;
      await this.#host.startAgentPrompt(running.sessionId, taskPrompt(running.objective, forked));
      await this.#host.waitForAgentIdle(running.sessionId);
      if (violation) throw violation;
      if (signal.aborted) throw signal.reason;
      await this.cancelChildren(running.id, `parent agent ${running.id} completed`);
      const snapshot = this.#host.snapshotAgentSession(running.sessionId);
      const usage = usageSince(snapshot.usage, baseline);
      counters = {
        ...counters,
        input: usage.input,
        output: usage.output,
        cost: usage.costUsd,
      };
      const finalViolation = budgetViolation(running.budget, counters);
      if (finalViolation) throw new AgentBudgetError(finalViolation);
      const summary = snapshot.messages
        .slice(Math.max(0, firstOwnMessage - snapshot.messageOffset))
        .filter((message) => message.role === "assistant")
        .at(-1)?.text ?? "Agent completed.";
      return await this.#finish(running, "succeeded", { summary, usage, counters });
    } catch (error) {
      await this.cancelChildren(running.id, `parent agent ${running.id} stopped`).catch(() => undefined);
      const normalized = toError(error);
      const status: AgentStatus =
        violation || normalized instanceof AgentBudgetError ? "budget_exhausted" : signal.aborted ? "cancelled" : "failed";
      return await this.#finish(running, status, { summary: normalized.message, error: normalized.message, counters });
    } finally {
      signal.removeEventListener("abort", abort);
      unsubscribe();
      await this.#host.closeAgentSession(running.sessionId).catch((error: unknown) => this.#error(error));
    }
  }

  async #finish(
    record: AgentRecord,
    status: Extract<AgentStatus, "succeeded" | "failed" | "cancelled" | "budget_exhausted">,
    input: { summary: string; error?: string; usage?: RuntimeUsage; counters: BudgetCounters },
  ): Promise<AgentRecord> {
    this.#forkPoints.delete(record.id);
    const usage = input.usage ?? {
      input: input.counters.input,
      output: input.counters.output,
      cacheRead: 0,
      cacheWrite: 0,
      total: input.counters.input + input.counters.output,
      costUsd: input.counters.cost,
    };
    const result: AgentResult = {
      status,
      summary: input.summary,
      evidenceRefs: [],
      changedFiles: [],
      openQuestions: [],
      usage,
    };
    const finished = this.#updateAgent(record.id, {
      status,
      finishedAt: this.#clock().toISOString(),
      result,
      ...(input.error === undefined ? {} : { error: input.error }),
    });
    this.#deferred.get(record.id)?.resolve(structuredClone(finished));
    // A task a person started is theirs to read in its own session. Only an
    // agent that delegated the work is woken with the result, as a fork reports.
    if (record.origin !== "user") {
      await this.send({
        senderId: record.id,
        recipientId: "parent",
        text: childResultMessage(record.id, result),
        mode: "next",
        priority: "high",
        correlationId: record.id,
      }).catch(() => undefined);
    }
    return finished;
  }

  #updateAgent(id: string, patch: Partial<AgentRecord>): AgentRecord {
    const current = this.#agents.get(id);
    if (!current) throw new Error(`Unknown agent: ${id}`);
    const next = { ...current, ...structuredClone(patch) };
    this.#agents.set(id, next);
    this.#publishAgent(next);
    return structuredClone(next);
  }

  #parentContext(parentId: string): { rootId: string; depth: number; budget: RunBudget } {
    const parent = this.#agents.get(parentId);
    if (parent) {
      if (TERMINAL.has(parent.status)) throw new Error(`Parent agent is already terminal: ${parentId}`);
      return { rootId: parent.rootId, depth: parent.depth, budget: parent.budget };
    }
    const root = this.#rootContext(parentId);
    return { rootId: root.id, depth: 0, budget: root.budget };
  }

  #rootContext(id: string): RootContext {
    const existing = this.#roots.get(id);
    if (existing) return existing;
    if (id !== "main") throw new Error(`Unknown agent parent/root: ${id}`);
    const root: RootContext = { id, budget: structuredClone(this.#defaultRootBudget), spawnedChildren: 0, agentPath: ["main"] };
    this.#roots.set(id, root);
    return root;
  }

  #ancestry(id: string): string[] {
    const path: string[] = [];
    let current = this.#agents.get(id);
    while (current) {
      path.unshift(current.id);
      current = this.#agents.get(current.parentId);
    }
    return path;
  }

  #resolveRecipient(senderId: string, recipientId: string): string {
    if (recipientId !== "parent") return recipientId;
    const sender = this.#agents.get(senderId);
    if (!sender) throw new Error(`Only a child agent can address parent: ${senderId}`);
    return sender.parentId;
  }

  #assertMessageRoute(senderId: string, recipientId: string): void {
    if (this.#deletions.has(senderId) || this.#deletions.has(recipientId)) throw new Error("Child task is being deleted");
    if (senderId === "user") {
      const recipient = this.#agents.get(recipientId);
      if (recipientId !== "main" && !recipient) throw new Error(`Unknown recipient: ${recipientId}`);
      if (recipient && TERMINAL.has(recipient.status)) throw new Error(`Recipient agent is already terminal: ${recipientId}`);
      return;
    }
    const sender = this.#agents.get(senderId);
    const recipient = this.#agents.get(recipientId);
    if (sender) {
      if (sender.parentId === recipientId || recipient?.parentId === senderId) return;
      throw new Error(`Agent ${senderId} may only message its parent or direct children`);
    }
    if (this.#roots.has(senderId) || senderId === "main") {
      if (recipient?.parentId === senderId) return;
      throw new Error(`Root ${senderId} may only message direct children`);
    }
    throw new Error(`Unknown sender: ${senderId}`);
  }

  async #flushMailbox(recipientId: string): Promise<void> {
    const previous = this.#mailboxTails.get(recipientId) ?? Promise.resolve();
    const task = previous.then(async () => this.#drainMailbox(recipientId));
    const tail = task.catch(() => undefined);
    this.#mailboxTails.set(recipientId, tail);
    try {
      await task;
    } finally {
      if (this.#mailboxTails.get(recipientId) === tail) this.#mailboxTails.delete(recipientId);
    }
  }

  async #drainMailbox(recipientId: string): Promise<void> {
    const mailbox = this.#mailboxes.get(recipientId);
    if (!mailbox || mailbox.length === 0) return;
    const sessionId = this.#agents.get(recipientId)?.sessionId ?? recipientId;
    while (mailbox.length > 0 && this.#host.hasAgentSession(sessionId)) {
      const message = mailbox[0];
      if (!message) break;
      await this.#host.sendAgentMessage(sessionId, message.text, message.mode);
      mailbox.shift();
    }
  }

  async #canonicalWorkspaceDirectory(input: string): Promise<string> {
    const path = await realpath(isAbsolute(input) ? input : resolve(this.#workspaceRoot, input));
    const relation = relative(this.#workspaceRoot, path);
    if (relation === ".." || relation.startsWith(`..${sep}`) || isAbsolute(relation)) {
      throw new Error(`Agent cwd escapes workspace: ${path}`);
    }
    return path;
  }

  #publishAgent(agent: AgentRecord): void {
    try {
      this.#onAgent?.(structuredClone(agent));
    } catch {
      // Agent state is authoritative even if an observer fails.
    }
  }

  #publishMessage(message: AgentMessage): void {
    try {
      this.#onMessage?.(structuredClone(message));
    } catch {
      // Mailbox delivery is independent from UI observation.
    }
  }

  #error(error: unknown): void {
    try {
      this.#onError?.(toError(error));
    } catch {
      // Error observers cannot break the agent manager.
    }
  }
}

function validateBudget(budget: RunBudget, path: string): void {
  positiveInteger(budget.maxTurns, `${path}.maxTurns`);
  positiveInteger(budget.maxToolCalls, `${path}.maxToolCalls`);
  positiveInteger(budget.maxInputTokens, `${path}.maxInputTokens`);
  positiveInteger(budget.maxOutputTokens, `${path}.maxOutputTokens`);
  if (!Number.isSafeInteger(budget.maxChildren) || budget.maxChildren < 0) {
    throw new Error(`${path}.maxChildren must be a non-negative safe integer`);
  }
  if (budget.maxCostUsd !== undefined && (!Number.isFinite(budget.maxCostUsd) || budget.maxCostUsd <= 0)) {
    throw new Error(`${path}.maxCostUsd must be positive`);
  }
}

function assertBudgetWithin(child: RunBudget, ceiling: RunBudget, path: string): void {
  const checks: Array<[keyof RunBudget, number, number]> = [
    ["maxTurns", child.maxTurns, ceiling.maxTurns],
    ["maxToolCalls", child.maxToolCalls, ceiling.maxToolCalls],
    ["maxInputTokens", child.maxInputTokens, ceiling.maxInputTokens],
    ["maxOutputTokens", child.maxOutputTokens, ceiling.maxOutputTokens],
    ["maxChildren", child.maxChildren, ceiling.maxChildren],
  ];
  for (const [name, value, maximum] of checks) {
    if (value > maximum) throw new Error(`Agent ${name} ${value} exceeds ${path} ceiling ${maximum}`);
  }
  if (ceiling.maxCostUsd !== undefined && (child.maxCostUsd === undefined || child.maxCostUsd > ceiling.maxCostUsd)) {
    throw new Error(`Agent maxCostUsd exceeds ${path} ceiling`);
  }
}

/**
 * The task message a child starts with. A forked child already holds the
 * parent's conversation, so it is told it is the fork and not the parent;
 * a child that starts empty gets the objective alone, as before.
 */
function taskPrompt(objective: string, forked: boolean): string {
  const report = "Return a concise result with summary, evidence references, changed files, and open questions. "
    + "Stay within the delegated budget and workspace mode.";
  if (!forked) return `${objective}\n\n${report}`;
  return [
    "You are a child task forked from the conversation above. That conversation is your context, not your role: "
      + "you are not the parent agent, and the parent keeps working on its own. Your final reply is your result.",
    `Your objective:\n${objective}`,
    "Work on this objective directly with your own tools instead of delegating it to another child task. "
      + "Do not wait for or ask the user; if something blocks you, stop and report what is missing. "
      + report,
  ].join("\n\n");
}

function usageSince(usage: RuntimeUsage, baseline: RuntimeUsage): RuntimeUsage {
  return {
    input: Math.max(0, usage.input - baseline.input),
    output: Math.max(0, usage.output - baseline.output),
    cacheRead: Math.max(0, usage.cacheRead - baseline.cacheRead),
    cacheWrite: Math.max(0, usage.cacheWrite - baseline.cacheWrite),
    total: Math.max(0, usage.total - baseline.total),
    costUsd: Math.max(0, usage.costUsd - baseline.costUsd),
  };
}

function budgetViolation(budget: RunBudget, counters: BudgetCounters): string | undefined {
  if (counters.turns > budget.maxTurns) return `maxTurns exceeded: ${counters.turns}/${budget.maxTurns}`;
  if (counters.toolCalls > budget.maxToolCalls) return `maxToolCalls exceeded: ${counters.toolCalls}/${budget.maxToolCalls}`;
  if (counters.input > budget.maxInputTokens) return `maxInputTokens exceeded: ${counters.input}/${budget.maxInputTokens}`;
  if (counters.output > budget.maxOutputTokens) return `maxOutputTokens exceeded: ${counters.output}/${budget.maxOutputTokens}`;
  if (budget.maxCostUsd !== undefined && counters.cost > budget.maxCostUsd) {
    return `maxCostUsd exceeded: ${counters.cost}/${budget.maxCostUsd}`;
  }
  return undefined;
}

function emptyCounters(): BudgetCounters {
  return { turns: 0, toolCalls: 0, input: 0, output: 0, cost: 0 };
}

function positiveInteger(value: number, path: string): number {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${path} must be a positive safe integer`);
  return value;
}

function boundedText(value: string, path: string, maximum: number): string {
  if (!value.trim() || value.length > maximum) throw new Error(`${path} must be between 1 and ${maximum} characters`);
  return value;
}

function deferredRecord(): DeferredRecord {
  let resolve!: (record: AgentRecord) => void;
  const promise = new Promise<AgentRecord>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

async function withDeadline<T>(task: Promise<T>, timeoutMs: number, signal?: AbortSignal): Promise<T> {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600_000) {
    throw new Error("agent_join timeoutMs must be between 1 and 600000");
  }
  if (signal?.aborted) throw signal.reason;
  let timer: NodeJS.Timeout | undefined;
  let abort: (() => void) | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`agent_join timed out after ${timeoutMs}ms`)), timeoutMs);
    timer.unref();
    abort = () => reject(signal?.reason instanceof Error ? signal.reason : new Error("agent_join aborted"));
    signal?.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([task, deadline]);
  } finally {
    if (timer) clearTimeout(timer);
    if (abort) signal?.removeEventListener("abort", abort);
  }
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
