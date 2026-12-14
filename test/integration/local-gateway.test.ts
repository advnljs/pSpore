import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";

import {
  validateEventEnvelope,
  validateProtocolResult,
  validateServerHello,
} from "../../src/desktop/validation.js";
import { DaemonBridge } from "../../src/desktop/daemon-bridge.js";
import { LocalGateway } from "../../src/gateway/local-gateway.js";
import { initialKernelState } from "../../src/kernel/state.js";
import { prepareWindowsPrivateHome } from "../../src/platform/windows-private-storage.js";
import { ACTIVE_TRANSCRIPTS_CAPABILITY } from "../../src/protocol/active-transcripts.js";
import { ProtocolClient } from "../../src/protocol/client.js";
import { MAX_PROTOCOL_STRING_CHARS, MAX_PUBLISHED_STRING_CHARS } from "../../src/protocol/limits.js";
import type { EventEnvelope } from "../../src/protocol/schema.js";

const cleanups: Array<() => Promise<void>> = [];
const windows = process.platform === "win32";

afterEach(async () => Promise.all(cleanups.splice(0).map(async (cleanup) => cleanup())));

describe("local gateway", () => {
  test("handshakes, broadcasts, rejects stale revisions, and deduplicates commands", async () => {
    const root = await gatewayDirectory("pspore-gateway-");
    const socketPath = join(root, "daemon.sock");
    let calls = 0;
    const state = { ...initialKernelState(), revision: 7, daemon: { phase: "ready" as const } };
    const gateway = new LocalGateway({
      socketPath,
      instanceId: "daemon-test",
      snapshot: () => state,
      handleCommand: async (command) => {
        calls += 1;
        return { echoed: command.payload };
      },
      idFactory: sequence("server"),
    });
    await gateway.start();
    const client = new ProtocolClient({ socketPath, clientId: "tui-test", idFactory: sequence("client") });
    cleanups.push(async () => {
      await client.close();
      await gateway.stop();
      await rm(root, { recursive: true, force: true });
    });

    const hello = await client.connect();
    assert.equal(hello.instanceId, "daemon-test");
    assert.equal(hello.snapshot.revision, 7);

    const events: string[] = [];
    client.subscribe((event) => events.push(event.type));
    gateway.publish({ id: "event-1", ts: "2026-08-09T00:00:00.000Z", durable: true, type: "daemon.state", payload: {} });
    await waitFor(() => events.length === 1);
    assert.deepEqual(events, ["daemon.state"]);

    const first = await client.command<{ echoed: unknown }>("status.get", {}, { id: "same", expectedRevision: 7 });
    const duplicate = await client.command<{ echoed: unknown }>("status.get", {}, { id: "same", expectedRevision: 7 });
    assert.deepEqual(first, duplicate);
    assert.equal(calls, 1);

    await assert.rejects(
      client.command("status.get", {}, { expectedRevision: 6 }),
      (error: unknown) => error instanceof Error && Reflect.get(error, "code") === "revision_conflict",
    );
    assert.equal(calls, 1);
  });

  test("a long manual compaction does not hold back later commands on the same connection", { timeout: windows ? 20_000 : 5_000 }, async () => {
    const root = await gatewayDirectory("pspore-gateway-detached-");
    const socketPath = join(root, "daemon.sock");
    const handled: string[] = [];
    let release: (() => void) | undefined;
    const gateway = new LocalGateway({
      socketPath,
      instanceId: "daemon-detached",
      snapshot: () => ({ ...initialKernelState(), daemon: { phase: "ready" as const } }),
      handleCommand: async (command) => {
        handled.push(command.type);
        if (command.type === "session.compact") await new Promise<void>((resolve) => { release = resolve; });
        return { type: command.type };
      },
    });
    await gateway.start();
    const client = new ProtocolClient({ socketPath, clientId: "desktop-test" });
    const retry = new ProtocolClient({ socketPath, clientId: "desktop-test" });
    cleanups.push(async () => {
      release?.();
      await client.close();
      await retry.close();
      await gateway.stop();
      await rm(root, { recursive: true, force: true });
    });
    await client.connect();
    await retry.connect();

    const compact = client.command("session.compact", {}, { id: "compact-1", sessionId: "main" });
    await waitFor(() => release !== undefined);
    // Stop and ordinary reads answer while the summary is still being written.
    assert.deepEqual(await client.command("session.abort", {}, { sessionId: "main" }), { type: "session.abort" });
    assert.deepEqual(await client.command("jobs.list", {}), { type: "jobs.list" });
    // A retry of the same command id joins the running one instead of running twice.
    const duplicate = retry.command("session.compact", {}, { id: "compact-1", sessionId: "main" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    release!();
    assert.deepEqual(await compact, { type: "session.compact" });
    assert.deepEqual(await duplicate, { type: "session.compact" });
    assert.deepEqual(handled, ["session.compact", "session.abort", "jobs.list"]);
  });

  test("a manual job run does not hold back later commands on the same connection", { timeout: windows ? 20_000 : 5_000 }, async () => {
    const root = await gatewayDirectory("pspore-gateway-job-run-");
    const socketPath = join(root, "daemon.sock");
    const handled: string[] = [];
    let release: (() => void) | undefined;
    const gateway = new LocalGateway({
      socketPath,
      instanceId: "daemon-job-run",
      snapshot: () => ({ ...initialKernelState(), daemon: { phase: "ready" as const } }),
      handleCommand: async (command) => {
        handled.push(command.type);
        if (command.type === "job.run") await new Promise<void>((resolve) => { release = resolve; });
        return { type: command.type };
      },
    });
    await gateway.start();
    const client = new ProtocolClient({ socketPath, clientId: "desktop-test" });
    cleanups.push(async () => {
      release?.();
      await client.close();
      await gateway.stop();
      await rm(root, { recursive: true, force: true });
    });
    await client.connect();
    const run = client.command("job.run", { jobId: "menu" });
    await waitFor(() => release !== undefined);
    // The user can open and answer the run's session while the run works.
    assert.deepEqual(await client.command("session.prompt", { text: "Add a soup" }, { sessionId: "session-run-1" }), { type: "session.prompt" });
    release!();
    assert.deepEqual(await run, { type: "job.run" });
    assert.deepEqual(handled, ["job.run", "session.prompt"]);
  });

  test("snapshot clients see exactly the state published at the hello cursor", async () => {
    const root = await gatewayDirectory("pspore-gateway-cursor-");
    const socketPath = join(root, "daemon.sock");
    const published = { ...initialKernelState(), revision: 1 };
    // The next reduction already exists, but its event has yet to be published.
    const pending = { ...published, revision: 2 };
    const gateway = new LocalGateway({
      socketPath, instanceId: "daemon-cursor", snapshot: () => pending, handleCommand: async () => ({}),
    });
    await gateway.start();
    const client = new ProtocolClient({ socketPath, clientId: "snapshot-client", capabilities: [ACTIVE_TRANSCRIPTS_CAPABILITY] });
    cleanups.push(async () => {
      await client.close();
      await gateway.stop();
      await rm(root, { recursive: true, force: true });
    });
    const ts = "2026-12-02T00:00:00Z";
    gateway.publish({ id: "published", ts, type: "daemon.state", durable: true, payload: { revision: 1 } }, published);
    const hello = await client.connect();
    assert.equal(hello.latestSeq, 1);
    assert.equal(hello.snapshot.revision, 1);
    const live: EventEnvelope[] = [];
    client.subscribe((event) => live.push(event));
    gateway.publish({ id: "pending", ts, type: "daemon.state", durable: true, payload: { revision: 2 } }, pending);
    await waitFor(() => live.length > 0);
    assert.deepEqual(live.map(({ seq, payload }) => ({ seq, payload })), [{ seq: 2, payload: { revision: 2 } }]);
  });

  test("a reconnect in the middle of a run does not read transient events as lost", async () => {
    const root = await gatewayDirectory("pspore-gateway-resume-");
    const socketPath = join(root, "daemon.sock");
    const state = { ...initialKernelState(), revision: 3, daemon: { phase: "ready" as const } };
    const gateway = new LocalGateway({
      socketPath,
      instanceId: "daemon-resume",
      snapshot: () => state,
      handleCommand: async () => ({}),
    });
    await gateway.start();
    const bridge = new DaemonBridge({
      socketPath,
      stagingRoot: join(root, "staging"),
      versions: { pspore: "0.1.0", pi: "0.84.1", electron: "43.3.0", node: "24.19.0" },
      reconnectDelay: () => 1,
      clientFactory: (cursors) => new ProtocolClient({ socketPath, clientId: "desktop-resume", cursors }),
    });
    const connectionMessages: string[] = [];
    bridge.subscribe((frame) => {
      if (frame.kind !== "connection") return;
      if (typeof frame.connection.message === "string") connectionMessages.push(frame.connection.message);
    });
    cleanups.push(async () => {
      await bridge.stop();
      await gateway.stop();
      await rm(root, { recursive: true, force: true });
    });
    bridge.start();
    await waitFor(() => bridge.bootstrap().connection.phase === "connected", windows ? 5_000 : 1_000);

    // A run is a durable event with a burst of transient ones between each.
    // Transient events take a sequence number but are never replayed, so a
    // resume that trusted replay alone would see the numbers they used as loss.
    const publishRun = (round: number) => {
      gateway.publish({ id: `run-${round}`, ts: "2026-09-22T00:00:00.000Z", durable: true, type: "run.started", payload: { sessionId: "main", upstreamSessionId: "up" } });
      for (let token = 0; token < 4; token += 1) {
        gateway.publish({
          id: `delta-${round}-${token}`,
          ts: "2026-09-22T00:00:00.000Z",
          durable: false,
          type: "transcript.delta",
          payload: { sessionId: "main", upstreamSessionId: "up", itemId: "item-1", kind: "text", delta: `${token}` },
        });
      }
      gateway.publish({ id: `settled-${round}`, ts: "2026-09-22T00:00:00.000Z", durable: true, type: "run.settled", payload: { sessionId: "main", upstreamSessionId: "up" } });
    };
    publishRun(1);
    await new Promise((resolve) => setTimeout(resolve, 60));

    await bridge.stop();
    bridge.start();
    await waitFor(() => bridge.bootstrap().connection.phase === "connected", windows ? 5_000 : 1_000);
    publishRun(2);
    await new Promise((resolve) => setTimeout(resolve, 60));

    assert.equal(bridge.bootstrap().connection.phase, "connected");
    assert.deepEqual(connectionMessages.filter((message) => message.includes("Event gap")), []);
    assert.deepEqual(connectionMessages.filter((message) => message.includes("Rejected")), []);
  });

  test("delivers consecutive large Unicode deltas to a reading client before settlement", async () => {
    const root = await gatewayDirectory("pspore-gateway-transcript-burst-");
    const socketPath = join(root, "daemon.sock");
    const state = { ...initialKernelState(), daemon: { phase: "ready" as const } };
    const gateway = new LocalGateway({
      socketPath,
      instanceId: "daemon-transcript-burst",
      snapshot: () => state,
      handleCommand: async () => ({}),
    });
    await gateway.start();
    const client = new ProtocolClient({ socketPath, clientId: "reading-client" });
    cleanups.push(async () => {
      await client.close();
      await gateway.stop();
      await rm(root, { recursive: true, force: true });
    });

    await client.connect();
    const received: EventEnvelope[] = [];
    client.subscribe((event) => received.push(event));
    const chunks = ["HEAD" + "界".repeat(15_996), "浴".repeat(17_796) + "🧾TAIL"];
    for (const [index, delta] of chunks.entries()) {
      gateway.publish({
        id: `delta-${index}`,
        ts: "2026-12-02T00:00:00.000Z",
        durable: false,
        type: "transcript.delta",
        payload: { sessionId: "main", itemId: "assistant", kind: "text", delta },
      });
    }

    await waitFor(() => received.length === 2, 5_000);
    assert.deepEqual(received.map(({ seq, skipped }) => [seq, skipped]), [[1, undefined], [2, undefined]]);
    assert.ok(received.every((event, index) => (event.payload as { delta: string }).delta === chunks[index]));

    gateway.publish({
      id: "settled",
      ts: "2026-12-02T00:00:01.000Z",
      durable: true,
      type: "run.settled",
      payload: { sessionId: "main" },
    });
    await waitFor(() => received.length === 3, 5_000);
    assert.equal(received[2]?.seq, 3);
    assert.equal(received[2]?.skipped, undefined);
  });

  test("sheds transient events under backpressure without opening a sequence gap", async () => {
    const root = await gatewayDirectory("pspore-gateway-backpressure-");
    const socketPath = join(root, "daemon.sock");
    const state = { ...initialKernelState(), revision: 1, daemon: { phase: "ready" as const } };
    const gateway = new LocalGateway({
      socketPath,
      instanceId: "daemon-backpressure",
      snapshot: () => state,
      handleCommand: async () => ({}),
      idFactory: sequence("server-backpressure"),
    });
    await gateway.start();
    const client = new ProtocolClient({
      socketPath,
      clientId: "slow-client",
      idFactory: sequence("client-backpressure"),
    });
    cleanups.push(async () => {
      await client.close();
      await gateway.stop();
      await rm(root, { recursive: true, force: true });
    });

    await client.connect();
    const received: Array<{ seq: number; skipped: number | undefined }> = [];
    client.subscribe((event) => received.push({ seq: event.seq, skipped: event.skipped }));

    // A long run streams far more transient deltas than a paused reader drains,
    // so the daemon must shed them and say how many, instead of silently
    // renumbering the stream and forcing the client to reconnect.
    const chunk = "x".repeat(64_000);
    for (let index = 0; index < 40; index += 1) {
      gateway.publish({
        id: `delta-${index}`,
        ts: "2026-09-07T00:00:00.000Z",
        durable: false,
        type: "message.delta",
        payload: { sessionId: "main", delta: chunk },
      });
    }
    gateway.publish({
      id: "settled",
      ts: "2026-09-07T00:00:01.000Z",
      durable: true,
      type: "run.settled",
      payload: { sessionId: "main" },
    });
    await waitFor(() => received.some((event) => event.seq === 41), 5_000);

    let cursor = 0;
    for (const event of received) {
      assert.equal(event.seq, cursor + 1 + (event.skipped ?? 0), "every delivered event must reconcile against the cursor");
      cursor = event.seq;
    }
    assert.equal(cursor, 41, "the durable tail event is always delivered");
    assert.ok(
      received.some((event) => (event.skipped ?? 0) > 0),
      "the fixture must actually exercise shedding, not just a fast reader",
    );
  });

  test("a command response does not swallow the pending skip count", async () => {
    const root = await gatewayDirectory("pspore-gateway-skip-response-");
    const socketPath = join(root, "daemon.sock");
    const state = { ...initialKernelState(), revision: 1, daemon: { phase: "ready" as const } };
    const gateway = new LocalGateway({
      socketPath,
      instanceId: "daemon-skip-response",
      snapshot: () => state,
      handleCommand: async () => ({ ok: true }),
      idFactory: sequence("server-skip-response"),
    });
    await gateway.start();
    const client = new ProtocolClient({
      socketPath,
      clientId: "skip-response-client",
      idFactory: sequence("client-skip-response"),
    });
    cleanups.push(async () => {
      await client.close();
      await gateway.stop();
      await rm(root, { recursive: true, force: true });
    });

    await client.connect();
    const received: Array<{ seq: number; skipped: number | undefined }> = [];
    client.subscribe((event) => received.push({ seq: event.seq, skipped: event.skipped }));

    const chunk = "y".repeat(64_000);
    for (let index = 0; index < 40; index += 1) {
      gateway.publish({
        id: `delta-${index}`,
        ts: "2026-09-07T00:00:00.000Z",
        durable: false,
        type: "message.delta",
        payload: { sessionId: "main", delta: chunk },
      });
    }
    // A response written between the shed deltas and the next event must not
    // clear the pending count, or the client would see an unexplained jump.
    await client.command("status.get", {});
    gateway.publish({
      id: "settled",
      ts: "2026-09-07T00:00:01.000Z",
      durable: true,
      type: "run.settled",
      payload: { sessionId: "main" },
    });
    await waitFor(() => received.some((event) => event.seq === 41), 5_000);

    let cursor = 0;
    for (const event of received) {
      assert.equal(event.seq, cursor + 1 + (event.skipped ?? 0), "the skip count must survive an interleaved response");
      cursor = event.seq;
    }
    assert.equal(cursor, 41);
    assert.ok(received.some((event) => (event.skipped ?? 0) > 0));
  });

  test("disconnects a client when durable frames exceed its outgoing backlog limit", async () => {
    const root = await gatewayDirectory("pspore-gateway-outgoing-limit-");
    const socketPath = join(root, "daemon.sock");
    const warnings: string[] = [];
    const gateway = new LocalGateway({
      socketPath,
      instanceId: "daemon-outgoing-limit",
      snapshot: initialKernelState,
      handleCommand: async () => ({}),
      maxOutgoingBytes: 32_000,
      onWarning: (warning) => warnings.push(warning),
    });
    await gateway.start();
    const client = new ProtocolClient({ socketPath, clientId: "backlogged-client" });
    cleanups.push(async () => {
      await client.close();
      await gateway.stop();
      await rm(root, { recursive: true, force: true });
    });
    await client.connect();
    let disconnected = false;
    client.subscribeConnection((connected) => { disconnected = !connected; });

    for (let index = 0; index < 40 && warnings.length === 0; index += 1) {
      gateway.publish({
        id: `snapshot-${index}`,
        ts: "2026-12-02T00:00:00.000Z",
        durable: true,
        type: "session.snapshot",
        payload: { sessionId: "main", text: "界".repeat(30_000) },
      });
    }

    await waitFor(() => disconnected, 5_000);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0] ?? "", /backlogged-client stopped reading with \d+ bytes queued/);
  });

  test("negotiates bounded chunks for snapshots and events larger than one frame", async () => {
    const root = await gatewayDirectory("pspore-gateway-large-");
    const socketPath = join(root, "daemon.sock");
    const text = randomBytes(12_000).toString("base64");
    const state = {
      ...initialKernelState(),
      revision: 8,
      daemon: { phase: "ready" as const },
      sessions: {
        main: {
          sessionId: "main",
          upstreamSessionId: "upstream-main",
          cwd: root,
          status: "idle" as const,
          thinking: "off" as const,
          messages: [{ role: "assistant", text }],
          messageCount: 1,
          messageOffset: 0,
          queue: { steering: [], followUp: [] },
          usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, total: 2, costUsd: 0 },
        },
      },
    };
    const gateway = new LocalGateway({
      socketPath,
      instanceId: "daemon-large",
      snapshot: () => state,
      handleCommand: async () => ({}),
      maxFrameBytes: 1_024,
      maxServerMessageBytes: 64_000,
      idFactory: sequence("server-large"),
    });
    await gateway.start();
    const client = new ProtocolClient({
      socketPath,
      clientId: "large-client",
      maxFrameBytes: 1_024,
      maxServerMessageBytes: 64_000,
      idFactory: sequence("client-large"),
    });
    cleanups.push(async () => {
      await client.close();
      await gateway.stop();
      await rm(root, { recursive: true, force: true });
    });

    const hello = await client.connect();
    assert.equal(hello.snapshot.sessions["main"]?.messages[0]?.text, text);
    const received = new Promise<string>((resolve) => {
      client.subscribe((event) => {
        if (event.type === "large.event") resolve(String((event.payload as Record<string, unknown>)["text"]));
      });
    });
    gateway.publish({
      id: "large-event",
      ts: "2026-09-04T00:00:00.000Z",
      durable: true,
      type: "large.event",
      payload: { text },
    });
    assert.equal(await received, text);
  });

  test("bounds oversized snapshots and payloads so a client never has to reject a frame", async () => {
    const root = await gatewayDirectory("pspore-gateway-bounded-");
    const socketPath = join(root, "daemon.sock");
    // A single huge tool result or pasted message used to travel verbatim. The
    // desktop client rejects such a frame, and because the snapshot carries it
    // on every reconnect, that rejection locked the client out permanently.
    const huge = "x".repeat(MAX_PROTOCOL_STRING_CHARS + 4_096);
    const state = {
      ...initialKernelState(),
      revision: 3,
      daemon: { phase: "ready" as const },
      sessions: {
        main: {
          sessionId: "main",
          upstreamSessionId: "upstream-main",
          cwd: root,
          status: "idle" as const,
          thinking: "off" as const,
          messages: [{ role: "user", text: huge }],
          messageCount: 1,
          messageOffset: 0,
          queue: { steering: [], followUp: [] },
          usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, total: 2, costUsd: 0 },
        },
      },
    };
    const gateway = new LocalGateway({
      socketPath,
      instanceId: "daemon-bounded",
      snapshot: () => state,
      handleCommand: async () => ({ result: huge }),
      idFactory: sequence("server-bounded"),
    });
    await gateway.start();
    const client = new ProtocolClient({ socketPath, clientId: "bounded-client", idFactory: sequence("client-bounded") });
    cleanups.push(async () => {
      await client.close();
      await gateway.stop();
      await rm(root, { recursive: true, force: true });
    });

    const hello = validateServerHello(await client.connect());
    assert.equal(hello.snapshot.sessions["main"]?.messages[0]?.text.length, MAX_PUBLISHED_STRING_CHARS);

    const events: EventEnvelope[] = [];
    client.subscribe((event) => events.push(event));
    gateway.publish({
      id: "tool-completed",
      ts: "2026-09-07T00:00:00.000Z",
      durable: true,
      type: "tool.completed",
      payload: { sessionId: "main", upstreamSessionId: "upstream-main", toolName: "shell", result: huge },
    });
    await waitFor(() => events.length === 1);
    const validated = validateEventEnvelope(events[0]);
    assert.equal((validated.payload as { result: string }).result.length, MAX_PUBLISHED_STRING_CHARS);

    const response = await client.command<{ result: string }>("status.get", {});
    assert.equal(validateProtocolResult(response).result.length, MAX_PUBLISHED_STRING_CHARS);
  });

  test("shares the snapshot among many long sessions so none reaches a client empty and unrecoverable", async () => {
    const root = await gatewayDirectory("pspore-gateway-crowded-");
    const socketPath = join(root, "daemon.sock");
    // 134 restored sessions, every tenth heavy with tool output: about 30 MB of
    // tails. Bounded in restore order, the first few spent the budget and the
    // rest arrived with no messages and an offset claiming no history.
    const sessions: Record<string, ReturnType<typeof crowdedSession>> = {};
    for (let index = 0; index < 134; index += 1) sessions[`session-${index}`] = crowdedSession(`session-${index}`, root, index % 10 === 0);
    const state = { ...initialKernelState(), revision: 5, daemon: { phase: "ready" as const }, sessions };
    const gateway = new LocalGateway({
      socketPath,
      instanceId: "daemon-crowded",
      snapshot: () => state,
      handleCommand: async () => ({}),
      idFactory: sequence("server-crowded"),
    });
    await gateway.start();
    const client = new ProtocolClient({ socketPath, clientId: "crowded-client", idFactory: sequence("client-crowded") });
    cleanups.push(async () => {
      await client.close();
      await gateway.stop();
      await rm(root, { recursive: true, force: true });
    });

    const hello = validateServerHello(await client.connect());
    const received = Object.values(hello.snapshot.sessions);
    assert.equal(received.length, 134);
    for (const view of received) {
      assert.equal(view.messageOffset + view.messages.length, view.messageCount, `${view.sessionId} says exactly which part it holds`);
    }
    assert.ok(received.every((view) => view.messages.length > 0), "every session arrives with its newest messages");
    assert.ok(received.filter((view) => !view.sessionId.endsWith("0")).every((view) => view.messages.length === 40));
  });

  test("caps the retained replay window by size and still recovers a lagging client", async () => {
    const root = await gatewayDirectory("pspore-gateway-replay-");
    const socketPath = join(root, "daemon.sock");
    const state = { ...initialKernelState(), revision: 1, daemon: { phase: "ready" as const } };
    const gateway = new LocalGateway({
      socketPath,
      instanceId: "daemon-replay",
      snapshot: () => state,
      handleCommand: async () => ({}),
      maxReplayBytes: 40_000,
      idFactory: sequence("server-replay"),
    });
    await gateway.start();
    cleanups.push(async () => {
      await gateway.stop();
      await rm(root, { recursive: true, force: true });
    });

    // Durable events carry session snapshots; counting only events let the
    // window retain hundreds of megabytes of transcripts during a long run.
    for (let index = 0; index < 20; index += 1) {
      gateway.publish({
        id: `snapshot-${index}`,
        ts: "2026-09-07T00:00:00.000Z",
        durable: true,
        type: "session.snapshot",
        payload: { sessionId: "main", text: "z".repeat(10_000) },
      });
    }

    const client = new ProtocolClient({
      socketPath,
      clientId: "lagging-client",
      cursors: { kernel: 1 },
      idFactory: sequence("client-replay"),
    });
    cleanups.push(async () => client.close());
    const replayed: number[] = [];
    client.subscribe((event) => replayed.push(event.seq));
    const hello = await client.connect();

    // The window no longer reaches this client's cursor, so the handshake
    // snapshot is what brings it back rather than an unbounded replay buffer.
    assert.ok(hello.replayFromSeq > 1, "the oldest retained event moved past the lagging cursor");
    assert.equal(hello.latestSeq, 20);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(replayed, []);
  });
});

async function gatewayDirectory(prefix: string): Promise<string> {
  if (!windows) return mkdtemp(join(tmpdir(), prefix));
  const directory = join(homedir(), `${prefix}${randomUUID()}`);
  await prepareWindowsPrivateHome(directory);
  return directory;
}

function sequence(prefix: string): () => string {
  let value = 0;
  return () => `${prefix}-${++value}`;
}

async function waitFor(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("Timed out waiting for predicate");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function crowdedSession(sessionId: string, cwd: string, heavy: boolean) {
  const count = heavy ? 200 : 40;
  const messages = Array.from({ length: count }, (_, index) => ({
    role: index % 3 === 2 ? "toolResult" : index % 3 === 0 ? "user" : "assistant",
    text: index % 3 === 2 && heavy ? "x".repeat(30_000) : `${sessionId} ${index} ${"y".repeat(800)}`,
  }));
  return {
    sessionId,
    upstreamSessionId: `upstream-${sessionId}`,
    cwd,
    status: "idle" as const,
    thinking: "off" as const,
    messages,
    messageCount: count + (heavy ? 43 : 0),
    messageOffset: heavy ? 43 : 0,
    queue: { steering: [], followUp: [] },
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, costUsd: 0 },
  };
}
