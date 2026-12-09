import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import { PsporeDaemon } from "../../src/daemon/daemon.js";
import type { SessionView } from "../../src/domain/runtime.js";
import { initialKernelState } from "../../src/kernel/state.js";
import { platformAgentToolCapabilities, requiresAgentToolUpgrade } from "../../src/platform/agent-tool-contract.js";
import { listenLocalTransport } from "../../src/platform/local-transport.js";
import { ProtocolClient } from "../../src/protocol/client.js";
import { decodeClientFrame, encodeFrame, type EventEnvelope } from "../../src/protocol/schema.js";
import { SessionWorkingMemory } from "../../src/sessions/working-memory.js";
import { atomicWriteJson } from "../../src/storage/atomic.js";
import { writeEndpoint } from "../../src/storage/daemon-lock.js";
import { initializePsporeHome, loadConfig, type PsporePaths } from "../../src/storage/home.js";
import { articleApi, finishCompletion, finishTool, textChunk, waitFor } from "../fixtures/article-api.js";
import { interceptTranscriptSync, syncGate } from "../fixtures/transcript-sync.js";

const cli = fileURLToPath(new URL("../../src/cli/main.ts", import.meta.url));
const tsx = import.meta.resolve("tsx");
const promptCorrelationCapability = "prompt-correlation.v1";

test("SIGTERM cleans up the Agent after Pi was loaded by its first session", { skip: process.platform !== "linux", timeout: 30_000 }, async (t) => {
  const home = await temporaryHome(t);
  const api = await articleApi();
  t.after(() => api.close());
  const paths = await api.configure(home);
  const daemon = spawn(process.execPath, ["--import", tsx, cli, "--home", home, "daemon"], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, PI_OFFLINE: "1" },
  });
  const exited = once(daemon, "exit");
  const client = new ProtocolClient({ socketPath: paths.socket, clientId: "signal-test" });
  try {
    let output = "";
    daemon.stdout.setEncoding("utf8").on("data", (chunk: string) => { output += chunk; });
    await waitFor(() => output.includes("service process ready"), "daemon ready");
    await client.connect();
    await client.command("session.create", { title: "Load Pi" });
    await client.close();
    daemon.kill("SIGTERM");
    assert.deepEqual(await exited, [0, null]);
    for (const path of [paths.endpoint, paths.socket, paths.lock]) {
      await assert.rejects(access(path), { code: "ENOENT" });
    }
  } finally {
    await client.close();
    if (daemon.exitCode === null && daemon.signalCode === null) daemon.kill("SIGKILL");
    await exited;
  }
});

