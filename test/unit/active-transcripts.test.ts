import assert from "node:assert/strict";
import test from "node:test";

import { createDesktopSmokeState } from "../../src/desktop/smoke-fixture.js";
import { initialKernelState } from "../../src/kernel/state.js";
import {
  ActiveTranscripts,
  appendActiveTranscriptText,
  MAX_ACTIVE_TRANSCRIPT_CHARS,
  MAX_ACTIVE_TRANSCRIPTS,
} from "../../src/protocol/active-transcripts.js";

test("live transcript buffers keep a bounded Unicode-safe tail", () => {
  const incoming = "😀" + "x".repeat(MAX_ACTIVE_TRANSCRIPT_CHARS - 2);
  const capped = appendActiveTranscriptText("earlier ", incoming);
  assert.equal(capped, "…" + "x".repeat(MAX_ACTIVE_TRANSCRIPT_CHARS - 2));
  assert.ok(appendActiveTranscriptText(capped, " latest").endsWith(" latest"));
});

test("active transcripts isolate sessions and items, and evict when channels settle", () => {
  const active = new ActiveTranscripts();
  const state = createDesktopSmokeState(initialKernelState(), false);
  const running = { ...state.sessions["main"]!, status: "running" as const };
  const sessions = Object.fromEntries(Array.from({ length: MAX_ACTIVE_TRANSCRIPTS + 1 }, (_, index) =>
    [`session-${index}`, { ...running, sessionId: `session-${index}` }]));
  const publish = (sessionId: string, itemId: string, delta: string, kind = "text") =>
    active.accept({ type: "transcript.delta", payload: { sessionId, itemId, delta, kind } });
  for (const sessionId of Object.keys(sessions)) publish(sessionId, "item", sessionId);
  assert.equal(active.snapshot(sessions).length, MAX_ACTIVE_TRANSCRIPTS);
  assert.equal(active.snapshot(sessions).some(({ sessionId }) => sessionId === "session-0"), false);

  publish("session-1", "item", "private thinking", "thinking");
  publish("session-1", "next-item", "Next answer");
  assert.deepEqual(active.snapshot(sessions).at(-1), {
    sessionId: "session-1", itemId: "next-item", text: "Next answer", thinking: "",
  });
  active.accept({ type: "transcript.item.finished", payload: { sessionId: "session-1" } });
  active.accept({ type: "session.closed", payload: { sessionId: "session-2" } });
  assert.equal(active.snapshot(sessions).some(({ sessionId }) => ["session-1", "session-2"].includes(sessionId)), false);
  assert.deepEqual(active.snapshot({}), []);
});
