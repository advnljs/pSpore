import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { PsporeDaemon } from "../../src/daemon/daemon.js";
import { createSessionCheckpointTool } from "../../src/memory/session-checkpoint-tool.js";
import { PiRuntimeAdapter } from "../../src/pi/pi-runtime-adapter.js";
import { writeFactSection } from "../../src/sessions/progress-sections.js";
import { ProtocolClient } from "../../src/protocol/client.js";
import { SESSION_FACT_STORAGE_BYTES, SessionWorkingMemory } from "../../src/sessions/working-memory.js";
import { createPsporeModelRuntime } from "../../src/settings/managed-model-credentials.js";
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
    const references = (messages: WireMessage[]) => messages.map(wireText)
      .filter((text) => text.startsWith("Saved session references · progress.md"));
    const guidance = (messages: WireMessage[]) => messages.map(wireText)
      .filter((text) => text.includes("Keep explicit ongoing user constraints"));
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
    const sessionFile = daemon!.kernel.snapshot().sessions["main"]?.sessionFile;
    assert.ok(sessionFile);
    const memory = await SessionWorkingMemory.forTranscript(sessionFile, paths.sessions);
    const stableRole = "Engineering owns the pressure review for the silver housing.";
    const otherRole = "Facilities schedules the inspection for the brass casing.";
    const historicalStatus = "Rail calibration and pressure test are pending.";
    let expectedCurrent = "Rail calibration is complete. Only the pressure test is pending.";
    const initial = await memory.replaceProgress("new", expectedCurrent);
    const stored = await memory.replaceProgressFacts(initial.revision, `- ${historicalStatus}\n- ${stableRole}\n- ${otherRole}`);
    let compacted = false;
    let seen = api.requests.length;
    const compact = client!.command("session.compact", {}, { sessionId: "main" });
    void compact.finally(() => { compacted = true; }).catch(() => undefined);
    while (!compacted) {
      await waitFor(() => compacted || api.requests.length > seen, "compaction");
      if (!compacted) {
        const summary = await api.next();
        const input = request().map(wireText).join("\n");
        assert.ok(!input.includes(historicalStatus), "native compaction does not copy the facts projection");
        assert.match(input, /Use the latest evidenced stage for current progress/);
        textChunk(summary, "The retained summary records a completed mechanical survey.");
        finishCompletion(summary);
        seen += 1;
      }
    }
    await compact;
    const notes = "Correction: use panel C for the layout.";
    await writeFile(join(memory.directory, "notes.md"), notes);

    const prefixes: string[] = [];
    let previousFirst: WireMessage[] | undefined;
    let previousStableHistory: WireMessage[] | undefined;
    let previousToolIds: ReadonlySet<string> = new Set();
    let previousRevision = stored.revision;
    let expectedFacts = stored.facts;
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
      const firstReferences = references(firstRequest);
      assert.equal(wireText(firstRequest.at(-1)!), user);
      assert.ok(firstRequest.some((message) => wireText(message).includes("retained summary records")));
      assert.ok(firstRequest.some((message) => wireText(message).startsWith("User-maintained notes") && wireText(message).includes(notes)));
      if (round === 4) assert.equal(snapshots.length, 1, "restart loads current progress without restoring the old projections");
      const latestAtStart = snapshots.at(-1)!;
      const fullAtStart = snapshots.findLast((text) => !text.includes("Milestones unchanged"));
      assert.ok(fullAtStart?.includes(expectedCurrent));
      assert.ok(latestAtStart.includes(previousRevision));
      assert.ok(!latestAtStart.includes(historicalStatus));
      assert.equal(guidance(firstRequest).length, 1);
      assert.match(guidance(firstRequest)[0]!, /latest working checkpoint for status, superseded by newer verified evidence/);
      assert.match(guidance(firstRequest)[0]!, /User notes take precedence over conflicting progress/);
      assert.equal(firstReferences.filter((text) => text.includes(stableRole) && text.includes(otherRole)).length, 1);
      assert.equal(firstReferences.filter((text) => text.includes(historicalStatus)).length, 1);
      assert.match(guidance(firstRequest)[0]!, /progress\.md has no per-entry author or date fields/);
      assert.match(guidance(firstRequest)[0]!, /Keep each entity with its stated role/);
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

      const before = round === 2 ? undefined : await tool(first, `read-${round}`, { action: "read" });
      if (before) {
        assert.equal(before.result.revision, previousRevision);
        assert.equal(before.result.text, expectedCurrent);
        assert.equal(before.result.facts, expectedFacts);
        assert.equal(commonPrefix(firstRequest, before.messages), firstRequest.length);
      }
      const replacement = `Stage ${round} now awaits alignment.`;
      const changed = await tool(before?.next ?? first, `replace-${round}`, { action: "replace", revision: previousRevision, text: replacement });
      const nextRevision = changed.result.revision;
      assert.notEqual(nextRevision, previousRevision);
      const latest = progress(changed.messages).at(-1)!;
      assert.equal(progress(changed.messages).length, snapshots.length + 1);
      assert.ok(latest.includes(replacement));
      assert.ok(latest.includes(nextRevision));
      assert.match(latest, /progress\.md · status only/);
      assert.ok(changed.result.updatedAt && latest.includes(changed.result.updatedAt));
      assert.doesNotMatch(latest, /Keep explicit ongoing user constraints/);
      assert.deepEqual(guidance(changed.messages), guidance(firstRequest));
      if (expectedCurrent) assert.ok(!latest.includes(expectedCurrent));
      assert.deepEqual(references(changed.messages), firstReferences);
      const priorRequest = before?.messages ?? firstRequest;
      const firstChanged = commonPrefix(priorRequest, changed.messages);
      assert.equal(firstChanged, priorRequest.length);
      prefixes.push(`round ${round} changed write: ${firstChanged}/${priorRequest.length} messages, ${prefixBytes(priorRequest, firstChanged)} bytes`);
      if (before) assert.deepEqual(changed.messages.find((message) => message.tool_call_id === `read-${round}`), before.output);
      const fact = `The gauge at station ${round} has a 25 mm travel limit.`;
      const appended = await tool(changed.next, `append-${round}`, { action: "append", text: fact });
      assert.equal(appended.result.added, true);
      assert.equal(commonPrefix(changed.messages, appended.messages), changed.messages.length);
      const appendedProgress = progress(appended.messages).at(-1)!;
      assert.equal(progress(appended.messages).length, snapshots.length + 2);
      assert.ok(!appendedProgress.includes(fact));
      const appendedReferences = references(appended.messages);
      assert.deepEqual(appendedReferences.slice(0, -1), firstReferences);
      assert.ok(appendedReferences.at(-1)?.includes(fact));
      assert.ok(!appendedReferences.at(-1)?.includes(stableRole));
      assert.match(appendedProgress, /Milestones unchanged from the latest full checkpoint above/);
      assert.match(appendedProgress, /progress\.md · status only/);
      assert.equal(progress(appended.messages).filter((text) => text.includes(replacement)).length, 1);
      assert.ok(appendedProgress.includes(appended.result.revision));
      assert.ok(!appendedProgress.includes(nextRevision));
      assert.deepEqual(appended.messages.find((message) => message.tool_call_id === `replace-${round}`), changed.output);
      const after = await tool(appended.next, `verify-${round}`, { action: "read" });
      assert.equal(commonPrefix(appended.messages, after.messages), appended.messages.length);
      assert.equal(after.result.text, replacement);
      assert.ok(after.result.facts?.includes(fact));
      assert.deepEqual(references(after.messages), appendedReferences);
      assert.equal(after.result.revision, appended.result.revision);
      previousRevision = after.result.revision;
      expectedCurrent = after.result.text ?? "";
      expectedFacts = after.result.facts;
      const toolIds = new Set([`replace-${round}`, `append-${round}`, `verify-${round}`]);
      if (before) toolIds.add(`read-${round}`);
      assert.equal(after.messages.filter((message) => isRoundToolMessage(message, toolIds)).length, toolIds.size * 2);
      previousToolIds = toolIds;
      previousStableHistory = after.messages.filter((message) => !isRoundToolMessage(message, toolIds));
      prefixes.push(`round ${round} unchanged read: ${appended.messages.length}/${appended.messages.length} messages, ${prefixBytes(appended.messages, appended.messages.length)} bytes`);
      await finish(after.next, `Workshop update ${round} finished.`);
    }
    const progressPath = join(memory.directory, "progress.md");
    const priorFile = await readFile(progressPath, "utf8");
    assert.match(priorFile, /## Confirmed session facts/);
    const priorMilestone = expectedCurrent;
    expectedCurrent = "Manual update: alignment is complete and the final measurements are ready.";
    await writeFile(progressPath, priorFile.replace(priorMilestone, expectedCurrent));
    await prompt("Continue from the editor's latest progress.");
    const manuallyUpdated = await api.next();
    const manualProgress = progress(request());
    assert.equal(manualProgress.length, 1);
    assert.ok(manualProgress[0]!.includes(expectedCurrent));
    assert.ok(!manualProgress[0]!.includes(priorMilestone));
    assert.equal(references(request()).filter((text) => text.includes(stableRole)).length, 1);
    previousRevision = (await memory.readProgress()).revision;
    await finish(manuallyUpdated, "Used the current measurements.");

    await prompt("Correct the inspection fact in the working checkpoint.");
    const correctedFact = "The mounting clamp uses a coarse thread.";
    const corrected = await tool(await api.next(), "correct-facts", {
      action: "replace_facts", revision: previousRevision, text: `- ${stableRole}\n- ${otherRole}\n- ${correctedFact}`,
    });
    assert.equal(progress(corrected.messages).length, 1);
    assert.equal(references(corrected.messages).length, 1);
    assert.ok(references(corrected.messages)[0]!.includes(correctedFact));
    assert.ok(references(corrected.messages)[0]!.includes(stableRole));
    assert.ok(!corrected.messages.some((message) => wireText(message).includes(historicalStatus)));
    previousRevision = corrected.result.revision;
    expectedFacts = correctedFact;
    await finish(corrected.next, "The inspection fact is corrected.");

    await prompt("Clear this session's working checkpoint.");
    const beforeClear = await tool(await api.next(), "read-before-clear", { action: "read" });
    const cleared = await tool(beforeClear.next, "clear-progress", { action: "clear", revision: previousRevision });
    assert.equal(progress(cleared.messages).length, 1);
    assert.deepEqual(references(cleared.messages), []);
    assert.match(progress(cleared.messages)[0]!, /Cleared\. Save new progress/);
    assert.ok(!progress(cleared.messages)[0]!.includes(expectedCurrent));
    assert.ok(expectedFacts && !progress(cleared.messages)[0]!.includes(expectedFacts));
    assert.ok(!cleared.messages.some((message) => wireText(message).includes("retained summary records")));
    assert.ok(!cleared.messages.some((message) => wireText(message).includes(expectedCurrent) || wireText(message).includes(expectedFacts!)));
    assert.ok(!cleared.messages.some((message) => isRoundToolMessage(message, new Set(["read-before-clear"]))));
    await finish(cleared.next, "The working checkpoint is clear.");
    assert.equal(await readFile(join(memory.directory, "progress.md"), "utf8"), "");
    await writeFile(join(memory.directory, "notes.md"), "");
    let budgetReset = false;
    let priorSnapshots = 0;
    let revision = cleared.result.revision;
    const budgetReference = "The inspection frame has an aluminum chassis.";
    for (let index = 1; index <= 16; index++) {
      await prompt(`Log budget fixture ${index}.`);
      const text = `Status ${index}. ` + "Mechanical bench readings were saved. ".repeat(65);
      const updated = await tool(await api.next(), `budget-${index}`, { action: "replace", revision, text });
      const snapshots = progress(updated.messages);
      assert.ok(snapshots.at(-1)?.includes(text.trimEnd()));
      assert.ok(snapshots.reduce((bytes, snapshot) => bytes + Buffer.byteLength(snapshot), 0) <= 18_000);
      assert.equal(guidance(updated.messages).length, 1, "progress alone carries one copy of the rules");
      assert.equal(guidance(updated.messages)[0], snapshots[0]);
      if (index > 1) assert.equal(references(updated.messages).filter((value) => value.includes(budgetReference)).length, 1);
      budgetReset ||= index > 2 && snapshots.length < priorSnapshots;
      priorSnapshots = snapshots.length;
      revision = updated.result.revision;
      await finish(updated.next, `Budget fixture ${index} complete.`);
      if (index === 1) revision = (await memory.replaceProgressFacts(revision, `- ${budgetReference}`)).revision;
    }
    assert.ok(budgetReset, "a long run rebases the temporary projection at its byte limit");
    await client!.close();
    await daemon!.stop();
    await connect();
    await prompt("Verify the latest budget fixture after restarting.");
    const restarted = await api.next();
    assert.equal(progress(request()).length, 1);
    assert.match(progress(request())[0]!, /Status 16\./);
    assert.deepEqual(guidance(request()), progress(request()));
    assert.equal(references(request()).filter((value) => value.includes(budgetReference)).length, 1);
    await finish(restarted, "The current fixture is confirmed.");

    const manual = "Manual correction: continue with the brass fixture.";
    await writeFile(join(memory.directory, "progress.md"), manual);
    await prompt("Continue with the editor's correction.");
    const manualRequest = await api.next();
    assert.equal(progress(request()).length, 1);
    assert.ok(progress(request())[0]!.includes(manual));
    assert.ok(!request().some((message) => wireText(message).includes("Mechanical bench readings were saved.")));
    await finish(manualRequest, "The brass fixture is current.");
    assert.doesNotMatch(await readFile(sessionFile, "utf8"), /pspore-session-progress|Working checkpoint \(revision|Saved session references/);
    assert.deepEqual(api.errors, []);
    for (const prefix of prefixes) t.diagnostic(prefix);
  } finally {
    await client?.close();
    await api.close();
    await daemon?.stop();
    await rm(home, { recursive: true, force: true });
  }
});


