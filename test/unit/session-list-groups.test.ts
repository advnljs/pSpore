import assert from "node:assert/strict";
import test from "node:test";

import type { AgentRecord } from "../../src/agents/types.js";
import type { RunRecord } from "../../src/automation/types.js";
import type { RootSessionMetadata, SessionView } from "../../src/domain/runtime.js";
import { initialKernelState, type KernelState } from "../../src/kernel/state.js";
import { kernelMetrics, presentSessions, SCHEDULED_GROUP_ID } from "../../src/ui/shared/presentation.js";

test("folds the sessions of scheduled runs into one group after the pinned sessions", () => {
  const kernel = state({
    sessions: [
      session("chat-old", "2026-12-10T08:00:00.000Z"),
      session("chat-new", "2026-12-13T08:00:00.000Z"),
      session("chat-pinned", "2026-12-01T08:00:00.000Z", { pinned: true }),
      session("menu-1", "2026-12-11T07:00:00.000Z", { scheduled: { jobId: "menu", runId: "run-1" } }),
      session("menu-2", "2026-12-12T07:00:00.000Z", { scheduled: { jobId: "menu", runId: "run-2" } }),
    ],
  });
  const collapsed = presentSessions(kernel, "chat-new");
  assert.deepEqual(collapsed.map(({ id }) => id), ["chat-pinned", SCHEDULED_GROUP_ID, "chat-new", "chat-old"]);
  const header = collapsed[1];
  assert.equal(header?.kind, "group");
  assert.equal(header?.count, 2);
  assert.equal(header?.expanded, false);
  assert.equal(header?.selected, false);

  const expanded = presentSessions(kernel, "chat-new", { scheduledExpanded: true });
  assert.deepEqual(expanded.map(({ id }) => id), ["chat-pinned", SCHEDULED_GROUP_ID, "menu-2", "menu-1", "chat-new", "chat-old"]);
  assert.deepEqual(expanded.filter(({ group }) => group === "scheduled").map(({ id }) => id), [SCHEDULED_GROUP_ID, "menu-2", "menu-1"]);
  assert.equal(expanded.find(({ id }) => id === "menu-2")?.name, "menu");
  assert.equal(expanded[1]?.expanded, true);
});

test("keeps the selected scheduled session and its child tasks listed while the group is folded", () => {
  const kernel = state({
    sessions: [
      session("chat", "2026-12-13T08:00:00.000Z"),
      session("menu-1", "2026-12-11T07:00:00.000Z", { scheduled: { jobId: "menu", runId: "run-1" } }),
      session("menu-2", "2026-12-12T07:00:00.000Z", { scheduled: { jobId: "menu", runId: "run-2" } }),
      session("agent:child", "2026-12-12T07:01:00.000Z"),
    ],
    agents: [agent("child", "menu-2", "agent:child")],
  });
  assert.deepEqual(presentSessions(kernel, "menu-2").map(({ id }) => id), [SCHEDULED_GROUP_ID, "menu-2", "child", "chat"]);
  assert.deepEqual(presentSessions(kernel, "agent:child").map(({ id }) => id), [SCHEDULED_GROUP_ID, "menu-2", "child", "chat"]);
  const folded = presentSessions(kernel, "chat");
  assert.deepEqual(folded.map(({ id }) => id), [SCHEDULED_GROUP_ID, "chat"], "a folded session's child tasks fold with it");
  assert.equal(folded.find(({ id }) => id === "child"), undefined);
});

test("lists a pinned scheduled session with the other pinned sessions, outside the group", () => {
  const kernel = state({
    sessions: [
      session("chat", "2026-12-13T08:00:00.000Z"),
      session("menu-1", "2026-12-11T07:00:00.000Z", { pinned: true, scheduled: { jobId: "menu", runId: "run-1" } }),
    ],
  });
  const rows = presentSessions(kernel, "chat");
  assert.deepEqual(rows.map(({ id }) => id), ["menu-1", "chat"]);
  assert.equal(rows[0]?.group, undefined);
});

test("offers a place to start when every session belongs to scheduled runs", () => {
  const kernel = state({
    sessions: [session("menu-1", "2026-12-11T07:00:00.000Z", { scheduled: { jobId: "menu", runId: "run-1" } })],
  });
  const rows = presentSessions(kernel, "main");
  assert.deepEqual(rows.map(({ id }) => id), [SCHEDULED_GROUP_ID, "main"]);
  assert.equal(rows.find(({ kind }) => kind === "main")?.sessionId, "main");
});

test("shows a running scheduled session on the folded header and counts its run once", () => {
  const running = { ...session("menu-1", "2026-12-11T07:00:00.000Z", { scheduled: { jobId: "menu", runId: "run-1" } }), status: "running" as const };
  const kernel = state({ sessions: [session("chat", "2026-12-13T08:00:00.000Z"), running], runs: [run("run-1", "running", "menu-1")] });
  assert.equal(presentSessions(kernel, "chat")[0]?.status, "running");
  assert.equal(kernelMetrics(kernel).runningTasks, 1);

  // Once the run has finished, the user's own message in that session is a running root of its own.
  const finished = state({ sessions: [running], runs: [run("run-1", "succeeded", "menu-1")] });
  assert.equal(kernelMetrics(finished).runningTasks, 1);
  assert.equal(kernelMetrics(state({ sessions: [{ ...running, status: "idle" }], runs: [run("run-1", "succeeded", "menu-1")] })).runningTasks, 0);
});

function state(input: { sessions: SessionView[]; agents?: AgentRecord[]; runs?: RunRecord[] }): KernelState {
  const initial = initialKernelState();
  return {
    ...initial,
    sessions: Object.fromEntries(input.sessions.map((value) => [value.sessionId, value])),
    agents: Object.fromEntries((input.agents ?? []).map((value) => [value.id, value])),
    runs: Object.fromEntries((input.runs ?? []).map((value) => [value.id, value])),
  };
}

function session(sessionId: string, createdAt: string, root: Partial<RootSessionMetadata> = {}): SessionView {
  const isRoot = !sessionId.startsWith("agent:");
  return {
    sessionId,
    upstreamSessionId: `upstream-${sessionId}`,
    cwd: "/workspace",
    status: "idle",
    thinking: "off",
    messageCount: 0,
    messageOffset: 0,
    queue: { steering: [], followUp: [] },
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, costUsd: 0 },
    messages: [],
    ...(isRoot
      ? {
          rootSession: {
            title: root.scheduled?.jobId ?? sessionId,
            titleSource: "user" as const,
            createdAt,
            updatedAt: createdAt,
            ...root,
          },
        }
      : {}),
  };
}

function agent(id: string, rootId: string, sessionId: string): AgentRecord {
  return {
    id,
    rootId,
    parentId: rootId,
    sessionId,
    depth: 1,
    objective: "Check the pantry",
    status: "running",
    createdAt: "2026-12-12T07:01:00.000Z",
  } as AgentRecord;
}

function run(id: string, status: RunRecord["status"], sessionId: string): RunRecord {
  return {
    version: 1,
    revision: 2,
    id,
    slotKey: `cron:menu:${id}`,
    source: "cron",
    jobId: "menu",
    scheduledFor: "2026-12-11T07:00:00.000Z",
    receivedAt: "2026-12-11T07:00:00.000Z",
    objective: "Write next week's menu",
    activity: { kind: "agent", prompt: "Write next week's menu", cwd: "/workspace" },
    policyRef: "default",
    concurrency: "forbid",
    timeoutMs: 1_800_000,
    delivery: { kind: "local-notification" },
    status,
    sessionId,
  };
}
