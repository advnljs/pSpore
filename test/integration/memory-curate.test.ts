import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { PsporeDaemon } from "../../src/daemon/daemon.js";
import type { SessionView } from "../../src/domain/runtime.js";
import { ProtocolClient } from "../../src/protocol/client.js";
import { locateSessionMemorySource } from "../../src/sessions/memory-source.js";
import { SessionWorkingMemory } from "../../src/sessions/working-memory.js";
import { articleApi, finishCompletion, finishTool, textChunk, waitFor } from "../fixtures/article-api.js";

test("Pi curates operation-specific entries from model arguments and new sessions inherit the current memory", { timeout: 20_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "pspore-curate-wire-"));
  const api = await articleApi();
  let daemon: PsporeDaemon | undefined;
  let client: ProtocolClient | undefined;
  try {
    const paths = await api.configure(home);
    daemon = await PsporeDaemon.start({ home });
    const currentDaemon = daemon;
    const protocol = new ProtocolClient({ clientId: "curate-integration", socketPath: paths.socket });
    client = protocol;
    await protocol.connect();
    const memoryPath = join(paths.workspace, "MEMORY.md");
    const rawMemory = () => readFile(memoryPath);
    const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
    const finish = async (response: ServerResponse, text: string, sessionId = "main") => {
      textChunk(response, text);
      finishCompletion(response);
      await waitFor(() => {
        const state = currentDaemon.kernel.snapshot().sessions[sessionId];
        return state?.status === "idle" && state.messages.at(-1)?.text === text;
      }, text);
    };
    const submit = async (
      id: string, input: Record<string, unknown>, expectedError?: RegExp, sessionId = "main", tool = "memory_curate",
    ) => {
      await protocol.command("session.prompt", { text: `Maintain the fixture's durable memory (${id}).` }, { sessionId });
      callTool(await api.next(), id, tool, input);
      const response = await api.next();
      await finish(response, `Curation request ${id} completed.`, sessionId);
      const session = await protocol.command<SessionView>("session.snapshot", {}, { sessionId });
      const result = session.messages.findLast((message) => message.toolCallId === id && message.role === "toolResult");
      assert.ok(result);
      assert.equal(result.isError === true, expectedError !== undefined, result.text);
      if (expectedError) {
        assert.match(result.text, expectedError);
        return undefined;
      }
      return JSON.parse(result.text) as { added: number; replaced: number; removed: number; sha256: string; recordedIn?: string };
    };

    const curate = (id: string, bytes: Buffer, entries: Record<string, unknown>[], expectedError?: RegExp) =>
      submit(id, { expectedSha256: sha256(bytes), entries }, expectedError);

    const original = "Use `Schedules/Eastern Review.txt` for durable reports.";
    const supplemental = "Keep approved summaries in `Reports/Approved  Archive.txt`.";
    const corrected = "Use `Schedules/Eastern  Review.txt` for durable reports.";
    const unusedId = "f".repeat(64);
    const added = await curate("initial-add", await rawMemory(), [
      { fact: original, sources: ["session:main"], entryId: "generated but irrelevant", replaceSources: { ignored: true } },
    ]);
    assert.equal(added?.added, 1);
    const checkSource = async (source: string | undefined, sessionId: string, promptId: string) => {
      assert.match(source ?? "", /^session:[a-f0-9-]+@[a-f0-9-]+$/);
      const located = await locateSessionMemorySource(paths.sessions, source!);
      assert.ok(located);
      assert.equal(located.role, "user");
      const sessionFile = currentDaemon.kernel.snapshot().sessions[sessionId]?.sessionFile;
      assert.ok(sessionFile);
      assert.equal(located.sessionFile, await realpath(sessionFile));
      const line = (await readFile(located.sessionFile, "utf8")).split("\n")[located.line - 1];
      assert.ok(line?.includes(`Maintain the fixture's durable memory (${promptId}).`));
      return located;
    };
    const initialSource = await checkSource(added?.recordedIn, "main", "initial-add");
    const initial = await rawMemory();
    const marker = initial.toString("utf8").match(/pSpore-memory-entry:([a-f0-9]{64})/)?.[1];
    assert.ok(marker);
    assert.equal(added?.sha256, sha256(initial));

    const second = await protocol.command<SessionView>("session.create", { title: "Read the original durable entry" });
    await protocol.command("session.prompt", { text: "Read the current reporting preference." }, { sessionId: second.sessionId });
    const firstInheritance = await api.next();
    assert.ok(JSON.stringify(api.requests.at(-1)).includes(original));
    await finish(firstInheritance, "Inherited the current reporting preference.", second.sessionId);

    const alsoAdded = await curate("next-add", initial, [
      { operation: "add", fact: supplemental, sources: ["session:main"], entryId: marker, replaceSources: true },
    ]);
    assert.deepEqual([alsoAdded?.added, alsoAdded?.replaced], [1, 0]);
    const both = await rawMemory();
    assert.ok(both.includes(original) && both.includes(supplemental));

    const replaced = await submit("correct", { expectedSha256: sha256(both), fact: "Unused extra fact.", entries: [
      { operation: "replace", fact: corrected, sources: ["run:correction"], entryId: marker, replaceSources: true },
    ] });
    assert.equal(replaced?.replaced, 1);
    await checkSource(replaced?.recordedIn, "main", "correct");
    const current = await rawMemory();
    assert.ok(current.includes(corrected) && current.includes("run:correction") && current.includes(supplemental));
    assert.ok(!current.includes(original));
    assert.ok(!current.includes("session:main") && !current.includes(added!.recordedIn!));
    assert.ok(current.includes(replaced!.recordedIn!));
    const observer = await protocol.command<SessionView>("session.create", { title: "Read the corrected path" });
    await protocol.command("session.prompt", { text: "Read the exact current reporting paths." }, { sessionId: observer.sessionId });
    const correctedInheritance = await api.next();
    const correctedRequest = JSON.stringify(api.requests.at(-1));
    assert.ok(correctedRequest.includes(corrected) && correctedRequest.includes(supplemental));
    assert.ok(!correctedRequest.includes(original));
    await finish(correctedInheritance, "Inherited the corrected paths.", observer.sessionId);

    const same = await submit("same-correction", { expectedSha256: sha256(current), entries: [
      { operation: "replace", fact: corrected, sources: ["session:current", "run:correction"], entryId: marker },
    ] });
    assert.equal(same?.replaced, 0);
    assert.equal(same?.recordedIn, undefined);
    assert.deepEqual(await rawMemory(), current);
    const mistaken = "An unverified suggestion must stay out of durable memory.";
    await curate("wrong-target", current, [
      { operation: "add", fact: mistaken, sources: ["session:main"], entryId: marker, replaceSources: true },
      { operation: "remove", entryId: unusedId, fact: false, sources: 17, replaceSources: null },
    ], /target marker does not identify one editable entry/);
    assert.deepEqual(await rawMemory(), current);
    await submit("stale-hash", { expectedSha256: sha256(both), fact: "Unused extra fact.", entries: [
      { operation: "remove", entryId: marker, fact: false, sources: 17, replaceSources: null },
    ] }, /Memory conflict: current SHA-256/);
    assert.deepEqual(await rawMemory(), current);

    const removed = await curate("remove", current, [
      { operation: "remove", entryId: marker, fact: false, sources: 17, replaceSources: null },
    ]);
    assert.equal(removed?.removed, 1);
    const oneFact = "Use the established consent checklist before publication.";
    const quick = await submit("one-fact", { fact: oneFact }, undefined, second.sessionId);
    assert.equal(quick?.added, 1);
    const quickSource = await checkSource(quick?.recordedIn, second.sessionId, "one-fact");
    assert.notEqual(quickSource.sessionFile, initialSource.sessionFile);
    const repeat = await submit("one-fact-repeat", { fact: oneFact }, undefined, second.sessionId);
    assert.equal(repeat?.added, 0);
    const final = await rawMemory();
    assert.ok(final.includes(supplemental) && final.includes(oneFact));
    assert.ok(final.includes(`${oneFact} _(sources: \`${quick!.recordedIn}\`)_`));
    assert.equal(repeat?.recordedIn, undefined);
    assert.equal(repeat?.sha256, quick?.sha256);
    assert.doesNotMatch(final.toString("utf8"), /session:(?:main|current)\b/);
    assert.ok(!final.includes(original) && !final.includes(corrected) && !final.includes(mistaken) && !final.includes("Unused extra fact."));

    const third = await protocol.command<SessionView>("session.create", { title: "Read the remaining durable entry" });
    await protocol.command("session.prompt", { text: "Read the current archive path." }, { sessionId: third.sessionId });
    const finalInheritance = await api.next();
    const request = JSON.stringify(api.requests.at(-1));
    assert.ok(request.includes(supplemental) && request.includes(oneFact));
    assert.ok(!request.includes(original) && !request.includes(corrected));
    await finish(finalInheritance, "Inherited the remaining archive path.", third.sessionId);

    await rm(memoryPath);
    const afterDeletion = await protocol.command<SessionView>("session.create", { title: "Open memory after deletion" });
    await assert.rejects(rawMemory(), { code: "ENOENT" });
    await submit("read-deleted", { path: "MEMORY.md" }, /ENOENT|no such file/i, afterDeletion.sessionId, "read");
    const missingRequest = JSON.stringify(api.requests.at(-1));
    assert.ok(!missingRequest.includes(supplemental) && !missingRequest.includes(oneFact));
    await assert.rejects(rawMemory(), { code: "ENOENT" });

    const newFact = "Trust the new review desk for publication decisions.";
    const recreated = await submit("save-after-deletion", { fact: newFact }, undefined, afterDeletion.sessionId);
    assert.equal(recreated?.added, 1);
    await checkSource(recreated?.recordedIn, afterDeletion.sessionId, "save-after-deletion");
    const newMemory = await rawMemory();
    assert.ok(newMemory.includes(newFact) && !newMemory.includes(supplemental) && !newMemory.includes(oneFact));
    const afterSave = await protocol.command<SessionView>("session.create", { title: "Read new memory" });
    await protocol.command("session.prompt", { text: "Read the current publication preference." }, { sessionId: afterSave.sessionId });
    const recreatedInheritance = await api.next();
    const recreatedRequest = JSON.stringify(api.requests.at(-1));
    assert.ok(recreatedRequest.includes(newFact) && !recreatedRequest.includes(supplemental) && !recreatedRequest.includes(oneFact));
    await finish(recreatedInheritance, "Inherited the new publication preference.", afterSave.sessionId);
    await protocol.close();
    client = undefined;
    await currentDaemon.stop();
    daemon = await PsporeDaemon.start({ home });
    assert.deepEqual(await locateSessionMemorySource(paths.sessions, quick!.recordedIn!), quickSource);
    const invalidEntry = quick!.recordedIn!.replace(/@.*/, "@00000000-0000-0000-0000-000000000000");
    assert.equal(await locateSessionMemorySource(paths.sessions, invalidEntry), undefined);
    assert.deepEqual(api.errors, []);
  } finally {
    await client?.close();
    await api.close();
    await daemon?.stop();
    await rm(home, { recursive: true, force: true });
  }
});

