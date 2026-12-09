import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { PsporeDaemon } from "../../src/daemon/daemon.js";
import { PinnedContextLoader } from "../../src/memory/context-loader.js";
import { MemoryService } from "../../src/memory/memory-service.js";
import { createMemoryTools } from "../../src/memory/memory-tools.js";
import { PiRuntimeAdapter } from "../../src/pi/pi-runtime-adapter.js";
import { ApprovalService, PolicyToolGate } from "../../src/policy/approval-service.js";
import { PolicyEngine } from "../../src/policy/policy.js";
import type { SessionView } from "../../src/domain/runtime.js";
import { ProtocolClient } from "../../src/protocol/client.js";
import { locateSessionMemorySource } from "../../src/sessions/memory-source.js";
import { SessionWorkingMemory } from "../../src/sessions/working-memory.js";
import { createPsporeModelRuntime } from "../../src/settings/managed-model-credentials.js";
import { applyCoworkActivityEvent, type CoworkActivity } from "../../src/ui/shared/activity.js";
import { articleApi, finishCompletion, finishTool, textChunk, waitFor } from "../fixtures/article-api.js";

test("opened sessions refresh global memory only when a new Pi work loop starts", { timeout: 20_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "pspore-refresh-wire-"));
  const api = await articleApi();
  let daemon: PsporeDaemon | undefined;
  let client: ProtocolClient | undefined;
  try {
    const paths = await api.configure(home);
    const memory = join(paths.workspace, "MEMORY.md");
    const rules = join(paths.workspace, "AGENTS.md");
    const register = join(paths.workspace, "register.txt");
    await writeFile(memory, "Use the RIVER-FIXTURE handoff.");
    await writeFile(rules, "Keep PINNED-RULE-OLD.");
    await writeFile(register, "The shipment is verified.");
    const running = await PsporeDaemon.start({ home });
    daemon = running;
    const protocol = new ProtocolClient({ clientId: "global-memory-refresh", socketPath: paths.socket });
    client = protocol;
    await protocol.connect();
    const [a, b] = await Promise.all([
      protocol.command<SessionView>("session.create", { title: "Exhibit A" }),
      protocol.command<SessionView>("session.create", { title: "Exhibit B" }),
    ]);
    const system = () => (api.requests.at(-1)?.["messages"] as { role: string; content: string }[])
      .filter(({ role }) => role === "system").map(({ content }) => content).join("\n");
    const end = (response: ServerResponse, text: string) => {
      textChunk(response, text);
      finishCompletion(response);
    };
    const settle = (sessionId: string) => waitFor(() => running.kernel.snapshot().sessions[sessionId]?.status === "idle", "work settled");
    await protocol.command("session.prompt", { text: "Check the current handoff." }, { sessionId: a.sessionId });
    const working = await api.next();
    const first = system();
    assert.match(first, /RIVER-FIXTURE/);
    await writeFile(memory, "Use the HILL-FIXTURE handoff.");
    await writeFile(rules, "Keep PINNED-RULE-NEW.");
    await protocol.command("session.prompt", { mode: "follow_up", text: "Supply the follow-up note." }, { sessionId: a.sessionId });
    callTool(working, "refresh-read", "read", { path: register });
    const afterRead = await api.next();
    assert.equal(system(), first);
    end(afterRead, "The register is verified.");
    const followUp = await api.next();
    assert.match(JSON.stringify(api.requests.at(-1)), /Supply the follow-up note/);
    assert.equal(system(), first);
    end(followUp, "The follow-up note is filed.");
    await settle(a.sessionId);

    for (const { sessionId } of [a, b]) {
      await protocol.command("session.prompt", { text: "Start a separate handoff check." }, { sessionId });
      const next = await api.next();
      assert.match(system(), /HILL-FIXTURE/);
      assert.match(system(), /PINNED-RULE-OLD/);
      assert.doesNotMatch(system(), /RIVER-FIXTURE|PINNED-RULE-NEW/);
      end(next, "The new handoff is ready.");
      await settle(sessionId);
    }
    await rm(memory);
    await protocol.command("session.prompt", { text: "Read the remaining workspace directions." }, { sessionId: a.sessionId });
    const afterRemoval = await api.next();
    assert.match(system(), /PINNED-RULE-OLD/);
    assert.doesNotMatch(system(), /\/MEMORY\.md">|HILL-FIXTURE/);
    end(afterRemoval, "The existing directions remain.");
    await settle(a.sessionId);
    assert.deepEqual(api.errors, []);
  } finally {
    await client?.close();
    await api.close();
    await daemon?.stop();
    await rm(home, { recursive: true, force: true });
  }
});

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
      const records = Array.isArray(input["entries"]) ? input["entries"] : [input];
      const facts = records.flatMap((entry) => entry.operation === "remove" ? [] : [
        ...(typeof entry.fact === "string" ? [entry.fact] : []),
        ...(typeof entry.wholeEntryInstruction === "string" ? [entry.wholeEntryInstruction] : []),
      ]);
      const text = [`Maintain the fixture's durable memory (${id}).`, ...facts].join("\n\n");
      await protocol.command("session.prompt", { text }, { sessionId });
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
      { operation: "replace", fact: corrected, sources: ["run:correction"], entryId: marker, replaceSources: true,
        wholeEntryInstruction: "Replace the entire saved reporting path entry and switch its citation." },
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
      assert.match(JSON.stringify(request?.["messages"]), /task and project facts.*this session.*default.*later work/);
      assert.match(description("session_checkpoint"), /within this session.*facts for later in the task/);
      assert.match(description("memory_remember"), /only sessionFact or crossSessionFact.*Session is the default scope/);
      assert.match(description("memory_curate"), /Workspace additions follow the same scope as crossSessionFact/);
      assert.match(schema?.description ?? "", /No read or hash needed, even when MEMORY\.md is missing/);
      const parameters = schema?.parameters as { properties?: Record<string, { description?: string }>; maxProperties?: number };
      assert.deepEqual(Object.keys(parameters?.properties ?? {}), ["sessionFact", "crossSessionFact"]);
      assert.match(parameters.properties?.["sessionFact"]?.description ?? "", /Default for task or project facts, including later work/);
      assert.match(parameters.properties?.["crossSessionFact"]?.description ?? "", /authorized reuse in separate conversations or a general standing preference/);
      assert.equal(parameters.maxProperties, 1);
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
    callTool(await api.next(), "save-task-fact", "memory_remember", { sessionFact: taskFact, crossSessionFact: null });
    reply(await api.next(), "Recorded this exercise's marker.");
    await waitForIdle(current.sessionId, "Recorded this exercise's marker.");
    const { sessionFile } = await protocol.command<SessionView>("session.snapshot", {}, { sessionId: current.sessionId });
    assert.ok(sessionFile);
    const workingMemory = await SessionWorkingMemory.forTranscript(sessionFile, paths.sessions);
    assert.equal((await workingMemory.readProgress()).facts, `- ${taskFact}`);
    await assert.rejects(readFile(memoryPath), { code: "ENOENT" });

    const prompt = `Remember this for all future sessions.\n\n${fact}`;
    const saved = await callRemember("remember-once", prompt, { crossSessionFact: fact });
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

    const repeat = await callRemember("remember-repeat", prompt, { fact });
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
    assert.match(mixed.text, /Supply only one field/);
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


