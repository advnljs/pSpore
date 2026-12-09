import assert from "node:assert/strict";
import { test } from "node:test";

import { ReadStall } from "../../src/pi/read-stall.js";

const read = (path = "/fixture/ledger", sha256 = "same-disk-content", offset = 1, returnedLines = 20) =>
  ({ content: [], details: { path, sha256, offset, returnedLines } });

function repeatThroughCompaction(stall: ReadStall): void {
  stall.observe("read", {}, read());
  stall.completedCompaction();
}

function readyForRecovery(): ReadStall {
  const stall = new ReadStall();
  repeatThroughCompaction(stall);
  repeatThroughCompaction(stall);
  assert.equal(stall.offerRecovery(), false);
  repeatThroughCompaction(stall);
  assert.equal(stall.offerRecovery(), true);
  return stall;
}

test("offers recovery only after compaction repeats the same reads, then stops a repeated batch", () => {
  const stall = readyForRecovery();
  assert.equal(stall.offerRecovery(), true, "a provider retry sees the same recovery guidance");
  stall.observe("read", {}, read());
  assert.equal(stall.shouldStop(), true);
  assert.equal(stall.offerRecovery(), false);
});

test("new paths, content, ranges, recalls, and possible writes all let the request proceed", () => {
  for (const newRead of [read("/fixture/new"), read("/fixture/ledger", "changed-disk-content"), read(undefined, undefined, 2), read(undefined, undefined, 1, 24)]) {
    const stall = readyForRecovery();
    stall.observe("read", {}, read());
    stall.observe("read", {}, newRead);
    assert.equal(stall.shouldStop(), false);
    assert.equal(stall.offerRecovery(), false);
  }
  for (const [tool, input] of [["edit", {}], ["session_checkpoint", { action: "recall" }]] as const) {
    const stall = readyForRecovery();
    stall.observe("read", {}, read());
    stall.observe(tool, input, { content: [{ type: "text", text: "new receipt" }] });
    assert.equal(stall.shouldStop(), false);
  }
});

test("identical receipts for distinct search, listing, document or recall targets are new work", () => {
  const unchanged = { content: [{ type: "text", text: "No matches." }] };
  const searches = [
    ["search", { query: "rivets" }, { query: "washers" }],
    ["search", { query: "rivets", path: "inventory" }, { query: "rivets", path: "supplies" }],
    ["search", { query: "rivets", scopes: ["workspace"] }, { query: "rivets", scopes: ["project"] }],
    ["list", { path: "bay-a" }, { path: "bay-b" }],
    ["list", { path: "bay-a" }, { path: "bay-a", offset: 200 }],
    ["document", { path: "report-a.pdf" }, { path: "report-b.pdf" }],
    ["document", { path: "report-a.pdf" }, { path: "report-a.pdf", offset: 200 }],
    ["session_checkpoint", { action: "recall", query: "rivets" }, { action: "recall", query: "washers" }],
    ["session_checkpoint", { action: "recall", ref: "one" }, { action: "recall", ref: "two" }],
    ["session_checkpoint", { action: "read_facts" }, { action: "read_facts", offset: 1 }],
  ] as const;
  for (const [tool, first, next] of searches) {
    const stall = new ReadStall();
    for (let turn = 0; turn < 3; turn++) {
      stall.observe(tool, first, unchanged);
      stall.completedCompaction();
    }
    assert.equal(stall.offerRecovery(), true, tool);
    stall.observe(tool, next, unchanged);
    assert.equal(stall.shouldStop(), false, tool + " " + JSON.stringify(next));
  }
});

test("key order, unordered search scopes, and equivalent defaults remain repeatable", () => {
  const same = { content: [{ type: "text", text: "No matches." }] };
  const stall = new ReadStall();
  for (let turn = 0; turn < 3; turn++) {
    stall.observe("search", { query: "rivets", scopes: ["workspace", "project"] }, same);
    stall.completedCompaction();
  }
  assert.equal(stall.offerRecovery(), true);
  stall.observe("search", { mode: "auto", scopes: ["project", "workspace", "workspace"], query: "rivets" }, same);
  assert.equal(stall.shouldStop(), true);
});
