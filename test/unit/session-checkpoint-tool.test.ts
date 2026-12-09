import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { decodeUnicodeText, encodeUnicodeText } from "../../src/documents/plain-text.js";
import { createSessionCheckpointTool } from "../../src/memory/session-checkpoint-tool.js";
import { PolicyEngine } from "../../src/policy/policy.js";
import { writeFactSection } from "../../src/sessions/progress-sections.js";
import { SESSION_FACT_STORAGE_BYTES, SessionWorkingMemory } from "../../src/sessions/working-memory.js";

async function workingMemory(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "pspore-progress-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = join(home, "sessions");
  await mkdir(join(root, "workspace"), { recursive: true });
  const forSession = (name: string) => SessionWorkingMemory.forTranscript(join(root, "workspace", `${name}.jsonl`), root);
  return { root, forSession, memory: await forSession("main") };
}

test("interrupted review is a session read and its tool result contains no recovered text", async (t) => {
  const { root, memory } = await workingMemory(t);
  const ordinary = createSessionCheckpointTool(memory);
  assert.doesNotMatch(JSON.stringify(ordinary.parameters), /"interrupted"/);
  assert.doesNotMatch(ordinary.description, /interrupted/);
  let reviewed = false;
  const tool = createSessionCheckpointTool(memory, undefined, async () => {
    reviewed = true;
    return true;
  });
  assert.match(JSON.stringify(tool.parameters), /"interrupted"/);
  for (const variant of [ordinary, tool]) {
    assert.match(JSON.stringify(variant.parameters), /"read_facts"/);
    assert.match(JSON.stringify(variant.parameters), /"edit_fact"/);
    const schema = JSON.parse(JSON.stringify(variant.parameters));
    assert.deepEqual(schema.properties.role, { type: "string", enum: ["assistant", "user"] });
    assert.deepEqual(schema.required, ["action"]);
    assert.match(variant.description, /role "assistant" for earlier answers/);
  }
  const result = await tool.execute("review", { action: "interrupted" }, undefined, undefined, {} as never);
  assert.equal(reviewed, true);
  assert.deepEqual(result.details, {});
  assert.match(JSON.stringify(result.content), /temporary context/);
  await assert.rejects(tool.execute("review", { action: "interrupted", text: "Unexpected arguments." }, undefined, undefined, {} as never),
    /takes only action/);
  const policy = await PolicyEngine.create({ cwd: root, workspaceRoot: root, mode: "deny", rules: [
    { capability: "memory.read", effect: "allow", target: "session:root" },
  ] });
  const action = { toolCallId: "review", toolName: tool.name, input: { action: "interrupted" } };
  assert.equal((await policy.evaluate({ sessionId: "root", ...action })).decision, "allow");
  assert.equal((await policy.evaluate({ sessionId: "other", ...action })).decision, "deny");
});

test("only verified ordinary checkpoint writes expose the preceding revision for projection", async (t) => {
  const { memory, forSession } = await workingMemory(t);
  const start = await memory.replaceProgress("new", "Inspect the new fixtures.");
  assert.deepEqual((await memory.load()).progressWrite, { action: "replace", parent: "new" });
  const saved = await memory.appendProgress("Blue labels mark the inspected fixtures.");
  assert.deepEqual((await memory.load()).progressWrite, { action: "append", parent: start.revision });
  assert.equal((await (await forSession("main")).load()).progressWrite, undefined);

  const manual = join(memory.directory, "progress.md");
  const file = await readFile(manual, "utf8");
  await writeFile(manual, file.replace("Inspect the new fixtures.", "Prepare the inspected fixtures."));
  const edited = await memory.load();
  assert.notEqual(edited.progress?.revision, saved.revision);
  assert.equal(edited.progressWrite, undefined);
  const facts = await memory.readFacts({});
  assert.ok(facts.status === "facts" && facts.records?.[0]);
  const withdrawn = await memory.editFact(facts.revision, facts.records[0].ref, "");
  assert.equal((await memory.load()).progressWrite, undefined);
  await memory.clearProgress(withdrawn.revision);
  assert.equal((await memory.load()).progressWrite, undefined);
});