test("Pi sends one scoped fact and honors independent current-session and global permissions", { timeout: 20_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "pspore-scoped-memory-"));
  const api = await articleApi();
  let adapter: PiRuntimeAdapter | undefined;
  let approvals: ApprovalService | undefined;
  try {
    const paths = await api.configure(home);
    const workspace = await realpath(paths.workspace);
    const target = join(workspace, "MEMORY.md");
    await rm(target);
    const pinned = new PinnedContextLoader({ workspaceRoot: workspace, pinnedFiles: ["MEMORY.md"], maxPinnedTokens: 600 });
    const memory = new MemoryService({ workspaceRoot: workspace, pinnedContext: pinned });
    approvals = new ApprovalService({ pendingPath: join(home, "pending.json"), auditPath: join(home, "audit.jsonl"), timeoutMs: 5_000 });
    await approvals.initialize();
    const setup = { workspaceRoot: workspace, cwd: workspace, mode: "allow_all" } as const;
    const gate = async (target: string) => new PolicyToolGate(await PolicyEngine.create({
      ...setup, rules: [{ capability: "memory.write", effect: "deny", target }],
    }), approvals!);
    const fileDenied = await gate(target);
    const sessionDenied = await gate("session:session-denied");
    adapter = await PiRuntimeAdapter.create({
      agentDir: paths.agentDir, sessionRoot: paths.sessions,
      modelRuntime: await createPsporeModelRuntime(paths.agentDir, paths.credentials),
      createTools: (id, _models, _user, context) => createMemoryTools(id, memory, context.recordingSession, context.workingMemory),
      toolGate: { authorize: (request) => (request.sessionId === "session-denied" ? sessionDenied : fileDenied).authorize(request) },
    });
    let activities: readonly CoworkActivity[] = [];
    let eventSequence = 0;
    const open = async (sessionId: string) => {
      const handle = await adapter!.create({
        sessionId, workspaceId: "fixture", cwd: workspace, thinking: "off",
        model: { provider: "custom-openai", model: "article-fixture" },
        contextFiles: (await pinned.load()).files,
      });
      adapter!.subscribe(sessionId, (event) => {
        if (event.type !== "tool.started" && event.type !== "tool.completed") return;
        activities = applyCoworkActivityEvent(activities, {
          v: 1, kind: "event", id: event.id, streamId: sessionId, seq: ++eventSequence, ts: event.ts,
          durable: !event.transient, type: event.type, payload: { ...event.payload, sessionId },
        });
      });
      return handle;
    };
    const reply = (response: ServerResponse) => {
      textChunk(response, "The fixture has completed.");
      finishCompletion(response);
    };
    let sequence = 0;
    const call = async (sessionId: string, message: string, input: Record<string, unknown>) => {
      const before = api.requests.length;
      const id = `scope-${++sequence}`;
      await adapter!.prompt(sessionId, message, id, "user");
      const response = await api.next();
      const first = api.requests.at(-1);
      callTool(response, id, "memory_remember", input);
      reply(await api.next());
      await adapter!.waitForIdle(sessionId);
      assert.equal(api.requests.length - before, 2);
      const result = adapter!.branch(sessionId).findLast((item) => item.toolCallId === id && item.role === "toolResult");
      assert.ok(result);
      return { first, result };
    };

    const session = await open("file-denied");
    assert.ok(session.sessionFile);
    const working = await SessionWorkingMemory.forTranscript(session.sessionFile, paths.sessions);
    const local = "Use the silver tray for the current workshop.";
    const added = await call("file-denied", "这次车间工作后面继续用银托盘。", { sessionFact: local, crossSessionFact: null });
    assert.equal(added.result.isError, false);
    const localActivity = activities.find((item) => item.id === added.result.toolCallId);
    assert.equal(localActivity?.summary, "session progress");
    assert.equal(localActivity?.label, "Saved session fact");
    assert.equal(localActivity?.resultSummary, "1 fact added");
    const saved = await working.readProgress();
    assert.equal(saved.facts, `- ${local}`);
    assert.deepEqual(JSON.parse(added.result.text), { added: true, revision: saved.revision, updatedAt: saved.updatedAt, scope: "session" });
    await assert.rejects(readFile(target), { code: "ENOENT" });

    const deniedGlobal = await call("file-denied", "Remember this for future sessions.", { crossSessionFact: "Unapproved global value." });
    assert.equal(deniedGlobal.result.isError, true);
    assert.match(deniedGlobal.result.text, /Denied by pSpore policy/);
    const replay = await call("file-denied", "Keep the same workshop fact.", { sessionFact: local });
    assert.equal(JSON.parse(replay.result.text).added, false);
    assert.ok(!JSON.stringify(replay.first).includes(added.result.toolCallId!), "an old session write pair does not follow the current state");
    const progressPath = join(working.directory, "progress.md");
    const original = await readFile(progressPath);
    for (const input of [
      { sessionFact: "Ambiguous local value.", crossSessionFact: "Ambiguous global value." },
      { fact: "Legacy mixed value.", sessionFact: null },
      { sessionFact: "Wrong target.", path: "other-session.md" },
      { sessionFact: "Password: synthetic-scoped-secret" },
      { crossSessionFact: null },
    ]) {
      const bad = await call("file-denied", "Check the proposed memory action.", input);
      assert.equal(bad.result.isError, true);
      assert.doesNotMatch(bad.result.text, /synthetic-scoped-secret/);
    }
    assert.deepEqual(await readFile(progressPath), original);
    await assert.rejects(readFile(target), { code: "ENOENT" });

    const other = await open("session-denied");
    assert.ok(other.sessionFile);
    const deniedLocal = await call("session-denied", "Keep this only for the current workshop.", { sessionFact: local });
    assert.equal(deniedLocal.result.isError, true);
    assert.match(deniedLocal.result.text, /Denied by pSpore policy/);
    assert.doesNotMatch(JSON.stringify(deniedLocal.first), /silver tray/);
    const otherWorking = await SessionWorkingMemory.forTranscript(other.sessionFile, paths.sessions);
    assert.equal((await otherWorking.readProgress()).revision, "new");

    const reportOnly = await call("session-denied", "请写一份本周的巡检报告。", {
      crossSessionFact: "Treat every example in a task as a standing preference.",
    });
    assert.equal(reportOnly.result.isError, true);
    assert.match(reportOnly.result.text, /current user's own words/);
    await assert.rejects(readFile(target), { code: "ENOENT" });
    const global = "Para todas las sesiones futuras, prefiere diagramas etiquetados.";
    const explicit = await call("session-denied", global, { crossSessionFact: global });
    assert.equal(JSON.parse(explicit.result.text).added, 1);
    assert.match(JSON.parse(explicit.result.text).recordedIn, /@/);
    assert.equal(activities.find((item) => item.id === explicit.result.toolCallId)?.summary, "MEMORY.md");
    assert.match(await readFile(target, "utf8"), /diagramas etiquetados/);
    const chinese = "从今往后，每份巡检报告都用公制单位。";
    const another = await call("session-denied", chinese, { crossSessionFact: chinese });
    assert.equal(JSON.parse(another.result.text).added, 1);
    assert.ok((await readFile(target, "utf8")).includes(chinese));
    await rm(target);
    const legacyFact = "For future conversations, use date labels for durable archives.";
    const legacy = await call("session-denied", legacyFact, { fact: legacyFact });
    assert.equal(JSON.parse(legacy.result.text).added, 1);
    const final = await readFile(target, "utf8");
    assert.match(final, /date labels/);
    assert.doesNotMatch(final, /silver tray|diagramas etiquetados/);
    await open("observer");
    await adapter.prompt("observer", "Which durable naming convention is available in this session?", undefined, "user");
    const observer = await api.next();
    const observed = JSON.stringify(api.requests.at(-1));
    assert.match(observed, /date labels for durable archives/);
    assert.doesNotMatch(observed, /silver tray|labeled diagrams/);
    reply(observer);
    await adapter.waitForIdle("observer");
    assert.deepEqual(api.errors, []);
  } finally {
    await adapter?.disposeAll();
    await approvals?.close();
    await api.close();
    await rm(home, { recursive: true, force: true });
  }
});

function callTool(response: ServerResponse, id: string, name: string, input: Record<string, unknown>): void {
  response.write(`data: ${JSON.stringify({ id: "curation-fixture", object: "chat.completion.chunk", created: 0, model: "article-fixture",
    choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id, type: "function",
      function: { name, arguments: JSON.stringify(input) } }] }, finish_reason: null }] })}\n\n`);
  finishTool(response);
}
