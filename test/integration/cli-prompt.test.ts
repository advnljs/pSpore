import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import { PsporeDaemon } from "../../src/daemon/daemon.js";
import { initialKernelState } from "../../src/kernel/state.js";
import { listenLocalTransport } from "../../src/platform/local-transport.js";
import { ProtocolClient } from "../../src/protocol/client.js";
import { decodeClientFrame, encodeFrame, type EventEnvelope } from "../../src/protocol/schema.js";
import { writeEndpoint } from "../../src/storage/daemon-lock.js";
import { initializePsporeHome } from "../../src/storage/home.js";
import { articleApi, finishCompletion, textChunk, waitFor } from "../fixtures/article-api.js";

const cli = fileURLToPath(new URL("../../src/cli/main.ts", import.meta.url));
const tsx = import.meta.resolve("tsx");
const promptCorrelationCapability = "prompt-correlation.v1";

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
          capabilities: [promptCorrelationCapability],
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
          capabilities: [promptCorrelationCapability],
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

function startPrompt(t: TestContext, home: string, text: string) {
  const child = spawn(process.execPath, ["--import", tsx, cli, "--home", home, "prompt", text], {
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
  return { child, done, stdout: () => stdout };
}

async function temporaryHome(t: TestContext): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), "ps-prompt-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  return home;
}

async function fixture(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "ps-prompt-"));
  let daemon: PsporeDaemon | undefined;
  let observer: ProtocolClient | undefined;
  let api: Awaited<ReturnType<typeof articleApi>> | undefined;
  t.after(async () => {
    try {
      await observer?.close();
      await daemon?.stop();
    } finally {
      await api?.close();
      await rm(home, { recursive: true, force: true });
    }
  });
  api = await articleApi();
  const paths = await api.configure(home);
  daemon = await PsporeDaemon.start({ home });
  observer = new ProtocolClient({ socketPath: paths.socket, clientId: "fixture-observer" });
  await observer.connect();
  return { home, api, daemon, observer };
}
