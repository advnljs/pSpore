import assert from "node:assert/strict";
import test from "node:test";

import { DaemonBridge } from "../../src/desktop/daemon-bridge.js";
import { DesktopStore } from "../../src/desktop/renderer/store.js";
import { createDesktopSmokeState } from "../../src/desktop/smoke-fixture.js";
import { initialKernelState, type KernelState } from "../../src/kernel/state.js";
import { platformAgentToolCapabilities } from "../../src/platform/agent-tool-contract.js";
import { ACTIVE_TRANSCRIPTS_CAPABILITY } from "../../src/protocol/active-transcripts.js";
import type { EventEnvelope, ServerHelloFrame } from "../../src/protocol/schema.js";

test("desktop daemon bridge validates commands and coalesces text and thinking independently", async () => {
  const client = new FakeProtocolClient();
  const bridge = new DaemonBridge({
    socketPath: "/unused/daemon.sock",
    stagingRoot: "/private/workspace/staging",
    versions: { pspore: "0.1.0", pi: "0.84.1", electron: "43.3.0", node: "24.19.0" },
    reconnectDelay: () => 1,
    clientFactory: () => client,
  });
  const frames: unknown[] = [];
  bridge.subscribe((frame) => frames.push(frame));
  bridge.start();
  await waitFor(() => bridge.bootstrap().connection.phase === "connected");

  client.emit(event(1, "transcript.delta", { sessionId: "main", itemId: "item-1", kind: "thinking", delta: "check " }));
  client.emit(event(2, "transcript.delta", { sessionId: "main", itemId: "item-1", kind: "thinking", delta: "facts" }));
  client.emit(event(3, "transcript.delta", { sessionId: "main", itemId: "item-1", kind: "text", delta: "hel" }));
  client.emit(event(4, "transcript.delta", { sessionId: "main", itemId: "item-1", kind: "text", delta: "lo" }));
  await new Promise((resolve) => setTimeout(resolve, 45));
  const deltas = frames.filter((frame) => isRecord(frame) && frame["kind"] === "delta");
  assert.deepEqual(deltas, [
    {
      version: 1,
      kind: "delta",
      streamId: "stream-1",
      fromSeq: 1,
      seq: 2,
      sessionId: "main",
      itemId: "item-1",
      channel: "thinking",
      text: "check facts",
    },
    {
      version: 1,
      kind: "delta",
      streamId: "stream-1",
      fromSeq: 3,
      seq: 4,
      sessionId: "main",
      itemId: "item-1",
      channel: "text",
      text: "hello",
    },
  ]);

  await bridge.dispatch({ action: "resources.inspect", stagingName: "safe-skill" });
  assert.deepEqual(client.commands.at(-1), {
    type: "resources.inspect",
    payload: { stagingPath: "/private/workspace/staging/safe-skill" },
    options: {},
  });
  await assert.rejects(() => bridge.dispatch({ action: "protocol.raw", payload: {} }), /not allowlisted/);
  await bridge.stop();
});

test("reopening an offline desktop starts the Agent once and reconnects the existing bridge", async () => {
  let online = true;
  let instance = 1;
  let starts = 0;
  let connections = 0;
  let releaseStartup: (() => void) | undefined;
  let connected: FakeProtocolClient | undefined;
  const bridge = new DaemonBridge({
    socketPath: "C:/test/run/daemon.transport.json", stagingRoot: "C:/test/staging", platform: "win32",
    versions: { pspore: "test", pi: "0.84.1", electron: "43.3.0", node: "24" },
    reconnectDelay: () => 10,
    clientFactory() {
      connections += 1;
      const client = new FakeProtocolClient(`daemon-${instance}`);
      if (!online) {
        client.connect = async () => { throw Object.assign(new Error("File does not exist"), { code: "ENOENT" }); };
      } else {
        connected = client;
      }
      return client;
    },
    async startAgent() {
      starts += 1;
      if (starts === 1) throw new Error("Startup failed temporarily");
      await new Promise<void>((resolve) => { releaseStartup = resolve; });
      instance += 1;
      online = true;
    },
  });
  bridge.start();
  try {
    await waitFor(() => bridge.bootstrap().connection.instanceId === "daemon-1");
    await bridge.startAgent();
    assert.equal(starts, 0, "a healthy connection does not start another Agent");
    online = false;
    await connected?.close();
    await waitFor(() => bridge.bootstrap().connection.phase === "disconnected" && bridge.bootstrap().connection.attempt >= 2);
    assert.equal(starts, 0, "passive reconnect must honor an explicit service stop");
    assert.equal(bridge.bootstrap().connection.canStartAgent, true);
    assert.ok(bridge.bootstrap().snapshot, "disconnection preserves the existing workspace snapshot");
    await assert.rejects(bridge.startAgent(), /failed temporarily/);
    const reopening = bridge.startAgent();
    assert.equal(bridge.startAgent(), reopening, "repeated open and retry actions share startup");
    await waitFor(() => releaseStartup !== undefined);
    const probing = connections;
    await new Promise((resolve) => setTimeout(resolve, 45));
    assert.equal(connections, probing, "startup waits without repeatedly probing the same absent endpoint");
    releaseStartup?.();
    await reopening;
    await waitFor(() => bridge.bootstrap().connection.instanceId === "daemon-2");
    assert.equal(bridge.bootstrap().connection.canStartAgent, undefined);
    assert.equal(starts, 2);
  } finally {
    releaseStartup?.();
    await bridge.stop();
  }
});

