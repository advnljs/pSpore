import assert from "node:assert/strict";
import test from "node:test";

import type { SessionView } from "../../src/domain/runtime.js";
import { initialKernelState } from "../../src/kernel/state.js";
import {
  decodeAgentInstanceId,
  decodeDesktopCommand,
  decodeDesktopLanguageReload,
  decodeDesktopLlmSettingsUpdate,
  decodeSelectedSession,
  toProtocolInvocation,
  type DesktopCommand,
} from "../../src/desktop/ipc-contract.js";
import {
  assertSafeProtocolValue,
  validateEventEnvelope,
  validateKernelState,
  validateServerHello,
} from "../../src/desktop/validation.js";

test("workspace selection reports accept only bounded session identifiers", () => {
  assert.equal(decodeSelectedSession("run:job-1"), "run:job-1");
  for (const input of [undefined, "", "a\n", "a".repeat(129), { sessionId: "main" }]) {
    assert.throws(() => decodeSelectedSession(input), /selected session/);
  }
});

test("a language reload accepts only a bounded composer handoff and preserves its exact contents", () => {
  const handoff = {
    target: { sessionId: "main", upstreamSessionId: "original-transcript" },
    text: " draft across two lines\n第二行 ",
    attachments: [{ path: "/tmp/QA 文件.txt", kind: "file" }, { path: "C:\\QA\\目录", kind: "directory" }],
    selectionStart: 1,
    selectionEnd: 8,
    selectionDirection: "backward",
  };
  const reload = { active: handoff, parked: [handoff] };
  assert.deepEqual(decodeDesktopLanguageReload(reload), reload);
  const empty = { ...handoff, target: { sessionId: "main" }, text: "", attachments: [], selectionStart: 0, selectionEnd: 0 };
  assert.deepEqual(decodeDesktopLanguageReload({ active: empty, parked: [] }), { active: empty, parked: [] });
  for (const invalid of [
    { selectionStart: 9 },
    { selectionEnd: handoff.text.length + 1 },
    { selectionDirection: "left" },
    { attachments: [{ path: "/tmp/test", kind: "symlink" }] },
    { text: "x".repeat(65_537) },
    { target: { sessionId: "main", upstreamSessionId: "", extra: true } },
  ]) {
    assert.throws(() => decodeDesktopLanguageReload({ active: { ...handoff, ...invalid }, parked: [] }));
  }
});

test("Agent upgrades require a bounded instance identifier, not a service command", () => {
  assert.equal(decodeAgentInstanceId("agent-1"), "agent-1");
  for (const input of [undefined, "", "agent\n", "a".repeat(129), { instanceId: "agent-1", restart: true }]) {
    assert.throws(() => decodeAgentInstanceId(input), /Agent instance/);
  }
  assert.throws(() => decodeDesktopCommand({ action: "agent.upgrade", instanceId: "agent-1" }), /not allowlisted/);
});