for (const signal of ["SIGKILL", "SIGTERM"] as const) {
  test(`${signal} preserves received follow-ups without replay and keeps review out of ordinary prompts`,
    { skip: process.platform !== "linux", timeout: 30_000 }, async (t) => {
      const home = await temporaryHome(t);
      const api = await articleApi();
      t.after(() => api.close());
      const paths = await api.configure(home);
      const initial = "Verify the shipping labels for the exhibit.";
      const pending = "Keep the blue carton on hold until the desk approves.";
      let connection = 0;
      const launch = async () => {
        const child = spawn(process.execPath, ["--import", tsx, cli, "--home", home, "daemon"], {
          stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, PI_OFFLINE: "1" },
        });
        const exited = once(child, "exit");
        const client = new ProtocolClient({ socketPath: paths.socket, clientId: `interrupted-${++connection}` });
        t.after(async () => {
          await client.close();
          if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
          await exited;
        });
        let output = "";
        child.stdout.setEncoding("utf8").on("data", (chunk: string) => { output += chunk; });
        child.stderr.resume();
        await waitFor(() => output.includes("service process ready"), "daemon ready");
        return { child, client, hello: await client.connect(), exited };
      };

      const first = await launch();
      const created = await first.client.command<SessionView>("session.create", { title: "Packing" });
      const sessionId = created.sessionId;
      assert.ok(created.sessionFile);
      await first.client.command("session.prompt", { text: initial }, { sessionId });
      const blocked = await api.next();
      const onDisk = await readFile(created.sessionFile, "utf8");
      assert.ok(onDisk.includes(initial) && !onDisk.includes('"role":"assistant"'));
      const memory = await SessionWorkingMemory.forTranscript(created.sessionFile, paths.sessions);
      assert.equal(await memory.readInterruptedRequests(), undefined);
      textChunk(blocked, "A partial response");
      await first.client.command("session.prompt", { text: pending, mode: "follow_up" }, { sessionId });
      assert.ok((await memory.readInterruptedRequests())?.text.includes(pending));
      assert.ok(first.child.kill(signal));
      await waitFor(() => first.child.exitCode !== null || first.child.signalCode !== null, "first daemon exits");
      assert.deepEqual(await first.exited, signal === "SIGKILL" ? [null, "SIGKILL"] : [0, null]);
      await first.client.close();

      const second = await launch();
      assert.notEqual(second.hello.instanceId, first.hello.instanceId);
      assert.equal(api.requests.length, 1, "the active queue was not executed during stop or restart");
      assert.doesNotMatch(JSON.stringify(second.hello.snapshot), /blue carton/);
      const view = await second.client.command<SessionView>("session.snapshot", {}, { sessionId });
      assert.deepEqual(view.queue, { steering: [], followUp: [] });
      assert.equal(view.interruptedRequests?.length, 1);
      const receipt = view.interruptedRequests[0]!;
      assert.equal(receipt.preview, pending);

      await second.client.command("session.prompt", { text: "Continue the exhibit work." }, { sessionId });
      const inspect = await api.next();
      assert.doesNotMatch(JSON.stringify(api.requests.at(-1)), /blue carton/);
      inspect.write(`data: ${JSON.stringify({ id: "inspect-interrupted", object: "chat.completion.chunk",
        model: "article-fixture", choices: [{ index: 0, finish_reason: null, delta: { tool_calls: [{
          index: 0, id: "inspect", type: "function", function: { name: "session_checkpoint", arguments: '{"action":"interrupted"}' },
        }] } }] })}\n\n`);
      finishTool(inspect);
      const next = await api.next();
      assert.match(JSON.stringify(api.requests.at(-1)), /blue carton/);
      const page = await second.client.command("session.transcript", {}, { sessionId });
      assert.doesNotMatch(JSON.stringify(page), /blue carton/);
      textChunk(next, "I found the previous request.");
      finishCompletion(next);
      await waitFor(async () => (await second.client.command<SessionView>("session.snapshot", {}, { sessionId })).status === "idle",
        "reply settled");
      assert.deepEqual(await second.client.command("session.interrupted.dismiss", { id: receipt.id }, { sessionId }), { dismissed: true });
      assert.equal((await second.client.command<SessionView>("session.snapshot", {}, { sessionId })).interruptedRequestCount, undefined);
    });
}

test("CLI ignores replay still arriving after hello and accepts a reply before the command acknowledgement", { timeout: 30_000 }, async (t) => {
  const home = await temporaryHome(t);
  const paths = (await initializePsporeHome(home)).paths;
  const startedAt = new Date().toISOString();
  const close = await listenLocalTransport(paths.socket, (socket) => {
    const lines = createInterface({ input: socket });
    lines.on("line", (line) => {
      const frame = decodeClientFrame(Buffer.from(line));
      if (frame.kind === "hello") {
        socket.write(encodeFrame({
          v: 1, kind: "hello_ack", id: "hello", protocolVersion: 1, instanceId: "fixture",
          streamId: "stream", latestSeq: 2, replayFromSeq: 1, snapshot: initialKernelState(),
          capabilities: [promptCorrelationCapability, ...platformAgentToolCapabilities()],
        }));
        return;
      }
      if (frame.type === "session.snapshot") {
        socket.write(encodeFrame({
          v: 1, kind: "response", id: "snapshot", commandId: frame.id, ok: true,
          payload: { messages: [{ role: "user", text: "new question" }] },
        }));
        return;
      }
      const event = (seq: number, type: string, payload: object, correlationId?: string): EventEnvelope => ({
        v: 1, kind: "event", id: `event-${seq}`, streamId: "stream", seq, ts: startedAt,
        durable: type !== "transcript.delta", type,
        payload: { sessionId: "main", upstreamSessionId: "upstream", ...payload },
        ...(correlationId === undefined ? {} : { correlationId }),
      });
      // Deliver the replay separately from hello so it cannot be consumed
      // before the CLI has subscribed. The new answer arrives before its ack.
      for (const item of [
        event(1, "transcript.item.finished", { item: { role: "assistant", id: "old-item", status: "complete", text: "old answer" } }),
        event(2, "run.settled", {}),
        event(3, "transcript.item.started", { item: { role: "user", id: "user", text: "new question" } }, frame.id),
        event(4, "transcript.item.finished", { item: { role: "assistant", id: "reply", status: "complete", text: "new answer" } }, frame.id),
        event(5, "run.settled", {}, frame.id),
      ]) socket.write(encodeFrame(item));
      socket.write(encodeFrame({
        v: 1, kind: "response", id: "ack", commandId: frame.id, ok: true,
        payload: { accepted: true, commandId: frame.id, acceptedAt: startedAt },
      }));
    });
  });
  t.after(close);
  await writeEndpoint(paths.endpoint, { instanceId: "fixture", socket: paths.socket, pid: process.pid, startedAt, state: "ready" });
  assert.deepEqual(await startPrompt(t, home, "new question").done, { code: 0, stdout: "new answer\n", stderr: "" });
});

