import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { PsporeDaemon } from "../../src/daemon/daemon.js";
import type { SessionView } from "../../src/domain/runtime.js";
import { ProtocolClient } from "../../src/protocol/client.js";
import { SessionWorkingMemory } from "../../src/sessions/working-memory.js";
import { atomicWriteJson } from "../../src/storage/atomic.js";
import { loadConfig } from "../../src/storage/home.js";
import { articleApi, finishCompletion, finishTool, textChunk, waitFor } from "../fixtures/article-api.js";

test("a fresh root supplies editable notes before its first model call", { timeout: 20_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "pspore-first-notes-"));
  const api = await articleApi();
  let daemon: PsporeDaemon | undefined;
  let client: ProtocolClient | undefined;
  try {
    const paths = await api.configure(home);
    const connect = async () => {
      daemon = await PsporeDaemon.start({ home });
      client = new ProtocolClient({ socketPath: paths.socket, clientId: "first-notes" });
      await client.connect();
      return { daemon, client };
    };
    const memoryFor = async (session: SessionView | undefined) => {
      assert.ok(session?.sessionFile);
      return SessionWorkingMemory.forTranscript(session.sessionFile, paths.sessions);
    };
    const prompt = async (target: Awaited<ReturnType<typeof connect>>, sessionId: string, text: string) => {
      const before = api.requests.length;
      await target.client.command("session.prompt", { text }, { sessionId });
      const response = await api.next();
      const request = JSON.stringify(api.requests.at(-1));
      const answer = `Answer to ${text}`;
      reply(response, answer);
      await waitFor(() => target.daemon.kernel.snapshot().sessions[sessionId]?.status === "idle"
        && target.daemon.kernel.snapshot().sessions[sessionId]?.messages.at(-1)?.text === answer, answer);
      assert.equal(api.requests.length, before + 1);
      return request;
    };

    const first = await connect();
    const created = await first.client.command<SessionView>("session.create", { title: "Notes before the first question" });
    const memory = await memoryFor(created);
    const notes = join(memory.directory, "notes.md");
    assert.equal(api.requests.length, 0);
    assert.equal(await readFile(notes, "utf8"), "");
    await assert.rejects(access(join(memory.directory, "checkpoint.md")), { code: "ENOENT" });
    await assert.rejects(access(join(memory.directory, "progress.md")), { code: "ENOENT" });
    const correction = "Prefer EARLY-NOTE-CHOSEN-REGION for fixture requests.\n";
    await writeFile(notes, correction);
    assert.match(await prompt(first, created.sessionId, "First project question"), /EARLY-NOTE-CHOSEN-REGION/);
    const legacy = await first.client.command<SessionView>("session.create", { title: "Root saved before notes initialization" });
    const legacyMemory = await memoryFor(legacy);
    await first.client.close();
    await first.daemon.stop();
    await rm(legacyMemory.directory, { recursive: true });

    const second = await connect();
    assert.equal(await readFile(notes, "utf8"), correction);
    assert.match(await prompt(second, created.sessionId, "Resume the project"), /EARLY-NOTE-CHOSEN-REGION/);
    await assert.rejects(access(legacyMemory.directory), { code: "ENOENT" });
    assert.deepEqual(await second.client.command("session.memory.init", {}, { sessionId: legacy.sessionId }), { directory: legacyMemory.directory });
    assert.equal(await readFile(join(legacyMemory.directory, "notes.md"), "utf8"), "");
    await second.client.command("session.delete", {}, { sessionId: created.sessionId });
    await assert.rejects(second.client.command("session.memory.init", {}, { sessionId: created.sessionId }), { code: "session_not_found" });
    await assert.rejects(access(memory.directory), { code: "ENOENT" });

    await prompt(second, "main", "Old main question");
    const oldMain = await memoryFor(second.daemon.kernel.snapshot().sessions["main"]);
    await writeFile(join(oldMain.directory, "notes.md"), "Discard ISOLATED-PREVIOUS-MAIN-NOTE.\n");
    await second.client.command("session.delete", {}, { sessionId: "main" });
    await assert.rejects(access(oldMain.directory), { code: "ENOENT" });
    assert.doesNotMatch(await prompt(second, "main", "New main question"), /ISOLATED-PREVIOUS-MAIN-NOTE/);
    const newMain = await memoryFor(second.daemon.kernel.snapshot().sessions["main"]);
    assert.notEqual(newMain.directory, oldMain.directory);
    assert.equal(await readFile(join(newMain.directory, "notes.md"), "utf8"), "");
    assert.deepEqual(api.errors, []);
  } finally {
    await client?.close();
    await api.close();
    await daemon?.stop();
    await rm(home, { recursive: true, force: true });
  }
});

