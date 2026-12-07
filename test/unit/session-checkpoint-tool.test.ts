import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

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
  await assert.rejects(call({ action: "recall", query: "inspect", ref: "source-1" }), /Recall accepts a query/);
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
  const permission = await PolicyEngine.create({ ...options, mode: "ask_risky", rules: [
    { capability: "memory.write", effect: "deny", target: "session:other" },
  ] });
  assert.equal((await permission.evaluate(write)).decision, "deny");
  assert.equal((await permission.evaluate({ ...write, sessionId: "main" })).decision, "allow");
});