test("CLI locates the selected root session's memory files without creating them", { timeout: 30_000 }, async (t) => {
  const home = await temporaryHome(t);
  const { paths } = await initializePsporeHome(home);
  const workspaceSessions = join(paths.sessions, "workspace-fixture");
  await mkdir(workspaceSessions);
  const sessionFile = join(workspaceSessions, "demo.jsonl");
  const memory = await SessionWorkingMemory.forTranscript(sessionFile, paths.sessions);
  const startedAt = new Date().toISOString();
  const close = await listenLocalTransport(paths.socket, (socket) => {
    createInterface({ input: socket }).on("line", (line) => {
      const frame = decodeClientFrame(Buffer.from(line));
      if (frame.kind === "hello") {
        socket.write(encodeFrame({
          v: 1, kind: "hello_ack", id: "hello", protocolVersion: 1, instanceId: "fixture",
          streamId: "stream", latestSeq: 0, replayFromSeq: 1, snapshot: initialKernelState(),
        }));
      } else if (frame.type === "session.memory.init") {
        assert.equal(frame.sessionId, "demo");
        socket.write(encodeFrame({ v: 1, kind: "response", id: "memory", commandId: frame.id, ok: true,
          payload: { directory: memory.directory } }));
      } else {
        assert.equal(frame.type, "status.get");
        socket.write(encodeFrame({ v: 1, kind: "response", id: "status", commandId: frame.id, ok: true,
          payload: { sessions: { demo: { sessionFile, rootSession: { title: "Fixture session" } } } } }));
      }
    });
  });
  t.after(close);
  await writeEndpoint(paths.endpoint, { instanceId: "fixture", socket: paths.socket, pid: process.pid, startedAt, state: "ready" });

  const found = await startCli(t, home, ["session", "memory", "demo"]).done;
  assert.equal(found.code, 0);
  assert.equal(found.stderr, "");
  assert.deepEqual(JSON.parse(found.stdout), {
    sessionId: "demo",
    directory: memory.directory,
    checkpoint: join(memory.directory, "checkpoint.md"),
    progress: join(memory.directory, "progress.md"),
    notes: join(memory.directory, "notes.md"),
    globalMemory: join(paths.workspace, "MEMORY.md"),
  });
  await assert.rejects(access(memory.directory), { code: "ENOENT" });
  const initialized = await startCli(t, home, ["session", "memory", "demo", "--init-notes"]).done;
  assert.deepEqual(initialized, found);
  const missing = await startCli(t, home, ["session", "memory", "unknown"]).done;
  assert.equal(missing.code, 1);
  assert.equal(missing.stdout, "");
  assert.match(missing.stderr, /No persistent root session found with ID "unknown"/);
});

test("a new CLI requires an upgraded daemon before it submits the prompt", { timeout: 30_000 }, async (t) => {
  const home = await temporaryHome(t);
  const paths = (await initializePsporeHome(home)).paths;
  let submitted = false;
  const close = await listenLocalTransport(paths.socket, (socket) => {
    const lines = createInterface({ input: socket });
    lines.on("line", (line) => {
      const frame = decodeClientFrame(Buffer.from(line));
      if (frame.kind === "command") {
        submitted = true;
        socket.end();
        return;
      }
      socket.write(encodeFrame({
        v: 1, kind: "hello_ack", id: "hello", protocolVersion: 1, instanceId: "fixture",
        streamId: "stream", latestSeq: 0, replayFromSeq: 1, snapshot: initialKernelState(),
      }));
    });
  });
  t.after(close);
  await writeEndpoint(paths.endpoint, {
    instanceId: "fixture", socket: paths.socket, pid: process.pid, startedAt: new Date().toISOString(), state: "ready",
  });
  const result = await startPrompt(t, home, "new question").done;
  assert.equal(result.code, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /restart the running pSpore daemon/i);
  assert.equal(submitted, false);
});

