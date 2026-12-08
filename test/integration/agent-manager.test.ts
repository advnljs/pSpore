import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";

import { AgentDeleteError, AgentManager, type AgentSessionHost } from "../../src/agents/agent-manager.js";
import { childResultMessage, MAX_AGENT_MESSAGE_CHARS, parseChildResultMessage } from "../../src/agents/child-result.js";
import type { AgentMessageMode } from "../../src/agents/types.js";
import type {
  AgentSessionSpec,
  RuntimeEvent,
  RuntimeMessage,
  RuntimeUsage,
  SessionForkPoint,
  SessionView,
} from "../../src/domain/runtime.js";

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true }))));

describe("subagent tree and duplex mailbox", () => {
  test("runs two children concurrently, steers one, and returns bounded structured results", async () => {
    const root = await workspace();
    const host = new FakeHost();
    host.addRoot("main");
    const agents = await AgentManager.create({
      workspaceRoot: root,
      host,
      maxConcurrentAgents: 2,
      idFactory: sequence("agent"),
      clock: () => new Date("2026-08-10T00:00:00.000Z"),
    });
    const first = await agents.spawn(task("main", root, "inspect alpha"));
    const second = await agents.spawn(task("main", root, "inspect beta"));
    await host.waitForStarts(2);
    assert.deepEqual(new Set(host.started), new Set([first.sessionId, second.sessionId]));
    assert.ok(host.authorizations.get(first.sessionId)?.deniedCapabilities?.includes("fs.write"));
    assert.deepEqual(host.authorizations.get(first.sessionId)?.agentPath, ["main", first.id]);

    const message = await agents.send({
      senderId: "user",
      recipientId: first.id,
      text: "focus on the public API",
      mode: "steer",
      priority: "high",
    });
    assert.equal(message.sequence, 1);
    assert.deepEqual(host.sent.at(-1), {
      sessionId: first.sessionId,
      text: "focus on the public API",
      mode: "steer",
    });

    host.finish(first.sessionId, "alpha result");
    host.finish(second.sessionId, "beta result");
    const joined = await agents.join([first.id, second.id], 1_000);
    assert.deepEqual(joined.map((agent) => agent.status), ["succeeded", "succeeded"]);
    assert.deepEqual(joined.map((agent) => agent.result?.summary), ["alpha result", "beta result"]);
    await waitFor(() => host.sent.filter((entry) => entry.sessionId === "main").length >= 2);
    assert.equal(host.sent.filter((entry) => entry.sessionId === "main").length, 2);
    assert.equal(agents.listMessages().filter((entry) => entry.recipientId === "main").length, 2);
    await agents.stop();
  });

  test("deletes only an ended task and keeps the root budget and pending parent result", async () => {
    const root = await workspace();
    const host = new FakeHost();
    host.addRoot("main");
    const deleted: string[] = [];
    const agents = await AgentManager.create({
      workspaceRoot: root,
      host,
      maxConcurrentAgents: 2,
      idFactory: sequence("delete"),
      defaultRootBudget: { maxTurns: 10, maxToolCalls: 16, maxInputTokens: 8_000, maxOutputTokens: 4_000, maxChildren: 2 },
      onDeleted: (record) => { deleted.push(record.agentId); },
    });
    const first = await agents.spawn(task("main", root, "finished child"));
    const sibling = await agents.spawn(task("main", root, "keep working"));
    await host.waitForStarts(2);
    await assert.rejects(agents.delete(first.id), { code: "agent_active" });
    // Make the parent temporarily unavailable while the first child finishes.
    await host.closeAgentSession("main");
    host.finish(first.sessionId, "the parent still needs this result");
    await agents.join([first.id], 1_000);
    const [left, right] = await Promise.all([agents.delete(first.id), agents.delete(first.id)]);
    assert.deepEqual(left, { deleted: true, agentId: first.id, sessionId: first.sessionId });
    assert.deepEqual(right, left);
    assert.deepEqual(host.deletedSessions, [first.sessionId]);
    assert.deepEqual(deleted, [first.id]);
    assert.deepEqual(agents.list().map(({ id, status }) => [id, status]), [[sibling.id, "running"]]);
    assert.ok(agents.listMessages().every(({ senderId, recipientId }) => senderId !== first.id && recipientId !== first.id));
    await assert.rejects(agents.delete(first.id), { code: "agent_not_found" });
    await assert.rejects(agents.spawn(task("main", root, "cannot buy budget by deletion")), /Root main child budget is exhausted/);

    host.addRoot("main");
    await agents.sessionAvailable("main");
    assert.ok(host.sent.some((entry) => entry.sessionId === "main" && entry.text.includes("the parent still needs this result")));
    assert.equal((await agents.cancel(sibling.id)).status, "cancelled");
    agents.unregisterRoot("main");
    agents.registerRoot({ id: "main" });
    const newChild = await agents.spawn(task("main", root, "new root can delegate again"));
    assert.notEqual(newChild.id, sibling.id);
    await host.waitForStarts(3);
    await agents.stop();
  });

  test("preserves independent descendant records and validates the terminal state", async () => {
    const root = await workspace();
    const host = new FakeHost();
    host.addRoot("main");
    const agents = await AgentManager.create({ workspaceRoot: root, host, maxConcurrentAgents: 2, idFactory: sequence("family") });
    const parent = await agents.spawn({ ...task("main", root, "parent"),
      budget: { maxTurns: 4, maxToolCalls: 8, maxInputTokens: 2_000, maxOutputTokens: 1_000, maxChildren: 1 } });
    await host.waitForStarts(1);
    const child = await agents.spawn(task(parent.id, root, "child"));
    await host.waitForStarts(2);
    await assert.rejects(agents.delete(parent.id), AgentDeleteError);
    await agents.cancel(parent.id);
    assert.equal(agents.list().find(({ id }) => id === child.id)?.status, "cancelled");
    await agents.delete(parent.id);
    assert.equal(agents.list().find(({ id }) => id === child.id)?.status, "cancelled");
    await agents.delete(child.id);
    assert.deepEqual(agents.list(), []);
    await agents.stop();
  });

  test("refuses deletion of a terminal task if a late descendant is still working", async () => {
    const root = await workspace();
    const host = new FakeHost();
    host.addRoot("main");
    const agents = await AgentManager.create({ workspaceRoot: root, host, maxConcurrentAgents: 3, idFactory: sequence("late") });
    const parent = await agents.spawn({ ...task("main", root, "parent"),
      budget: { maxTurns: 4, maxToolCalls: 8, maxInputTokens: 2_000, maxOutputTokens: 1_000, maxChildren: 2 } });
    await host.waitForStarts(1);
    const first = await agents.spawn(task(parent.id, root, "requires a slow close"));
    await host.waitForStarts(2);
    const finishClose = deferredVoid();
    const finishLateClose = deferredVoid();
    let lateSession: string | undefined;
    host.beforeClose = async (id) => {
      if (id === first.sessionId) await finishClose.promise;
      if (id === lateSession) await finishLateClose.promise;
    };
    host.finish(parent.sessionId, "parent objective finished");
    await waitFor(() => agents.list().find(({ id }) => id === first.id)?.status === "cancelled");
    try {
      const late = await agents.spawn(task(parent.id, root, "already requested before the parent settled"));
      lateSession = late.sessionId;
      await host.waitForStarts(3);
      finishClose.resolve();
      await agents.join([parent.id], 1_000);
      await assert.rejects(agents.delete(parent.id), /active descendants/);
      assert.equal(agents.list().find(({ id }) => id === late.id)?.status, "running");
      host.finish(late.sessionId, "completed late");
      await agents.join([late.id], 1_000);
      await assert.rejects(agents.delete(parent.id), /active descendants/);
      finishLateClose.resolve();
      await waitFor(() => !host.hasAgentSession(late.sessionId));
      await agents.delete(parent.id);
      assert.deepEqual(agents.list().map(({ id }) => id), [first.id, late.id]);
      assert.equal(agents.list().find(({ id }) => id === late.id)?.result?.summary, "completed late");
    } finally {
      finishClose.resolve();
      finishLateClose.resolve();
      await agents.stop();
    }
  });

  test("rejects budget/depth escalation and cascades parent cancellation", async () => {
    const root = await workspace();
    const host = new FakeHost();
    host.addRoot("main");
    const agents = await AgentManager.create({
      workspaceRoot: root,
      host,
      maxConcurrentAgents: 3,
      maxDepth: 2,
      idFactory: sequence("tree"),
    });
    const parent = await agents.spawn({
      ...task("main", root, "parent"),
      workspaceMode: "shared-write",
      budget: { maxTurns: 4, maxToolCalls: 8, maxInputTokens: 2_000, maxOutputTokens: 1_000, maxChildren: 1 },
    });
    await host.waitForStarts(1);
    await assert.rejects(
      agents.spawn({
        ...task(parent.id, root, "too large"),
        budget: { maxTurns: 5, maxToolCalls: 4, maxInputTokens: 1_000, maxOutputTokens: 500, maxChildren: 0 },
      }),
      /exceeds parent/,
    );
    const child = await agents.spawn({
      ...task(parent.id, root, "nested"),
      budget: { maxTurns: 2, maxToolCalls: 4, maxInputTokens: 1_000, maxOutputTokens: 500, maxChildren: 0 },
    });
    await host.waitForStarts(2);
    await assert.rejects(agents.spawn(task(child.id, root, "too deep")), /depth 3 exceeds/);
    const cancelled = await agents.cancel(parent.id, "stop the tree");
    assert.equal(cancelled.status, "cancelled");
    assert.equal(agents.list().find((agent) => agent.id === child.id)?.status, "cancelled");
    await agents.stop();
  });
  test("forks each child from its parent's conversation at the spawn and budgets only the child's own work", async () => {
    const root = await workspace();
    const host = new FakeHost();
    host.addForkableRoot("main", [
      { role: "user", text: "Plan the release." },
      { role: "assistant", text: "PARENT_ANSWER" },
    ], usage(900, 450));
    const agents = await AgentManager.create({
      workspaceRoot: root,
      host,
      maxConcurrentAgents: 1,
      idFactory: sequence("fork"),
      clock: () => new Date("2026-08-10T00:00:00.000Z"),
    });
    const first = await agents.spawn(task("main", root, "check the changelog"));
    const queued = await agents.spawn(task("main", root, "check the tests"));
    host.advance("main");
    await host.waitForStarts(1);

    assert.deepEqual(host.forks.get(first.sessionId), { sessionId: "main", entryId: "main-leaf-0", messageCount: 2 });
    const prompt = host.prompts.get(first.sessionId) ?? "";
    assert.match(prompt, /^You are a child task forked from the conversation above\./);
    assert.match(prompt, /Your objective:\ncheck the changelog\n/);
    assert.match(prompt, /Return a concise result with summary, evidence references, changed files, and open questions\./);

    // The inherited 900/450 tokens would break a 1000/500 budget; only the child's 200/100 count.
    host.finish(first.sessionId, "CHANGELOG_OK", usage(200, 100));
    const [finished] = await agents.join([first.id], 1_000);
    assert.equal(finished?.status, "succeeded");
    assert.equal(finished?.result?.summary, "CHANGELOG_OK");
    assert.deepEqual(finished?.result?.usage, usage(200, 100));

    // The queued child forks where the parent stood when it was spawned, not when it starts.
    await host.waitForStarts(2);
    assert.deepEqual(host.forks.get(queued.sessionId), { sessionId: "main", entryId: "main-leaf-0", messageCount: 2 });
    host.settle(queued.sessionId);
    const [settled] = await agents.join([queued.id], 1_000);
    assert.equal(settled?.status, "succeeded");
    assert.equal(settled?.result?.summary, "Agent completed.");
    await agents.stop();
  });

  test("returns a result only to an agent that delegated it, and records where each task was dispatched", async () => {
    const root = await workspace();
    const host = new FakeHost();
    host.addForkableRoot("main", [
      { role: "user", text: "Plan the release." },
      { role: "assistant", text: "PARENT_ANSWER" },
    ], usage(10, 5));
    const agents = await AgentManager.create({ workspaceRoot: root, host, maxConcurrentAgents: 2, idFactory: sequence("origin") });
    const mine = await agents.spawn({ ...task("main", root, "a task the user started"), origin: "user" });
    const delegated = await agents.spawn({ ...task("main", root, "a task the agent delegated"), origin: "agent" });
    assert.equal(mine.origin, "user");
    assert.equal(mine.parentMessageCount, 2);
    assert.equal(delegated.origin, "agent");
    assert.equal(delegated.parentMessageCount, 2);
    await host.waitForStarts(2);

    host.finish(mine.sessionId, "USER_TASK_RESULT");
    host.finish(delegated.sessionId, "DELEGATED_RESULT");
    const joined = await agents.join([mine.id, delegated.id], 1_000);
    assert.deepEqual(joined.map((agent) => agent.result?.summary), ["USER_TASK_RESULT", "DELEGATED_RESULT"]);
    await waitFor(() => host.sent.some((entry) => entry.sessionId === "main"));
    await agents.stop();

    // The person reads their own task in its session; only the delegating agent is woken.
    const delivered = host.sent.filter((entry) => entry.sessionId === "main");
    assert.equal(delivered.length, 1);
    const [entry] = delivered;
    assert.equal(entry?.mode, "next");
    assert.deepEqual(parseChildResultMessage(entry?.text ?? ""), { agentId: delegated.id, status: "succeeded" });
    const body = /^<child-task-result [^>]+>\n([\s\S]*)\n<\/child-task-result>$/.exec(entry?.text ?? "")?.[1];
    assert.equal(JSON.parse(body ?? "{}").summary, "DELEGATED_RESULT");
    assert.ok(host.sent.every((sent) => !sent.text.includes("USER_TASK_RESULT")));
  });

  test("keeps the original task prompt when the parent conversation cannot be forked", async () => {
    const root = await workspace();
    const host = new FakeHost();
    host.addRoot("main");
    const agents = await AgentManager.create({ workspaceRoot: root, host, maxConcurrentAgents: 1, idFactory: sequence("plain") });
    const child = await agents.spawn(task("main", root, "inspect alpha"));
    await host.waitForStarts(1);
    assert.equal(host.forks.get(child.sessionId), undefined);
    assert.equal(host.prompts.get(child.sessionId), "inspect alpha\n\nReturn a concise result with summary, evidence references, "
      + "changed files, and open questions. Stay within the delegated budget and workspace mode.");
    host.finish(child.sessionId, "alpha result");
    await agents.join([child.id], 1_000);
    await agents.stop();
  });
});

