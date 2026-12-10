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

test("skips overlapping automatic ranges while keeping another natural unit from the same source", () => {
  const branch = SessionManager.inMemory();
  const first = "Calibration: the azimuth instrument uses a garnet sightline.";
  const separate = "Reagent compatibility: the mixing tray uses borosilicate sleeves.";
  const source = branch.appendMessage({ role: "user", timestamp: 1,
    content: `${first}\n\n${"Keep the ordinary paperwork on file. ".repeat(40)}\n\n${separate}` });
  const cutoff = branch.appendMessage({ role: "user", content: "The remaining work is scheduled.", timestamp: 2 });
  const evidence = new SessionEvidence(branch, "coverage-test-scope");
  const shown = evidence.selectForPrompt("azimuth instrument calibration garnet sightline", cutoff, "");
  assert.ok(shown.text.includes(first));
  assert.equal(shown.spans[0]?.ref, evidence.refForEntry(source));
  const next = evidence.selectForPrompt("azimuth instrument calibration garnet sightline mixing tray compatibility", cutoff, "", { covered: shown.spans });
  assert.ok(!next.text.includes(first) && next.text.includes(separate));
  assert.equal(next.spans[0]?.ref, shown.spans[0]?.ref);
  assert.ok(next.spans[0]!.start >= shown.spans[0]!.end);
  const rebased = evidence.selectForPrompt("azimuth instrument calibration garnet sightline", cutoff, "");
  assert.deepEqual(rebased, shown);
});

test("keeps a short opening context within spare budget without displacing two topical quotes", () => {
  const branch = SessionManager.inMemory();
  const add = (content: string) => branch.appendMessage({ role: "user", content, timestamp: 1 });
  const opening = "Whole-task configuration:\n- Intake endpoint: JUNIPER-V700.";
  const source = add(opening);
  add("The pallet marking uses an amber slash.");
  add("The packaging constraint requires a moisture barrier.");
  const cutoff = add("The team is ready to continue later.");
  const evidence = new SessionEvidence(branch, "opening-test-scope");
  const selected = evidence.selectForPrompt("What were the pallet marking and packaging constraint?", cutoff, "", { includeOpening: true });
  assert.ok(selected.text.includes(opening));
  assert.match(selected.text, /amber slash.*moisture barrier/s);
  assert.equal(selected.openingRef, evidence.refForEntry(source));
  assert.equal(selected.spans.length, 3);
  assert.ok(Buffer.byteLength(selected.text) <= 1_260 && estimateTokens(selected.text) <= 305);
  const fresh = evidence.selectForPrompt("What were the marking and packaging requirements?", cutoff, "", { covered: selected.spans, includeOpening: false });
  assert.equal(fresh.text, "");
  const withoutDuplicate = evidence.selectForPrompt("Find the packaging constraint.", cutoff, opening, { includeOpening: true });
  assert.doesNotMatch(withoutDuplicate.text, /JUNIPER-V700|Opening user source/);
});

test("a newer manual source leaves an opening ref and keeps directly matched evidence", () => {
  const branch = SessionManager.inMemory();
  const opening = "The ingress endpoint uses the cobalt terminal.";
  const source = branch.appendMessage({ role: "user", content: opening, timestamp: 1 });
  const later = "The pallet marking uses an amber slash.";
  branch.appendMessage({ role: "user", content: later, timestamp: 2 });
  const cutoff = branch.appendMessage({ role: "user", content: "The next phase is ready.", timestamp: 3 });
  const openingTime = Date.parse(branch.getEntry(source)!.timestamp);
  const evidence = new SessionEvidence(branch, "manual-memory-test-scope");
  const ref = evidence.refForEntry(source);

  const request = { includeOpening: true, canQuoteOpening: (timestamp: number) => timestamp > openingTime + 1 };
  const unmatched = evidence.selectForPrompt("Which pallet marking uses the amber slash?", cutoff, "", request);
  assert.equal(unmatched.openingRef, ref);
  assert.ok(unmatched.text.includes(later));
  assert.ok(unmatched.text.includes(`Opening user source: ref ${ref}`));
  assert.ok(!unmatched.text.includes(opening));
  const matched = evidence.selectForPrompt("What was the ingress endpoint terminal?", cutoff, "", request);
  assert.ok(matched.text.includes(opening));
  assert.doesNotMatch(matched.text, /Opening user source/);
  const olderNote = evidence.selectForPrompt("Which pallet marking uses the amber slash?", cutoff, "",
    { ...request, canQuoteOpening: (timestamp) => timestamp > openingTime - 1 });
  assert.ok(olderNote.text.includes(opening));
});