test("the local tool policy is negotiated per connection without stopping work accepted by an older Agent", async (t) => {
  const tools = platformAgentToolCapabilities("win32");
  assert.equal(requiresAgentToolUpgrade([promptCorrelationCapability], "win32"), true);
  assert.equal(requiresAgentToolUpgrade(["windows.node-first-shell.v1"], "win32"), true);
  assert.equal(requiresAgentToolUpgrade(tools, "win32"), false);
  assert.equal(requiresAgentToolUpgrade(undefined, "linux"), false);
  const home = await temporaryHome(t);
  const { paths } = await initializePsporeHome(home);
  let updated = false;
  const received: string[] = [];
  const close = await listenLocalTransport(paths.socket, socket => {
    createInterface({ input: socket }).on("line", line => {
      const frame = decodeClientFrame(Buffer.from(line));
      if (frame.kind === "hello") {
        const supported = updated ? platformAgentToolCapabilities() : [];
        socket.write(encodeFrame({
          v: 1, kind: "hello_ack", id: "hello", protocolVersion: 1, instanceId: updated ? "new" : "old",
          streamId: "stream", latestSeq: 0, replayFromSeq: 1, snapshot: initialKernelState(),
          capabilities: [promptCorrelationCapability, ...supported.filter(item => frame.capabilities.includes(item))],
        }));
      } else {
        received.push(frame.type);
        socket.write(encodeFrame({ v: 1, kind: "response", id: "reply", commandId: frame.id, ok: true, payload: "accepted" }));
      }
    });
  });
  const client = new ProtocolClient({ socketPath: paths.socket, clientId: "upgrading" });
  try {
    await client.connect();
    for (const type of ["session.prompt", "agent.spawn", "agent.send", "job.run"]) {
      if (process.platform === "win32") {
        await assert.rejects(client.command(type, {}), { code: "agent_upgrade_required" });
        assert.deepEqual(received, []);
      } else {
        assert.equal(await client.command(type, {}), "accepted");
      }
    }
    assert.equal(await client.command("status.get", {}), "accepted");
    assert.equal(await client.command("approval.resolve", {}), "accepted");
    assert.equal(await client.command("session.prompt.cancel", {}), "accepted");
    await client.close();
    updated = true;
    assert.equal((await client.connect()).instanceId, "new");
    assert.equal(await client.command("session.prompt", {}), "accepted");
    assert.equal(received.at(-1), "session.prompt");
  } finally {
    await client.close();
    await close();
  }
});

test("separate CLI clients in the same session print only their own replies, including identical queued text", { timeout: 45_000 }, async (t) => {
  const { home, api, daemon, observer } = await fixture(t);
  const first = startPrompt(t, home, "answer the first question");
  const firstResponse = await api.next();
  textChunk(firstResponse, "first answer");
  await waitFor(() => first.stdout() === "first answer", "first response streams before completion");
  first.child.kill();
  await first.done;
  finishCompletion(firstResponse);
  await waitFor(() => daemon.kernel.snapshot().sessions["main"]?.status === "idle", "the abandoned CLI run persists its reply");

  const busy = startPrompt(t, home, "hold this answer");
  const busyResponse = await api.next();
  await waitFor(() => daemon.kernel.snapshot().sessions["main"]?.status === "running", "the second CLI's turn is live");
  await observer.command("session.prompt", { text: "other queued question", mode: "auto" }, { sessionId: "main" });
  const third = startPrompt(t, home, "same queued question");
  await waitFor(() => daemon.kernel.snapshot().sessions["main"]?.queue.followUp.length === 2, "first identical follow-up queued");
  const fourth = startPrompt(t, home, "same queued question");
  await waitFor(() => daemon.kernel.snapshot().sessions["main"]?.queue.followUp.length === 3, "second identical follow-up queued");

  textChunk(busyResponse, "busy answer");
  finishCompletion(busyResponse);
  const otherResponse = await api.next();
  assert.deepEqual(await busy.done, { code: 0, stdout: "busy answer\n", stderr: "" });
  assert.equal(third.stdout(), "");
  assert.equal(fourth.stdout(), "");

  textChunk(otherResponse, "other client's answer");
  finishCompletion(otherResponse);
  const thirdResponse = await api.next();
  assert.equal(third.stdout(), "");
  assert.equal(fourth.stdout(), "");

  textChunk(thirdResponse, "first same-text answer");
  finishCompletion(thirdResponse);
  const fourthResponse = await api.next();
  assert.deepEqual(await third.done, { code: 0, stdout: "first same-text answer\n", stderr: "" });
  assert.equal(fourth.stdout(), "");

  textChunk(fourthResponse, "second same-text answer");
  finishCompletion(fourthResponse);
  assert.deepEqual(await fourth.done, { code: 0, stdout: "second same-text answer\n", stderr: "" });
  assert.deepEqual(api.errors, []);
});