class FakeHost implements AgentSessionHost {
  readonly started: string[] = [];
  readonly deletedSessions: string[] = [];
  beforeClose?: (sessionId: string) => Promise<void>;
  readonly sent: Array<{ sessionId: string; text: string; mode: AgentMessageMode }> = [];
  readonly authorizations = new Map<string, NonNullable<AgentSessionSpec["authorization"]>>();
  readonly forks = new Map<string, SessionForkPoint | undefined>();
  readonly prompts = new Map<string, string>();
  readonly #forkable = new Map<string, { leaf: number }>();
  readonly #snapshots = new Map<string, SessionView>();
  readonly #listeners = new Map<string, Set<(event: RuntimeEvent) => void>>();
  readonly #idle = new Map<string, { promise: Promise<void>; resolve: () => void }>();

  addRoot(sessionId: string): void {
    this.#snapshots.set(sessionId, snapshot(sessionId, "/workspace"));
  }

  /** A root whose conversation children can fork, like a live Pi session. */
  addForkableRoot(sessionId: string, messages: RuntimeMessage[], used: RuntimeUsage): void {
    this.#snapshots.set(sessionId, { ...snapshot(sessionId, "/workspace"), messages, messageCount: messages.length, usage: used });
    this.#forkable.set(sessionId, { leaf: 0 });
  }