test("bootstrap follows durable progress and keeps a bounded transcript after renderer reload", async () => {
  const client = new FakeProtocolClient();
  const bridge = new DaemonBridge({ socketPath: "/unused/daemon.sock", stagingRoot: "/tmp/staging",
    versions: { pspore: "test", pi: "0.84.1", electron: "43.3.0", node: "24" }, clientFactory: () => client });
  bridge.start();
  try {
    await waitFor(() => bridge.bootstrap().connection.phase === "connected");
    const session = { sessionId: "main", upstreamSessionId: "upstream-main", cwd: "/tmp", status: "running", thinking: "off",
      messageCount: 250, messageOffset: 0, messages: Array.from({ length: 250 }, (_, index) => ({ role: "user", text: String(index) })),
      queue: { steering: [], followUp: ["pending"] }, queueRevision: 5,
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, costUsd: 0 },
      compaction: { id: "compact-1", status: "running", reason: "manual", startedAt: "2026-11-16T00:00:00Z" } };
    client.emit({ ...event(1, "compaction.started", { sessionId: "main", session }), durable: true });
    const bootstrap = bridge.bootstrap();
    assert.equal(bootstrap.snapshot?.sessions["main"]?.compaction?.status, "running");
    assert.equal(bootstrap.snapshot?.sessions["main"]?.queueRevision, 5);
    assert.equal(bootstrap.snapshot?.sessions["main"]?.messages.length, 200);
    assert.equal(bootstrap.snapshot?.sessions["main"]?.messageOffset, 50);
    assert.equal(bootstrap.cursors["stream-1"], 1);
    client.emit(event(2, "transcript.delta", { sessionId: "main", itemId: "item-1", kind: "text", delta: "transient" }));
    client.emit({ ...event(3, "queue.updated", { sessionId: "main", session: { ...session, queueRevision: 6, queue: { steering: [], followUp: [] } } }), durable: true });
    assert.deepEqual(bridge.bootstrap().snapshot?.sessions["main"]?.queue.followUp, []);
    assert.equal(bridge.bootstrap().cursors["stream-1"], 3);
  } finally { await bridge.stop(); }
});

test("desktop installs the resumed transcript before applying a delta buffered during hello", async () => {
  const snapshot = createDesktopSmokeState(initialKernelState(), false);
  snapshot.sessions = { main: { ...snapshot.sessions["main"]!, status: "running" } };
  snapshot.activeTranscripts = [{ sessionId: "main", itemId: "item", text: "During outage\n", thinking: "" }];
  const early = event(9, "transcript.delta", { sessionId: "main", itemId: "item", kind: "text", delta: "First live line\n" });
  const client = new FakeProtocolClient("daemon-1", { snapshot, latestSeq: 8, capabilities: [ACTIVE_TRANSCRIPTS_CAPABILITY] }, [early]);
  const bridge = new DaemonBridge({ socketPath: "/unused/daemon.sock", stagingRoot: "/tmp/staging",
    versions: { pspore: "test", pi: "0.84.1", electron: "43.3.0", node: "24" }, clientFactory: () => client });
  const store = new DesktopStore();
  bridge.subscribe((frame) => store.applyFrame(frame));
  bridge.start();
  try {
    await waitFor(() => store.snapshot().cursors["stream-1"] === 9);
    assert.equal(store.snapshot().streamingText["main"], "During outage\nFirst live line\n");
    const reload = new DesktopStore();
    reload.applyBootstrap(bridge.bootstrap());
    assert.equal(reload.snapshot().streamingText["main"], store.snapshot().streamingText["main"]);
    assert.equal(reload.snapshot().streamingItems["main"], "item");
    assert.equal(reload.snapshot().cursors["stream-1"], 9);
    assert.equal(reload.snapshot().kernel.activeTranscripts, undefined);
  } finally { await bridge.stop(); }
});