test("desktop IPC decoder exposes only bounded allowlisted actions", () => {
  const cancellation = { action: "queue.cancel", sessionId: "main", mode: "followUp", index: 0, revision: 7 } as const;
  assert.deepEqual(decodeDesktopCommand(cancellation), cancellation);
  assert.deepEqual(toProtocolInvocation(cancellation, { stagingPath: (name) => `/tmp/staging/${name}` }), {
    type: "session.queue.cancel", sessionId: "main", payload: { mode: "followUp", index: 0, revision: 7 },
  });
  for (const invalid of [{ mode: "all" }, { index: -1 }, { index: 0.1 }, { revision: undefined }, { revision: -1 }, { extra: true }]) {
    assert.throws(() => decodeDesktopCommand({ ...cancellation, ...invalid }));
  }
  assert.deepEqual(decodeDesktopCommand({ action: "prompt", text: "hello", sessionId: "session-1" }), {
    action: "prompt",
    text: "hello",
    sessionId: "session-1",
  });
  assert.deepEqual(decodeDesktopCommand({ action: "approval.resolve", approvalId: "approval-1", approved: true, scope: "once" }), {
    action: "approval.resolve",
    approvalId: "approval-1",
    approved: true,
    scope: "once",
  });
  assert.deepEqual(decodeDesktopCommand({ action: "resources.inspect", stagingName: "review-helper.v1" }), {
    action: "resources.inspect",
    stagingName: "review-helper.v1",
  });
  assert.deepEqual(decodeDesktopCommand({ action: "session.create", title: "Research" }), {
    action: "session.create",
    title: "Research",
  });
  assert.deepEqual(decodeDesktopCommand({ action: "session.delete", sessionId: "session-1" }), {
    action: "session.delete",
    sessionId: "session-1",
  });
  assert.throws(() => decodeDesktopCommand({ action: "session.delete" }), /sessionId/);
  assert.deepEqual(decodeDesktopCommand({ action: "session.context-window", sessionId: "session-1", tokens: 64_000 }), {
    action: "session.context-window", sessionId: "session-1", tokens: 64_000,
  });
  assert.deepEqual(decodeDesktopCommand({ action: "session.context-window", sessionId: "session-1", tokens: null }), {
    action: "session.context-window", sessionId: "session-1", tokens: null,
  });
  for (const tokens of [32_767, 10_000_001, 64_000.5, "64000", undefined]) {
    assert.throws(() => decodeDesktopCommand({ action: "session.context-window", sessionId: "session-1", tokens }), /tokens|missing/);
  }
  assert.deepEqual(decodeDesktopCommand({ action: "queue.send-now", sessionId: "session-1", index: 2 }), {
    action: "queue.send-now",
    sessionId: "session-1",
    index: 2,
  });
  assert.deepEqual(
    decodeDesktopCommand({ action: "session.message", sessionId: "session-1", id: "entry-7", offset: 0, limit: 65_536 }),
    { action: "session.message", sessionId: "session-1", id: "entry-7", offset: 0, limit: 65_536 },
  );
  assert.deepEqual(decodeDesktopCommand({ action: "session.message", sessionId: "session-1", index: 4 }), {
    action: "session.message",
    sessionId: "session-1",
    index: 4,
  });
  // A slice larger than the daemon can publish would be cut on its way back, so
  // the renderer is not allowed to ask for one.
  assert.throws(
    () => decodeDesktopCommand({ action: "session.message", sessionId: "session-1", index: 4, limit: 65_537 }),
    /limit/,
  );
  assert.throws(() => decodeDesktopCommand({ action: "session.message", sessionId: "session-1" }), /needs id or index/);
  assert.throws(() => decodeDesktopCommand({ action: "shell.exec", command: "id" }), /not allowlisted/);
  assert.throws(() => decodeDesktopCommand({ action: "abort", channel: "arbitrary" }), /unknown fields/);
  assert.throws(() => decodeDesktopCommand({ action: "resources.inspect", stagingName: "../escape" }), /top-level staging/);
  assert.throws(() => decodeDesktopCommand({ action: "agent.join", agentIds: [] }), /contain 1-32/);
  assert.throws(
    () => decodeDesktopCommand({ action: "resources.install", stagingName: "skill", expectedDigest: "ABC" }),
    /lowercase SHA-256/,
  );
});

