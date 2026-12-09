import assert from "node:assert/strict";
import { test } from "node:test";

import { SessionManager } from "@earendil-works/pi-coding-agent";

import { SessionEvidence } from "../../src/sessions/session-evidence.js";

test("source directory spans the branch, extracts an informative passage, and pages the remaining sources chronologically without repeats", () => {
  const branch = SessionManager.inMemory();
  const add = (content: string) => branch.appendMessage({ role: "user", content, timestamp: 1 });
  const first = add("Track the inspection as the date changes.");
  const opening = "只是常规检查，没有新事项。😀\n".repeat(40);
  const secret = "Password: directory-fixture-secret\n";
  const target = "更正工序：原铜片受潮后容易变形。请改用钛垫圈并保留试验编号 N3。";
  const original = opening + target + "\n" + secret + opening;
  const ids = [first];
  let sourceId = "";
  for (let index = 0; index < 24; index++) {
    // Repeated status messages should leave room for one-time information.
    if (index % 3 === 0) ids.push(add("Continue the routine checks."));
    if (index === 9) {
      sourceId = add(original);
      ids.push(sourceId);
    } else ids.push(add(`Inspection logged for batch ${index}.`));
  }
  const evidence = new SessionEvidence(branch, "directory-fixture-identity");
  const overview = evidence.recall({});
  assert.ok(overview.status === "directory");
  assert.equal(overview.total, ids.length);
  assert.equal(overview.nextOffset, overview.sources.length);
  assert.equal(overview.sources.length, 5);
  assert.equal(overview.sources[0]?.ref.split(":")[1], first);
  const positions = overview.sources.map(({ position }) => position);
  assert.deepEqual(positions, [...positions].sort((left, right) => left - right));
  assert.ok(positions.some((position) => position < ids.length / 3 && position > positions[0]!));
  assert.ok(positions.some((position) => position >= 2 * ids.length / 3));
  assert.ok(overview.sources.filter(({ text }) => text === "Continue the routine checks.").length <= 1);
  assert.deepEqual(evidence.recall({ offset: 0 }), overview);

  const middle = overview.sources.find(({ ref }) => ref.split(":")[1] === sourceId);
  assert.ok(middle);
  assert.match(middle.text, /改用钛垫圈/);
  assert.ok(middle.offset > 0 && middle.text.length <= 125);
  assert.equal(Buffer.from(middle.text).toString("utf8"), middle.text);
  assert.equal(middle.text, original.replace(secret, "").slice(middle.offset, middle.nextOffset ?? undefined));
  const opened = evidence.recall({ ref: middle.ref, offset: middle.offset });
  assert.ok(opened.status === "source");
  assert.match(opened.source.text, /试验编号 N3/);
  assert.doesNotMatch(opened.source.text, /directory-fixture-secret/);

  const nextSource = add("A new message arrived while browsing the previous snapshot.");
  const featured = overview.sources.map(({ ref }) => ref.split(":")[1]!);
  let offset: number | null = overview.nextOffset;
  const paged = [...featured];
  while (offset !== null) {
    const page = evidence.recall({ offset });
    assert.ok(page.status === "directory");
    assert.equal(page.total, ids.length);
    assert.ok(page.nextOffset === null || page.nextOffset > offset);
    paged.push(...page.sources.map(({ ref }) => ref.split(":")[1]!));
    offset = page.nextOffset;
  }
  assert.deepEqual(paged, [...featured, ...ids.filter((id) => !featured.includes(id))]);
  assert.ok(!paged.includes(nextSource));
  const refreshed = evidence.recall({ offset: 0 });
  assert.ok(refreshed.status === "directory");
  assert.equal(refreshed.total, ids.length + 1);
  branch.branch(first);
  add("Only this correction remains on the active branch.");
  const stalePage = evidence.recall({ offset: overview.nextOffset ?? 1 });
  assert.ok(stalePage.status === "directory");
  assert.equal(stalePage.total, 2);
  assert.deepEqual(stalePage.sources, []);
  const fork = evidence.recall({});
  assert.ok(fork.status === "directory");
  assert.doesNotMatch(JSON.stringify(fork), /钛垫圈|试验编号 N3/);
  assert.deepEqual(evidence.recall({ ref: middle.ref }), { status: "unavailable" });
});

test("a role directory pages completed answers newest first with an independent, branch-local snapshot", () => {
  const branch = SessionManager.inMemory();
  const user = (content: string) => branch.appendMessage({ role: "user", content, timestamp: 1 });
  const answer = (text: string) => branch.appendMessage({
    role: "assistant", timestamp: 1, api: "openai-completions", provider: "openai", model: "fixture", stopReason: "stop",
    content: [{ type: "text", text }],
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  });
  const opening = user("Catalog the exhibition labels.");
  const original = (number: number) => `Label proof ${number}.\n` + "A recorded photography angle follows. ".repeat(108) + `\nFinal label proof ${number} approved.`;
  const ids = Array.from({ length: 9 }, (_, index) => {
    user(`Which label is assigned to cabinet ${index}?`);
    return answer(original(index));
  });
  answer("Password: fictional-label-secret");
  user("Browse the earlier label proofs.");
  const evidence = new SessionEvidence(branch, "exhibition-proof-fixture");
  const refs = ids.map((id) => evidence.refForEntry(id)).reverse();

  const first = evidence.recall({ role: "assistant" });
  assert.ok(first.status === "directory");
  assert.equal(first.total, 9);
  assert.equal(first.nextOffset, 5);
  assert.deepEqual(first.sources.map(({ ref }) => ref), refs.slice(0, 5));
  assert.ok(first.sources.every(({ role, text }) => role === "assistant" && text.length <= 125));

  const added = answer("An additional complete label proof.");
  assert.equal(evidence.recall({}).status, "directory");
  assert.equal(evidence.recall({ role: "user" }).status, "directory");
  const second = evidence.recall({ role: "assistant", offset: first.nextOffset });
  assert.ok(second.status === "directory");
  assert.equal(second.total, first.total);
  assert.equal(second.nextOffset, null);
  assert.deepEqual(second.sources.map(({ ref }) => ref), refs.slice(5));
  const fresh = evidence.recall({ role: "assistant", offset: 0 });
  assert.ok(fresh.status === "directory");
  assert.equal(fresh.sources[0]?.ref, evidence.refForEntry(added));

  for (const [index, ref] of [[0, refs.at(-1)!], [8, refs[0]!]] as const) {
    let whole = "";
    let offset: number | null = 0;
    while (offset !== null) {
      const next = evidence.recall({ role: "assistant", ref, offset });
      assert.ok(next.status === "source");
      assert.ok(next.source.text.length <= 1_800);
      whole += next.source.text;
      offset = next.source.nextOffset;
    }
    assert.equal(whole, original(index));
  }
  branch.branch(opening);
  user("The draft branch was withdrawn.");
  assert.deepEqual(evidence.recall({ role: "assistant", offset: 5 }), { status: "directory", total: 0, nextOffset: null, sources: [] });
  assert.deepEqual(evidence.recall({ role: "assistant", ref: refs[0]! }), { status: "unavailable" });
});
