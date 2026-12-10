import assert from "node:assert/strict";
import fsPromises, { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { PsporeDaemon } from "../../src/daemon/daemon.js";
import type { SessionView } from "../../src/domain/runtime.js";
import { ProtocolClient } from "../../src/protocol/client.js";
import { writeFactSection } from "../../src/sessions/progress-sections.js";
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
    assert.match(checkpointDescription, /Checkpoint multi-stage work/);
    assert.match(checkpointDescription, /Skip routine checkpoints/);
    assert.doesNotMatch(lastPayload(), /Keep explicit ongoing user constraints/);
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

test("real Pi tool calls interpret only the selected checkpoint action and preserve exact writes", { timeout: 25_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "pspore-checkpoint-intent-"));
  const api = await articleApi();
  let daemon: PsporeDaemon | undefined;
  let client: ProtocolClient | undefined;
  try {
    const paths = await api.configure(home);
    daemon = await PsporeDaemon.start({ home });
    client = new ProtocolClient({ socketPath: paths.socket, clientId: "checkpoint-intent" });
    await client.connect();

    let turn = 0;
    const call = async (input: Record<string, unknown>, sessionId = "main", prompt?: string): Promise<string> => {
      turn += 1;
      const answer = `Checkpoint tool turn ${turn} completed.`;
      await client!.command("session.prompt", { text: prompt ?? `Inspect session evidence for turn ${turn}.` }, { sessionId });
      checkpointCall(await api.next(), input, `checkpoint-${turn}`);
      const continuation = await api.next();
      const messages = api.requests.at(-1)?.["messages"];
      assert.ok(Array.isArray(messages));
      const result = messages.findLast((message: { role?: string }) => message.role === "tool");
      assert.ok(result);
      const content: unknown = result.content;
      const output = Array.isArray(content) ? content.map((part: { text?: string }) => part.text ?? "").join("") : content;
      assert.equal(typeof output, "string");
      reply(continuation, answer);
      await waitFor(() => daemon!.kernel.snapshot().sessions[sessionId]?.status === "idle"
        && daemon!.kernel.snapshot().sessions[sessionId]?.messages.at(-1)?.text === answer, answer);
      return String(output);
    };

    const extras = { revision: "new", text: "", query: null, ref: "underspecified", offset: 0 };
    const original = "Citrine compass was chosen because the magnetic ruler drifts. " + "A separate workshop measurement was recorded. ".repeat(70);
    assert.deepEqual(JSON.parse(await call({ action: "read", ...extras }, "main", original)), { revision: "new", text: "" });
    const transcript = daemon.kernel.snapshot().sessions["main"]?.sessionFile;
    assert.ok(transcript);
    const memory = await SessionWorkingMemory.forTranscript(transcript, paths.sessions);
    const progressFile = join(memory.directory, "progress.md");
    await assert.rejects(access(progressFile), { code: "ENOENT" });

    const progress = "Goal: finish the workshop report.";
    const saved = JSON.parse(await call({ ...extras, action: "replace", text: progress, query: "Unrelated text", ref: null })) as { revision: string };
    assert.match(saved.revision, /^[a-f0-9]{64}$/);
    const savedBytes = await readFile(progressFile);
    assert.equal(JSON.parse(await call({ ...extras, action: "read", text: "Discard the report." })).text, progress);
    assert.deepEqual(await readFile(progressFile), savedBytes);

    const protectedWrites = [
      [{ ...extras, action: "replace", revision: null, text: progress }, /current revision and text/],
      [{ ...extras, action: "replace", revision: saved.revision, text: 42 }, /text as strings/],
      [{ ...extras, action: "replace", revision: saved.revision, text: null }, /text as strings/],
      [{ ...extras, action: "replace", revision: saved.revision, text: " \u0085 " }, /nonblank progress/],
      [{ ...extras, action: "replace", revision: saved.revision }, /To clear progress, send only/],
      [{ ...extras, action: "replace", revision: "new", text: "Incorrect revision." }, /progress changed/],
      [{ ...extras, action: "replace", revision: saved.revision, text: "password: synthetic-workshop-value" }, /credential-like/],
    ] as const;
    const middleObservation = "The cradle handoff confirms the quartz sleeve anchor changed after vibration inspection.";
    for (const [index, [input, problem]] of protectedWrites.entries()) {
      const output = await call(input, "main", index === 3 ? middleObservation : undefined);
      assert.match(output, problem);
      assert.doesNotMatch(output, /synthetic-workshop-value/);
      assert.deepEqual(await readFile(progressFile), savedBytes);
    }

    const matches = JSON.parse(await call({
      ...extras, action: "recall", query: "citrine compass", ref: "4e3bc06a",
    })) as { status: string; sources: { ref: string; text: string }[] };
    assert.equal(matches.status, "matched");
    const match = matches.sources.find(({ text }) => text.includes("magnetic ruler drifts"));
    assert.ok(match);
    const truncated = JSON.parse(await call({
      ...extras, action: "recall", query: "citrine compass", ref: match.ref.slice(0, -3),
    })) as typeof matches;
    assert.equal(truncated.status, "matched");
    assert.ok(truncated.sources.some(({ ref }) => ref === match.ref));
    const opened = JSON.parse(await call({
      ...extras, action: "recall", ref: match.ref, query: "contradictory query",
    })) as { status: string; source: { ref: string; nextOffset: number | null; offset: number; text: string } };
    assert.equal(opened.status, "source");
    assert.equal(opened.source.ref, match.ref);
    assert.match(opened.source.text, /Citrine compass/);
    const nextOffset = opened.source.nextOffset;
    assert.equal(typeof nextOffset, "number");
    const next = JSON.parse(await call({ ...extras, action: "recall", ref: match.ref, offset: nextOffset, query: " " })) as typeof opened;
    assert.equal(next.status, "source");
    assert.equal(next.source.offset, nextOffset);

    const firstPage = JSON.parse(await call({ ...extras, action: "recall", query: "  ", ref: null })) as {
      status: string; nextOffset: number; sources: { ref: string; text: string }[];
    };
    assert.equal(firstPage.status, "directory");
    assert.ok(firstPage.nextOffset > 0);
    assert.ok(firstPage.sources.some(({ text }) => text.includes("quartz sleeve anchor")));
    const nextPage = JSON.parse(await call({ ...extras, action: "recall", offset: firstPage.nextOffset })) as typeof firstPage;
    assert.equal(nextPage.status, "directory");
    assert.ok(nextPage.sources.length && nextPage.sources.every(({ ref }) => !firstPage.sources.some((source) => source.ref === ref)));
    const other = await client.command<{ sessionId: string }>("session.create", {});
    const foreign = JSON.parse(await call({ ...extras, action: "recall", ref: match.ref }, other.sessionId));
    assert.equal(foreign.status, "unavailable");
    assert.match(foreign.hint, /browse this session/);
    assert.doesNotMatch(JSON.stringify(foreign), /Citrine compass/);
    assert.deepEqual(await readFile(progressFile), savedBytes);

    await call({ action: "replace", revision: saved.revision, text: "" });
    assert.equal((await memory.readProgress()).text, "");
    assert.deepEqual(api.errors, []);
  } finally {
    await client?.close();
    await api.close();
    await daemon?.stop();
    await rm(home, { recursive: true, force: true });
  }
});