test("session checkpoint serializes competing edits and rejects stale revisions after a correction or clear", async (t) => {
  const { memory, forSession } = await workingMemory(t);
  const tool = createSessionCheckpointTool(memory);
  const call = (input: unknown) => tool.execute("checkpoint", input, undefined, undefined, {} as never);
  await assert.rejects(call(null), /Invalid session_checkpoint parameters/);
  await assert.rejects(call({ action: "overwrite", revision: "new", text: "Goal: avoid unrequested changes" }), /Invalid session_checkpoint parameters/);
  await assert.rejects(call({ action: "recall", offset: -1 }), /Invalid session_checkpoint parameters/);
  await assert.rejects(call({ action: "recall", role: "tool", query: "inspect" }), /Recall role must be/);
  const absent = await call({ action: "recall", query: "inspect", ref: "source-1" });
  assert.deepEqual(JSON.parse(absent.content[0]?.type === "text" ? absent.content[0].text : "{}"),
    { historical: true, status: "unavailable", hint: "Use recall without query or ref to browse this session's sources. Open a returned ref or try a more specific query." });
  const empty = await call({ action: "read" });
  assert.deepEqual(empty.details, { revision: "new" });
  assert.deepEqual(JSON.parse(empty.content[0]?.type === "text" ? empty.content[0].text : "{}"), { revision: "new", text: "" });
  await assert.rejects(access(memory.directory), { code: "ENOENT" });
  await assert.rejects(call({ action: "replace", text: "Goal: inspect evidence" }), /revision and text/);
  await assert.rejects(call({ action: "replace", revision: "new", text: "password: example-fixture-value" }), /credential-like/);
  await assert.rejects(call({ action: "replace", revision: "new", text: "长".repeat(900) }), /too long/);
  await assert.rejects(access(memory.directory), { code: "ENOENT" });

  const secondWriter = await forSession("main");
  const competing = await Promise.allSettled([
    call({ action: "replace", revision: "new", text: "Goal: inspect evidence" }),
    secondWriter.replaceProgress("new", "Goal: submit a report"),
  ]);
  assert.equal(competing.filter(({ status }) => status === "fulfilled").length, 1);
  assert.equal(competing.filter(({ status }) => status === "rejected").length, 1);
  const original = await memory.readProgress();
  const smallRead = await call({ action: "read" });
  assert.deepEqual(JSON.parse(smallRead.content[0]?.type === "text" ? smallRead.content[0].text : "{}"), {
    revision: original.revision, updatedAt: original.updatedAt, text: original.text,
  });
  assert.match(original.revision, /^[a-f0-9]{64}$/);
  assert.equal((await memory.replaceProgress(original.revision, original.text)).revision, original.revision);

  await writeFile(join(memory.directory, "progress.md"), "Goal: verify the corrected evidence\npassword: example-fixture-value\n");
  await writeFile(join(memory.directory, "notes.md"), "Use the report format agreed with the user.\n");
  await assert.rejects(call({ action: "replace", revision: original.revision, text: original.text }), /progress changed/);
  const corrected = await memory.readProgress();
  assert.equal(corrected.text, "Goal: verify the corrected evidence");
  await call({ action: "replace", revision: corrected.revision, text: "" });
  const cleared = await (await forSession("main")).load();
  assert.equal(cleared.progress?.text, "");
  assert.equal(cleared.progress?.cleared, true);
  assert.notEqual(cleared.progress?.revision, "new");
  assert.equal(cleared.notes, "Use the report format agreed with the user.");
  await assert.rejects(memory.replaceProgress(corrected.revision, corrected.text), /progress changed/);
  assert.equal((await (await forSession("another")).readProgress()).revision, "new");
});

test("fact append shares the progress lock across writers and preserves an explicit clear", async (t) => {
  const { memory, forSession } = await workingMemory(t);
  const other = await forSession("main");
  const [first, second] = await Promise.all([
    memory.appendProgress("Use the northern entrance."),
    other.appendProgress("Meet on Tuesday."),
  ]);
  assert.equal(first.added, true);
  assert.equal(second.added, true);
  assert.equal((await memory.readProgress()).text, "");
  assert.equal((await memory.readProgress()).facts, "- Use the northern entrance.\n- Meet on Tuesday.");
  const repeated = await memory.appendProgress(" - Meet on Tuesday.  ");
  assert.equal(repeated.added, false);
  assert.equal(repeated.revision, second.revision);
  const roundTrip = await memory.replaceProgress(repeated.revision, repeated.text);
  assert.equal(roundTrip.revision, repeated.revision);
  assert.equal(roundTrip.facts, repeated.facts);
  await memory.clearProgress(repeated.revision);
  await assert.rejects(other.appendProgress("Reuse the old date."), /cleared.*read and replace with the latest revision/i);
  assert.equal((await memory.readProgress()).text, "");
});