test("offers a usable opening ref when the first complete statement exceeds the excerpt budget", () => {
  const branch = SessionManager.inMemory();
  const long = `A binding statement includes ${"competing material measurements ".repeat(35)}for the entire review.`;
  const source = branch.appendMessage({ role: "user", content: long, timestamp: 1 });
  branch.appendMessage({ role: "user", content: "The pallet seals need a copper label.", timestamp: 2 });
  const cutoff = branch.appendMessage({ role: "user", content: "Continue after the scheduled review.", timestamp: 3 });
  const evidence = new SessionEvidence(branch, "opening-ref-test");
  const selected = evidence.selectForPrompt("Pallet seals label?", cutoff, "", { includeOpening: true });
  const ref = evidence.refForEntry(source);
  assert.equal(selected.openingRef, ref);
  assert.equal(selected.spans.length, 1);
  assert.doesNotMatch(selected.text, /binding statement includes/);
  assert.ok(selected.text.includes(`Opening user source: ref ${ref}`));
  const recalled = evidence.recall({ ref });
  assert.ok(recalled.status === "source" && recalled.source.text === long);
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
  branch.appendMessage({ ...assistant, stopReason: "toolUse", content: [{ type: "text", text: "UNFINISHED-TOOL-PREAMBLE" }] });
  const internal = { role: "user" as const, content: "AUTOMATION-GENERATED-INPUT", timestamp: 1, psporeUserSource: false };
  branch.appendMessage(internal);
  branch.appendMessage({ role: "user", content: '<skill name="internal" location="/source">\nLEGACY-SKILL-CONTENT\n</skill>', timestamp: 1 });
  const evidence = new SessionEvidence(branch, "scope-identity");
  const rationale = evidence.recall({ query: "maple" });
  assert.ok(rationale.status === "matched");
  assert.equal(rationale.sources[0]?.role, "assistant");
  assert.match(rationale.sources[0]?.text ?? "", /because it remains rigid/);
  for (const query of ["HIDDEN-REASONING", "ABORTED-TEXT", "UNFINISHED-TOOL-PREAMBLE", "AUTOMATION-GENERATED-INPUT", "LEGACY-SKILL-CONTENT"]) {
    assert.deepEqual(evidence.recall({ query }), { status: "no_match" });
    assert.deepEqual(evidence.recall({ query, role: "assistant" }), { status: "no_match" });
  }
});

test("recall can select prior completed answers even when matching user messages dominate mixed results", () => {
  const branch = SessionManager.inMemory();
  const repeated = "Where is the finished mural?";
  const prior = branch.appendMessage({ role: "user", content: repeated, timestamp: 1 });
  const evidence = new SessionEvidence(branch, "mural-selection-fixture");
  const recall = (role?: "assistant" | "user") => evidence.recall({ query: "finished mural", ...(role ? { role } : {}) });
  const before = recall();
  assert.ok(before.status === "matched");
  assert.equal(before.hint, undefined);
  const answer = (text: string) => branch.appendMessage({
    role: "assistant", timestamp: 1, api: "openai-completions", provider: "openai", model: "fixture", stopReason: "stop",
    content: [{ type: "text", text }],
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  });
  const identical = answer(repeated);
  const delivery = answer("A detailed condition report follows. ".repeat(250)
    + "\nThe finished mural is catalogued as Azure Kestrel.\nPassword: fictional-mural-secret\n");
  const alternate = answer("Elsewhere I left the finished mural's mounting diagram in the flat drawer.\n" + "A mounting review follows. ".repeat(200));
  for (let index = 0; index < 10; index++) branch.appendMessage({ role: "user", content: repeated, timestamp: 1 });

  const mixed = recall();
  assert.ok(mixed.status === "matched");
  assert.ok(mixed.sources.every(({ role }) => role === "user"));
  assert.match(mixed.hint ?? "", /role "assistant"/);
  const sourced = recall("assistant");
  assert.ok(sourced.status === "matched");
  assert.deepEqual(new Set(sourced.sources.map(({ ref }) => ref)), new Set([identical, delivery, alternate].map((id) => evidence.refForEntry(id))));
  assert.ok(sourced.sources.every(({ role }) => role === "assistant"));
  assert.match(JSON.stringify(sourced), /Azure Kestrel.*flat drawer|flat drawer.*Azure Kestrel/);
  assert.doesNotMatch(JSON.stringify(sourced), /fictional-mural-secret/);
  const users = recall("user");
  assert.ok(users.status === "matched" && users.sources.every(({ role }) => role === "user"));
  assert.equal(users.hint, undefined);
  const priorRef = evidence.refForEntry(prior);
  assert.equal(evidence.recall({ ref: priorRef }).status, "source");
  assert.deepEqual(evidence.recall({ ref: priorRef, role: "assistant" }), { status: "unavailable" });

  branch.branch(prior);
  const fork = recall();
  assert.ok(fork.status === "matched");
  assert.equal(fork.hint, undefined);
  assert.deepEqual(recall("assistant"), { status: "no_match" });
  assert.deepEqual(evidence.recall({ ref: evidence.refForEntry(delivery), role: "assistant" }), { status: "unavailable" });
});