test("Pi saves one durable fact with the dedicated schema after MEMORY.md is deleted", { timeout: 20_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "pspore-remember-wire-"));
  const api = await articleApi();
  let daemon: PsporeDaemon | undefined;
  let client: ProtocolClient | undefined;
  try {
    const paths = await api.configure(home);
    const memoryPath = join(paths.workspace, "MEMORY.md");
    const retired = "Use the retired delivery calendar.";
    await writeFile(memoryPath, `# Curated Memory\n\n- ${retired}\n`);
    daemon = await PsporeDaemon.start({ home });
    const currentDaemon = daemon;
    const protocol = new ProtocolClient({ clientId: "remember-integration", socketPath: paths.socket });
    client = protocol;
    await protocol.connect();
    await rm(memoryPath);
    const current = await protocol.command<SessionView>("session.create", { title: "Remember the new inspection schedule" });
    const fact = "The new inspection schedule starts on January 6, 2027.";
    const reply = (response: ServerResponse, text: string) => { textChunk(response, text); finishCompletion(response); };
    const waitForIdle = (sessionId: string, answer: string) => waitFor(() => {
      const state = currentDaemon.kernel.snapshot().sessions[sessionId];
      return state?.status === "idle" && state.messages.at(-1)?.text === answer;
    }, answer);
    const callRemember = async (id: string, prompt: string, input: Record<string, unknown>) => {
      const before = api.requests.length;
      await protocol.command("session.prompt", { text: prompt }, { sessionId: current.sessionId });
      const response = await api.next();
      const request = api.requests.at(-1);
      const tools = request?.["tools"] as Array<{ function?: { name: string; description: string; parameters: unknown } }>;
      const description = (name: string) => tools.find((tool) => tool.function?.name === name)?.function?.description ?? "";
      const schema = tools.find((tool) => tool.function?.name === "memory_remember")?.function;
      assert.match(JSON.stringify(request?.["messages"]), /task and project facts.*this session.*default/);
      assert.match(description("session_checkpoint"), /within this session.*facts for later in the task/);
      assert.match(description("memory_remember"), /user scoped to future sessions.*standing preference/);
      assert.match(description("memory_curate"), /fact-only calls.*user-stated future-session scope.*standing preference/);
      assert.match(schema?.description ?? "", /No read or hash needed, even when MEMORY\.md is missing/);
      assert.deepEqual(schema?.parameters, {
        type: "object", properties: { fact: { type: "string", minLength: 1, maxLength: 2_000 } },
        required: ["fact"], additionalProperties: false,
      });
      assert.ok(!JSON.stringify(request).includes(retired));
      callTool(response, id, "memory_remember", input);
      const next = await api.next();
      const answer = `Remember request ${id} completed.`;
      reply(next, answer);
      await waitForIdle(current.sessionId, answer);
      assert.equal(api.requests.length - before, 2, "one tool call and one continuation");
      const session = await protocol.command<SessionView>("session.snapshot", {}, { sessionId: current.sessionId });
      const result = session.messages.findLast((message) => message.role === "toolResult" && message.toolCallId === id);
      assert.ok(result);
      return result;
    };

    await assert.rejects(readFile(memoryPath), { code: "ENOENT" });
    const taskFact = "This workshop exercise uses the violet paper marker.";
    await protocol.command("session.prompt", { text: "记一下，这次演练后面还用紫色纸标。" }, { sessionId: current.sessionId });
    callTool(await api.next(), "save-task-fact", "session_checkpoint", { action: "append", text: taskFact });
    reply(await api.next(), "Recorded this exercise's marker.");
    await waitForIdle(current.sessionId, "Recorded this exercise's marker.");
    const { sessionFile } = await protocol.command<SessionView>("session.snapshot", {}, { sessionId: current.sessionId });
    assert.ok(sessionFile);
    const workingMemory = await SessionWorkingMemory.forTranscript(sessionFile, paths.sessions);
    assert.equal((await workingMemory.readProgress()).facts, `- ${taskFact}`);
    await assert.rejects(readFile(memoryPath), { code: "ENOENT" });

    const prompt = `Remember this for all future sessions: ${fact}`;
    const saved = await callRemember("remember-once", prompt, { fact });
    assert.notEqual(saved.isError, true, saved.text);
    const details = JSON.parse(saved.text) as { added: number; recordedIn: string };
    assert.equal(details.added, 1);
    assert.match(details.recordedIn, /^session:[a-f0-9-]+@[a-f0-9-]+$/);
    const located = await locateSessionMemorySource(paths.sessions, details.recordedIn);
    assert.equal(located?.role, "user");
    const stored = await readFile(memoryPath, "utf8");
    assert.ok(stored.includes(fact) && !stored.includes(retired));

    const observer = await protocol.command<SessionView>("session.create", { title: "Read today's current schedule" });
    await protocol.command("session.prompt", { text: "When does the inspection schedule start?" }, { sessionId: observer.sessionId });
    const inheritance = await api.next();
    const inherited = JSON.stringify(api.requests.at(-1));
    assert.ok(inherited.includes(fact) && !inherited.includes(retired) && !inherited.includes(details.recordedIn));
    assert.ok(!inherited.includes(taskFact));
    reply(inheritance, "I found the current inspection schedule.");
    await waitForIdle(observer.sessionId, "I found the current inspection schedule.");

    const repeat = await callRemember("remember-repeat", "Save the same durable fact again.", { fact });
    assert.notEqual(repeat.isError, true, repeat.text);
    const repeated = JSON.parse(repeat.text) as { added: number; recordedIn?: string };
    assert.deepEqual([repeated.added, repeated.recordedIn], [0, undefined]);
    const privateFixture = "imaginary-fixture-credential";
    const rejected = await callRemember("remember-rejected", "Check handling of the synthetic rejected input.", {
      fact: `Password: ${privateFixture}`,
    });
    assert.equal(rejected.isError, true);
    assert.match(rejected.text, /Credential-like/);
    assert.ok(!rejected.text.includes(privateFixture));
    const mixed = await callRemember("remember-mixed", "Check handling of a malformed memory request.", {
      fact: "Do not save this ambiguous request.", entries: [{ operation: "remove", fact: `Password: ${privateFixture}` }],
    });
    assert.equal(mixed.isError, true);
    assert.match(mixed.text, /Supply only fact/);
    assert.ok(!mixed.text.includes(privateFixture));
    assert.equal(await readFile(memoryPath, "utf8"), stored);
    assert.deepEqual(api.errors, []);
  } finally {
    await client?.close();
    await api.close();
    await daemon?.stop();
    await rm(home, { recursive: true, force: true });
  }
});

function callTool(response: ServerResponse, id: string, name: string, input: Record<string, unknown>): void {
  response.write(`data: ${JSON.stringify({ id: "curation-fixture", object: "chat.completion.chunk", created: 0, model: "article-fixture",
    choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id, type: "function",
      function: { name, arguments: JSON.stringify(input) } }] }, finish_reason: null }] })}\n\n`);
  finishTool(response);
}
