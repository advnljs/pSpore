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

test("selects complete relevant statements ahead of a repeated question", () => {
  const branch = SessionManager.inMemory();
  const append = (content: string) => branch.appendMessage({ role: "user", content, timestamp: 1 });
  const explanation = "For the riverside corridor we used hand-guided inspection after repeated trials through morning and evening shifts, across the access points and with two independent teams, because vibration made the unattended readings unreliable and altered the maintenance decision.";
  append(explanation);
  append("For that riverside corridor, continue using the original manual log because it distinguishes measured vibration from exterior weather.");
  append("Why did we choose that inspection and what was the original maintenance decision for our riverside corridor again?");
  const cutoff = append("Recent materials are available for review.");
  const query = "Why did we choose that inspection and what was the original maintenance decision for our riverside corridor?";
  append(query);
  const evidence = new SessionEvidence(branch, "passages-test-scope");
  const original = evidence.forPrompt(query, cutoff, "");
  assert.match(original, /altered the maintenance decision\./);
  assert.match(original, /distinguishes measured vibration from exterior weather\./);
  assert.doesNotMatch(original, /our riverside corridor again\?/);
  assert.ok(original.includes(explanation));
  assert.ok(Buffer.byteLength(original) <= 1_260);
  assert.ok(estimateTokens(original) <= 305);
  const result = evidence.recall({ query });
  assert.ok(result.status === "matched");
  assert.equal(result.sources[0]?.text, explanation);
  assert.match(result.sources[0]?.timestamp ?? "", /^\d{4}-\d{2}-\d{2}T/);
});

test("keeps adjacent ordered items and facts written as questions", () => {
  const branch = SessionManager.inMemory();
  const append = (content: string) => branch.appendMessage({ role: "user", content, timestamp: 1 });
  const items = "1. Inspect the spring intake after dawn.\n2. Reopen the sluice after taking the sample.\n3. Log the result in the field notebook.";
  append(`# Field sequence\n${items}\n\nOrdinary filler follows. ${"Continued notes. ".repeat(300)}`);
  append("Can we reopen the sluice only after obtaining two independent samples rather than trusting the previous night's single reading?");
  const cutoff = append("The team is ready for the following shift.");
  const query = "How did we plan to reopen the sluice?";
  const evidence = new SessionEvidence(branch, "structure-test-scope");
  const original = evidence.forPrompt(query, cutoff, "");
  assert.ok(original.includes(items));
  assert.match(original, /two independent samples.*single reading\?/);
  assert.doesNotMatch(original, /Ordinary filler follows/);
  assert.match(original, /ref [^,\]]+.*nextOffset \d+/);
});

test("paginates an oversized unit with exact continuation and intact graphemes", () => {
  const branch = SessionManager.inMemory();
  const grapheme = "👩🏾‍🔬";
  const original = `Calibration uses ${grapheme.repeat(310)} and concludes with a confirmed result.`;
  branch.appendMessage({ role: "user", content: original, timestamp: 1 });
  const cutoff = branch.appendMessage({ role: "user", content: "The calibration will be revisited.", timestamp: 2 });
  const evidence = new SessionEvidence(branch, "unicode-test-scope");
  const query = evidence.recall({ query: "calibration" });
  assert.ok(query.status === "matched");
  const source = query.sources.find(({ partial }) => partial);
  assert.ok(source && source.nextOffset !== null);
  assert.ok(source.text.endsWith(grapheme));
  const page = evidence.recall({ ref: source.ref, offset: source.nextOffset });
  assert.ok(page.status === "source");
  assert.ok(page.source.text.startsWith(grapheme));
  const rendered = [source.text, page.source.text];
  let offset = page.source.nextOffset;
  while (offset !== null) {
    const next = evidence.recall({ ref: source.ref, offset });
    assert.ok(next.status === "source");
    rendered.push(next.source.text);
    offset = next.source.nextOffset;
  }
  assert.equal(rendered.join(""), original);
  const automatic = evidence.forPrompt("calibration", cutoff, "");
  assert.match(automatic, /nextOffset \d+, partial unit/);

  const oversizedGrapheme = `a${"\u0301".repeat(1_900)}`;
  branch.appendMessage({ role: "user", content: `${oversizedGrapheme}\n\nA separate recoverable statement.`, timestamp: 3 });
  const found = evidence.recall({ query: "recoverable" });
  assert.ok(found.status === "matched" && found.sources[0]);
  const skipped = evidence.recall({ ref: found.sources[0].ref });
  assert.ok(skipped.status === "source");
  assert.equal(skipped.source.text, "");
  assert.equal(skipped.source.omitted, "oversized_grapheme");
  assert.equal(skipped.source.nextOffset, oversizedGrapheme.length);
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