test("reports why a rejected daemon frame closed the connection", async () => {
  const client = new FakeProtocolClient();
  const bridge = new DaemonBridge({
    socketPath: "/unused/daemon.sock",
    stagingRoot: "/private/workspace/staging",
    versions: { pspore: "0.1.0", pi: "0.84.1", electron: "43.3.0", node: "24.19.0" },
    reconnectDelay: () => 5_000,
    clientFactory: () => client,
  });
  bridge.start();
  await waitFor(() => bridge.bootstrap().connection.phase === "connected");

  // Silently reconnecting forever is what made this failure impossible to
  // diagnose from the client: the banner has to name the rejected frame.
  client.emit(event(1, "transcript.delta", { sessionId: "main", itemId: "item-1", kind: "text", delta: 42 as unknown as string }));
  await waitFor(() => bridge.bootstrap().connection.phase === "disconnected");
  const connection = bridge.bootstrap().connection;
  assert.equal(connection.phase, "disconnected");
  assert.match(connection.message ?? "", /Rejected a transcript\.delta event from the daemon/);
  await bridge.stop();
});

test("reports an unexplained sequence jump instead of closing silently", async () => {
  const client = new FakeProtocolClient();
  const bridge = new DaemonBridge({
    socketPath: "/unused/daemon.sock",
    stagingRoot: "/private/workspace/staging",
    versions: { pspore: "0.1.0", pi: "0.84.1", electron: "43.3.0", node: "24.19.0" },
    reconnectDelay: () => 5_000,
    clientFactory: () => client,
  });
  bridge.start();
  await waitFor(() => bridge.bootstrap().connection.phase === "connected");

  client.emit(event(7, "transcript.delta", { sessionId: "main", itemId: "item-1", kind: "text", delta: "late" }));
  await waitFor(() => bridge.bootstrap().connection.phase === "disconnected");
  assert.match(bridge.bootstrap().connection.message ?? "", /Event gap on stream-1: expected 1, received 7/);
  await bridge.stop();
});

test("a failed settings restart preserves the error and leaves automatic reconnection running", async () => {
  const original = new FakeProtocolClient();
  let client = original;
  const bridge = new DaemonBridge({ socketPath: "/unused/daemon.sock", stagingRoot: "/tmp/staging",
    versions: { pspore: "test", pi: "0.84.1", electron: "43.3.0", node: "24" },
    clientFactory: () => client, reconnectDelay: () => 1 });
  bridge.start();
  try {
    await waitFor(() => bridge.bootstrap().connection.instanceId === "daemon-1");
    const failure = new Error("The service could not restart");
    await assert.rejects(bridge.restartAndReconnect(async () => { throw failure; }), (error) => error === failure);
    assert.equal(bridge.bootstrap().connection.instanceId, "daemon-1");

    // A subsequent recovery works without the GUI reopening or a caller explicitly starting the bridge.
    client = new FakeProtocolClient("daemon-2");
    await original.close();
    await waitFor(() => bridge.bootstrap().connection.instanceId === "daemon-2");
  } finally { await bridge.stop(); }
});

test("settings apply only after the desktop has connected to the replacement daemon", async () => {
  const original = new FakeProtocolClient();
  let client = original;
  const bridge = new DaemonBridge({ socketPath: "/unused/daemon.sock", stagingRoot: "/tmp/staging",
    versions: { pspore: "test", pi: "0.84.1", electron: "43.3.0", node: "24" },
    clientFactory: () => client, reconnectDelay: () => 1 });
  bridge.start();
  try {
    await waitFor(() => bridge.bootstrap().connection.instanceId === "daemon-1");
    await bridge.restartAndReconnect(async () => {
      setImmediate(() => {
        client = new FakeProtocolClient("daemon-2");
        void original.close();
      });
    });
    assert.equal(bridge.bootstrap().connection.instanceId, "daemon-2");
  } finally { await bridge.stop(); }
});