test("provider sees operation-specific capacity for mixed-script progress before making another write", { timeout: 20_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "pspore-progress-capacity-"));
  const api = await articleApi();
  let adapter: PiRuntimeAdapter | undefined;
  let canQueryFacts = true;
  try {
    const paths = await api.configure(home);
    adapter = await PiRuntimeAdapter.create({
      agentDir: paths.agentDir, sessionRoot: paths.sessions,
      modelRuntime: await createPsporeModelRuntime(paths.agentDir, paths.credentials),
      createTools: (_id, _models, _user, context) => [createSessionCheckpointTool(context.workingMemory, context.evidence)],
      toolGate: { authorize: async (request) => request.input["action"] === "read_facts" && !canQueryFacts
        ? { decision: "deny", reason: "Fixture denies archive lookup." } : { decision: "allow" } },
    });
    const { sessionFile } = await adapter.create({
      sessionId: "capacity", workspaceId: "fixture", cwd: paths.workspace,
      model: { provider: "custom-openai", model: "article-fixture" }, thinking: "off",
    });
    assert.ok(sessionFile);
    const memory = await SessionWorkingMemory.forTranscript(sessionFile, paths.sessions);
    const progressPath = join(memory.directory, "progress.md");
    const requests = () => api.requests.at(-1)?.["messages"] as WireMessage[];
    let index = 0;
    const send = async (input: Record<string, unknown>) => {
      const before = api.requests.length;
      const id = `capacity-${++index}`;
      await adapter!.prompt("capacity", "Update or inspect the current workshop checkpoint.", id, "user");
      const response = await api.next();
      const first = requests();
      assert.match(JSON.stringify(api.requests.at(-1)?.["tools"]), /3,000 UTF-16.*4,000 UTF-8.*850 estimated/);
      response.write(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: 0, model: "article-fixture",
        choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id, type: "function",
          function: { name: "session_checkpoint", arguments: JSON.stringify(input) } }] }, finish_reason: null }] })}\n\n`);
      finishTool(response);
      const next = await api.next();
      const wire = requests();
      const result = wire.find((message) => message.role === "tool" && message.tool_call_id === id);
      assert.ok(result);
      textChunk(next, "Checkpoint reviewed.");
      finishCompletion(next);
      await adapter!.waitForIdle("capacity");
      assert.equal(api.requests.length - before, 2);
      return { first, wire, result: wireText(result) };
    };

    const milestone = "Working stage\n" + "調査".repeat(340);
    await send({ action: "replace", revision: "new", text: milestone });
    const pathText = await readFile(progressPath, "utf8");
    const legacy = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(pathText.replaceAll("\n", "\r\n"), "utf16le")]);
    await writeFile(progressPath, legacy);

    const fact = "Local fixture " + "e\u0301".repeat(178);
    const saved = await send({ action: "append", text: fact });
    assert.match(saved.result, /"added":true/);
    assert.match(saved.result, /"capacity":/);
    const filled = await readFile(progressPath);
    assert.equal(filled.subarray(0, 2).toString("hex"), "fffe");
    assert.match(filled.subarray(2).toString("utf16le"), /Working stage\r\n.*\r\n<!-- pSpore-session-facts/s);

    const reading = await send({ action: "read" });
    const fromRead = JSON.parse(reading.result) as { revision: string; capacity: Record<string, { utf16: number; bytes: number; units: number }> };
    const { capacity, revision } = fromRead;
    const available = capacity["append"]!;
    assert.equal(available.units, 3_400);
    assert.equal(capacity["replace_facts"]!.units, 0);
    assert.match(reading.first.map(wireText).join("\n"),
      new RegExp(`Write room.*append ${available.utf16}/${available.bytes}/${available.units}`));
    assert.equal((await memory.readProgress()).text, milestone);

    const oneBeyond = "🛰".repeat(Math.floor(available.units / 4) + 1);
    const rejected = await send({ action: "append", text: oneBeyond });
    assert.match(rejected.result, /too long for append.*3400 estimate units/);
    assert.deepEqual(await readFile(progressPath), filled);
    const fitted = "The final pressure reading was observed at the western gauge.";
    const accepted = await send({ action: "append", text: fitted });
    assert.match(accepted.result, /"added":true/);

    const beforeMilestoneEdit = await memory.readProgress();
    const shortened = "Working stage\n" + "調査".repeat(180);
    await send({ action: "replace", revision: beforeMilestoneEdit.revision, text: shortened });
    const afterMilestoneEdit = await memory.readProgress();
    assert.equal(afterMilestoneEdit.text, shortened);
    assert.match(afterMilestoneEdit.facts ?? "", /Local fixture/);
    assert.ok(afterMilestoneEdit.facts?.includes(fitted));
    assert.equal(beforeMilestoneEdit.factsIncomplete, true);
    const correction = "- Use the confirmed amber clamp.";
    await send({ action: "replace_facts", revision: afterMilestoneEdit.revision, text: correction });
    const fresh = await memory.readProgress();
    assert.equal(fresh.text, shortened);
    assert.equal(fresh.facts, correction);
    const stale = await send({ action: "clear", revision });
    assert.match(stale.result, /progress changed/);
    assert.equal((await memory.readProgress()).facts, correction);
    const cleared = await send({ action: "clear", revision: fresh.revision });
    assert.match(cleared.wire.map(wireText).join("\n"), /Cleared\. Save new progress/);
    assert.equal((await memory.readProgress()).cleared, true);
    assert.equal((await readFile(progressPath)).subarray(2).toString("utf16le"), "");

    const entry = "Routine independent measurements remain in the workshop ledger. ".repeat(9).slice(0, 470).trimEnd();
    const archive = Array.from({ length: 24 }, (_, number) => `- Station S${number + 1}. ${entry}`);
    archive[23] = "- Quasarium valve located behind the third shield. " + entry;
    const stored = writeFactSection("Complete the accepted workshop handoff.\r\n", undefined, archive.join("\n"));
    await writeFile(progressPath, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(stored, "utf16le")]));
    const readArchive = async (input: Record<string, unknown>) => JSON.parse((await send({ action: "read_facts", ...input })).result);
    const firstPage = await readArchive({});
    assert.ok(firstPage.nextOffset > 0);
    const deep = await readArchive({ revision: firstPage.revision, offset: 20 });
    assert.ok(deep.records.length > 0);
    const unique = await readArchive({ revision: deep.revision, query: "Quasarium" });
    assert.equal(unique.total, 1);
    const originalArchive = await readFile(progressPath);
    const remaining = SESSION_FACT_STORAGE_BYTES - Buffer.byteLength(archive.join("\r\n") + "\r\n");
    assert.ok(remaining > 0 && remaining < 800);
    const oversizeFact = "An independent bounded measurement was entered in the durable workshop notes. "
      .repeat(15).slice(0, remaining + 40).trimEnd();
    const full = await send({ action: "append", text: oversizeFact });
    assert.match(full.result, /fact storage is too long/);
    assert.deepEqual(await readFile(progressPath), originalArchive);
    const partial = await send({ action: "replace_facts", revision: unique.revision, text: "Do not overwrite the archive with one visible item." });
    assert.match(partial.result, /beyond the current view/);
    assert.deepEqual(await readFile(progressPath), originalArchive);
    const obsolete = await readArchive({ offset: 0 });
    const withdrawn = await send({ action: "edit_fact", revision: obsolete.revision, ref: obsolete.records[0].ref, text: "" });
    assert.equal(typeof JSON.parse(withdrawn.result).revision, "string");
    const appended = await send({ action: "append", text: oversizeFact });
    assert.equal(JSON.parse(appended.result).added, true);
    const selected = await readArchive({ query: "Quasarium" });
    const corrected = await send({ action: "edit_fact", revision: selected.revision, ref: selected.records[0].ref,
      text: "- The violet valve is mounted by the third shield." });
    assert.equal(typeof JSON.parse(corrected.result).revision, "string");
    assert.equal((await readArchive({ query: "Quasarium" })).total, 0);
    assert.ok((await readArchive({ query: "violet valve" })).total >= 1);

    const selectedUser = adapter.branch("capacity").find((item) => item.role === "user");
    assert.ok(selectedUser?.id);
    const fork = await adapter.fork("capacity", selectedUser.id);
    assert.ok(fork.sessionFile && fork.sessionFile !== sessionFile);
    assert.equal((await readArchive({})).total, 0);
    await adapter.dispose("capacity");
    await adapter.resume({ sessionId: "capacity", workspaceId: "fixture", cwd: paths.workspace, sessionFile,
      model: { provider: "custom-openai", model: "article-fixture" }, thinking: "off" });
    const resumedPage = await readArchive({});
    assert.ok(resumedPage.total > 20);
    const clearedArchive = await send({ action: "clear", revision: resumedPage.revision });
    assert.match(clearedArchive.wire.map(wireText).join("\n"), /Cleared\. Save new progress/);
    assert.doesNotMatch(clearedArchive.wire.map(wireText).join("\n"), /violet valve|Quasarium|Station S[0-9]/i);
    assert.equal((await readArchive({})).total, 0);
    assert.equal((await readFile(progressPath)).subarray(2).toString("utf16le"), "");

    await adapter.dispose("capacity");
    await adapter.resume({ sessionId: "capacity", workspaceId: "fixture", cwd: paths.workspace, sessionFile,
      model: { provider: "custom-openai", model: "article-fixture" }, thinking: "off" });
    assert.equal((await readArchive({})).total, 0);
    const empty = await memory.readProgress();
    await send({ action: "replace", revision: empty.revision, text: "Start the new task." });
    await send({ action: "append", text: "The new task uses the chartreuse shelf." });
    await rm(progressPath);
    assert.equal((await readArchive({})).total, 0);

    const retainedFact = "ORANGE-FRAME is verified. " + "Its inspection was recorded in the shop ledger. ".repeat(11).trimEnd();
    const archivedFact = "BRONZE-FRAME is verified. " + "Its inspection was recorded in the shop ledger. ".repeat(11).trimEnd();
    const laterFact = "IVORY-FRAME is verified. " + "Its inspection was recorded in the shop ledger. ".repeat(11).trimEnd();
    await send({ action: "replace", revision: "new", text: "Begin the next set of inspections." });
    for (const text of [retainedFact, archivedFact, laterFact]) {
      assert.equal(JSON.parse((await send({ action: "append", text })).result).added, true);
    }
    const beforeContraction = await memory.readProgress();
    const longMilestone = "Complete the new shop-wide inspection. " + "Preserve the machine labels in the next report. ".repeat(44).trimEnd();
    const contracted = await send({ action: "replace", revision: beforeContraction.revision, text: longMilestone });
    const trimmedAt = contracted.first.findIndex((message) => wireText(message).includes("IVORY-FRAME"));
    assert.ok(trimmedAt > 1);
    assert.equal(commonPrefix(contracted.first, contracted.wire), trimmedAt);
    const contractedText = contracted.wire.map(wireText).join("\n");
    assert.ok(contractedText.includes(longMilestone));
    assert.match(contractedText, /ORANGE-FRAME/);
    assert.match(contractedText, /BRONZE-FRAME/);
    assert.doesNotMatch(contractedText, /IVORY-FRAME/);
    assert.equal((await memory.readFacts({})).total, 3);

    canQueryFacts = false;
    const denied = await send({ action: "read_facts", query: "IVORY-FRAME" });
    assert.match(denied.result, /Fixture denies archive lookup/);
    assert.doesNotMatch(denied.result, /IVORY-FRAME/);
    canQueryFacts = true;
    assert.equal((await readArchive({ query: "IVORY-FRAME" })).total, 1);

    const grown = await send({ action: "replace", revision: (await memory.readProgress()).revision, text: "Complete the closeout." });
    const factsAgain = grown.wire.map(wireText).filter((text) => text.startsWith("Saved session references"));
    assert.equal(factsAgain.filter((text) => text.includes("IVORY-FRAME")).length, 1);
    const oldFact = await readArchive({ query: "ORANGE-FRAME" });
    const revoked = await send({ action: "edit_fact", revision: oldFact.revision, ref: oldFact.records[0].ref, text: "" });
    assert.doesNotMatch(revoked.wire.map(wireText).join("\n"), /ORANGE-FRAME|Complete the new shop-wide inspection/);
    assert.equal((await memory.readFacts({})).total, 2);
    assert.deepEqual(api.errors, []);
  } finally {
    await adapter?.disposeAll();
    await api.close();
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