test("single-step checkpoint append saves a bounded session fact without losing manual progress", { timeout: 25_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "pspore-checkpoint-append-"));
  const api = await articleApi();
  let daemon: PsporeDaemon | undefined;
  let client: ProtocolClient | undefined;
  try {
    const paths = await api.configure(home);
    const connect = async () => {
      daemon = await PsporeDaemon.start({ home });
      client = new ProtocolClient({ socketPath: paths.socket, clientId: "checkpoint-append" });
      await client.connect();
    };
    let turn = 0;
    const inspect = async (text: string, input?: Record<string, unknown>, sessionId = "main", readPath?: string) => {
      const answer = `Append fixture turn ${++turn} settled.`;
      await client!.command("session.prompt", { text }, { sessionId });
      let response = await api.next();
      const first = JSON.stringify(api.requests.at(-1));
      let output = "";
      let continuation = "";
      if (input) {
        const id = `append-${turn}`;
        checkpointCall(response, input, id, readPath);
        response = await api.next();
        const request = api.requests.at(-1);
        const messages = request?.["messages"];
        assert.ok(Array.isArray(messages));
        const result = messages.findLast((message: { role?: string; tool_call_id?: string }) =>
          message.role === "tool" && message.tool_call_id === id);
        assert.ok(result);
        continuation = JSON.stringify(request);
        const content: unknown = result.content;
        const rendered = Array.isArray(content) ? content.map((part: { text?: string }) => part.text ?? "").join("") : content;
        assert.equal(typeof rendered, "string");
        output = String(rendered);
      }
      reply(response, answer);
      await waitFor(() => daemon!.kernel.snapshot().sessions[sessionId]?.status === "idle"
        && daemon!.kernel.snapshot().sessions[sessionId]?.messages.at(-1)?.text === answer, answer);
      return { first, output, continuation };
    };
    const append = (text: string) => ({ action: "append", text, revision: "new", query: " ", ref: null, offset: 0 });

    await connect();
    const fact = "For this session, use the indigo folder for the shelter report.";
    const first = await inspect(fact, append(fact));
    assert.equal(JSON.parse(first.output).added, true);
    assert.doesNotMatch(first.output, /indigo folder/);
    const transcript = daemon!.kernel.snapshot().sessions["main"]?.sessionFile;
    assert.ok(transcript);
    const memory = await SessionWorkingMemory.forTranscript(transcript, paths.sessions);
    const progressPath = join(memory.directory, "progress.md");
    const notesPath = join(memory.directory, "notes.md");
    const notes = "Manual notes stay as written.  \r\n";
    await writeFile(notesPath, notes);
    const firstBytes = await readFile(progressPath);
    assert.match(firstBytes.toString(), /Confirmed session facts/);
    assert.equal((await memory.readProgress()).facts, `- ${fact}`);
    await writeFile(join(paths.workspace, "shelter-report.txt"), "A separate ordinary tool result stays in history.");
    const readTurn = await inspect("Read the current milestone, fact, and report.", { action: "read" }, "main", "shelter-report.txt");
    const read = JSON.parse(readTurn.output);
    assert.match(readTurn.continuation, /"tool_call_id":"append-2"/);
    assert.match(readTurn.continuation, /"tool_call_id":"append-2-file"/);
    assert.equal(read.text, "");
    assert.equal(read.facts, `- ${fact}`);
    const copied = await inspect("Keep the current milestone unchanged.", { action: "replace", revision: read.revision, text: read.text });
    assert.doesNotMatch(copied.first, /"(?:id|tool_call_id)":"append-[12]"/);
    assert.match(copied.first, /"id":"append-2-file"/);
    assert.match(copied.first, /"tool_call_id":"append-2-file"/);
    assert.match(copied.first, /A separate ordinary tool result stays in history/);
    assert.deepEqual(await readFile(progressPath), firstBytes);
    const replay = await inspect("Same confirmed fact again.", append(` - ${fact}  `));
    assert.equal(JSON.parse(replay.output).added, false);
    assert.equal(JSON.parse(replay.output).revision, JSON.parse(first.output).revision);
    assert.deepEqual(await readFile(progressPath), firstBytes);

    await client!.close();
    await daemon!.stop();
    await connect();
    const resumed = await inspect("Continue with the current report.");
    assert.match(resumed.first, /indigo folder/);
    assert.doesNotMatch(resumed.first, /"(?:id|tool_call_id)":"append-[1-4]"/);
    assert.match(resumed.first, /"tool_call_id":"append-2-file"/);
    const other = await client!.command<{ sessionId: string }>("session.create", {});
    const unrelated = await inspect("This is a different report.", { action: "read" }, other.sessionId);
    assert.deepEqual(JSON.parse(unrelated.output), { text: "", revision: "new" });
    assert.doesNotMatch(unrelated.first, /indigo folder/);

    const milestone = JSON.parse((await inspect("Update our current milestone.", {
      action: "replace", revision: JSON.parse(replay.output).revision, text: "New milestone confirmed.",
    })).output);
    assert.equal((await memory.readProgress()).facts, `- ${fact}`);
    const correction = "- Use the teal folder for the shelter report.";
    const correctionResult = await inspect("Correct the saved fact.", {
      action: "replace_facts", revision: milestone.revision, text: correction,
    });
    assert.match(JSON.parse(correctionResult.output).revision, /^[a-f0-9]{64}$/);
    const corrected = await memory.readProgress();
    assert.equal(corrected.text, "New milestone confirmed.");
    assert.equal(corrected.facts, correction);
    const nextTurn = await inspect("Continue with the corrected working records.");
    assert.equal(nextTurn.first.split(correction).length, 2, "one current fact in provider input");
    assert.doesNotMatch(nextTurn.first, /"name":"session_checkpoint","arguments":/);
    assert.match(nextTurn.first, /"tool_call_id":"append-2-file"/);

    const prior = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("Manual progress.\r\nUse the corrected label.  ", "utf16le")]);
    await writeFile(progressPath, prior);
    const nextFact = "The revised trial starts on Tuesday.";
    assert.equal(JSON.parse((await inspect("Retain the revised trial date.", append(nextFact))).output).added, true);
    const written = await readFile(progressPath);
    assert.deepEqual(written.subarray(0, prior.length), prior);
    assert.equal((await memory.readProgress()).facts, `- ${nextFact}`);
    for (const input of [append("password: synthetic-session-append"), append("First line.\nSecond line."), { ...append(""), text: null }]) {
      const result = await inspect("Exercise append validation.", input);
      assert.doesNotMatch(result.output, /synthetic-session-append/);
      assert.match(result.output, /credential-like|one confirmed fact/);
      assert.deepEqual(await readFile(progressPath), written);
    }

    const outsideSave = Buffer.from("A user editor saved a different confirmed decision.\n");
    const realOpen = fsPromises.open;
    let raced = false;
    try {
      fsPromises.open = async (...args) => {
        const file = await realOpen(...args);
        const [path, flags] = args;
        if (!raced && typeof path === "string" && dirname(path) === memory.directory && path.endsWith(".tmp") && flags === "wx") {
          const realSync = file.sync.bind(file);
          file.sync = async () => {
            await realSync();
            await writeFile(progressPath, outsideSave);
            raced = true;
          };
        }
        return file;
      };
      syncBuiltinESMExports();
      const conflict = await inspect("Append while a user editor saves.", append("This append must report a conflict."));
      assert.ok(raced);
      assert.match(conflict.output, /progress changed/);
      assert.deepEqual(await readFile(progressPath), outsideSave);
    } finally {
      fsPromises.open = realOpen;
      syncBuiltinESMExports();
    }

    const full = Buffer.from(writeFactSection("Routine workshop records remain.\n", undefined,
      Array.from({ length: 22 }, (_, index) => `- Station ${index + 1}. ${"Retain the independent workshop measurements. ".repeat(13)}`).join("\n")));
    await writeFile(progressPath, full);
    const capacity = await inspect("Check total progress limits.", append("Additional confirmed measurements belong in the workshop log."));
    assert.match(capacity.output, /too long/);
    assert.deepEqual(await readFile(progressPath), full);
    const revision = (await memory.readProgress()).revision;
    const rejectedClear = await inspect("Attempt to clear with conflicting new text.", {
      action: "clear", revision, text: "Unexpected replacement text.",
    });
    assert.match(rejectedClear.output, /takes no replacement text/);
    assert.deepEqual(await readFile(progressPath), full);
    const staleClear = await inspect("Attempt to clear with a stale revision.", { action: "clear", revision: "a".repeat(64) });
    assert.match(staleClear.output, /progress changed/);
    assert.deepEqual(await readFile(progressPath), full);
    const originalSaveError = fsPromises.open;
    const failureText = "Fixture storage is temporarily unavailable. Read progress before retrying.";
    const rejectedText = "An unsaved draft label should not be replayed.";
    const errors = [
      `Validation failed for tool "session_checkpoint":\n  - text: invalid\n\nReceived arguments:\n${JSON.stringify({ text: rejectedText })}`,
      `${failureText}\nAuthorization: Bearer synthetic-error-payload\n-----BEGIN PRIVATE KEY-----\nfixture-multiline-result\n-----END PRIVATE KEY-----`,
    ];
    try {
      fsPromises.open = async (...args) => {
        const [path, flags] = args;
        if (typeof path === "string" && dirname(path) === memory.directory && path.endsWith(".tmp") && flags === "wx" && errors.length) {
          throw new Error(errors.shift());
        }
        return originalSaveError(...args);
      };
      syncBuiltinESMExports();
      // Simulate a legacy validation error and an IO error with sensitive diagnostics.
      for (const _error of [...errors]) {
        await inspect("Try saving the draft.", { action: "replace", revision, text: rejectedText });
        assert.deepEqual(await readFile(progressPath), full);
      }
      assert.equal(errors.length, 0);
    } finally {
      fsPromises.open = originalSaveError;
      syncBuiltinESMExports();
    }
    await inspect("Clear my current saved progress and confirmed facts.", { action: "clear", revision });
    const failedCallId = `append-${turn + 1}`;
    const cleared = await inspect("Try to append without restarting the cleared progress.", append("Do not revive cleared progress."),
      "main", "shelter-report.txt");
    assert.match(cleared.output, /was cleared.*read and replace with the latest revision/);
    assert.match(cleared.continuation, /Do not revive cleared progress/);
    const afterFailure = await inspect("Continue without saved progress.");
    assert.match(afterFailure.first, /was cleared.*read and replace with the latest revision/);
    assert.match(afterFailure.first, /Fixture storage is temporarily unavailable. Read progress before retrying./);
    assert.match(afterFailure.first, /Checkpoint validation failed.*selected action's inputs/);
    assert.doesNotMatch(afterFailure.first, /synthetic-error-payload|fixture-multiline-result|synthetic-session-append/);
    assert.doesNotMatch(afterFailure.first, /An unsaved draft label|Do not revive cleared progress|Received arguments/);
    const history = JSON.parse(afterFailure.first).messages;
    const batch = history.find((message: { tool_calls?: Array<{ id: string }> }) =>
      message.tool_calls?.some((call) => call.id === failedCallId));
    assert.deepEqual(batch.tool_calls.map((call: { id: string }) => call.id), [failedCallId, `${failedCallId}-file`]);
    assert.deepEqual(JSON.parse(batch.tool_calls[0].function.arguments), { action: "append" });
    assert.deepEqual(JSON.parse(batch.tool_calls[1].function.arguments), { path: "shelter-report.txt" });
    const results = history.slice(history.indexOf(batch) + 1, history.indexOf(batch) + 3);
    assert.deepEqual(results.map((result: { tool_call_id: string }) => result.tool_call_id), [failedCallId, `${failedCallId}-file`]);
    assert.deepEqual(await readFile(progressPath), Buffer.alloc(0));
    assert.equal(await readFile(notesPath, "utf8"), notes);
    assert.deepEqual(api.errors, []);
  } finally {
    await client?.close();
    await api.close();
    await daemon?.stop();
    await rm(home, { recursive: true, force: true });
  }
});

function checkpointCall(response: ServerResponse, input: Record<string, unknown>, id = "checkpoint-call", readPath?: string): void {
  const calls = [{ index: 0, id, type: "function",
    function: { name: "session_checkpoint", arguments: JSON.stringify(input) } }];
  if (readPath) calls.push({ index: 1, id: `${id}-file`, type: "function",
    function: { name: "read", arguments: JSON.stringify({ path: readPath }) } });
  response.write(`data: ${JSON.stringify({ id: "chatcmpl-article-fixture", object: "chat.completion.chunk", created: 0, model: "article-fixture",
    choices: [{ index: 0, delta: { tool_calls: calls }, finish_reason: null }] })}\n\n`);
  finishTool(response);
}

function reply(response: ServerResponse, text: string): void {
  textChunk(response, text);
  finishCompletion(response);
}