test("recovers a legacy or interrupted progress clear before writing new progress", async (t) => {
  const { memory, forSession } = await workingMemory(t);
  const progress = join(memory.directory, "progress.md");
  const marker = join(memory.directory, ".progress-clear");
  await memory.replaceProgress("new", "Save an ordinary observation.");
  assert.equal((await memory.load()).progressClearRevision, undefined);
  await assert.rejects(access(marker), { code: "ENOENT" });

  await writeFile(progress, "");
  const legacyClear = await memory.readProgress();
  await mkdir(marker);
  const reopened = await forSession("main");
  await assert.rejects(reopened.replaceProgress(legacyClear.revision, "Start a new observation."), /not readable within its limits/);
  assert.equal(await readFile(progress, "utf8"), "");
  await rm(marker, { recursive: true });
  await reopened.replaceProgress(legacyClear.revision, "Start a new observation.");
  assert.equal((await memory.load()).progressClearRevision, legacyClear.revision);

  await writeFile(progress, "");
  const observedClear = await memory.load();
  assert.equal(observedClear.progressClearRevision, observedClear.progress?.revision);
  assert.notEqual(observedClear.progressClearRevision, legacyClear.revision);
  await writeFile(progress, "The editor saved new progress.");
  const onDisk = await (await forSession("main")).load();
  assert.equal(onDisk.progress?.text, "The editor saved new progress.");
  assert.equal(onDisk.progressClearRevision, observedClear.progressClearRevision);
  assert.equal((await (await forSession("another")).load()).progressClearRevision, undefined);

  await memory.remove();
  await assert.rejects(access(memory.directory), { code: "ENOENT" });
});

test("checkpoint append refuses credential assignments and reads safe parts of a legacy file", async (t) => {
  const { memory } = await workingMemory(t);
  const tool = createSessionCheckpointTool(memory);
  const append = (text: string) => tool.execute("append-secret", { action: "append", text }, undefined, undefined, {} as never);
  await assert.rejects(append("Credentials：'imaginary-zebra-value'"), /credential-like/);
  await assert.rejects(access(memory.directory), { code: "ENOENT" });
  await append("Credential review completed.");
  const path = join(memory.directory, "progress.md");
  const original = "Confirm the crate label N7.\r\nCredential:\r\n  imaginary-zebra-value\r\nUse the south entrance.\r\n";
  await writeFile(path, original);
  const snapshot = await memory.load();
  assert.equal(snapshot.progress?.text, "Confirm the crate label N7.\nUse the south entrance.");
  assert.equal(await readFile(path, "utf8"), original);
});

test("fact append keeps distinct case, punctuation and spacing while replaying exact text once", async (t) => {
  const { memory, forSession } = await workingMemory(t);
  const facts = [
    "Open /tmp/CaseA.md.",
    "Open /tmp/casea.md.",
    "Meet on Tuesday?",
    "Meet on Tuesday.",
    "Meet  on Tuesday.",
    "Ｍeet on Tuesday.",
  ];
  for (const fact of facts) assert.equal((await memory.appendProgress(fact)).added, true);
  const before = await memory.readProgress();
  assert.equal(before.facts, facts.map((fact) => `- ${fact}`).join("\n"));
  const other = await forSession("main");
  const exact = await other.appendProgress("1. Meet on Tuesday.  ");
  assert.equal(exact.added, false);
  assert.equal(exact.revision, before.revision);
  for (const empty of [" - ", "*", "2.", "- ..."]) {
    await assert.rejects(memory.appendProgress(empty), /one confirmed fact/);
  }
  assert.equal((await memory.readProgress()).revision, before.revision);
});

