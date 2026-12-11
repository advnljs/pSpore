import assert from "node:assert/strict";
import test from "node:test";

import { initialKernelState } from "../../src/kernel/state.js";
import { createDesktopSmokeState } from "../../src/desktop/smoke-fixture.js";
import { canRestoreComposerTarget, CONNECTION_SETTLE_MS, DesktopStore } from "../../src/desktop/renderer/store.js";
import type { DesktopBootstrap, DesktopFrame } from "../../src/desktop/ipc-contract.js";
import { kernelMetrics, presentSessions } from "../../src/ui/shared/presentation.js";

test("desktop store applies authoritative snapshot and coalesced deltas in sequence", () => {
  const store = new DesktopStore();
  const bootstrap: DesktopBootstrap = {
    version: 1,
    connection: { phase: "connected", attempt: 0, instanceId: "daemon-1" },
    snapshot: initialKernelState(),
    cursors: { stream: 4 },
    versions: { pspore: "0.1.0", pi: "0.84.1", electron: "43.3.0", node: "24.19.0" },
  };
  store.applyBootstrap(bootstrap);
  const kernelBeforeDelta = store.snapshot().kernel;
  store.applyFrame({
    version: 1,
    kind: "delta",
    streamId: "stream",
    fromSeq: 5,
    seq: 6,
    sessionId: "main",
    itemId: "item-1",
    channel: "thinking",
    text: "private reasoning",
  });
  store.applyFrame({
    version: 1,
    kind: "delta",
    streamId: "stream",
    fromSeq: 7,
    seq: 7,
    sessionId: "main",
    itemId: "item-1",
    channel: "text",
    text: "hello",
  });
  assert.equal(store.snapshot().streamingText["main"], "hello");
  assert.equal(store.snapshot().streamingThinking["main"], "private reasoning");
  assert.equal(store.snapshot().cursors["stream"], 7);
  assert.equal(store.snapshot().kernel, kernelBeforeDelta, "streaming deltas must not clone the full history");

  store.applyFrame(eventFrame(8, "tool.started", {
    sessionId: "main",
    toolCallId: "tool-shell",
    toolName: "shell",
    input: { command: "node --version 2>/dev/null" },
  }));
  assert.equal(store.snapshot().activities.length, 1);
  assert.equal(store.snapshot().activities[0]?.label, "Running command");
  assert.equal(store.snapshot().activities[0]?.summary, "node --version 2>/dev/null");
  assert.equal(store.snapshot().activities[0]?.status, "running");
  assert.equal(store.snapshot().cursors["stream"], 8);

  store.applyFrame(eventFrame(9, "tool.completed", {
    sessionId: "main",
    toolCallId: "tool-shell",
    toolName: "shell",
    isError: false,
    result: { details: { capturedBytes: 12 } },
  }));
  assert.equal(store.snapshot().activities.length, 1);
  assert.equal(store.snapshot().activities[0]?.status, "succeeded");
  assert.equal(store.snapshot().activities[0]?.label, "Ran command");
  assert.equal(store.snapshot().activities[0]?.resultSummary, "12 B output captured");
  assert.equal(store.snapshot().cursors["stream"], 9);

  store.applyFrame(eventFrame(10, "tool.started", {
    sessionId: "main",
    toolCallId: "tool-mcp",
    toolName: "mcp_call",
    input: { serverId: "calendar", toolName: "list", arguments: { apiKey: "ds-sensitive-value-123456" } },
  }));
  const detail = store.snapshot().activities.at(-1)?.detail ?? "";
  assert.doesNotMatch(detail, /sensitive-value/);
  assert.match(detail, /\[redacted\]/);

  store.applyFrame(eventFrame(11, "runtime.error", {
    sessionId: "main",
    message: "model request failed",
  }));
  assert.equal(store.snapshot().activities.at(-1)?.label, "Cowork task failed");
  assert.equal(store.snapshot().activities.at(-1)?.status, "failed");
  assert.equal(store.snapshot().streamingText["main"], undefined);
  assert.equal(store.snapshot().streamingThinking["main"], undefined);
});