test("CLI completion waits for the transcript, including handoff and a prompt queued during the last sync", { timeout: 30_000 }, async (t) => {
  const { home, api, daemon, observer } = await fixture(t);
  const other = await observer.command<{ sessionId: string }>("session.create", { title: "Independent session" });
  const first = startPrompt(t, home, "first question");
  const firstResponse = await api.next();
  const entered = Array.from({ length: 3 }, syncGate);
  const released = Array.from({ length: 3 }, syncGate);
  let syncCount = 0;
  await interceptTranscriptSync(t, daemon.kernel.snapshot().sessions["main"]?.sessionFile, async () => {
    const index = syncCount++;
    entered[index]?.resolve();
    await released[index]?.promise;
  });
  try {
    textChunk(firstResponse, "first answer");
    await waitFor(() => first.stdout() === "first answer", "streamed first answer");
    assert.equal(syncCount, 0, "streaming does not sync the transcript");
    const second = startPrompt(t, home, "queued during generation");
    await waitFor(() => daemon.kernel.snapshot().sessions["main"]?.queue.followUp.length === 1, "queued second prompt");
    finishCompletion(firstResponse);
    assert.equal(await Promise.race([entered[0]!.promise.then(() => "sync"), first.done.then(() => "exit")]), "sync");
    assert.equal(first.child.exitCode, null);
    assert.equal(api.requests.length, 1, "the second request has not reached the model");

    const independent = startPrompt(t, home, "independent question", other.sessionId);
    reply(await api.next(), "independent answer");
    assert.deepEqual(await independent.done, { code: 0, stdout: "independent answer\n", stderr: "" });
    assert.equal(first.child.exitCode, null);

    released[0]!.resolve();
    const secondResponse = await api.next();
    assert.deepEqual(await first.done, { code: 0, stdout: "first answer\n", stderr: "" });
    reply(secondResponse, "second answer");
    assert.equal(await Promise.race([entered[1]!.promise.then(() => "sync"), second.done.then(() => "exit")]), "sync");

    const third = startPrompt(t, home, "queued during final sync");
    await waitFor(() => daemon.kernel.snapshot().sessions["main"]?.queue.followUp.length === 1, "queued third prompt during sync");
    released[1]!.resolve();
    const thirdResponse = await api.next();
    assert.deepEqual(await second.done, { code: 0, stdout: "second answer\n", stderr: "" });
    reply(thirdResponse, "third answer");
    assert.equal(await Promise.race([entered[2]!.promise.then(() => "sync"), third.done.then(() => "exit")]), "sync");
    released[2]!.resolve();
    assert.deepEqual(await third.done, { code: 0, stdout: "third answer\n", stderr: "" });
    assert.equal(syncCount, 3);
    assert.equal(api.requests.length, 4);
  } finally {
    released.forEach((gate) => gate.resolve());
  }
});

test("CLI reports failed transcript sync for the correct prompt and does not repeat model requests", { timeout: 30_000 }, async (t) => {
  const { home, api, daemon } = await fixture(t);
  const first = startPrompt(t, home, "sync error before the handoff");
  const firstResponse = await api.next();
  let syncCount = 0;
  await interceptTranscriptSync(t, daemon.kernel.snapshot().sessions["main"]?.sessionFile, () => {
    if (++syncCount !== 2) throw Object.assign(new Error("injected sync I/O error"), { code: "EIO" });
  });
  const second = startPrompt(t, home, "the next prompt should succeed");
  await waitFor(() => daemon.kernel.snapshot().sessions["main"]?.queue.followUp.length === 1, "queued second prompt");
  reply(firstResponse, "first answer");
  const secondResponse = await api.next();
  const handoffError = await first.done;
  assert.equal(handoffError.code, 1);
  assert.equal(handoffError.stdout, "first answer");
  assert.match(handoffError.stderr, /sync.*session transcript.*EIO/i);
  reply(secondResponse, "second answer");
  assert.deepEqual(await second.done, { code: 0, stdout: "second answer\n", stderr: "" });

  const last = startPrompt(t, home, "sync error at normal settlement");
  reply(await api.next(), "last answer");
  const finalError = await last.done;
  assert.equal(finalError.code, 1);
  assert.equal(finalError.stdout, "last answer");
  assert.match(finalError.stderr, /sync.*session transcript.*EIO/i);
  assert.equal(daemon.kernel.snapshot().sessions["main"]?.status, "failed");
  assert.equal(api.requests.length, 3);
  assert.equal(syncCount, 3);
});

