import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { decodeUnicodeText, encodeUnicodeText } from "../../src/documents/plain-text.js";
import { createSessionCheckpointTool } from "../../src/memory/session-checkpoint-tool.js";
import { PolicyEngine } from "../../src/policy/policy.js";
import { SessionWorkingMemory } from "../../src/sessions/working-memory.js";

async function workingMemory(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "pspore-progress-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = join(home, "sessions");
  await mkdir(join(root, "workspace"), { recursive: true });
  const forSession = (name: string) => SessionWorkingMemory.forTranscript(join(root, "workspace", `${name}.jsonl`), root);
  return { root, forSession, memory: await forSession("main") };
}

test("session checkpoint serializes competing edits and rejects stale revisions after a correction or clear", async (t) => {
  const { memory, forSession } = await workingMemory(t);
  const tool = createSessionCheckpointTool(memory);
  const call = (input: unknown) => tool.execute("checkpoint", input, undefined, undefined, {} as never);
  await assert.rejects(call(null), /Invalid session_checkpoint parameters/);
  await assert.rejects(call({ action: "overwrite", revision: "new", text: "Goal: avoid unrequested changes" }), /Invalid session_checkpoint parameters/);
  await assert.rejects(call({ action: "recall", offset: -1 }), /Invalid session_checkpoint parameters/);
  const absent = await call({ action: "recall", query: "inspect", ref: "source-1" });
  assert.deepEqual(JSON.parse(absent.content[0]?.type === "text" ? absent.content[0].text : "{}"),
    { historical: true, status: "unavailable", hint: "Use recall without query or ref to browse this session's sources. Open a returned ref or try a more specific query." });
  assert.deepEqual((await call({ action: "read" })).details, { revision: "new" });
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
  assert.equal((await memory.readProgress()).text, "- Use the northern entrance.\n- Meet on Tuesday.");
  const repeated = await memory.appendProgress(" - Meet on Tuesday.  ");
  assert.equal(repeated.added, false);
  assert.equal(repeated.revision, second.revision);
  await memory.replaceProgress(repeated.revision, "");
  await assert.rejects(other.appendProgress("Reuse the old date."), /cleared.*read and replace with the latest revision/i);
  assert.equal((await memory.readProgress()).text, "");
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
  assert.equal(before.text, facts.map((fact) => `- ${fact}`).join("\n"));
  const other = await forSession("main");
  const exact = await other.appendProgress("1. Meet on Tuesday.  ");
  assert.equal(exact.added, false);
  assert.equal(exact.revision, before.revision);
  for (const empty of [" - ", "*", "2.", "- ..."]) {
    await assert.rejects(memory.appendProgress(empty), /one confirmed fact/);
  }
  assert.equal((await memory.readProgress()).revision, before.revision);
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
  ] });
  assert.equal((await permission.evaluate(write)).decision, "deny");
  assert.equal((await permission.evaluate(append)).decision, "deny");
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
