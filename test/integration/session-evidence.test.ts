import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { PsporeDaemon } from "../../src/daemon/daemon.js";
import { MemoryService } from "../../src/memory/memory-service.js";
import { createMemoryTools } from "../../src/memory/memory-tools.js";
import { createSessionCheckpointTool } from "../../src/memory/session-checkpoint-tool.js";
import { estimateTokens } from "../../src/memory/tokenizer.js";
import { estimateTextTokens } from "../../src/pi/context-budget.js";
import { PiRuntimeAdapter } from "../../src/pi/pi-runtime-adapter.js";
import { ProtocolClient } from "../../src/protocol/client.js";
import { SessionWorkingMemory } from "../../src/sessions/working-memory.js";
import { createPsporeModelRuntime } from "../../src/settings/managed-model-credentials.js";
import { atomicWriteJson } from "../../src/storage/atomic.js";
import { loadConfig } from "../../src/storage/home.js";
import { articleApi, finishCompletion, finishTool, textChunk, waitFor } from "../fixtures/article-api.js";

test("ordinary prompts stay lean and earlier source text survives two compactions and restart", { timeout: 25_000 }, async (t) => {
  const home = await mkdtemp(join(tmpdir(), "pspore-evidence-"));
  const api = await articleApi();
  const paths = await api.configure(home);
  const config = await loadConfig(home);
  config.context.autoCompaction = { enabled: false, triggerTokens: 100_000, reserveTokens: 1_024, keepRecentTokens: 70 };
  await atomicWriteJson(paths.config, config);
  let daemon: PsporeDaemon | undefined;
  let client: ProtocolClient | undefined;
  try {
    const connect = async () => {
      daemon = await PsporeDaemon.start({ home });
      client = new ProtocolClient({ clientId: "evidence", socketPath: paths.socket });
      await client.connect();
    };
    const requestText = () => JSON.stringify(api.requests.at(-1));
    const prompt = (text: string, sessionId = "main") => client!.command("session.prompt", { text }, { sessionId });
    const replyTo = async (response: ServerResponse, answer: string, sessionId = "main") => {
      textChunk(response, answer);
      finishCompletion(response);
      await waitFor(() => {
        const state = daemon!.kernel.snapshot().sessions[sessionId];
        return state?.status === "idle" && state.messages.at(-1)?.text === answer;
      }, answer);
    };
    const compact = async () => {
      let done = false;
      let requests = api.requests.length;
      const command = client!.command("session.compact", {}, { sessionId: "main" });
      void command.finally(() => { done = true; }).catch(() => undefined);
      while (!done) {
        await waitFor(() => done || api.requests.length > requests, "model compaction request");
        if (!done) {
          const response = await api.next();
          textChunk(response, "## Progress\nAn earlier milestone completed.\n\n"
            + "巡检状态已记录。 ".repeat(900) + "\n\nNext: check the standby register.");
          finishCompletion(response);
          requests += 1;
        }
      }
      await command;
    };

    await connect();
    const reason = "For the heliotrope chamber, keep the copper guide because the plastic guide drifts after an extended run at steady temperature, interfering with the final inspection and invalidating the comparison even though its first reading was reliable.";
    const plan = `1. Verify the calibration log.\n2. ${reason} Password: "fixture-value". A signed duplicate is at the reception desk.\n`
      + "3. Record the inspection result.\n" + "More measurements follow. ".repeat(120);
    await prompt(plan);
    const first = await api.next();
    assert.doesNotMatch(requestText(), /Original transcript excerpts/);
    await replyTo(first, "Initial work acknowledged.");
    assert.equal(api.requests.length, 1);
    const sessionFile = daemon!.kernel.snapshot().sessions["main"]?.sessionFile;
    assert.ok(sessionFile);
    const transcript = (await readFile(sessionFile, "utf8")).trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    const nativeUser = transcript.find(({ type, message }) => type === "message" && isRecord(message) && message["role"] === "user")?.["message"];
    assert.ok(isRecord(nativeUser));
    assert.deepEqual(Object.entries(nativeUser).filter(([key]) => key.startsWith("pspore")), [["psporeUserSource", true]]);

    const serial = "Torsion alignment uses the mandrel stamped JX-502.";
    await prompt(serial);
    await replyTo(await api.next(), "Equipment number recorded.");
    await prompt("The rutilant rotor needs a felt shim.\n\n" + "Observation pending review. ".repeat(130));
    await replyTo(await api.next(), "Second milestone done.");
    await compact();
    await prompt("Record the outcome of the second experiment. " + "Compare the trials. ".repeat(130));
    await replyTo(await api.next(), "Third milestone done.");
    await compact();
    await client!.close();
    await daemon!.stop();

    await connect();
    const memory = await SessionWorkingMemory.forTranscript(sessionFile, paths.sessions);
    const correction = "Use the manual circulation register for this session.";
    await writeFile(join(memory.directory, "notes.md"), correction);
    const currentProgress = "The operator approved a fresh instrument reading.";
    await writeFile(join(memory.directory, "progress.md"), currentProgress);
    const firstQuestion = "Why did we choose that guide for the heliotrope chamber?";
    const storedSerial = await memory.appendProgress(serial);
    await prompt("Which mandrel does torsion alignment use?");
    const alreadySaved = await api.next();
    assert.ok(requestMessages(api.requests.at(-1)).map(wireText)
      .some((text) => text.startsWith("Saved session references · progress.md") && text.includes(serial)));
    assert.ok(!requestEvidence(api.requests.at(-1)).includes(serial), "automatic evidence skips text in the fact section");
    await replyTo(alreadySaved, "The equipment number is in the saved references.");
    await memory.replaceProgressFacts(storedSerial.revision, "");

    const beforeUnrelated = api.requests.length;
    await prompt("Quasar pigment zephyr?");
    const unrelated = await api.next();
    const noEvidenceMessages = requestMessages(api.requests.at(-1));
    assert.doesNotMatch(requestText(), /Original transcript excerpts/);
    await replyTo(unrelated, "No related evidence was supplied.");
    assert.equal(api.requests.length, beforeUnrelated + 1);
    await prompt(firstQuestion);
    const recovered = await api.next();
    const recoveredMessages = requestMessages(api.requests.at(-1));
    assert.equal(recoveredMessages.map(wireText).filter((text) => text.includes(currentProgress)).length, 1);
    const matchedPrefix = commonPrefixCount(noEvidenceMessages, recoveredMessages);
    assert.equal(matchedPrefix, noEvidenceMessages.length);
    assert.match(requestText(), /Original transcript excerpts/);
    const evidence = requestEvidence(api.requests.at(-1));
    assert.equal(wireText(recoveredMessages.at(-2)!), evidence);
    assert.equal(wireText(recoveredMessages.at(-1)!), firstQuestion);
    const notesIndex = recoveredMessages.findIndex((message) => wireText(message).includes(correction));
    assert.ok(notesIndex >= 0 && notesIndex < recoveredMessages.length - 2);
    assert.match(wireText(recoveredMessages[notesIndex]!), /^User-maintained notes .*session's notes\.md.*manual circulation register/s);
    const projectedSummary = recoveredMessages.map(wireText).find((text) => text.startsWith("The conversation history before this point"));
    assert.ok(projectedSummary);
    assert.match(projectedSummary, /\[Working memory truncated\].*standby register/s);
    const checkpointBody = projectedSummary.slice(projectedSummary.indexOf("Automatic checkpoint"), projectedSummary.lastIndexOf("</summary>")).trim();
    const combined = `${checkpointBody}\n\n${evidence}`;
    assert.ok(Buffer.byteLength(combined) <= 6_000 && estimateTextTokens(combined) <= 1_500);
    assert.ok(evidence.includes(reason));
    const evidenceBytes = Buffer.byteLength(evidence);
    const evidenceTokens = estimateTokens(evidence);
    assert.ok(evidenceBytes <= 1_300 && evidenceTokens <= 320);
    t.diagnostic(`Selected evidence on the compacted model request: ${evidenceBytes} bytes, ${evidenceTokens} estimated tokens`);
    assert.doesNotMatch(requestText(), /fixture-value/);
    recall(recovered, { query: "heliotrope chamber" });
    const afterRecall = await api.next();
    const firstContinuation = requestMessages(api.requests.at(-1));
    assert.equal(commonPrefixCount(recoveredMessages, firstContinuation), recoveredMessages.length);
    assert.equal(requestEvidence(api.requests.at(-1)), evidence);
    assert.equal(firstContinuation.filter((message) => wireText(message).startsWith("Original transcript excerpts")).length, 1);
    assert.deepEqual(firstContinuation.slice(-2).map((message) => message["role"]), ["assistant", "tool"]);
    const matches = readCheckpointResult(api.requests.at(-1));
    assert.equal(matches["status"], "matched");
    const sources = matches["sources"];
    assert.ok(Array.isArray(sources));
    const original = sources.find((source: unknown) => isRecord(source) && typeof source["text"] === "string" && source["text"].includes("plastic guide drifts"));
    assert.ok(original && typeof original.ref === "string");
    const ref: string = original.ref;
    recall(afterRecall, { ref }, "recall-by-ref");
    const afterRef = await api.next();
    const secondContinuation = requestMessages(api.requests.at(-1));
    assert.equal(commonPrefixCount(firstContinuation, secondContinuation), firstContinuation.length);
    assert.equal(secondContinuation.filter((message) => wireText(message).startsWith("Original transcript excerpts")).length, 1);
    assert.deepEqual(secondContinuation.slice(-4).map((message) => message["role"]), ["assistant", "tool", "assistant", "tool"]);
    await replyTo(afterRef, "Recovered from the first user source.");

    const nextQuestion = "Rutilant?";
    await prompt(nextQuestion);
    const nextReply = await api.next();
    const nextMessages = requestMessages(api.requests.at(-1));
    assert.equal(nextMessages.map(wireText).filter((text) => text.includes(currentProgress)).length, 1);
    const nextEvidence = requestEvidence(api.requests.at(-1));
    assert.match(nextEvidence, /rutilant rotor needs a felt shim/);
    assert.notEqual(nextEvidence.length, evidence.length);
    assert.equal(wireText(nextMessages.at(-2)!), nextEvidence);
    assert.equal(wireText(nextMessages.at(-1)!), nextQuestion);
    assert.deepEqual(nextMessages.map(wireText).filter((text) => text.startsWith("Original transcript excerpts")), [evidence, nextEvidence]);
    assert.ok(nextMessages.some((message) => message["tool_call_id"] === "recall-by-ref"),
      "historical source verification remains in provider history");
    const nextPrefix = commonPrefixCount(recoveredMessages, nextMessages);
    assert.equal(nextPrefix, recoveredMessages.length);
    assert.deepEqual(nextMessages.slice(0, secondContinuation.length), secondContinuation);
    assert.ok(nextMessages.some((message) => wireText(message) === firstQuestion));
    t.diagnostic(`Shared provider messages: unrelated-to-match ${matchedPrefix}/${noEvidenceMessages.length}, `
      + `match-to-next-turn ${nextPrefix}/${recoveredMessages.length}, `
      + `tool continuations ${recoveredMessages.length}/${recoveredMessages.length} and ${firstContinuation.length}/${firstContinuation.length}`);
    t.diagnostic(`Shared serialized message-prefix bytes: ${wirePrefixBytes(noEvidenceMessages, matchedPrefix)}, `
      + `${wirePrefixBytes(recoveredMessages, nextPrefix)}, ${wirePrefixBytes(recoveredMessages, recoveredMessages.length)}, `
      + `${wirePrefixBytes(firstContinuation, firstContinuation.length)}`);
    await replyTo(nextReply, "The rotor used the felt shim.");
    const beforeRepeating = api.requests.length;
    await prompt(nextQuestion);
    const repeated = await api.next();
    const repeatedMessages = requestMessages(api.requests.at(-1));
    assert.deepEqual(repeatedMessages.slice(0, nextMessages.length), nextMessages);
    assert.deepEqual(repeatedMessages.map(wireText).filter((text) => text.startsWith("Original transcript excerpts")), [evidence, nextEvidence]);
    await replyTo(repeated, "The earlier rotor note is unchanged.");
    assert.equal(api.requests.length, beforeRepeating + 1);
    const afterTools = await readFile(sessionFile, "utf8");
    assert.doesNotMatch(afterTools, /pspore-session-evidence|Original transcript excerpts/);

    const other = await client!.command<{ sessionId: string }>("session.create", {});
    const beforeShort = api.requests.length;
    await prompt("A brief standalone question.", other.sessionId);
    const short = await api.next();
    assert.doesNotMatch(requestText(), /Original transcript excerpts/);
    await replyTo(short, "One ordinary response.", other.sessionId);
    assert.equal(api.requests.length, beforeShort + 1);
    await prompt("Look in the current session for earlier sources.", other.sessionId);
    recall(await api.next(), { ref });
    const isolated = await api.next();
    assert.equal(readCheckpointResult(api.requests.at(-1))["status"], "unavailable");
    assert.doesNotMatch(requestText(), /plastic guide drifts/);
    await replyTo(isolated, "No such source here.", other.sessionId);

    const checkpointPath = join(memory.directory, "checkpoint.md");
    const checkpoint = await readFile(checkpointPath, "utf8");
    await writeFile(checkpointPath, "");
    await prompt("Review the heliotrope chamber after clearing the automatic checkpoint.");
    const clearedCheckpoint = await api.next();
    assert.doesNotMatch(requestText(), /Original transcript excerpts/);
    await replyTo(clearedCheckpoint, "The automatic checkpoint remains cleared.");
    await writeFile(checkpointPath, checkpoint);

    await writeFile(join(memory.directory, "progress.md"), "");
    await prompt("Explicitly look up the old heliotrope chamber note as history.");
    const cleared = await api.next();
    assert.doesNotMatch(requestText(), /Original transcript excerpts/);
    recall(cleared, { ref });
    const opened = await api.next();
    const result = readCheckpointResult(api.requests.at(-1));
    assert.equal(result["status"], "source");
    assert.match(JSON.stringify(result), /1\. Verify the calibration log/);
    assert.match(JSON.stringify(result), /A signed duplicate is at the reception desk/);
    assert.doesNotMatch(JSON.stringify(result), /fixture-value/);
    await replyTo(opened, "Historical source opened.");
    assert.deepEqual(api.errors, []);
  } finally {
    await client?.close();
    await api.close();
    await daemon?.stop();
    await rm(home, { recursive: true, force: true });
  }
});

test("preserves the provider prefix while adding distinct excerpts and respects a clear across compaction and restart", { timeout: 25_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "pspore-evidence-projection-"));
  const api = await articleApi();
  let adapter: PiRuntimeAdapter | undefined;
  try {
    const paths = await api.configure(home);
    const workspaceMemory = new MemoryService({ workspaceRoot: paths.workspace });
    const start = async () => PiRuntimeAdapter.create({
      agentDir: paths.agentDir, sessionRoot: paths.sessions,
      modelRuntime: await createPsporeModelRuntime(paths.agentDir, paths.credentials),
      createTools: (id, _models, _user, context) => [
        createSessionCheckpointTool(context.workingMemory, context.evidence),
        ...createMemoryTools(id, workspaceMemory, context.recordingSession, context.workingMemory),
      ],
      canRecallHistory: async () => true,
      autoCompaction: { enabled: false, triggerTokens: 100_000, reserveTokens: 1_024, keepRecentTokens: 120 },
    });
    adapter = await start();
    const spec = {
      sessionId: "projection", workspaceId: "fixture", cwd: paths.workspace,
      model: { provider: "custom-openai", model: "article-fixture" }, thinking: "off",
      systemPrompt: "Use faithful source evidence.",
    } as const;
    const { sessionFile } = await adapter.create(spec);
    assert.ok(sessionFile);
    const memory = await SessionWorkingMemory.forTranscript(sessionFile, paths.sessions);
    const reply = (response: ServerResponse, answer: string) => {
      textChunk(response, answer);
      finishCompletion(response);
    };
    const prompt = async (input: string, answer = "Inspection reviewed. " + "A printed checklist is kept beside the lockbox. ".repeat(28)) => {
      await adapter!.prompt(spec.sessionId, input, undefined, "user");
      const response = await api.next();
      const request = api.requests.at(-1);
      reply(response, answer);
      await adapter!.waitForIdle(spec.sessionId);
      return request;
    };
    const restart = async () => {
      await adapter!.disposeAll();
      adapter = await start();
      await adapter.resume({ ...spec, sessionFile });
    };
    let checkpointCall = 0;
    const checkpoint = async (input: Record<string, unknown>, tool = "session_checkpoint") => {
      await adapter!.prompt(spec.sessionId, "Check the recorded workshop stage.", undefined, "user");
      sendCheckpointCall(await api.next(), input, `checkpoint-${++checkpointCall}`, tool);
      const next = await api.next();
      const result = readCheckpointResult(api.requests.at(-1));
      reply(next, "Checkpoint handled.");
      await adapter!.waitForIdle(spec.sessionId);
      return result;
    };
    const compact = async () => {
      let done = false;
      let consumed = api.requests.length;
      const command = adapter!.compact(spec.sessionId);
      void command.finally(() => { done = true; }).catch(() => undefined);
      while (!done) {
        await waitFor(() => done || api.requests.length > consumed, "compaction request");
        if (api.requests.length > consumed) {
          reply(await api.next(), "## Progress\nComplete the local safety review.");
          consumed += 1;
        }
      }
      await command;
      assert.equal(adapter!.snapshot(spec.sessionId).compaction?.status, "succeeded");
    };

    const opening = "Whole-task configuration:\n- Intake endpoint: JUNIPER-V700.";
    const outbound = "The outbound destination handshake uses TUNGSTEN-F241. It applies to dispatch and is logged for delivery.";
    const packaging = "The packaging constraint requires a moisture barrier inside the outer case.";
    for (const input of [opening, "The pallet marking uses a daylight-safe amber slash on the right edge.", outbound, packaging,
      "Confirm completion without requesting an operation or network activity.", "Review the specimen tray and stop at the side bench."]) {
      await prompt(input);
    }
    await compact();
    const initial = await checkpoint({ sessionFact: "The dispatch floor has three service panels." }, "memory_remember");
    assert.equal(initial["added"], true);
    assert.notEqual(initial["revision"], "new");
    assert.equal(initial["revision"], (await memory.readProgress()).revision);
    await restart();
    const first = requestMessages(await prompt("Check the outbound destination handshake and the pallet marking."));
    const next = requestMessages(await prompt("Which ingress destination identifier from our opening setup owns the initial delivery handshake? Include the packaging constraint."));
    assert.deepEqual(next.slice(0, first.length), first);
    const excerpts = next.map(wireText).filter((text) => text.startsWith("Original transcript excerpts\n"));
    assert.equal(excerpts.length, 2);
    assert.match(excerpts[0]!, /\[user #\d+, .*ref [^\]]+\]\nWhole-task configuration:\n- Intake endpoint: JUNIPER-V700\./);
    assert.ok(excerpts[0]!.includes(outbound));
    assert.ok(excerpts[1]!.includes(packaging));
    assert.doesNotMatch(excerpts[1]!, /TUNGSTEN-F241|JUNIPER-V700/);
    assert.ok(excerpts.every((text) => Buffer.byteLength(text) <= 1_300 && estimateTokens(text) <= 320));

    const manualProgress = "The replacement logistics plan is now active.";
    await writeFile(join(memory.directory, "progress.md"), `${manualProgress}\n`);
    const observed = await checkpoint({ action: "read" });
    assert.notEqual(observed["revision"], initial["revision"]);
    const unchanged = await checkpoint({ action: "replace", revision: observed["revision"], text: manualProgress });
    assert.equal(unchanged["revision"], observed["revision"]);
    const gasket = "The shipping crate uses a silver pinch gasket under its lid.";
    await prompt(gasket);
    await prompt("The crate was taken to the loading dock.");
    await compact();
    await restart();
    const afterProgressEdit = await prompt("Where is the shipping crate's pinch gasket?");
    assert.match(JSON.stringify(afterProgressEdit), /The replacement logistics plan is now active/);
    assert.ok(requestEvidence(afterProgressEdit).includes(gasket));
    assert.match(requestEvidence(afterProgressEdit), /Opening user source: ref/);
    assert.doesNotMatch(JSON.stringify(afterProgressEdit), /JUNIPER-V700/);

    const current = await checkpoint({ action: "replace", revision: observed["revision"], text: "The loading dock review is complete." });
    assert.notEqual(current["revision"], observed["revision"]);
    await writeFile(join(memory.directory, "notes.md"), "Follow the operator's newly approved staging instructions.");
    const hose = "The spare pressure hose is sealed with a round violet cap.";
    await prompt(hose);
    await prompt("Examine the bench beside the new staging area.");
    await compact();
    const afterNotes = await prompt("What seal is on the spare pressure hose?");
    assert.match(JSON.stringify(afterNotes), /newly approved staging instructions/);
    assert.ok(requestEvidence(afterNotes).includes(hose));
    assert.match(requestEvidence(afterNotes), /Opening user source: ref/);
    assert.doesNotMatch(JSON.stringify(afterNotes), /JUNIPER-V700/);

    const cleared = await memory.clearProgress((await memory.readProgress()).revision);
    const newPlan = "The new ballast checklist is current.";
    await memory.replaceProgress(cleared.revision, newPlan);
    await prompt("Set aside the previous plan and review the replacement materials.");
    await prompt("Inspect the ballast staging area.");
    await compact();

    const newSource = "The ballast constraint uses a CEDAR-L406 clip on the underside.";
    await prompt(newSource);
    await prompt("Photograph the tray after inspection.");
    await prompt("Take the field notebook back to the bench.");
    await compact();
    await restart();

    const request = await prompt("Check both the ballast constraint and the outbound destination handshake.");
    assert.ok(requestEvidence(request).includes(newSource));
    assert.match(JSON.stringify(request), /The new ballast checklist is current/);
    assert.doesNotMatch(JSON.stringify(request), /TUNGSTEN-F241|JUNIPER-V700/);

    await adapter.prompt(spec.sessionId, "Explicitly look up the archived intake endpoint as history.", undefined, "user");
    recall(await api.next(), { query: "intake endpoint" });
    const researched = await api.next();
    assert.match(JSON.stringify(readCheckpointResult(api.requests.at(-1))), /JUNIPER-V700/);
    reply(researched, "The archive was checked.");
    await adapter.waitForIdle(spec.sessionId);

    const earlierAnswer = "The tint comparison concluded that oyster gray works better in indirect light.";
    await prompt("Prepare a comparison of two enclosure colors.", earlierAnswer);
    await prompt("Review the existing workshop stages again.");
    await compact();
    await restart();
    await adapter.prompt(spec.sessionId, "What did your tint comparison conclude?", undefined, "user");
    const firstRecall = await api.next();
    assert.doesNotMatch(requestMessages(api.requests.at(-1)).filter((message) => message["role"] === "assistant").map(wireText).join("\n"), /oyster gray/);
    recall(firstRecall, { query: "tint comparison", role: "assistant" });
    const tintMatch = await api.next();
    const result = readCheckpointResult(api.requests.at(-1));
    assert.equal(result["historical"], true);
    const sources = result["sources"];
    assert.ok(Array.isArray(sources) && sources.every((source) => isRecord(source) && source["role"] === "assistant"));
    assert.ok(sources.some((source) => source["text"] === earlierAnswer));
    assert.doesNotMatch(JSON.stringify(result), /What did your tint comparison conclude/);
    reply(tintMatch, "That comparison was in my earlier answer.");
    await adapter.waitForIdle(spec.sessionId);
    assert.deepEqual(api.errors, []);
  } finally {
    await adapter?.disposeAll();
    await api.close();
    await rm(home, { recursive: true, force: true });
  }
});

function recall(response: ServerResponse, input: { query?: string; ref?: string; role?: "assistant" | "user" }, id = "recall-call"): void {
  sendCheckpointCall(response, { action: "recall", ...input }, id);
}

function sendCheckpointCall(response: ServerResponse, input: Record<string, unknown>, id: string, tool = "session_checkpoint"): void {
  response.write(`data: ${JSON.stringify({ id: "chatcmpl-article-fixture", object: "chat.completion.chunk", created: 0, model: "article-fixture",
    choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id, type: "function",
      function: { name: tool, arguments: JSON.stringify(input) } }] }, finish_reason: null }] })}\n\n`);
  finishTool(response);
}

function readCheckpointResult(request: Record<string, unknown> | undefined): Record<string, unknown> {
  const messages = request?.["messages"];
  assert.ok(Array.isArray(messages));
  const result = messages.findLast((value: unknown) => isRecord(value) && value["role"] === "tool");
  assert.ok(isRecord(result));
  const content = result["content"];
  const text = typeof content === "string" ? content
    : Array.isArray(content) ? content.map((value: unknown) => isRecord(value) ? value["text"] : "").join("") : "";
  const decoded: unknown = JSON.parse(text);
  assert.ok(isRecord(decoded));
  return decoded;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requestMessages(request: Record<string, unknown> | undefined): Record<string, unknown>[] {
  const messages = request?.["messages"];
  assert.ok(Array.isArray(messages));
  return messages.filter(isRecord);
}

function wireText(message: Record<string, unknown>): string {
  const content = message["content"];
  return typeof content === "string" ? content
    : Array.isArray(content) ? content.map((part: unknown) => isRecord(part) ? part["text"] : "").join("") : "";
}

function requestEvidence(request: Record<string, unknown> | undefined): string {
  return requestMessages(request).map(wireText).findLast((text) => text.startsWith("Original transcript excerpts\n")) ?? "";
}

function commonPrefixCount(left: readonly unknown[], right: readonly unknown[]): number {
  let index = 0;
  while (index < left.length && index < right.length && JSON.stringify(left[index]) === JSON.stringify(right[index])) index += 1;
  return index;
}

function wirePrefixBytes(messages: readonly unknown[], count: number): number {
  return Buffer.byteLength(JSON.stringify(messages.slice(0, count))) - 1;
}
