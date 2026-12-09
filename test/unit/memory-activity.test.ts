import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { applyMemoryPatch } from "../../src/memory/curated-memory-patch.js";
import { MemoryService } from "../../src/memory/memory-service.js";
import { applyCoworkActivityEvent } from "../../src/ui/shared/activity.js";

function summary(details: Record<string, unknown>): string | undefined {
  return applyCoworkActivityEvent([], {
    v: 1, kind: "event", id: "completion", streamId: "fixture-session", seq: 1,
    ts: "2026-01-01T00:00:00.000Z", durable: true, type: "tool.completed",
    payload: { toolCallId: "fixture-curate", toolName: "memory_curate", result: { details } },
  })[0]?.resultSummary;
}

test("shows fact and metadata changes separately for records from old memory files", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pspore-memory-activity-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "MEMORY.md");
  const colorId = "1".repeat(64);
  const boxId = "2".repeat(64);
  const initial = "# Curated memory\n\n- I use green labels. _(sources: `session:fixture`)_\n"
    + `  <!-- pSpore-memory-entry:${colorId} -->\n`
    + "- I keep narrow cartons. _(sources: `session:fixture`)_\n"
    + `  <!-- pSpore-memory-entry:${boxId} -->\n`;
  await writeFile(path, initial);
  const memory = new MemoryService({ workspaceRoot: root });
  const carton = "I keep narrow cartons.";
  const mixed = await memory.curate(createHash("sha256").update(initial).digest("hex"), [
    { operation: "replace", entryId: colorId, fact: "I use blue labels.", sources: ["session:recent"] },
    { operation: "replace", entryId: boxId, fact: carton, sources: ["file:guide.md"], replaceSources: true },
  ]);
  assert.equal(mixed.replaced, 2);
  assert.equal(mixed.metadataOnlyUpdated, 1);
  assert.equal(mixed.changeSummary, "1 whole entry replaced, 1 metadata update. Prior scope unverified.");
  assert.equal(summary(mixed), mixed.changeSummary);

  const sourceOnly = await memory.curate(mixed.sha256, [
    { operation: "replace", entryId: boxId, fact: carton, sources: ["file:revised-guide.md"], replaceSources: true },
  ]);
  assert.equal(sourceOnly.replaced, 1);
  assert.equal(sourceOnly.changeSummary, undefined);
  assert.equal(summary(sourceOnly), "1 metadata update");
  const written = await readFile(path, "utf8");
  assert.ok(written.includes(`${carton} _(sources: \`file:revised-guide.md\`)_`));
  assert.ok(!written.includes("metadataOnlyUpdated"));
  assert.deepEqual([...written.matchAll(/pSpore-memory-entry:([a-f0-9]{64})/g)].map((match) => match[1]), [colorId, boxId]);
});

test("keeps older activity receipts compatible and ignores invalid metadata counts", () => {
  const old = { added: 0, replaced: 2, removed: 0 };
  assert.equal(summary(old), "2 facts corrected");
  for (const changeSummary of ["", " ", 2, null, [], "Private fixture text, never display it.",
    "2 whole entries replaced. Prior scope unverified. Extra prose.", "2 whole entries replaced",
    "0 whole entries replaced. Prior scope unverified.", "51 whole entries replaced. Prior scope unverified.",
    "1 whole entry replaced. Prior scope unverified.", "1 supplement appended, 1 supplement appended"]) {
    assert.equal(summary({ ...old, changeSummary }), "2 facts corrected");
  }
  for (const metadataOnlyUpdated of [-1, 0.5, 3, NaN, Infinity, "1", null]) {
    assert.equal(summary({ ...old, metadataOnlyUpdated }), "2 facts corrected");
  }
  for (const replaced of [-1, 2.5, "2", undefined]) {
    assert.equal(summary({ added: 0, replaced, removed: 0, metadataOnlyUpdated: 1 }), "No changes");
  }
});


test("preserves the public string result for applying memory patches", () => {
  assert.equal(applyMemoryPatch("Use plain paper.", [{ before: "plain", after: "white" }], "For flyers, use blue paper."),
    "Use white paper. For flyers, use blue paper.");
});


test("omits invalid curation summary text from the activity card and its details", () => {
  const privateText = "The fixture includes unrelated private prose.";
  const details = { added: 0, replaced: 1, removed: 0, sha256: "a".repeat(64), changeSummary: privateText };
  const activity = applyCoworkActivityEvent([], {
    v: 1, kind: "event", id: "completion", streamId: "fixture-session", seq: 1,
    ts: "2026-01-01T00:00:00.000Z", durable: true, type: "tool.completed",
    payload: { toolCallId: "fixture-curate", toolName: "memory_curate",
      result: { details, content: [{ type: "text", text: JSON.stringify(details) }] } },
  })[0];
  assert.equal(activity?.resultSummary, "1 fact corrected");
  assert.ok(activity?.detail?.includes(details.sha256));
  assert.ok(!activity?.detail?.includes(privateText));
});