test("the model can checkpoint before compaction and reuse corrected progress after restart", { timeout: 20_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "pspore-session-checkpoint-"));
  const api = await articleApi();
  let daemon: PsporeDaemon | undefined;
  let client: ProtocolClient | undefined;
  try {
    const paths = await api.configure(home);
    const config = await loadConfig(home);
    config.context.autoCompaction = { enabled: false, triggerTokens: 100_000, reserveTokens: 1_024, keepRecentTokens: 70 };
    await atomicWriteJson(paths.config, config);
    const connect = async () => {
      daemon = await PsporeDaemon.start({ home });
      client = new ProtocolClient({ socketPath: paths.socket, clientId: "checkpoint" });
      await client.connect();
      return { daemon, client };
    };
    const first = await connect();
    const prompt = (target: ProtocolClient, text: string, sessionId = "main") => target.command("session.prompt", { text }, { sessionId });
    const lastPayload = () => JSON.stringify(api.requests.at(-1));
    const waitForReply = (target: PsporeDaemon, text: string, sessionId = "main") =>
      waitFor(() => target.kernel.snapshot().sessions[sessionId]?.messages.at(-1)?.text === text, text);
    const compactHistory = async (target: ProtocolClient, summary: string, inspect?: (request: string) => void) => {
      let compacted = false;
      let requests = api.requests.length;
      const compact = target.command("session.compact", {}, { sessionId: "main" });
      void compact.finally(() => { compacted = true; }).catch(() => undefined);
      while (!compacted) {
        await waitFor(() => compacted || api.requests.length > requests, "compaction model response");
        if (!compacted) {
          const response = await api.next();
          inspect?.(lastPayload());
          reply(response, summary);
          requests += 1;
        }
      }
      await compact;
    };

    await prompt(first.client, "Track this long task. " + "Establish the work context. ".repeat(100));
    const initial = await api.next();
    const tools = api.requests.at(-1)?.["tools"] as Array<{ function?: { name: string; description: string } }> | undefined;
    const checkpointDescription = tools?.find((tool) => tool.function?.name === "session_checkpoint")?.function?.description;
    assert.ok(checkpointDescription, "the first model request exposes session_checkpoint");
    assert.match(checkpointDescription, /milestones and corrections during multi-stage work/);
    assert.match(checkpointDescription, /Skip routine checkpoints/);
    assert.doesNotMatch(lastPayload(), /The following session memory/);
    const checkpoint = "Goal: verify the source artifacts.\nCompleted: INITIAL-CHECKPOINT.";
    checkpointCall(initial, { action: "replace", revision: "new", text: checkpoint });
    const continuation = await api.next();
    assert.match(lastPayload(), /Working checkpoint \(revision [a-f0-9]{64}\)/);
    assert.match(lastPayload(), /INITIAL-CHECKPOINT/);
    reply(continuation, "Long task started.");
    await waitForReply(first.daemon, "Long task started.");
    assert.equal(api.requests.length, 2);
    const sessionFile = first.daemon.kernel.snapshot().sessions["main"]?.sessionFile;
    assert.ok(sessionFile);
    assert.equal(first.daemon.kernel.snapshot().sessions["main"]?.compaction, undefined);
    const memory = await SessionWorkingMemory.forTranscript(sessionFile, paths.sessions);
    assert.equal((await memory.readProgress()).text, checkpoint);

    const other = await first.client.command<{ sessionId: string }>("session.create", {});
    await prompt(first.client, "This short task is separate.", other.sessionId);
    const otherRequest = await api.next();
    assert.doesNotMatch(lastPayload(), /INITIAL-CHECKPOINT|Working checkpoint \(revision/);
    reply(otherRequest, "Separate task complete.");
    await waitForReply(first.daemon, "Separate task complete.", other.sessionId);
    assert.equal(api.requests.length, 3);

    await prompt(first.client, "A later verified decision is ready to summarize.");
    reply(await api.next(), "Later work was verified.");
    await waitForReply(first.daemon, "Later work was verified.");
    await compactHistory(first.client, "## Decisions\nUse LATER-VERIFIED-EVIDENCE.", (request) => {
      assert.doesNotMatch(request, /INITIAL-CHECKPOINT/);
    });
    assert.equal((await memory.readProgress()).text, checkpoint);
    await first.client.close();
    await first.daemon.stop();

    await writeFile(join(memory.directory, "progress.md"), "Goal: use HUMAN-CORRECTED-EVIDENCE.\n");
    await writeFile(join(memory.directory, "notes.md"), "Keep this HUMAN-NOTE.\n");
    const second = await connect();
    await prompt(second.client, "Resume the work.");
    const resumed = await api.next();
    const payload = lastPayload();
    assert.match(payload, /LATER-VERIFIED-EVIDENCE/);
    assert.match(payload, /HUMAN-CORRECTED-EVIDENCE/);
    assert.ok(payload.indexOf("LATER-VERIFIED-EVIDENCE") < payload.indexOf("HUMAN-CORRECTED-EVIDENCE"));
    const revision = (await memory.readProgress()).revision;
    checkpointCall(resumed, { action: "replace", revision, text: "" });
    const cleared = await api.next();
    assert.match(lastPayload(), /Cleared\. Save new progress/);
    assert.match(lastPayload(), /HUMAN-NOTE/);
    assert.doesNotMatch(lastPayload(), /LATER-VERIFIED-EVIDENCE|HUMAN-CORRECTED-EVIDENCE/);
    reply(cleared, "Checkpoint cleared.");
    await waitForReply(second.daemon, "Checkpoint cleared.");
    assert.equal((await memory.readProgress()).text, "");

    await prompt(second.client, "Use the new evidence. " + "Report verified state. ".repeat(100));
    reply(await api.next(), "New work is verified.");
    await waitForReply(second.daemon, "New work is verified.");
    await compactHistory(second.client, "## Decisions\nUse POST-CLEAR-VERIFIED-EVIDENCE.", (request) => {
      assert.doesNotMatch(request, /INITIAL-CHECKPOINT|LATER-VERIFIED-EVIDENCE|HUMAN-CORRECTED-EVIDENCE/);
    });
    await second.client.close();
    await second.daemon.stop();

    const third = await connect();
    await prompt(third.client, "Resume the newer work.");
    const fresh = await api.next();
    assert.match(lastPayload(), /POST-CLEAR-VERIFIED-EVIDENCE/);
    assert.match(lastPayload(), /HUMAN-NOTE/);
    assert.doesNotMatch(lastPayload(), /LATER-VERIFIED-EVIDENCE|HUMAN-CORRECTED-EVIDENCE/);
    reply(fresh, "New work recovered.");
    await waitForReply(third.daemon, "New work recovered.");
    assert.deepEqual(api.errors, []);
  } finally {
    await client?.close();
    await api.close();
    await daemon?.stop();
    await rm(home, { recursive: true, force: true });
  }
});

function checkpointCall(response: ServerResponse, input: Record<string, unknown>): void {
  response.write(`data: ${JSON.stringify({ id: "chatcmpl-article-fixture", object: "chat.completion.chunk", created: 0, model: "article-fixture",
    choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "checkpoint-call", type: "function",
      function: { name: "session_checkpoint", arguments: JSON.stringify(input) } }] }, finish_reason: null }] })}\n\n`);
  finishTool(response);
}

function reply(response: ServerResponse, text: string): void {
  textChunk(response, text);
  finishCompletion(response);
}
