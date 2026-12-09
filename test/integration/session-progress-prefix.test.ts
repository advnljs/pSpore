import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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

type WireMessage = { role: string; content?: string | { text?: string }[]; tool_call_id?: string; tool_calls?: { id: string }[] };
type ProgressResult = { revision: string; updatedAt?: string; text?: string; facts?: string; added?: boolean };

test("progress updates extend complete model requests with bounded, revocable state", { timeout: 25_000 }, async (t) => {
  const home = await mkdtemp(join(tmpdir(), "pspore-progress-prefix-"));
  const api = await articleApi();
  let daemon: PsporeDaemon | undefined;
  let client: ProtocolClient | undefined;
  try {
    const paths = await api.configure(home);
    const config = await loadConfig(home);
    config.context.autoCompaction = { enabled: false, triggerTokens: 100_000, reserveTokens: 1_024, keepRecentTokens: 150 };
    await atomicWriteJson(paths.config, config);
    const connect = async () => {
      daemon = await PsporeDaemon.start({ home });
      client = new ProtocolClient({ socketPath: paths.socket, clientId: "progress-prefix" });
      await client.connect();
    };
    const prompt = (text: string) => client!.command("session.prompt", { text }, { sessionId: "main" });
    const request = () => api.requests.at(-1)?.["messages"] as WireMessage[];
    const finish = async (response: ServerResponse, answer: string) => {
      textChunk(response, answer);
      finishCompletion(response);
      await waitFor(() => {
        const session = daemon!.kernel.snapshot().sessions["main"];
        return session?.status === "idle" && session.messages.at(-1)?.text === answer;
      }, answer);
    };
    const progress = (messages: WireMessage[]) => messages.map(wireText).filter((text) => /Working checkpoint \(revision .*\) · progress\.md/.test(text));
    const tool = async (response: ServerResponse, id: string, input: Record<string, unknown>) => {
      response.write(`data: ${JSON.stringify({ id: "progress-prefix-fixture", object: "chat.completion.chunk", created: 0, model: "article-fixture",
        choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id, type: "function",
          function: { name: "session_checkpoint", arguments: JSON.stringify(input) } }] }, finish_reason: null }] })}\n\n`);
      finishTool(response);
      const next = await api.next();
      const messages = request();
      const outputIndex = messages.findLastIndex((message) => message.role === "tool" && message.tool_call_id === id);
      assert.ok(outputIndex >= 1);
      const output = messages[outputIndex]!;
      assert.equal(messages[outputIndex - 1]?.role, "assistant");
      const result = JSON.parse(wireText(output)) as ProgressResult;
      return { next, messages, result, output };
    };

    await connect();
    for (const chapter of ["Counting inventory", "Measuring the rails", "Checking the fixtures"]) {
      await prompt(`${chapter}. ${"Retain the observed test readings. ".repeat(130)}`);
      await finish(await api.next(), `${chapter} complete.`);
    }
    let compacted = false;
    let seen = api.requests.length;
    const compact = client!.command("session.compact", {}, { sessionId: "main" });
    void compact.finally(() => { compacted = true; }).catch(() => undefined);
    while (!compacted) {
      await waitFor(() => compacted || api.requests.length > seen, "compaction");
      if (!compacted) {
        const summary = await api.next();
        textChunk(summary, "The retained summary records a completed mechanical survey.");
        finishCompletion(summary);
        seen += 1;
      }
    }
    await compact;
    const sessionFile = daemon!.kernel.snapshot().sessions["main"]?.sessionFile;
    assert.ok(sessionFile);
    const memory = await SessionWorkingMemory.forTranscript(sessionFile, paths.sessions);
    const notes = "Correction: use panel C for the layout.";
    await writeFile(join(memory.directory, "notes.md"), notes);

    const prefixes: string[] = [];
    let previousFirst: WireMessage[] | undefined;
    let previousStableHistory: WireMessage[] | undefined;
    let previousToolIds: ReadonlySet<string> = new Set();
    let previousRevision = "new";
    let expectedCurrent = "";
    let expectedFacts: string | undefined;
    for (const round of [1, 2, 3, 4]) {
      if (round === 4) {
        await client!.close();
        await daemon!.stop();
        await connect();
      }

      const user = `Update checkpoint for the current workshop stage ${round}.`;
      await prompt(user);
      const first = await api.next();
      const firstRequest = request();
      const snapshots = progress(firstRequest);
      assert.equal(wireText(firstRequest.at(-1)!), user);
      assert.ok(firstRequest.some((message) => wireText(message).includes("retained summary records")));
      assert.ok(firstRequest.some((message) => wireText(message).startsWith("User-maintained notes") && wireText(message).includes(notes)));
      if (previousRevision === "new") assert.deepEqual(snapshots, []);
      else {
        if (round === 4) assert.equal(snapshots.length, 1, "restart loads current progress without restoring the old projections");
        const latest = snapshots.at(-1)!;
        assert.ok(latest.includes(expectedCurrent));
        assert.ok(latest.includes(previousRevision));
        assert.match(latest, /direct corrections and user-maintained notes priority/);
      }
      if (previousFirst && round !== 4) {
        const prefix = commonPrefix(previousFirst, firstRequest);
        assert.equal(prefix, previousFirst.length);
        prefixes.push(`round ${round}: ${prefix}/${previousFirst.length} messages, ${prefixBytes(previousFirst, prefix)} bytes`);
      }
      if (previousStableHistory && round !== 4) {
        assert.deepEqual(firstRequest.slice(0, previousStableHistory.length), previousStableHistory);
        assert.ok(!firstRequest.some((message) => isRoundToolMessage(message, previousToolIds)));
      }
      previousFirst = firstRequest;

      const before = await tool(first, `read-${round}`, { action: "read" });
      assert.equal(before.result.revision, previousRevision);
      assert.equal(before.result.text, expectedCurrent);
      assert.equal(before.result.facts, expectedFacts);
      assert.equal(commonPrefix(firstRequest, before.messages), firstRequest.length);
      const replacement = `Stage ${round} now awaits alignment.`;
      const changed = await tool(before.next, `replace-${round}`, { action: "replace", revision: previousRevision, text: replacement });
      const nextRevision = changed.result.revision;
      assert.notEqual(nextRevision, previousRevision);
      const latest = progress(changed.messages).at(-1)!;
      assert.equal(progress(changed.messages).length, snapshots.length + 1);
      assert.ok(latest.includes(replacement));
      assert.ok(latest.includes(nextRevision));
      assert.ok(changed.result.updatedAt && latest.includes(changed.result.updatedAt));
      assert.match(latest, /The newest progress revision in message order supersedes earlier snapshots/);
      if (expectedCurrent) assert.ok(!latest.includes(expectedCurrent));
      if (expectedFacts) assert.ok(latest.includes(expectedFacts));
      const firstChanged = commonPrefix(before.messages, changed.messages);
      assert.equal(firstChanged, before.messages.length);
      prefixes.push(`round ${round} changed write: ${firstChanged}/${before.messages.length} messages, ${prefixBytes(before.messages, firstChanged)} bytes`);
      assert.deepEqual(changed.messages.find((message) => message.tool_call_id === `read-${round}`), before.output);
      const fact = `The drop gauge for stage ${round} was verified.`;
      const appended = await tool(changed.next, `append-${round}`, { action: "append", text: fact });
      assert.equal(appended.result.added, true);
      assert.equal(commonPrefix(changed.messages, appended.messages), changed.messages.length);
      const appendedProgress = progress(appended.messages).at(-1)!;
      assert.equal(progress(appended.messages).length, snapshots.length + 2);
      assert.ok(appendedProgress.includes(fact));
      assert.match(appendedProgress, /## Confirmed session facts/);
      assert.ok(appendedProgress.includes(replacement));
      assert.ok(appendedProgress.includes(appended.result.revision));
      assert.ok(!appendedProgress.includes(nextRevision));
      assert.deepEqual(appended.messages.find((message) => message.tool_call_id === `replace-${round}`), changed.output);
      const after = await tool(appended.next, `verify-${round}`, { action: "read" });
      assert.equal(commonPrefix(appended.messages, after.messages), appended.messages.length);
      assert.equal(after.result.text, replacement);
      assert.match(after.result.facts ?? "", new RegExp(`drop gauge for stage ${round}`));
      assert.equal(after.result.revision, appended.result.revision);
      previousRevision = after.result.revision;
      expectedCurrent = after.result.text ?? "";
      expectedFacts = after.result.facts;
      const toolIds = new Set([`read-${round}`, `replace-${round}`, `append-${round}`, `verify-${round}`]);
      assert.equal(after.messages.filter((message) => isRoundToolMessage(message, toolIds)).length, toolIds.size * 2);
      previousToolIds = toolIds;
      previousStableHistory = after.messages.filter((message) => !isRoundToolMessage(message, toolIds));
      prefixes.push(`round ${round} unchanged read: ${appended.messages.length}/${appended.messages.length} messages, ${prefixBytes(appended.messages, appended.messages.length)} bytes`);
      await finish(after.next, `Workshop update ${round} finished.`);
    }
    assert.ok((await readFile(join(memory.directory, "progress.md"), "utf8")).includes("verified."));

    await prompt("Correct the inspection fact in the working checkpoint.");
    const correctedFact = "Only the mounting clamp is verified.";
    const corrected = await tool(await api.next(), "correct-facts", {
      action: "replace_facts", revision: previousRevision, text: `- ${correctedFact}`,
    });
    assert.equal(progress(corrected.messages).length, 1);
    assert.ok(progress(corrected.messages)[0]!.includes(correctedFact));
    assert.ok(expectedFacts && !corrected.messages.some((message) => wireText(message).includes(expectedFacts!)));
    previousRevision = corrected.result.revision;
    expectedFacts = correctedFact;
    await finish(corrected.next, "The inspection fact is corrected.");

    await prompt("Clear this session's working checkpoint.");
    const beforeClear = await tool(await api.next(), "read-before-clear", { action: "read" });
    const cleared = await tool(beforeClear.next, "clear-progress", { action: "clear", revision: previousRevision });
    assert.equal(progress(cleared.messages).length, 1);
    assert.match(progress(cleared.messages)[0]!, /Cleared\. Save new progress/);
    assert.ok(!progress(cleared.messages)[0]!.includes(expectedCurrent));
    assert.ok(expectedFacts && !progress(cleared.messages)[0]!.includes(expectedFacts));
    assert.ok(!cleared.messages.some((message) => wireText(message).includes("retained summary records")));
    assert.ok(!cleared.messages.some((message) => wireText(message).includes(expectedCurrent) || wireText(message).includes(expectedFacts!)));
    assert.ok(!cleared.messages.some((message) => isRoundToolMessage(message, new Set(["read-before-clear"]))));
    await finish(cleared.next, "The working checkpoint is clear.");
    assert.equal(await readFile(join(memory.directory, "progress.md"), "utf8"), "");
    let budgetReset = false;
    let priorSnapshots = 0;
    let revision = cleared.result.revision;
    for (let index = 1; index <= 16; index++) {
      await prompt(`Log budget fixture ${index}.`);
      const text = `Status ${index}. ` + "Mechanical bench readings were saved. ".repeat(65);
      const updated = await tool(await api.next(), `budget-${index}`, { action: "replace", revision, text });
      const snapshots = progress(updated.messages);
      assert.ok(snapshots.at(-1)?.includes(text.trimEnd()));
      assert.ok(snapshots.reduce((bytes, snapshot) => bytes + Buffer.byteLength(snapshot), 0) <= 18_000);
      budgetReset ||= snapshots.length < priorSnapshots;
      priorSnapshots = snapshots.length;
      revision = updated.result.revision;
      await finish(updated.next, `Budget fixture ${index} complete.`);
    }
    assert.ok(budgetReset, "a long run rebases the temporary projection at its byte limit");
    const manual = "Manual correction: continue with the brass fixture.";
    await writeFile(join(memory.directory, "progress.md"), manual);
    await prompt("Continue with the editor's correction.");
    const manualRequest = await api.next();
    assert.equal(progress(request()).length, 1);
    assert.ok(progress(request())[0]!.includes(manual));
    assert.ok(!request().some((message) => wireText(message).includes("Mechanical bench readings were saved.")));
    await finish(manualRequest, "The brass fixture is current.");
    assert.doesNotMatch(await readFile(sessionFile, "utf8"), /pspore-session-progress|Working checkpoint \(revision/);
    assert.deepEqual(api.errors, []);
    for (const prefix of prefixes) t.diagnostic(prefix);
  } finally {
    await client?.close();
    await api.close();
    await daemon?.stop();
    await rm(home, { recursive: true, force: true });
  }
});

function wireText(message: WireMessage): string {
  return typeof message.content === "string" ? message.content : message.content?.map(({ text }) => text ?? "").join("") ?? "";
}

function isRoundToolMessage(message: WireMessage, ids: ReadonlySet<string>): boolean {
  return message.tool_call_id !== undefined ? ids.has(message.tool_call_id)
    : message.tool_calls?.some(({ id }) => ids.has(id)) ?? false;
}

function commonPrefix(left: readonly WireMessage[], right: readonly WireMessage[]): number {
  let index = 0;
  while (index < left.length && index < right.length && JSON.stringify(left[index]) === JSON.stringify(right[index])) index += 1;
  return index;
}

function prefixBytes(messages: readonly WireMessage[], count: number): number {
  return Buffer.byteLength(JSON.stringify(messages.slice(0, count))) - 1;
}
