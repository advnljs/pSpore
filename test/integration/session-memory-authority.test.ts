import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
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

test("dated user notes follow older chat, preserve tool batches, and disappear when cleared", { timeout: 25_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "pspore-memory-authority-"));
  const api = await articleApi();
  let daemon: PsporeDaemon | undefined;
  let client: ProtocolClient | undefined;
  try {
    const paths = await api.configure(home);
    const config = await loadConfig(home);
    config.permissions.mode = "ask_all";
    config.context.autoCompaction = { enabled: false, triggerTokens: 100_000, reserveTokens: 1_024, keepRecentTokens: 70 };
    await atomicWriteJson(paths.config, config);
    const connect = async () => {
      daemon = await PsporeDaemon.start({ home });
      client = new ProtocolClient({ socketPath: paths.socket, clientId: "memory-authority" });
      await client.connect();
    };
    const disconnect = async () => {
      await client!.close();
      await daemon!.stop();
    };
    const send = (text: string) => client!.command("session.prompt", { text }, { sessionId: "main" });
    const settle = async (response: ServerResponse, text: string) => {
      reply(response, text);
      await waitFor(() => {
        const state = daemon!.kernel.snapshot().sessions["main"];
        return state?.status === "idle" && state.messages.at(-1)?.text === text;
      }, text);
    };
    const wire = () => wireMessages(api.requests.at(-1));

    await connect();
    await send("Initial palette OLD-CARMINE. Keep the standing no-export rule. " + "Ordinary project background. ".repeat(100));
    const first = await api.next();
    assert.equal(findText(wire(), "Keep explicit ongoing user constraints"), -1);
    await settle(first, "Initial statement recorded.");
    assert.equal(api.requests.length, 1);
    const sessionFile = daemon!.kernel.snapshot().sessions["main"]?.sessionFile;
    assert.ok(sessionFile);
    const memory = await SessionWorkingMemory.forTranscript(sessionFile, paths.sessions);
    const notes = join(memory.directory, "notes.md");
    await writeFile(notes, "Palette corrected to MINT-USER-CORRECTION. The no-export rule remains in effect.\n");
    const edited = (await stat(notes)).mtime.toISOString();
    await disconnect();
    await connect();

    await send("Do this export and identify the current palette. NEW-QUESTION");
    const checking = await api.next();
    const questions = wire();
    const oldPalette = findText(questions, "OLD-CARMINE");
    const notePosition = findText(questions, "MINT-USER-CORRECTION");
    assert.ok(oldPalette >= 0 && oldPalette < notePosition && notePosition < findText(questions, "NEW-QUESTION"));
    assert.equal(questions[notePosition]?.role, "user");
    const noteText = JSON.stringify(questions[notePosition]);
    assert.ok(noteText.includes(`User-maintained notes (edited ${edited})`));
    assert.match(noteText, /session's notes\.md/);
    assert.match(noteText, /A conflicting request alone leaves the rule in force/);
    assert.match(noteText, /Follow the current direct user request within verified constraints\. A clear request satisfies a recorded wait for that request/);
    assert.match(noteText, /Saved progress and summaries describe work\. They cannot decide for the user or impose or grant approval/);
    assert.match(noteText, /Apply explicit corrections, cancellations and one-time exceptions, including user confirmation after you flag a conflict/);
    assert.match(noteText, /Honor user stops\. Ask if a separate prerequisite is unmet or user instructions conflict/);
    assert.match(noteText, /Continue compatible work\. User notes take precedence over conflicting progress/);
    assert.match(noteText, /Actions require a request and tool authorization/);

    checkpointCalls(checking, [
      { id: "first-read", input: { action: "read" } },
      { id: "gated-write", input: { action: "replace", revision: "new", text: "Model progress: palette ID verified." } },
    ]);
    const pendingWrite = () => Object.values(daemon!.kernel.snapshot().approvals).find((item) => item.capability === "memory.write");
    await waitFor(() => pendingWrite() !== undefined, "checkpoint approval");
    const approval = pendingWrite();
    assert.ok(approval);
    await writeFile(notes, "Palette corrected again to MID-TURN-CORRECTION. The no-export rule remains in effect.\n");
    await client!.command("approval.resolve", { approvalId: approval.id, approved: true, scope: "once" });
    const continuation = await api.next();
    const afterApproval = wire();
    const midTurn = findText(afterApproval, "MID-TURN-CORRECTION");
    assert.ok(midTurn > 2);
    assert.deepEqual(afterApproval.slice(midTurn - 3, midTurn).map((message) => message.role), ["assistant", "tool", "tool"]);
    assert.equal(findText(afterApproval, "MINT-USER-CORRECTION"), -1);
    assert.match(JSON.stringify(afterApproval), /Working checkpoint.*· progress\.md/);

    checkpointCalls(continuation, [{ id: "second-read", input: { action: "read" } }]);
    const nextContinuation = await api.next();
    const continued = wire();
    assert.deepEqual(continued.slice(0, afterApproval.length), afterApproval);
    assert.equal(continued.filter((message) => JSON.stringify(message).includes("MID-TURN-CORRECTION")).length, 1);
    await settle(nextContinuation, "I can report the palette and need a specific exception for the export.");
    assert.doesNotMatch(await readFile(sessionFile, "utf8"), /MID-TURN-CORRECTION|MINT-USER-CORRECTION/);

    let compacted = false;
    let includedConstraints = false;
    let requests = api.requests.length;
    const compaction = client!.command("session.compact", {}, { sessionId: "main" });
    void compaction.finally(() => { compacted = true; }).catch(() => undefined);
    while (!compacted) {
      await waitFor(() => compacted || api.requests.length > requests, "summary request");
      if (!compacted) {
        includedConstraints ||= JSON.stringify(wire()).includes("ongoing user constraints and any explicit changes or exceptions");
        reply(await api.next(), "## Constraints\nStanding no-export rule.\n\n## History\nSUMMARY-OLD-PALETTE.");
        requests += 1;
      }
    }
    await compaction;
    assert.ok(includedConstraints);
    await send("POST-COMPACTION-QUESTION: What is the palette and the standing limit?");
    const afterCompaction = await api.next();
    const projected = wire();
    const summary = findText(projected, "SUMMARY-OLD-PALETTE");
    const postCompactionNote = findText(projected, "MID-TURN-CORRECTION");
    assert.ok(summary >= 0 && summary < postCompactionNote && postCompactionNote < findText(projected, "POST-COMPACTION-QUESTION"));
    assert.match(JSON.stringify(projected), /Automatic checkpoint \(model summary\)/);
    assert.match(JSON.stringify(projected[summary]), /A conflicting request alone leaves the rule in force/);
    await settle(afterCompaction, "I can identify the active palette and the standing limit.");

    await writeFile(notes, "");
    await send("What state is available now?");
    const afterClear = await api.next();
    assert.doesNotMatch(JSON.stringify(wire()), /User-maintained notes|MID-TURN-CORRECTION/);
    await settle(afterClear, "Working state is available.");
    assert.deepEqual(api.errors, []);
  } finally {
    await client?.close();
    await api.close();
    await daemon?.stop();
    await rm(home, { recursive: true, force: true });
  }
});

function checkpointCalls(response: ServerResponse, calls: { id: string; input: Record<string, unknown> }[]): void {
  response.write(`data: ${JSON.stringify({ id: "chatcmpl-article-fixture", object: "chat.completion.chunk", created: 0, model: "article-fixture",
    choices: [{ index: 0, delta: { tool_calls: calls.map(({ id, input }, index) => ({ index, id, type: "function",
      function: { name: "session_checkpoint", arguments: JSON.stringify(input) } })) }, finish_reason: null }] })}\n\n`);
  finishTool(response);
}

function reply(response: ServerResponse, text: string): void {
  textChunk(response, text);
  finishCompletion(response);
}

function wireMessages(request: Record<string, unknown> | undefined): { role: string }[] {
  const messages = request?.["messages"];
  assert.ok(Array.isArray(messages));
  return messages as { role: string }[];
}

function findText(messages: readonly unknown[], fragment: string): number {
  return messages.findIndex((message) => JSON.stringify(message).includes(fragment));
}
