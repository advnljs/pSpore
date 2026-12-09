import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { initialKernelState, type KernelState } from "../../src/kernel/state.js";
import { boundPublishedValue, MAX_PUBLISHED_VALUE_CHARS, measurePublishedValue } from "../../src/protocol/limits.js";
import {
  boundSnapshotTranscripts,
  boundTranscriptWindow,
  MAX_SNAPSHOT_TRANSCRIPT_CHARS,
} from "../../src/protocol/transcript-budget.js";
import { applyTranscriptPage, initialProtocolUiState, missingHistoryPage } from "../../src/ui/shared/protocol-state.js";
import type { RuntimeMessage, SessionView } from "../../src/domain/runtime.js";

function session(id: string, messages: RuntimeMessage[], messageOffset = 0): SessionView {
  return {
    sessionId: id,
    upstreamSessionId: `upstream-${id}`,
    cwd: "/home/user",
    status: "idle",
    thinking: "off",
    messages,
    messageCount: messageOffset + messages.length,
    messageOffset,
    queue: { steering: [], followUp: [] },
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, costUsd: 0 },
  };
}

function chat(count: number, toolText: string, plainText = "y".repeat(800)): RuntimeMessage[] {
  return Array.from({ length: count }, (_, index) => ({
    role: index % 3 === 2 ? "toolResult" : index % 3 === 0 ? "user" : "assistant",
    text: index % 3 === 2 ? toolText : `${index}:${plainText}`,
  }));
}

/**
 * A home like the one that reported blank conversations: 134 sessions restored
 * oldest first, every tenth one heavy with long tool output, 30 MB in all.
 */
function crowdedState(): KernelState {
  const sessions: Record<string, SessionView> = {};
  for (let index = 0; index < 134; index += 1) {
    const heavy = index % 10 === 0;
    sessions[`session-${index}`] = session(`session-${index}`, chat(heavy ? 200 : 40, heavy ? "x".repeat(30_000) : "short"), heavy ? 43 : 0);
  }
  return {
    ...initialKernelState(),
    revision: 9,
    daemon: { phase: "ready" },
    sessions,
    notifications: [{
      version: 1,
      id: "n-1",
      ts: "2026-12-09T00:00:00.000Z",
      level: "info",
      title: "done",
      body: "",
      source: { kind: "agent", sessionId: "session-0" },
      target: { kind: "session", sessionId: "session-0" },
    }],
  };
}