test("milestones and facts have separate edits under one revision and budget", async (t) => {
  const { memory } = await workingMemory(t);
  await memory.replaceProgress("new", "Legacy unmarked paragraph.");
  const path = join(memory.directory, "progress.md");
  const unmarked = encodeUnicodeText("Legacy unmarked paragraph.\r\n", { encoding: "utf-16le", bom: true });
  await writeFile(path, unmarked);
  const legacy = await memory.readProgress();
  assert.equal(legacy.text, "Legacy unmarked paragraph.");
  assert.equal(legacy.facts, undefined);
  const appended = await memory.appendProgress("Keep sample label PORT-Q17.");
  const original = await readFile(path);
  assert.deepEqual(original.subarray(0, unmarked.length), unmarked);
  assert.equal(appended.text, legacy.text);
  assert.equal(appended.facts, "- Keep sample label PORT-Q17.");
  const snapshot = (await memory.load()).progress;
  assert.equal(snapshot?.text, "Legacy unmarked paragraph.");
  assert.equal(snapshot?.facts, "- Keep sample label PORT-Q17.");
  const settled = await memory.replaceProgress(appended.revision, "Stage two is verified.");
  assert.equal(settled.facts, appended.facts);
  assert.equal(settled.text, "Stage two is verified.");
  await assert.rejects(memory.replaceProgressFacts(appended.revision, "- Stale edit."), /progress changed/);
  const edited = await memory.replaceProgressFacts(settled.revision, "- The corrected label is PORT-Q18.");
  assert.equal(edited.text, settled.text);
  assert.equal(edited.facts, "- The corrected label is PORT-Q18.");
  assert.doesNotMatch((await memory.load()).progress?.text ?? "", /PORT-Q17/);
  await assert.rejects(memory.replaceProgressFacts(edited.revision, "Authorization: Bearer example-fixture"), /credential-like/);
  const full = "An observation remains unresolved. ".repeat(86);
  await assert.rejects(memory.replaceProgressFacts(edited.revision, full), /too long/);
  assert.equal((await memory.readProgress()).revision, edited.revision);

  const withdrawn = await memory.replaceProgressFacts(edited.revision, "");
  assert.equal(withdrawn.text, settled.text);
  assert.equal(withdrawn.facts, undefined);
  assert.doesNotMatch((await memory.load()).progress?.text ?? "", /PORT-Q17|PORT-Q18/);
  assert.equal((await memory.clearProgress(withdrawn.revision)).text, "");
  assert.equal((await memory.load()).progress?.cleared, true);
});

test("legacy milestone replacement accepts the full input character limit", async (t) => {
  const { memory } = await workingMemory(t);
  const text = "A confirmed marker. ".repeat(150).trimEnd() + ".";
  assert.equal(text.length, 3_000);
  assert.equal((await memory.replaceProgress("new", text)).text, text);
});

test("an incomplete or repeated fact marker leaves editor text visible and blocks writes", async (t) => {
  const { memory } = await workingMemory(t);
  const initial = await memory.replaceProgress("new", "Manual progress heading.");
  const appended = await memory.appendProgress("This fact remains visible.");
  const path = join(memory.directory, "progress.md");
  const raw = await readFile(path, "utf8");
  for (const broken of [
    raw.replace("<!-- pSpore-session-facts:end -->", ""),
    raw + "<!-- pSpore-session-facts:begin -->\nAnother manually recorded fact.\n",
  ]) {
    await writeFile(path, broken);
    const read = await memory.readProgress();
    assert.equal(read.factsIssue, "malformed");
    assert.match(read.text, /This fact remains visible/);
    assert.notEqual(read.revision, initial.revision);
    assert.notEqual(read.revision, appended.revision);
    await assert.rejects(memory.replaceProgress(read.revision, "Another milestone."), /local editor/);
    await assert.rejects(memory.replaceProgressFacts(read.revision, "- A replaced fact."), /local editor/);
    await assert.rejects(memory.clearProgress(read.revision), /local editor/);
    assert.equal(await readFile(path, "utf8"), broken);
  }
});

test("a credential block crossing the fact markers stays hidden from both views", async (t) => {
  const { memory } = await workingMemory(t);
  await memory.appendProgress("A visible label.");
  const path = join(memory.directory, "progress.md");
  const raw = (await readFile(path, "utf8")).replace("A visible label.", "synthetic-protected-key-payload");
  const edited = "-----BEGIN PRIVATE KEY-----\n" + raw + "-----END PRIVATE KEY-----\nVisible progress remains.\n";
  await writeFile(path, edited);
  const read = await memory.readProgress();
  assert.equal(read.text, "Visible progress remains.");
  assert.equal(read.facts, undefined);
  assert.equal((await memory.load()).progress?.text, "Visible progress remains.");
  await assert.rejects(memory.appendProgress("Do not copy the sensitive block."), /credential-like/);
  assert.equal(await readFile(path, "utf8"), edited);
});