test("a manual summary whose transcript sync fails is not reported as saved", { timeout: 30_000 }, async (t) => {
  const { home, api, daemon, observer } = await fixture(t, async (paths) => {
    const config = await loadConfig(paths.home);
    config.context.autoCompaction = { enabled: true, triggerTokens: 100_000, reserveTokens: 1_024, keepRecentTokens: 10 };
    await atomicWriteJson(paths.config, config);
  });
  const history = [
    ["Summarize project status and upcoming changes.", "The demo project is on track. Next step: confirm owners and dates. ".repeat(35)],
    ["Review the approved project milestones and follow-up decisions with the owners of each deliverable.", "Done."],
  ] as const;
  for (const [question, answer] of history) {
    const prompt = startPrompt(t, home, question);
    reply(await api.next(), answer);
    assert.equal((await prompt.done).code, 0);
  }

  const entered = syncGate();
  const release = syncGate();
  let syncCount = 0;
  await interceptTranscriptSync(t, daemon.kernel.snapshot().sessions["main"]?.sessionFile, async () => {
    syncCount += 1;
    entered.resolve();
    await release.promise;
    throw Object.assign(new Error("injected sync I/O error"), { code: "EIO" });
  });
  const events: EventEnvelope[] = [];
  observer.subscribe((event) => events.push(event));
  try {
    const compaction = observer.command("session.compact", {}, { sessionId: "main" })
      .then(() => "success", (error: unknown) => String(error));
    const summary = await Promise.race([api.next(), compaction]);
    assert.ok(typeof summary !== "string", typeof summary === "string" ? summary : undefined);
    reply(summary, "Summary of the demo project.");
    assert.equal(await Promise.race([entered.promise.then(() => "sync"), compaction]), "sync");
    assert.equal(daemon.kernel.snapshot().sessions["main"]?.compaction?.status, "running");
    assert.ok(events.every((event) => event.type !== "compaction.completed"));

    release.resolve();
    assert.match(await compaction, /sync.*session transcript.*EIO/i);
    await waitFor(() => events.some((event) => event.type === "compaction.completed"), "compaction failure broadcast");
    assert.equal(daemon.kernel.snapshot().sessions["main"]?.compaction?.status, "failed");
    assert.equal(api.requests.length, 3);
    assert.equal(syncCount, 1);
  } finally {
    release.resolve();
  }
});

test("CLI exits with an error if the daemon disconnects after accepting a prompt", { timeout: 30_000 }, async (t) => {
  const home = await temporaryHome(t);
  const paths = (await initializePsporeHome(home)).paths;
  const startedAt = new Date().toISOString();
  const close = await listenLocalTransport(paths.socket, (socket) => {
    const lines = createInterface({ input: socket });
    lines.on("line", (line) => {
      const frame = decodeClientFrame(Buffer.from(line));
      if (frame.kind === "hello") {
        socket.write(encodeFrame({
          v: 1, kind: "hello_ack", id: "hello", protocolVersion: 1, instanceId: "fixture",
          streamId: "stream", latestSeq: 0, replayFromSeq: 1, snapshot: initialKernelState(),
          capabilities: [promptCorrelationCapability, ...platformAgentToolCapabilities()],
        }));
      } else {
        socket.end(encodeFrame({
          v: 1, kind: "response", id: "ack", commandId: frame.id, ok: true,
          payload: { accepted: true, commandId: frame.id, acceptedAt: startedAt },
        }));
      }
    });
  });
  t.after(close);
  await writeEndpoint(paths.endpoint, { instanceId: "fixture", socket: paths.socket, pid: process.pid, startedAt, state: "ready" });
  const result = await startPrompt(t, home, "wait for the model").done;
  assert.equal(result.code, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /connection closed/i);
});

test("Ctrl-C removes precisely the queued CLI prompt and leaves the active answer streaming", {
  skip: process.platform === "win32", timeout: 20_000,
}, async (t) => {
  const { home, api, daemon } = await fixture(t);
  const active = startPrompt(t, home, "active question");
  const response = await api.next();
  textChunk(response, "active start");
  await waitFor(() => active.stdout() === "active start", "active response");
  const cancelled = startPrompt(t, home, "identical queued question");
  const queue = () => daemon.kernel.snapshot().sessions["main"]?.queue.followUp;
  await waitFor(() => queue()?.length === 1, "first queued input");
  const retained = startPrompt(t, home, "identical queued question");
  await waitFor(() => queue()?.length === 2, "second queued input");

  cancelled.child.kill("SIGINT");
  await waitFor(() => cancelled.child.exitCode !== null || response.destroyed, "interrupt reached the daemon");
  assert.equal(response.destroyed, false);
  assert.deepEqual(await cancelled.done, { code: 130, stdout: "", stderr: "pSpore: Queued prompt cancelled.\n" });
  assert.equal(active.child.exitCode, null);
  assert.deepEqual(queue(), ["identical queued question"]);

  reply(response, " and end");
  reply(await api.next(), "the retained answer");
  assert.deepEqual(await active.done, { code: 0, stdout: "active start and end\n", stderr: "" });
  assert.deepEqual(await retained.done, { code: 0, stdout: "the retained answer\n", stderr: "" });
  assert.equal(api.requests.length, 2);
});