test("Windows Agent upgrade waits for all existing work and a fresh, compatible connection", async () => {
  const idle: KernelState = { ...initialKernelState(), daemon: { phase: "ready", instanceId: "daemon-1" } };
  const fixture = createDesktopSmokeState(idle, true);
  const session = fixture.sessions["session-later"]!;
  const run = fixture.runs["run-nightly-health"]!;
  const agent = fixture.agents["agent-resource-audit"]!;
  const original = new FakeProtocolClient("daemon-1", { snapshot: idle });
  let client = original;
  const bridge = new DaemonBridge({ socketPath: "/unused/daemon.sock", stagingRoot: "/tmp/staging", platform: "win32",
    versions: { pspore: "test", pi: "0.84.1", electron: "43.3.0", node: "24" },
    clientFactory: () => client, reconnectDelay: () => 1 });
  let restarts = 0;
  const restart = async () => {
    restarts += 1;
    client = new FakeProtocolClient("daemon-2", { capabilities: [...platformAgentToolCapabilities("win32")],
      snapshot: { ...idle, daemon: { phase: "ready", instanceId: "daemon-2" } } });
    await original.close();
  };
  assert.equal(bridge.canRestartToApplySettings, false);
  bridge.start();
  try {
    await waitFor(() => bridge.bootstrap().connection.phase === "connected");
    assert.equal(bridge.bootstrap().connection.agentUpgradeRequired, true);
    assert.equal(bridge.canRestartToApplySettings, false);
    assert.equal(restarts, 0);
    await bridge.dispatch({ action: "jobs.list" });
    const page = await bridge.dispatch({ action: "session.transcript", sessionId: "session-later" });
    assert.deepEqual(page, { sessionId: "session-later", from: 0, count: 1, messages: [{ role: "assistant", text: "Partial" }] });
    await bridge.dispatch({ action: "approval.resolve", approvalId: "approval-desktop-smoke", approved: true, scope: "once" });
    assert.deepEqual(original.commands.map(({ type }) => type), ["jobs.list", "session.transcript", "approval.resolve"]);
    await assert.rejects(bridge.upgradeAgent("stale-instance", restart), /后台连接已变化/);
    assert.equal(original.commands.length, 3);

    for (const busy of [
      { sessions: { [session.sessionId]: { ...session, status: "running" } } },
      { sessions: { [session.sessionId]: { ...session, queue: { steering: ["queued"], followUp: [] } } } },
      { sessions: { [session.sessionId]: { ...session, queue: { steering: [], followUp: ["queued"] } } } },
      { sessions: { [session.sessionId]: { ...session, compaction: { id: "compact", status: "running", reason: "manual", startedAt: "2026-08-10T08:00:00Z" } } } },
      { runs: { [run.id]: run } },
      { runs: { [run.id]: { ...run, status: "queued" } } },
      { agents: { [agent.id]: agent } },
      { agents: { [agent.id]: { ...agent, status: "queued" } } },
      { approvals: fixture.approvals },
    ] satisfies Array<Partial<KernelState>>) {
      // The renderer last saw an idle hello. Only the live status can prevent this restart.
      original.status = () => ({ ...idle, revision: idle.revision + 1, ...busy });
      await assert.rejects(bridge.upgradeAgent("daemon-1", restart), /后台正在处理任务/);
    }
    assert.equal(restarts, 0);
    original.status = () => ({ ...idle, daemon: { phase: "ready", instanceId: "other-daemon" } });
    await assert.rejects(bridge.upgradeAgent("daemon-1", restart), /后台连接已变化/);
    const status = deferredStatus();
    original.status = () => status.promise;
    const upgrading = bridge.upgradeAgent("daemon-1", restart);
    await assert.rejects(bridge.upgradeAgent("daemon-1", restart), /正在切换后台/);
    status.resolve({ ...idle, runs: { [run.id]: { ...run, status: "succeeded" } },
      agents: { [agent.id]: { ...agent, status: "cancelled" } } });
    await upgrading;
    assert.equal(restarts, 1);
    assert.deepEqual(bridge.bootstrap().connection, { phase: "connected", attempt: 0, instanceId: "daemon-2" });
    assert.equal(bridge.canRestartToApplySettings, true);
    await assert.rejects(bridge.upgradeAgent("daemon-1", restart), /后台连接已变化/);
    await assert.rejects(bridge.upgradeAgent("daemon-2", restart), /后台连接已变化/);
    assert.equal(restarts, 1);
  } finally { await bridge.stop(); }
});