test("a legacy checkpoint beyond the write budget remains readable and permits an intentional replacement", async (t) => {
  const { memory } = await workingMemory(t);
  await memory.initializeNotes();
  const path = join(memory.directory, "progress.md");
  const edited = "Keep the original direction.\r\n" + "More measurements pending.\r\n".repeat(190) + "Finish the authorized review.";
  await writeFile(path, edited);
  const current = await memory.readProgress(true);
  assert.match(current.text, /Keep the original direction.*Finish the authorized review/s);
  assert.equal(current.capacity?.append.utf16, 3_000);
  assert.equal(current.capacity?.replace.utf16, 3_000);
  const appended = await memory.appendProgress("Add a fresh fact.");
  assert.equal(appended.added, true);
  assert.ok((await readFile(path, "utf8")).startsWith(edited));

  const replaced = await memory.replaceProgress(appended.revision, "Keep the original direction.\nFinish the authorized review.");
  assert.match(replaced.text, /Keep the original direction/);
  assert.match(await readFile(path, "utf8"), /direction\.\r\nFinish/);
  await writeFile(path, `${replaced.text}\nPassword: fixture-private-capacity-value`);
  const filtered = await memory.readProgress(true);
  assert.doesNotMatch(filtered.text, /fixture-private-capacity-value/);
  assert.equal(filtered.capacity, undefined, "raw hidden text contributes no measured length to the result");
});


test("paged fact records keep wrapped editor text and use CAS to update a single range", async (t) => {
  const { memory, forSession } = await workingMemory(t);
  await memory.initializeNotes();
  const path = join(memory.directory, "progress.md");
  const body = "- The steel collar sits beneath the cover.\n  Hold the handwheel still while inspecting it.\n\n"
    + "- The gasket test uses the blue tray.\n\n"
    + "A technician maintains the receiving inventory.\nTwo handwritten notes document its contents.";
  const edited = writeFactSection("Work continues.\r\n", undefined, body);
  await writeFile(path, encodeUnicodeText(edited, { encoding: "utf-16be", bom: true }));
  const found = await memory.readFacts({ query: "handwheel steel" });
  assert.ok("records" in found);
  assert.equal(found.records.length, 1);
  const record = found.records[0]!;
  const ref = record.ref;
  assert.ok("text" in record);
  assert.match(record.text, /steel collar.*handwheel/s);
  const other = await forSession("main");
  const outcome = await Promise.allSettled([
    memory.editFact(found.revision, ref, "The aluminum collar sits beside the cover."),
    other.editFact(found.revision, ref, "The bronze collar sits beside the cover."),
  ]);
  assert.equal(outcome.filter(({ status }) => status === "fulfilled").length, 1);
  const rejected = outcome.find(({ status }) => status === "rejected");
  assert.ok(rejected && rejected.status === "rejected");
  assert.match((rejected.reason as Error).message, /progress changed/);
  const written = decodeUnicodeText(await readFile(path));
  assert.equal(written?.encoding, "utf-16be");
  assert.equal(written?.bom, true);
  assert.match(written?.text ?? "", /- The (?:aluminum|bronze) collar.*cover\.\r\n\r\n- The gasket test/);
  assert.doesNotMatch(written?.text ?? "", /handwheel|steel collar/);
  assert.match(written?.text ?? "", /A technician maintains the receiving inventory\.\r\nTwo handwritten notes/);
  await assert.rejects(memory.readFacts({ revision: found.revision, ref }), /progress changed/);
});

test("an over-limit hand-edited archive can shrink by reference without losing its other facts", async (t) => {
  const { memory } = await workingMemory(t);
  await memory.initializeNotes();
  const path = join(memory.directory, "progress.md");
  const fact = "A documented measurement remains in the workshop register. ".repeat(12).trimEnd();
  const large = Array.from({ length: 22 }, (_, index) => `- Cell ${index + 1} ${fact}`);
  assert.ok(Buffer.byteLength(large.join("\n")) > SESSION_FACT_STORAGE_BYTES);
  await writeFile(path, writeFactSection("Continue verifying the last device.\n", undefined, large.join("\n")));
  const prior = await readFile(path);
  const progress = await memory.readProgress(true);
  assert.equal(progress.factsIncomplete, true);
  await assert.rejects(memory.appendProgress("An extra verified fact."), /fact storage is too long/);
  assert.deepEqual(await readFile(path), prior);
  await assert.rejects(memory.replaceProgressFacts(progress.revision, progress.facts ?? ""), /beyond the current view/);
  assert.deepEqual(await readFile(path), prior);

  const query = await memory.readFacts({ query: "Cell 1" });
  assert.ok("records" in query);
  const first = query.records[0]!;
  await memory.editFact(query.revision, first.ref, "");
  assert.ok((await readFile(path)).length < prior.length);
  assert.match(await readFile(path, "utf8"), /Cell 22/);
  assert.equal((await memory.readProgress()).text, "Continue verifying the last device.");
});