  advance(sessionId: string): void {
    const forkable = this.#forkable.get(sessionId);
    if (forkable) forkable.leaf += 1;
  }

  agentForkPoint(sessionId: string): SessionForkPoint | undefined {
    const forkable = this.#forkable.get(sessionId);
    const messageCount = this.#snapshots.get(sessionId)?.messages.length ?? 0;
    return forkable ? { sessionId, entryId: `${sessionId}-leaf-${forkable.leaf}`, messageCount } : undefined;
  }

  async createAgentSession(
    sessionId: string,
    cwd: string,
    authorization: NonNullable<AgentSessionSpec["authorization"]>,
    fork?: SessionForkPoint,
  ): Promise<{ forked: boolean } | void> {
    this.forks.set(sessionId, fork);
    this.authorizations.set(sessionId, structuredClone(authorization));
    const source = fork ? this.#snapshots.get(fork.sessionId) : undefined;
    if (!source) {
      this.#snapshots.set(sessionId, snapshot(sessionId, cwd));
      return;
    }
    this.#snapshots.set(sessionId, {
      ...snapshot(sessionId, cwd),
      messages: structuredClone(source.messages),
      messageCount: source.messages.length,
      usage: structuredClone(source.usage),
    });
    return { forked: true };
  }

  hasAgentSession(sessionId: string): boolean {
    return this.#snapshots.has(sessionId);
  }

  async startAgentPrompt(sessionId: string, text: string): Promise<void> {
    const current = this.required(sessionId);
    const idle = deferredVoid();
    this.#idle.set(sessionId, idle);
    this.#snapshots.set(sessionId, {
      ...current,
      status: "running",
      messages: [...current.messages, { role: "user", text }],
    });
    this.started.push(sessionId);
    this.prompts.set(sessionId, text);
    this.emit(sessionId, "run.started");
  }

  async sendAgentMessage(sessionId: string, text: string, mode: AgentMessageMode): Promise<void> {
    this.sent.push({ sessionId, text, mode });
  }

  async waitForAgentIdle(sessionId: string): Promise<void> {
    await this.#idle.get(sessionId)?.promise;
  }

  async abortAgentSession(sessionId: string): Promise<void> {
    const current = this.#snapshots.get(sessionId);
    if (current) this.#snapshots.set(sessionId, { ...current, status: "idle" });
    this.#idle.get(sessionId)?.resolve();
  }

  snapshotAgentSession(sessionId: string): SessionView {
    return structuredClone(this.required(sessionId));
  }

  subscribeAgentSession(sessionId: string, sink: (event: RuntimeEvent) => void): () => void {
    const listeners = this.#listeners.get(sessionId) ?? new Set();
    listeners.add(sink);
    this.#listeners.set(sessionId, listeners);
    return () => listeners.delete(sink);
  }

  async closeAgentSession(sessionId: string): Promise<void> {
    await this.beforeClose?.(sessionId);
    this.#snapshots.delete(sessionId);
    this.#listeners.delete(sessionId);
    this.#idle.delete(sessionId);
  }

  async deleteAgentSession(sessionId: string): Promise<void> {
    assert.equal(this.#snapshots.has(sessionId), false);
    this.deletedSessions.push(sessionId);
  }

  finish(sessionId: string, summary: string, used = usage(0, 0)): void {
    const current = this.required(sessionId);
    this.#snapshots.set(sessionId, {
      ...current,
      status: "idle",
      messages: [...current.messages, { role: "assistant", text: summary }],
      usage: addUsage(current.usage, used),
    });
    this.emit(sessionId, "run.settled");
    this.#idle.get(sessionId)?.resolve();
  }

  /** Ends a run that produced no reply of its own. */
  settle(sessionId: string): void {
    this.#snapshots.set(sessionId, { ...this.required(sessionId), status: "idle" });
    this.emit(sessionId, "run.settled");
    this.#idle.get(sessionId)?.resolve();
  }

  async waitForStarts(count: number): Promise<void> {
    await waitFor(() => this.started.length >= count);
  }

  private emit(sessionId: string, type: RuntimeEvent["type"]): void {
    const event: RuntimeEvent = {
      id: `${sessionId}-${type}`,
      sessionId,
      upstreamSessionId: `fake-${sessionId}`,
      type,
      ts: "2026-08-10T00:00:00.000Z",
      transient: false,
      payload: {},
    };
    for (const listener of this.#listeners.get(sessionId) ?? []) listener(event);
  }

  private required(sessionId: string): SessionView {
    const value = this.#snapshots.get(sessionId);
    if (!value) throw new Error(`Missing fake session: ${sessionId}`);
    return value;
  }
}