test("desktop LLM settings decoder rejects ambiguous secrets and unsafe endpoints", () => {
  const valid = {
    provider: "deepseek",
    model: "deepseek-v4-flash",
    baseUrl: "",
    api: "provider-default",
    thinking: "off",
    customModel: false,
    permissionMode: "ask_risky",
    apiKey: "test-key",
    clearApiKey: false,
    clearCookie: false,
  } as const;
  assert.deepEqual(decodeDesktopLlmSettingsUpdate(valid), valid);
  const custom = {
    ...valid,
    provider: "custom-openai",
    model: "private-model",
    baseUrl: "https://gateway.example.com/v1",
    api: "openai-completions",
    customModel: true,
    permissionMode: "ask_risky",
    cookie: "session=proxy",
  } as const;
  assert.deepEqual(decodeDesktopLlmSettingsUpdate(custom), custom);
  assert.throws(
    () => decodeDesktopLlmSettingsUpdate({ ...custom, baseUrl: "https://user:pass@example.com/v1" }),
    /without credentials/,
  );
  assert.throws(
    () => decodeDesktopLlmSettingsUpdate({ ...valid, apiKey: "line\nbreak" }),
    /cannot contain line breaks/,
  );
  assert.throws(
    () => decodeDesktopLlmSettingsUpdate({ ...valid, cookie: "line\nbreak" }),
    /cannot contain line breaks/,
  );
  assert.throws(
    () => decodeDesktopLlmSettingsUpdate({ ...valid, clearApiKey: true }),
    /set and clear/,
  );
  assert.throws(
    () => decodeDesktopLlmSettingsUpdate({ ...custom, clearCookie: true }),
    /set and clear/,
  );
  assert.throws(
    () => decodeDesktopLlmSettingsUpdate({ ...valid, provider: "../escape" }),
    /must be one of/,
  );
  assert.throws(
    () => decodeDesktopLlmSettingsUpdate({ ...valid, customModel: true }),
    /only available for custom-openai/,
  );
  assert.throws(() => decodeDesktopLlmSettingsUpdate({ ...custom, api: "anthropic-messages" }), /OpenAI-compatible/);
  assert.deepEqual(
    decodeDesktopLlmSettingsUpdate({ ...valid, permissionMode: "allow_all" }),
    { ...valid, permissionMode: "allow_all" },
  );
  assert.throws(
    () => decodeDesktopLlmSettingsUpdate({ ...valid, permissionMode: "bypass" }),
    /permissionMode must be one of/,
  );
  assert.throws(
    () => decodeDesktopLlmSettingsUpdate({ ...valid, permissionMode: undefined }),
    /permissionMode/,
  );
  assert.deepEqual(decodeDesktopLlmSettingsUpdate({
    ...valid,
    autoCompactionEnabled: false,
    autoCompactionTriggerTokens: 80_000,
    autoCompactionReserveTokens: 24_576,
    autoCompactionKeepRecentTokens: 12_288,
  }), {
    ...valid,
    autoCompactionEnabled: false,
    autoCompactionTriggerTokens: 80_000,
    autoCompactionReserveTokens: 24_576,
    autoCompactionKeepRecentTokens: 12_288,
  });
  assert.throws(
    () => decodeDesktopLlmSettingsUpdate({ ...valid, autoCompactionKeepRecentTokens: 0 }),
    /positive integer/,
  );
  assert.throws(
    () => decodeDesktopLlmSettingsUpdate({ ...valid, autoCompactionTriggerTokens: 1_000_001 }),
    /positive integer/,
  );
});

test("desktop command mapping fixes session, resource root, and child ceiling", () => {
  const paths = { stagingPath: (name: string) => `/private/workspace/staging/${name}` };
  assert.deepEqual(toProtocolInvocation({ action: "steer", text: "redirect", sessionId: "session-1" }, paths), {
    type: "session.prompt",
    payload: { text: "redirect", mode: "steer" },
    sessionId: "session-1",
  });
  assert.deepEqual(toProtocolInvocation({ action: "resources.inspect", stagingName: "safe-skill" }, paths), {
    type: "resources.inspect",
    payload: { stagingPath: "/private/workspace/staging/safe-skill" },
  });
  assert.deepEqual(toProtocolInvocation({ action: "queue.send-now", sessionId: "session-1", index: 2 }, paths), {
    type: "session.queue.send-now",
    payload: { index: 2 },
    sessionId: "session-1",
  });
  assert.deepEqual(toProtocolInvocation({ action: "session.delete", sessionId: "session-1" }, paths), {
    type: "session.delete",
    payload: {},
    sessionId: "session-1",
  });
  assert.deepEqual(toProtocolInvocation(decodeDesktopCommand({ action: "agent.delete", agentId: "child-1" }), paths), {
    type: "agent.delete", payload: { agentId: "child-1" },
  });
  assert.throws(() => decodeDesktopCommand({ action: "agent.delete", agentId: "child-1", path: "/arbitrary" }), /unknown|unexpected/i);
  const spawn = toProtocolInvocation({ action: "agent.spawn", objective: "bounded work", parentId: "session-1" }, paths);
  assert.equal(spawn.type, "agent.spawn");
  assert.deepEqual(spawn.payload["workspaceMode"], "shared-read");
  assert.deepEqual((spawn.payload["budget"] as Record<string, unknown>)["maxChildren"], 0);

  const commands: DesktopCommand[] = [
    { action: "jobs.list" },
    { action: "runs.list" },
    { action: "notifications.list" },
    { action: "agents.list" },
    { action: "mcp.servers" },
    { action: "mcp.tools" },
    { action: "resources.list" },
    { action: "skills.list" },
    { action: "skills.catalog" },
    { action: "plugins.list" },
  ];
  for (const command of commands) assert.deepEqual(toProtocolInvocation(command, paths).payload, {});
});

