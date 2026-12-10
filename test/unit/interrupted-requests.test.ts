import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { InterruptedRequests } from "../../src/sessions/interrupted-requests.js";
import { SessionWorkingMemory } from "../../src/sessions/working-memory.js";

test("interrupted receipts keep private bounded text, preserve siblings and respect edits", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pspore-interrupted-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const folder = join(root, "workspace");
  await mkdir(folder);
  const memory = await SessionWorkingMemory.forTranscript(join(folder, "session.jsonl"), root);
  const path = join(memory.directory, ".interrupted-requests.json");
  const now = "2026-12-10T00:00:00.000Z";
  const consumed = new Set<string>();
  const open = (anchor: string) => InterruptedRequests.open(memory, "root", "upstream",
    () => ({ anchors: new Set([anchor]), consumed }), (error) => { throw error; });

  const writer = await open("a");
  assert.equal(await memory.readInterruptedRequests(), undefined);
  const old = await writer.admit("prompt", now, "Keep the original carton on hold.", "a");
  const duplicate = await writer.admit("followUp", now, "Keep the original carton on hold.", "a");
  assert.notEqual(old, duplicate);
  const secret = "authorization: Bearer fake-private-fixture-credential";
  await writer.admit("steering", now, secret, "a");
  await writer.admit("prompt", now, "Archive file. ".repeat(70), "a");
  const first = await memory.readInterruptedRequests();
  assert.ok(first);
  assert.doesNotMatch(first.text, /fake-private-fixture|Archive file/);

  const sibling = await open("b");
  assert.deepEqual(await sibling.recovered(true), []);
  await sibling.admit("prompt", now, "Compare the separate branch.", "b");
  const reopened = await open("a");
  assert.equal((await reopened.recovered(true)).length, 4, "a sibling admission does not discard the original branch");
  assert.deepEqual((await reopened.recovered(false)).map(({ omitted }) => omitted), ["restricted", "restricted", "sensitive", "too-long"]);

  const original = await memory.readInterruptedRequests();
  assert.ok(original);
  const corrected = original.text.replace("Keep the original carton on hold.", "Release the corrected carton.");
  await writeFile(path, corrected);
  await assert.rejects(memory.writeInterruptedRequests(original.text, original.revision), /changed on disk/);
  assert.equal(await readFile(path, "utf8"), corrected);
  assert.equal((await reopened.recovered(true)).find(({ id }) => id === old)?.preview, "Release the corrected carton.");

  consumed.add(duplicate);
  assert.ok(!(await reopened.recovered(true)).some(({ id }) => id === duplicate));
  assert.equal(await reopened.withdraw(old, true), true);
  assert.ok(!(await reopened.recovered(true)).some(({ id }) => id === old));
  await rm(path);
  assert.deepEqual(await reopened.recovered(true), []);
  assert.deepEqual(await (await open("b")).recovered(true), []);
});