function task(parentId: string, cwd: string, objective: string) {
  return {
    parentId,
    cwd,
    objective,
    workspaceMode: "shared-read" as const,
    budget: { maxTurns: 2, maxToolCalls: 4, maxInputTokens: 1_000, maxOutputTokens: 500, maxChildren: 0 },
  };
}

async function workspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "pspore-agent-manager-"));
  roots.push(root);
  return root;
}

function snapshot(sessionId: string, cwd: string): SessionView {
  return {
    sessionId,
    upstreamSessionId: `fake-${sessionId}`,
    cwd,
    status: "idle",
    thinking: "off",
    messages: [],
    messageCount: 0,
    messageOffset: 0,
    queue: { steering: [], followUp: [] },
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, costUsd: 0 },
  };
}

function usage(input: number, output: number): RuntimeUsage {
  return { input, output, cacheRead: 0, cacheWrite: 0, total: input + output, costUsd: 0 };
}

function addUsage(left: RuntimeUsage, right: RuntimeUsage): RuntimeUsage {
  return {
    input: left.input + right.input,
    output: left.output + right.output,
    cacheRead: left.cacheRead + right.cacheRead,
    cacheWrite: left.cacheWrite + right.cacheWrite,
    total: left.total + right.total,
    costUsd: left.costUsd + right.costUsd,
  };
}

