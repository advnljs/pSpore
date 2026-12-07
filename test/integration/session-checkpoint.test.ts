import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { PsporeDaemon } from "../../src/daemon/daemon.js";
import { ProtocolClient } from "../../src/protocol/client.js";
import { SessionWorkingMemory } from "../../src/sessions/working-memory.js";
import { atomicWriteJson } from "../../src/storage/atomic.js";
import { loadConfig } from "../../src/storage/home.js";
import { articleApi, finishCompletion, finishTool, textChunk, waitFor } from "../fixtures/article-api.js";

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
    assert.match(lastPayload(), /For multi-stage work, use session_checkpoint/);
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