describe("transcript budget", () => {
  test("a crowded snapshot keeps every session's window honest instead of emptying the later ones", () => {
    const state = crowdedState();
    // The failure being fixed: the generic bound spends the budget in restore
    // order and leaves later sessions empty at offset 0.
    const naive = boundPublishedValue(state);
    const starved = Object.values(naive.sessions).filter((view) => view.messages.length === 0 && view.messageOffset === 0);
    assert.ok(starved.length > 50, `the generic bound alone starves sessions (${starved.length})`);

    const shared = boundSnapshotTranscripts(state);
    for (const [id, view] of Object.entries(shared.sessions)) {
      const original = state.sessions[id]!;
      assert.equal(view.messageOffset + view.messages.length, original.messageCount, `${id} still ends where its transcript ends`);
      assert.deepEqual(view.messages, original.messages.slice(original.messages.length - view.messages.length), `${id} keeps its newest messages`);
    }
    const light = Object.values(shared.sessions).filter((view) => !view.sessionId.endsWith("0"));
    assert.ok(light.every((view) => view.messages.length === 40), "short conversations are kept whole");
    assert.ok(Object.values(shared.sessions).every((view) => view.messages.length > 0), "no session is left without a tail here");
    const spent = Object.values(shared.sessions).reduce((total, view) => total + measurePublishedValue(view.messages).cost, 0);
    assert.ok(spent <= MAX_SNAPSHOT_TRANSCRIPT_CHARS, `transcripts stay inside their share (${spent})`);

    // What reaches the wire: the whole-value bound now has nothing to cut.
    const published = boundPublishedValue(shared);
    for (const [id, view] of Object.entries(published.sessions)) {
      assert.equal(view.messages, shared.sessions[id]!.messages, `${id} is not trimmed a second time`);
    }
    assert.equal(published.notifications.length, 1, "other collections keep their share of the budget");
    assert.ok(JSON.stringify(published).length <= MAX_PUBLISHED_VALUE_CHARS);
  });

  test("leaves a snapshot that fits untouched", () => {
    const state = { ...initialKernelState(), sessions: { a: session("a", chat(9, "tool")) } };
    assert.equal(boundSnapshotTranscripts(state), state);
  });

  test("a session given no room keeps none of its messages and says where its history ends", () => {
    const state = { sessions: { a: session("a", chat(30, "x".repeat(10_000)), 5), b: session("b", chat(30, "x".repeat(10_000))) } };
    const shared = boundSnapshotTranscripts(state, 1_000);
    assert.deepEqual(shared.sessions.a.messages, []);
    assert.equal(shared.sessions.a.messageOffset, 35);
    assert.equal(shared.sessions.b.messageOffset, 30);
  });

  test("a view or page keeps at least its newest message and moves its offset past what it drops", () => {
    const view = session("a", chat(12, "x".repeat(20_000)), 100);
    const bounded = boundTranscriptWindow(view, 50_000);
    assert.ok(bounded.messages.length > 0 && bounded.messages.length < 12);
    assert.equal(bounded.messageOffset + bounded.messages.length, 112);
    assert.equal(bounded.messages.at(-1), view.messages.at(-1));

    const single = boundTranscriptWindow({ messageOffset: 0, messages: [{ role: "toolResult", text: "x".repeat(60_000) }] }, 10);
    assert.equal(single.messages.length, 1, "a page that came back empty could never make progress");
    assert.equal(boundTranscriptWindow(view), view, "a window inside the budget is returned as it was");
  });
});

describe("history a client is missing", () => {
  test("asks for the page before the oldest message held, or for the tail of an empty window", () => {
    assert.deepEqual(missingHistoryPage(session("a", chat(5, "t"), 450), 200), { from: 250, limit: 200 });
    assert.deepEqual(missingHistoryPage(session("a", chat(5, "t"), 120), 200), { from: 0, limit: 120 });
    assert.equal(missingHistoryPage(session("a", chat(5, "t")), 200), undefined);
    assert.equal(missingHistoryPage(session("a", []), 200), undefined, "a new session has nothing to fetch");
    // A session the daemon shared out with no room: offset at the end.
    assert.deepEqual(missingHistoryPage(session("a", [], 243), 200), { from: 43, limit: 200 });
    // What an older daemon published: no messages, offset 0, but a count.
    assert.deepEqual(missingHistoryPage({ messageOffset: 0, messageCount: 243, messages: [] }, 200), { from: 43, limit: 200 });
    assert.equal(missingHistoryPage(undefined, 200), undefined);
  });

  test("an empty window takes a tail page as its messages, and still refuses a page that leaves a hole", () => {
    const tail = chat(200, "t");
    const starved = { ...session("a", [], 0), messageCount: 243 };
    const state = { ...initialProtocolUiState(), kernel: { ...initialKernelState(), sessions: { a: starved } } };

    const recovered = applyTranscriptPage(state, { sessionId: "a", from: 43, count: 243, messages: tail });
    assert.equal(recovered.kernel.sessions["a"]?.messageOffset, 43);
    assert.equal(recovered.kernel.sessions["a"]?.messages.length, 200);

    const middle = applyTranscriptPage(state, { sessionId: "a", from: 0, count: 243, messages: tail });
    assert.equal(middle, state, "a page short of the end is not the tail");
    assert.equal(applyTranscriptPage(state, { sessionId: "a", from: 243, count: 243, messages: [] }), state);

    // The ordinary path is unchanged: older pages join in front.
    const older = applyTranscriptPage(recovered, { sessionId: "a", from: 0, count: 243, messages: chat(43, "o") });
    assert.equal(older.kernel.sessions["a"]?.messageOffset, 0);
    assert.equal(older.kernel.sessions["a"]?.messages.length, 243);
  });
});
