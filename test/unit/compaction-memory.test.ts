import assert from "node:assert/strict";
import { test } from "node:test";

import { estimateTextTokens } from "../../src/pi/context-budget.js";
import { compactionMemoryText, mergeCompactionMemory } from "../../src/sessions/compaction-memory.js";
import { boundCheckpointContext, boundEvidenceContext } from "../../src/sessions/working-memory.js";

test("removes display fields and duplicate native inventory without deleting distinct file references", () => {
  const source = "/fixture/work/源文件-a.json";
  const adjacent = "/fixture/work/源文件-a";
  const modified = "C:\\Fixture Path\\plan.yaml";
  const separate = "C:\\Fixture Path\\proposed.yaml";
  const readFiles = [source, adjacent];
  const modifiedFiles = [modified, separate];
  const summary = [
    "## Goal\nRetain item 53C-ALPHA and exact fingerprint e084d2f5a245afaa.",
    `Verified source \`${source}\`.`,
    "Session title: display-only title\n**Session summary:** display-only preview",
    "```text\nSession title: source line to preserve\n```",
    `<modified-files>\n${modified}\n</modified-files>`,
    `<read-files>\n${readFiles.join("\n")}\n</read-files>`,
    `<modified-files>\n${modifiedFiles.join("\n")}\n</modified-files>`,
  ].join("\n\n");
  const compact = compactionMemoryText(summary, { readFiles, modifiedFiles });
  assert.match(compact, /53C-ALPHA.*e084d2f5a245afaa/);
  assert.doesNotMatch(compact, /display-only/);
  assert.match(compact, /Session title: source line to preserve/);
  for (const path of [source, modified, separate]) assert.equal(compact.split(path).length - 1, 1);
  assert.ok(compact.includes(`<read-files>\n${adjacent}\n</read-files>`));
  assert.ok(compactionMemoryText(summary).includes(readFiles.join("\n")), "require matching SDK details to rewrite the inventory");
});

test("keeps chronological corrections and section meaning while merging duplicate blocks", () => {
  const old = "## Goal\n\nUse region PE-19.\n\n## Progress\n### Pending\n\nVerify snapshot.\n\n### Done\n\nProve starting point.";
  const latest = "## Goal\n\nUse region PE-19.\n\nUpdate: switch to region PE-31.\n\n## Progress\n### Done\n\nVerify snapshot.\n\nProve starting point.";
  const merged = mergeCompactionMemory(old, latest);
  assert.equal(merged.split("Use region PE-19.").length - 1, 1);
  assert.ok(merged.indexOf("PE-19") < merged.indexOf("PE-31"));
  assert.equal(merged.split("Verify snapshot.").length - 1, 2, "different status headings retain their meaning");
  assert.equal(merged.split("Prove starting point.").length - 1, 1);
  const literal = "```md\n## Goal\n\n   \n\nA literal example.\n```";
  assert.equal(mergeCompactionMemory("", literal), literal);
  assert.equal(compactionMemoryText("No prior history.\n\n---\n\n**Turn Context (split turn):**\n\n## Original Request\nKeep exact ID O-1."),
    "## Original Request\nKeep exact ID O-1.");
});

test("checkpoint and original transcript evidence fit a shared budget", () => {
  const label = "Automatic checkpoint · 2026-12-07T00:00:00.000Z";
  const state = `Goal: ID-G-16.\n${"核对原始记录。".repeat(900)}\nNext: choose ID-T-62.`;
  const excerpts = `Original transcript excerpts\n${"原文核对。".repeat(500)}\nKeep ID-E-95.`;
  const checkpoint = boundCheckpointContext(state, label, true);
  const projected = boundEvidenceContext(excerpts);
  assert.match(checkpoint, /ID-G-16.*ID-T-62/s);
  assert.match(projected, /ID-E-95/);
  assert.ok(estimateTextTokens(projected) <= 320);
  for (const suffix of ["", "A short quote.", projected]) {
    const joined = `${label}\n${checkpoint}\n\n${suffix}`;
    assert.ok(estimateTextTokens(joined) <= 1_500);
    assert.ok(Buffer.byteLength(joined) <= 6_000);
  }
  assert.ok(checkpoint.length < boundCheckpointContext(state, label, false).length);
  assert.equal(boundCheckpointContext("A short checkpoint.", label, true), "A short checkpoint.");
});
