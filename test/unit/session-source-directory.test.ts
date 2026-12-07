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