test("repeated model retries update one activity and discard the failed streaming fragment", () => {
  const store = new DesktopStore();
  store.applyFrame({ version: 1, kind: "snapshot", snapshot: initialKernelState(), cursors: { stream: 0 } });
  store.applyFrame(eventFrame(1, "run.started", { sessionId: "main" }));
  store.applyFrame({
    version: 1, kind: "delta", streamId: "stream", fromSeq: 2, seq: 2,
    sessionId: "main", itemId: "failed-item", channel: "text", text: "Partial answer",
  });
  assert.equal(store.snapshot().streamingText["main"], "Partial answer");
  store.applyFrame(eventFrame(3, "retry.started", {
    sessionId: "main", attempt: 1, maxAttempts: 10, delayMs: 10_000, discardedItemId: "failed-item",
  }));
  assert.equal(store.snapshot().streamingText["main"], undefined);
  store.applyFrame(eventFrame(4, "retry.started", { sessionId: "main", attempt: 2, maxAttempts: 10, delayMs: 10_000 }));
  const retries = () => store.snapshot().activities.filter(({ toolName }) => toolName === "retry");
  assert.equal(retries().length, 1);
  assert.equal(retries()[0]?.summary, "attempt 2 of 10");
  store.applyFrame(eventFrame(5, "retry.completed", { sessionId: "main", attempt: 2, success: false }));
  store.applyFrame(eventFrame(6, "runtime.error", { sessionId: "main", message: "Model retries exhausted" }));
  assert.equal(retries()[0]?.status, "failed");
  assert.ok(store.snapshot().activities.every(({ status }) => status === "failed"));
});

test("desktop store detects IPC ordering gaps and replaces stale state with a snapshot", () => {
  const store = new DesktopStore();
  store.applyBootstrap({
    version: 1,
    connection: { phase: "connected", attempt: 0 },
    snapshot: initialKernelState(),
    cursors: { stream: 1 },
    versions: { pspore: "0.1.0", pi: "0.84.1", electron: "43.3.0", node: "24.19.0" },
  });
  store.applyFrame(eventFrame(3, "runtime.error", { sessionId: "main", error: "gap" }));
  assert.deepEqual(store.snapshot().gap, { streamId: "stream", expected: 2, received: 3 });

  const replacement = { ...initialKernelState(), revision: 9 };
  store.applyFrame({ version: 1, kind: "snapshot", snapshot: replacement, cursors: { stream: 20 } });
  assert.equal(store.snapshot().kernel.revision, 9);
  assert.equal(store.snapshot().gap, undefined);
  assert.equal(store.snapshot().cursors["stream"], 20);
});

test("a draining snapshot preserves the selected view until a ready snapshot confirms deletion", () => {
  const store = new DesktopStore();
  const initial = createDesktopSmokeState(initialKernelState(), false);
  const main = initial.sessions["main"]!;
  const sessions = { main, selected: { ...main, sessionId: "selected" } };
  store.applyFrame({ version: 1, kind: "snapshot",
    snapshot: { ...initial, daemon: { phase: "ready" }, sessions }, cursors: { stream: 1 } });
  store.selectSession("selected");

  store.applyFrame({ version: 1, kind: "snapshot",
    snapshot: { ...initial, daemon: { phase: "draining" }, sessions: { main } }, cursors: { stream: 2 } });
  assert.equal(store.snapshot().selectedSessionId, "selected");
  assert.ok(store.snapshot().kernel.sessions["selected"]);
  store.applyFrame(eventFrame(3, "session.closed", { sessionId: "main", revision: 3 }));
  assert.equal(store.snapshot().cursors["stream"], 3);
  assert.equal(store.snapshot().selectedSessionId, "selected");

  store.applyFrame({ version: 1, kind: "snapshot",
    snapshot: { ...initial, daemon: { phase: "ready" }, sessions: { main } }, cursors: { stream: 4 } });
  assert.equal(store.snapshot().selectedSessionId, "main");
  assert.equal(store.snapshot().kernel.sessions["selected"], undefined);
  assert.deepEqual(store.snapshot().kernel.notifications, initial.notifications);
});

test("language reload selection accepts the original transcript through disconnect but rejects a replacement or deletion", () => {
  const store = new DesktopStore();
  assert.equal(store.restoreComposerTarget({ sessionId: "main" }), true, "startup permits drafts in the empty main");
  const initial = createDesktopSmokeState(initialKernelState(), false);
  const main = initial.sessions["main"]!;
  const side = { ...main, sessionId: "side", upstreamSessionId: "old" };
  const owner = { sessionId: "side", upstreamSessionId: "old" };
  store.applyFrame({ version: 1, kind: "snapshot", snapshot: { ...initial, sessions: { main, side } }, cursors: { stream: 1 } });
  store.applyFrame({ version: 1, kind: "connection", connection: { phase: "disconnected", attempt: 1 } });
  assert.equal(store.restoreComposerTarget(owner), true);
  assert.equal(store.snapshot().selectedSessionId, "side");

  const replaced = { ...side, upstreamSessionId: "new" };
  store.applyFrame({ version: 1, kind: "snapshot", snapshot: { ...initial, sessions: { main, side: replaced } }, cursors: { stream: 2 } });
  assert.equal(store.snapshot().selectedSessionId, "side");
  assert.equal(canRestoreComposerTarget(store.snapshot(), owner), false);
  assert.equal(store.restoreComposerTarget(owner), false);

  store.applyFrame(eventFrame(3, "session.closed", { sessionId: "side", revision: 3 }));
  assert.equal(store.snapshot().selectedSessionId, "main");
  assert.equal(store.restoreComposerTarget(owner), false);
  assert.equal(store.restoreComposerTarget({ sessionId: "main", upstreamSessionId: "removed-main" }), false);
});