test("Agent upgrade rejects a reconnected client while waiting for the old snapshot", async () => {
  const idle: KernelState = { ...initialKernelState(), daemon: { phase: "ready", instanceId: "daemon-1" } };
  const original = new FakeProtocolClient("daemon-1", { snapshot: idle });
  let client = original;
  const bridge = new DaemonBridge({ socketPath: "/unused/daemon.sock", stagingRoot: "/tmp/staging", platform: "win32",
    versions: { pspore: "test", pi: "0.84.1", electron: "43.3.0", node: "24" },
    clientFactory: () => client, reconnectDelay: () => 1 });
  bridge.start();
  try {
    await waitFor(() => bridge.bootstrap().connection.agentUpgradeRequired === true);
    const status = deferredStatus();
    original.status = () => status.promise;
    const upgrading = bridge.upgradeAgent("daemon-1", async () => assert.fail("must not restart the replacement Agent"));
    // A different transport can still have the same Agent instance ID after a hiccup.
    client = new FakeProtocolClient("daemon-1", { snapshot: idle });
    await original.close();
    await waitFor(() => bridge.bootstrap().connection.agentUpgradeRequired === true);
    status.resolve(idle);
    await assert.rejects(upgrading, /后台连接已变化/);
  } finally { await bridge.stop(); }
});

function deferredStatus(): { promise: Promise<KernelState>; resolve: (state: KernelState) => void } {
  let resolve!: (state: KernelState) => void;
  const promise = new Promise<KernelState>((accept) => { resolve = accept; });
  return { promise, resolve };
}

class FakeProtocolClient {
  readonly commands: Array<{ type: string; payload: unknown; options: Record<string, unknown> }> = [];
  status?: () => KernelState | Promise<KernelState>;
  readonly #events = new Set<(event: EventEnvelope) => void>();
  readonly #connections = new Set<(connected: boolean, error?: Error) => void>();
  #connected = false;

  constructor(readonly instanceId = "daemon-1", readonly helloFields: Partial<ServerHelloFrame> = {},
    readonly bufferedEvents: readonly EventEnvelope[] = []) {}

  async connect(): Promise<ServerHelloFrame> {
    this.#connected = true;
    for (const listener of this.#connections) listener(true);
    for (const event of this.bufferedEvents) this.emit(event);
    return {
      v: 1,
      kind: "hello_ack",
      id: "hello-1",
      protocolVersion: 1,
      instanceId: this.instanceId,
      streamId: "stream-1",
      latestSeq: 0,
      replayFromSeq: 1,
      snapshot: initialKernelState(),
      ...this.helloFields,
    };
  }

  async close(): Promise<void> {
    if (!this.#connected) return;
    this.#connected = false;
    for (const listener of this.#connections) listener(false, new Error("closed"));
  }

  async command<T = unknown>(type: string, payload: unknown, options: Record<string, unknown> = {}): Promise<T> {
    this.commands.push({ type, payload, options });
    if (type === "status.get" && this.status) return await this.status() as T;
    if (type === "session.transcript") {
      return { sessionId: options["sessionId"], from: 0, count: 1,
        messages: [{ role: "assistant", text: "Partial", toolCalls: [{ id: "", name: "read", input: "{}" }] }] } as T;
    }
    return { ok: true } as T;
  }

  subscribe(listener: (event: EventEnvelope) => void): () => void {
    this.#events.add(listener);
    return () => this.#events.delete(listener);
  }

  subscribeConnection(listener: (connected: boolean, error?: Error) => void): () => void {
    this.#connections.add(listener);
    return () => this.#connections.delete(listener);
  }

  emit(value: EventEnvelope): void {
    for (const listener of this.#events) listener(value);
  }
}

function event(seq: number, type: string, payload: Record<string, unknown>): EventEnvelope {
  return {
    v: 1,
    kind: "event",
    id: `event-${seq}`,
    streamId: "stream-1",
    seq,
    ts: "2026-08-10T00:00:00.000Z",
    durable: false,
    type,
    payload: { ...payload, upstreamSessionId: "upstream-main" },
  };
}

async function waitFor(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("Timed out waiting for desktop bridge");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