test("Ctrl-C aborts a lone live prompt and detaches from a live prompt with other queued work", {
  skip: process.platform === "win32", timeout: 20_000,
}, async (t) => {
  const { home, api, daemon } = await fixture(t);
  const lone = startPrompt(t, home, "exclusive question");
  const loneResponse = await api.next();
  textChunk(loneResponse, "exclusive start");
  await waitFor(() => lone.stdout() === "exclusive start", "exclusive reply");
  lone.child.kill("SIGINT");
  assert.deepEqual(await lone.done, { code: 130, stdout: "exclusive start", stderr: "pSpore: Prompt aborted.\n" });
  await waitFor(() => loneResponse.destroyed, "exclusive model request closed");

  const active = startPrompt(t, home, "question with queued work");
  const activeResponse = await api.next();
  textChunk(activeResponse, "shared start");
  await waitFor(() => active.stdout() === "shared start", "shared reply");
  const queued = startPrompt(t, home, "other work");
  await waitFor(() => daemon.kernel.snapshot().sessions["main"]?.queue.followUp[0] === "other work", "other work queued");

  active.child.kill("SIGINT");
  const result = await active.done;
  assert.equal(result.code, 130);
  assert.equal(result.stdout, "shared start");
  assert.match(result.stderr, /may continue in the shared session/);
  assert.equal(activeResponse.destroyed, false);

  reply(activeResponse, " and end");
  reply(await api.next(), "answer to other work");
  assert.deepEqual(await queued.done, { code: 0, stdout: "answer to other work\n", stderr: "" });
});

test("prompt cancellation still finds a queued copy when the direct input has the same text", {
  timeout: 20_000,
}, async (t) => {
  const { home, api, daemon, observer } = await fixture(t);
  const sessionId = "main";
  const commandId = "retained-copy";
  const text = "same as the direct submission";
  await observer.command("session.prompt", { text, mode: "follow_up" }, { sessionId, id: commandId });
  const active = startPrompt(t, home, text);
  const response = await api.next();
  textChunk(response, "direct answer");
  await waitFor(() => active.stdout() === "direct answer", "direct answer streaming");
  // Pi has removed the identical display label, but still holds the object.
  assert.deepEqual(daemon.kernel.snapshot().sessions["main"]?.queue.followUp, []);
  assert.deepEqual(await observer.command("session.prompt.cancel", { commandId }, { sessionId }), { status: "cancelled" });
  assert.equal(response.destroyed, false);
  finishCompletion(response);
  assert.deepEqual(await active.done, { code: 0, stdout: "direct answer\n", stderr: "" });
  assert.equal(api.requests.length, 1);
});

test("session Stop aborts the active reply and leaves the SDK's queued continuation live", {
  timeout: 20_000,
}, async (t) => {
  const { home, api, daemon, observer, paths } = await fixture(t);
  const active = startPrompt(t, home, "stop this live answer");
  const response = await api.next();
  textChunk(response, "answer to stop");
  await waitFor(() => active.stdout() === "answer to stop", "active reply streamed");
  const queued = startPrompt(t, home, "other answer after active Stop");
  await waitFor(() => daemon.kernel.snapshot().sessions["main"]?.queue.followUp.length === 1, "continuation queued");
  const sessionFile = daemon.kernel.snapshot().sessions["main"]?.sessionFile;
  assert.ok(sessionFile);
  const memory = await SessionWorkingMemory.forTranscript(sessionFile, paths.sessions);
  const saved = await memory.readInterruptedRequests();
  assert.ok(saved);
  const receipt = JSON.parse(saved.text).entries[0].id as string;
  assert.ok(receipt);

  const stopping = observer.command("session.abort", {}, { sessionId: "main" });
  const continuation = await api.next();
  reply(continuation, "the unaffected continuation");
  await stopping;
  const result = await active.done;
  assert.equal(result.code, 1);
  assert.equal(result.stdout, "answer to stop");
  assert.match(result.stderr, /prompt aborted/i);
  assert.deepEqual(await queued.done, { code: 0, stdout: "the unaffected continuation\n", stderr: "" });
  const lines = (await readFile(sessionFile, "utf8")).trim().split("\n");
  const consumed = lines.filter((line) => line.includes("other answer after active Stop") && line.includes('"role":"user"'));
  assert.equal(consumed.length, 1);
  assert.ok(consumed[0]?.includes(`"psporeReceiptId":"${receipt}"`));
});