test("running task metrics count execution records and preserve the automation ledger totals", () => {
  const initial = createDesktopSmokeState(initialKernelState(), false);
  const parent = initial.sessions["main"]!;
  const agent = Object.values(initial.agents)[0]!;
  const run = Object.values(initial.runs).find(({ status }) => status === "running")!;
  const kernel = {
    ...initial,
    sessions: {
      main: { ...parent, status: "running" as const },
      [agent.sessionId]: { ...parent, sessionId: agent.sessionId, status: "idle" as const },
      [`run:${run.id}`]: { ...parent, sessionId: `run:${run.id}`, status: "running" as const },
      "agent:orphan": { ...initial.sessions[agent.sessionId]!, sessionId: "agent:orphan", status: "running" as const },
    },
    agents: { [agent.id]: { ...agent, status: "running" as const }, queued: { ...agent, id: "queued", status: "queued" as const } },
    runs: { ...initial.runs, queued: { ...run, id: "queued", status: "queued" as const } },
  };
  assert.equal(kernelMetrics(kernel).runningTasks, 3);
  assert.equal(kernelMetrics(kernel).activeRuns, 2);
  assert.equal(kernelMetrics(kernel).runs, 3);
  const compacting = {
    ...parent, status: "idle" as const,
    compaction: { id: "manual", status: "running" as const, reason: "manual", startedAt: "2026-08-10T08:30:00.000Z" },
  };
  assert.equal(kernelMetrics({ ...kernel, sessions: { ...kernel.sessions, main: compacting } }).runningTasks, 3);
});

test("the child row shows its lifecycle status until the backing runtime finishes closing", () => {
  const initial = createDesktopSmokeState(initialKernelState(), false);
  const child = Object.values(initial.agents)[0]!;
  const session = initial.sessions[child.sessionId]!;
  const kernel = { ...initial, sessions: { ...initial.sessions, [child.sessionId]: { ...session, status: "running" as const } },
    agents: { ...initial.agents, [child.id]: { ...child, status: "succeeded" as const } } };
  const row = presentSessions(kernel, child.sessionId).find(({ id }) => id === child.id);
  assert.equal(row?.status, "succeeded");
  assert.equal(row?.selected, true);
  assert.equal(row?.active, true);
});

test("removing an agent returns a selected child to its parent and leaves other selections intact", () => {
  const store = new DesktopStore();
  const initial = createDesktopSmokeState(initialKernelState(), false);
  const main = initial.sessions["main"]!;
  const child = Object.values(initial.agents)[0]!;
  const parent = { ...main, sessionId: "session-later" };
  const selected = { ...child, rootId: parent.sessionId, parentId: parent.sessionId };
  const sibling = { ...selected, id: "fixture-sibling", sessionId: "agent:fixture-sibling" };
  const third = { ...selected, id: "fixture-third", sessionId: "agent:fixture-third" };
  const snapshot = {
    ...initial,
    sessions: { ...initial.sessions, [parent.sessionId]: parent, [sibling.sessionId]: { ...main, sessionId: sibling.sessionId },
      [third.sessionId]: { ...main, sessionId: third.sessionId } },
    agents: { [selected.id]: selected, [sibling.id]: sibling, [third.id]: third },
  };
  store.applyFrame({ version: 1, kind: "snapshot", snapshot, cursors: { stream: 1 } });
  store.selectSession(selected.sessionId);
  store.applyFrame(eventFrame(2, "session.closed", { deletedAgentId: sibling.id, sessionId: sibling.sessionId, revision: 43 }));
  assert.equal(store.snapshot().selectedSessionId, selected.sessionId);
  assert.equal(store.snapshot().kernel.agents[sibling.id], undefined);
  store.applyFrame(eventFrame(3, "session.closed", { sessionId: selected.sessionId, revision: 44 }));
  assert.equal(store.snapshot().selectedSessionId, parent.sessionId);
  assert.ok(store.snapshot().kernel.agents[selected.id], "The runtime can end without deleting the child task.");
  store.applyFrame(eventFrame(4, "session.closed", { deletedAgentId: selected.id, sessionId: selected.sessionId, revision: 45 }));
  assert.equal(store.snapshot().selectedSessionId, parent.sessionId);
  assert.ok(store.snapshot().kernel.agents[third.id]);
  assert.ok(store.snapshot().kernel.sessions[third.sessionId]);
  assert.ok(store.snapshot().kernel.sessions[parent.sessionId]);

  store.selectSession(third.sessionId);
  store.applyFrame(eventFrame(5, "session.closed", { deletedAgentId: third.id, sessionId: third.sessionId, revision: 46 }));
  assert.equal(store.snapshot().selectedSessionId, parent.sessionId);
});