test("session checkpoint follows read and write policy with a session-specific target", async (t) => {
  const { root } = await workingMemory(t);
  const options = { workspaceRoot: root, cwd: root };
  const read = { sessionId: "other", toolCallId: "checkpoint", toolName: "session_checkpoint", input: { action: "read" } };
  const write = { ...read, input: { action: "replace", revision: "new", text: "Goal: verify evidence" } };
  const askAll = await PolicyEngine.create({ ...options, mode: "ask_all", rules: [] });
  assert.deepEqual(await askAll.evaluate(read), {
    capability: "memory.read", canonicalTarget: "session:other", decision: "allow", summary: "Read the current session checkpoint", riskReasons: [],
  });
  assert.equal((await askAll.evaluate(write)).decision, "ask");
  const append = { ...read, input: { action: "append", text: "Use the confirmed inspection date." } };
  assert.deepEqual(await askAll.evaluate(append), {
    capability: "memory.write", canonicalTarget: "session:other", decision: "ask",
    summary: "Append a fact to the current session checkpoint", riskReasons: [],
  });
  const permission = await PolicyEngine.create({ ...options, mode: "ask_risky", rules: [
    { capability: "memory.write", effect: "deny", target: "session:other" },
    { capability: "memory.read", effect: "deny", target: "session:restricted" },
  ] });
  for (const selection of [{ query: "earlier answer" }, {}, { ref: "a".repeat(16) + ":sample" }]) {
    const recall = { ...read, input: { action: "recall", role: "assistant", ...selection } };
    assert.equal((await permission.evaluate(recall)).capability, "memory.read");
    assert.equal((await permission.evaluate({ ...recall, sessionId: "restricted" })).decision, "deny");
  }
  assert.equal((await permission.evaluate(write)).decision, "deny");
  assert.equal((await permission.evaluate(append)).decision, "deny");
  for (const action of ["replace_facts", "clear"]) {
    const request = { ...write, input: { action, revision: "a".repeat(64) } };
    assert.equal((await askAll.evaluate(request)).capability, "memory.write");
    assert.equal((await permission.evaluate(request)).decision, "deny");
  }
  assert.equal((await permission.evaluate({ ...write, sessionId: "main" })).decision, "allow");
});

test("reads editor Unicode and retains progress encoding and line endings on replacement", async (t) => {
  const { memory } = await workingMemory(t);
  await memory.initializeNotes();
  const progressPath = join(memory.directory, "progress.md");
  const format = { encoding: "utf-16le", bom: true } as const;
  await writeFile(progressPath, encodeUnicodeText("目标：确认当前状态。\r\nNext: check source.\r\n", format));
  const initial = await memory.readProgress();
  assert.equal(initial.text, "目标：确认当前状态。\nNext: check source.");
  await memory.replaceProgress(initial.revision, "目标：已确认。\nNext: report.");
  assert.deepEqual(decodeUnicodeText(await readFile(progressPath)), { ...format, text: "目标：已确认。\r\nNext: report.\r\n" });

  const legacyBytes = encodeUnicodeText("\r\n", { encoding: "utf-8", bom: true });
  await writeFile(progressPath, legacyBytes);
  const info = await stat(progressPath);
  const legacyRevision = createHash("sha256").update(`${info.dev}:${info.ino}:${info.ctimeMs}\0`).update(legacyBytes).digest("hex");
  assert.equal((await memory.readProgress()).revision, legacyRevision, "existing clear markers still match UTF-8 editor files");

  await writeFile(progressPath, Buffer.from([0xff, 0xfe, 0x41]));
  await assert.rejects(memory.readProgress(), /not valid Unicode/);
  assert.deepEqual((await memory.load()).readIssues, ["progress.md"]);
});
