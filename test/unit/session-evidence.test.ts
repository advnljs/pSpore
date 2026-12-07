import assert from "node:assert/strict";
import { test } from "node:test";

import { SessionManager } from "@earendil-works/pi-coding-agent";

import { estimateTokens } from "../../src/memory/tokenizer.js";
import { SessionEvidence } from "../../src/sessions/session-evidence.js";

test("recall pages the filtered original and invalidates refs outside the active branch", () => {
  const branch = SessionManager.inMemory();
  const time = 1;
  const original = "1. 先检查风洞基座。\n" + "待审记录仍需核对。\n".repeat(300)
    + "2. 检查蜻蜓翼片编号 Q7。\npassword: synthetic-value\n3. 最后保存可见成果。😀";
  const base = branch.appendMessage({ role: "user", content: original, timestamp: time });
  branch.appendMessage({ role: "toolResult", toolName: "read", toolCallId: "tool", content: [{ type: "text", text: "TOOL-ONLY" }], isError: false, timestamp: time });
  branch.appendMessage({ role: "user", content: "ABANDONED-ALPHA", timestamp: time });
  const accessed: string[] = [];
  const evidence = new SessionEvidence({
    getLeafId: () => branch.getLeafId(),
    getEntry(id) { accessed.push(id); return branch.getEntry(id); },
  }, "abc123abc123abc1");
  assert.equal(accessed.length, 0);
  const hits = evidence.recall({ query: "蜻蜓翼片编号" });
  assert.equal(hits.status, "matched");
  assert.ok(hits.status === "matched");
  assert.match(hits.sources[0]?.text ?? "", /蜻蜓翼片编号 Q7/);
  assert.doesNotMatch(hits.sources[0]?.text ?? "", /synthetic-value/);
  const ref = hits.sources[0]!.ref;
  let rendered = "";
  let offset: number | null = 0;
  while (offset !== null) {
    const page = evidence.recall({ ref, offset });
    assert.equal(page.status, "source");
    assert.ok(page.status === "source");
    rendered += page.source.text;
    offset = page.source.nextOffset;
  }
  assert.equal(rendered, original.replace("password: synthetic-value\n", ""));
  assert.deepEqual(evidence.recall({ query: "TOOL-ONLY" }), { status: "no_match" });
  const abandoned = evidence.recall({ query: "ABANDONED-ALPHA" });
  assert.ok(abandoned.status === "matched");

  branch.branch(base);
  const next = branch.appendMessage({ role: "user", content: "Current branch correction BRAVO", timestamp: time });
  accessed.length = 0;
  assert.deepEqual(evidence.recall({ ref: abandoned.sources[0]!.ref }), { status: "unavailable" });
  assert.deepEqual(accessed, [next], "the existing common ancestry is not scanned again");
  assert.deepEqual(evidence.recall({ query: "ABANDONED-ALPHA" }), { status: "no_match" });
  assert.deepEqual(evidence.recall({ query: "unmatched-identifier" }), { status: "no_match" });
  const directory = evidence.recall({});
  assert.ok(directory.status === "directory");
  assert.deepEqual(directory.sources.map((source) => source.ref), [ref, `abc123abc123abc1:${next}`]);
  assert.deepEqual(new SessionEvidence(branch, "different-identity").recall({ ref }), { status: "unavailable" });
});

test("automatic evidence is bounded and omits already visible sources", () => {
  const branch = SessionManager.inMemory();
  const append = (content: string) => branch.appendMessage({ role: "user", content, timestamp: 1 });
  append("核对电路板时采用金属盒，因为隔绝了静电。" + "先复核详细数据。".repeat(80));
  append("Report physical storage details rather than transferring tools.");
  const firstKept = append("Report physical storage details rather than transferring tools.");
  append("重新核对电路板与 physical storage");
  const evidence = new SessionEvidence(branch, "another-memory-identity");
  const block = evidence.forPrompt("重新核对电路板与 physical storage", firstKept, "");
  assert.match(block, /金属盒，因为隔绝了静电/);
  assert.doesNotMatch(block, /Report physical storage/);
  assert.ok(Buffer.byteLength(block) <= 1_300);
  assert.ok(estimateTokens(block) <= 320);
  assert.equal(evidence.forPrompt("不相关的花园配色", firstKept, ""), "");
});

test("only completed assistant text and explicitly sourced user text enter new evidence", () => {
  const branch = SessionManager.inMemory();
  const assistant = {
    role: "assistant" as const, timestamp: 1, api: "openai-completions" as const, provider: "openai", model: "fixture",
    content: [{ type: "thinking" as const, thinking: "HIDDEN-REASONING" }, { type: "text" as const, text: "Preferred maple because it remains rigid." }],
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  };
  branch.appendMessage({ ...assistant, stopReason: "stop" });
  branch.appendMessage({ ...assistant, stopReason: "aborted", content: [{ type: "text", text: "ABORTED-TEXT" }] });
  const internal = { role: "user" as const, content: "AUTOMATION-GENERATED-INPUT", timestamp: 1, psporeUserSource: false };
  branch.appendMessage(internal);
  branch.appendMessage({ role: "user", content: '<skill name="internal" location="/source">\nLEGACY-SKILL-CONTENT\n</skill>', timestamp: 1 });
  const evidence = new SessionEvidence(branch, "scope-identity");
  const rationale = evidence.recall({ query: "maple" });
  assert.ok(rationale.status === "matched");
  assert.equal(rationale.sources[0]?.role, "assistant");
  assert.match(rationale.sources[0]?.text ?? "", /because it remains rigid/);
  for (const query of ["HIDDEN-REASONING", "ABORTED-TEXT", "AUTOMATION-GENERATED-INPUT", "LEGACY-SKILL-CONTENT"]) {
    assert.deepEqual(evidence.recall({ query }), { status: "no_match" });
  }
});