function eventFrame(seq: number, type: string, payload: Record<string, unknown>): DesktopFrame {
  return {
    version: 1,
    kind: "event",
    event: {
      v: 1,
      kind: "event",
      id: `event-${seq}`,
      streamId: "stream",
      seq,
      ts: "2026-08-10T00:00:00.000Z",
      durable: false,
      type,
      payload,
    },
  };
}

test("a short reconnect stays presented as connected, a real outage does not", () => {
  let now = 1_000;
  const store = new DesktopStore(() => now);
  store.applyBootstrap({
    version: 1,
    connection: { phase: "connected", attempt: 0, instanceId: "daemon-1" },
    snapshot: initialKernelState(),
    cursors: {},
    versions: { pspore: "0.1.0", pi: "0.84.1", electron: "43.3.0", node: "24.19.0" },
  });
  assert.equal(store.snapshot().stableConnection.phase, "connected");

  // A long run drops and re-establishes the socket within the settle window:
  // the presented state must not flap, only `connection` records the truth.
  store.applyFrame({ version: 1, kind: "connection", connection: { phase: "disconnected", attempt: 1, message: "closed" } });
  assert.equal(store.snapshot().connection.phase, "disconnected");
  assert.equal(store.snapshot().stableConnection.phase, "connected");
  assert.equal(store.snapshot().reconnecting, true);
  assert.equal(store.snapshot().notice, "已连接本地守护进程");

  now += 400;
  store.applyFrame({ version: 1, kind: "connection", connection: { phase: "connecting", attempt: 2, message: "Reconnect attempt 2" } });
  assert.equal(store.snapshot().stableConnection.phase, "connected");

  now += 400;
  store.applyFrame({ version: 1, kind: "connection", connection: { phase: "connected", attempt: 0, instanceId: "daemon-1" } });
  assert.equal(store.snapshot().reconnecting, false);
  assert.equal(store.snapshot().stableConnection.phase, "connected");

  // An outage that outlives the window has to surface, even with no new frames.
  store.applyFrame({ version: 1, kind: "connection", connection: { phase: "disconnected", attempt: 1, message: "daemon stopped" } });
  assert.equal(store.snapshot().stableConnection.phase, "connected");
  now += CONNECTION_SETTLE_MS + 1;
  assert.equal(store.settleConnection(), true);
  assert.equal(store.snapshot().stableConnection.phase, "disconnected");
  assert.equal(store.snapshot().reconnecting, false);
  assert.equal(store.snapshot().notice, "daemon stopped");
});

test("streaming survives transient events the daemon shed under backpressure", () => {
  const store = new DesktopStore();
  store.applyBootstrap({
    version: 1,
    connection: { phase: "connected", attempt: 0, instanceId: "daemon-1" },
    snapshot: initialKernelState(),
    cursors: { stream: 10 },
    versions: { pspore: "0.1.0", pi: "0.84.1", electron: "43.3.0", node: "24.19.0" },
  });
  // seq 11..13 were shed; the next delivered delta starts at 14 and says so.
  store.applyFrame({
    version: 1,
    kind: "delta",
    streamId: "stream",
    fromSeq: 14,
    seq: 15,
    skipped: 3,
    sessionId: "main",
    itemId: "item-1",
    channel: "text",
    text: "resumed",
  });
  assert.equal(store.snapshot().streamingText["main"], "resumed");
  assert.equal(store.snapshot().cursors["stream"], 15);
  assert.equal(store.snapshot().gap, undefined);

  // A jump the daemon did not account for is still a real gap.
  store.applyFrame({
    version: 1,
    kind: "delta",
    streamId: "stream",
    fromSeq: 30,
    seq: 30,
    sessionId: "main",
    itemId: "item-1",
    channel: "text",
    text: "lost",
  });
  assert.equal(store.snapshot().gap?.expected, 16);
});