test("desktop validates snapshots, hello frames, event types, and JSON bounds", () => {
  const snapshot = initialKernelState();
  assert.deepEqual(validateKernelState(snapshot), snapshot);
  const hello = {
    v: 1,
    kind: "hello_ack",
    id: "hello-1",
    protocolVersion: 1,
    instanceId: "daemon-1",
    streamId: "stream-1",
    latestSeq: 0,
    replayFromSeq: 1,
    snapshot,
  };
  assert.deepEqual(validateServerHello(hello), hello);
  const event = {
    v: 1,
    kind: "event",
    id: "event-1",
    streamId: "stream-1",
    seq: 1,
    ts: "2026-08-10T00:00:00.000Z",
    durable: false,
    type: "transcript.delta",
    payload: { sessionId: "main", upstreamSessionId: "upstream-main", itemId: "item-1", kind: "text", delta: "" },
  };
  assert.deepEqual(validateEventEnvelope(event), event);
  assert.throws(
    () => validateEventEnvelope({ ...event, payload: { ...event.payload, kind: "speech" } }),
    /kind must be text or thinking/,
  );
  assert.throws(() => validateEventEnvelope({ ...event, type: "renderer.eval" }), /not allowlisted/);
  const deleted = { ...event, durable: true, type: "session.closed", payload: { deletedAgentId: "child-1", sessionId: "agent:child-1", revision: 4 } };
  assert.deepEqual(validateEventEnvelope(deleted), deleted);
  assert.throws(() => validateEventEnvelope({ ...deleted, payload: { ...deleted.payload, sessionId: "main" } }), /does not match sessionId/);
  assert.throws(() => validateKernelState({ ...snapshot, arbitrary: true }), /unknown fields/);
  const nested: unknown[] = [];
  let cursor = nested;
  for (let index = 0; index < 40; index++) {
    const next: unknown[] = [];
    cursor.push(next);
    cursor = next;
  }
  assert.throws(() => assertSafeProtocolValue(nested), /nesting depth/);
});

test("desktop opens a listed session on demand and accepts the sessions of scheduled runs", () => {
  const paths = { stagingPath: (name: string) => `/private/workspace/staging/${name}` };
  const open = { action: "session.open", sessionId: "session-run-0c72b0f5" } as const;
  assert.deepEqual(decodeDesktopCommand(open), open);
  assert.deepEqual(toProtocolInvocation(open, paths), { type: "session.open", payload: {}, sessionId: "session-run-0c72b0f5" });
  for (const input of [
    { action: "session.open" },
    { action: "session.open", sessionId: "" },
    { action: "session.open", sessionId: "a".repeat(129) },
    { action: "session.open", sessionId: "main", text: "load and run this" },
  ]) {
    assert.throws(() => decodeDesktopCommand(input), /session\.open|unknown|sessionId/);
  }

  const view: SessionView = {
    sessionId: "session-run-0c72b0f5",
    upstreamSessionId: "upstream-run",
    cwd: "/workspace",
    status: "idle",
    thinking: "off",
    messageCount: 4,
    messageOffset: 4,
    queue: { steering: [], followUp: [] },
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, costUsd: 0 },
    messages: [],
    dormant: true,
    rootSession: {
      title: "friday-menu",
      titleSource: "default",
      createdAt: "2026-12-11T07:00:00.000Z",
      updatedAt: "2026-12-11T07:03:00.000Z",
      scheduled: { jobId: "friday-menu", runId: "0c72b0f5" },
    },
  };
  const snapshot = { ...initialKernelState(), sessions: { [view.sessionId]: view } };
  assert.deepEqual(validateKernelState(snapshot), snapshot);
  const withView = (patch: Record<string, unknown>) => ({ ...snapshot, sessions: { [view.sessionId]: { ...view, ...patch } } });
  assert.throws(() => validateKernelState(withView({ dormant: false })), /dormant must be true/);
  for (const scheduled of [{ jobId: "friday-menu" }, { jobId: "", runId: "0c72b0f5" }, { jobId: "x".repeat(129), runId: "0c72b0f5" }, "friday-menu"]) {
    assert.throws(
      () => validateKernelState(withView({ rootSession: { ...view.rootSession, scheduled } })),
      /rootSession\.scheduled/,
    );
  }
});