test("session Stop reports an interrupted summary and retains the waiting CLI for its queued reply", {
  timeout: 25_000,
}, async (t) => {
  const { home, api, daemon, observer, paths } = await fixture(t, async (paths) => {
    const config = await loadConfig(paths.home);
    config.context.autoCompaction = { enabled: true, triggerTokens: 6_000, reserveTokens: 1_024, keepRecentTokens: 100 };
    await atomicWriteJson(paths.config, config);
    await writeFile(join(paths.workspace, "large.txt"), "evidence ".repeat(8_000));
  });
  const stopped = startPrompt(t, home, "stopped prompt");
  const tool = await api.next();
  const toolCalls = [{ index: 0, id: "read-qa", type: "function", function: {
    name: "read", arguments: JSON.stringify({ path: join(paths.workspace, "large.txt") }),
  } }];
  for (const [delta, reason] of [[{ tool_calls: toolCalls }, null], [{}, "tool_calls"]] as const) {
    tool.write(`data: ${JSON.stringify({
      id: "cli-queue-tool", object: "chat.completion.chunk", created: 0, model: "article-fixture",
      choices: [{ index: 0, delta, finish_reason: reason }],
    })}\n\n`);
  }
  tool.end("data: [DONE]\n\n");
  const summary = await api.next();
  assert.match(JSON.stringify(api.requests.at(-1)), /context summarization assistant/i);

  const queued = startPrompt(t, home, "retained after Stop");
  const session = () => daemon.kernel.snapshot().sessions["main"];
  await waitFor(() => session()?.queue.followUp[0] === "retained after Stop", "follow-up held during summary");
  await observer.command("session.abort", {}, { sessionId: "main" });
  const result = await stopped.done;
  assert.equal(result.code, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /prompt aborted/i);
  await waitFor(() => summary.destroyed, "summary stopped");
  await waitFor(() => /still queued/.test(queued.stderr()), "retained CLI knows request remains queued");
  assert.deepEqual(session()?.queue.followUp, ["retained after Stop"]);
  assert.equal(queued.child.exitCode, null);

  const next = startPrompt(t, home, "resume the idle session");
  // Pi can try summarizing again after the interrupted summary. Keep serving
  // until the retained input reaches the provider with its own live client.
  for (let count = 0; count < 5; count += 1) {
    const response = await api.next();
    const request = JSON.stringify(api.requests.at(-1));
    if (/context summarization assistant/i.test(request)) reply(response, "Earlier read stopped.");
    else if (request.includes("retained after Stop")) {
      reply(response, "the retained reply");
      break;
    } else {
      reply(response, "the new reply");
    }
  }
  const queuedResult = await queued.done;
  assert.equal(queuedResult.code, 0);
  assert.equal(queuedResult.stdout, "the retained reply\n");
  assert.deepEqual(await next.done, { code: 0, stdout: "the new reply\n", stderr: "" });
});

function reply(response: ServerResponse, text: string): void {
  textChunk(response, text);
  finishCompletion(response);
}

function startPrompt(t: TestContext, home: string, text: string, sessionId = "main") {
  return startCli(t, home, ["prompt", "--session", sessionId, text]);
}

function startCli(t: TestContext, home: string, args: string[]) {
  const child = spawn(process.execPath, ["--import", tsx, cli, "--home", home, ...args], {
    stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
  const done = once(child, "close").then(([code]) => ({ code, stdout, stderr }));
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await done;
  });
  return { child, done, stdout: () => stdout, stderr: () => stderr };
}

async function temporaryHome(t: TestContext): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), "ps-prompt-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  return home;
}

async function fixture(t: TestContext, configure?: (paths: PsporePaths) => Promise<void>) {
  const home = await mkdtemp(join(tmpdir(), "ps-prompt-"));
  let daemon: PsporeDaemon | undefined;
  let observer: ProtocolClient | undefined;
  let api: Awaited<ReturnType<typeof articleApi>> | undefined;
  t.after(async () => {
    try {
      await observer?.close();
      await api?.close();
      await daemon?.stop();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
  api = await articleApi();
  const paths = await api.configure(home);
  await configure?.(paths);
  daemon = await PsporeDaemon.start({ home });
  observer = new ProtocolClient({ socketPath: paths.socket, clientId: "fixture-observer" });
  await observer.connect();
  return { home, api, daemon, observer, paths };
}