function deferredVoid(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function sequence(prefix: string): () => string {
  let value = 0;
  return () => `${prefix}-${++value}`;
}

async function waitFor(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("Timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

test("a delivered child result names its task and fits the mailbox however long the reply", () => {
  const result = {
    status: "succeeded" as const,
    summary: `"quoted"\n${"长".repeat(20_000)}`,
    evidenceRefs: [],
    changedFiles: [],
    openQuestions: [],
    usage: usage(1, 1),
  };
  const message = childResultMessage("task-1", result);
  assert.ok(message.length <= MAX_AGENT_MESSAGE_CHARS);
  assert.deepEqual(parseChildResultMessage(message), { agentId: "task-1", status: "succeeded" });
  const body = JSON.parse(/^<child-task-result [^>]+>\n([\s\S]*)\n<\/child-task-result>$/.exec(message)?.[1] ?? "{}") as { summary: string };
  assert.match(body.summary, /^"quoted"\n长/);
  assert.match(body.summary, /\n\[Shortened\. agent_join returns the full result\.\]$/);
  const short = childResultMessage("task-2", { ...result, summary: "done" });
  assert.equal(JSON.parse(/\n([\s\S]*)\n/.exec(short)?.[1] ?? "{}").summary, "done");
  // Text that merely resembles a result is still the user's.
  assert.equal(parseChildResultMessage('<child-task-result id="x" status="maybe">\n{}'), undefined);
  assert.equal(parseChildResultMessage('say <child-task-result id="x" status="succeeded">\n{}'), undefined);
});
