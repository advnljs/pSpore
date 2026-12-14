import assert from "node:assert/strict";
import test from "node:test";
import type { TranscriptItem } from "../../src/domain/runtime.js";
import { initialKernelState } from "../../src/kernel/state.js";
import type { NotificationRecord } from "../../src/notifications/notification-service.js";
import { toEventEnvelope } from "../../src/protocol/schema.js";
import { NotificationFeed, ReplyCompletionFeed, notificationBounds, notificationPreview, notificationSession, shouldPresentNotification } from "../../src/desktop/notification-model.js";
import { createDesktopSmokeState } from "../../src/desktop/smoke-fixture.js";
import { DesktopStore } from "../../src/desktop/renderer/store.js";

const notification = (id: string): NotificationRecord => ({ version: 1, id, ts: new Date().toISOString(),
  level: "info", title: "Update", body: "Ready", source: { kind: "agent", sessionId: "main" }, target: { kind: "local-notification" } });

test("notification feed skips initial history and deduplicates replay while recovering offline arrivals", () => {
  const feed = new NotificationFeed();
  const old = notification("old");
  const first = notification("first");
  const offline = notification("offline");
  assert.deepEqual(feed.accept([old]), []);
  assert.deepEqual(feed.accept([old, first]), [first]);
  assert.deepEqual(feed.accept([old, first]), []);
  assert.deepEqual(feed.accept([old, first, offline]), [offline]);
  assert.deepEqual(feed.accept([old]), []);
  assert.deepEqual(feed.accept([old, first, offline]), []);
});

test("a live notification before the initial bridge snapshot is not folded into history", () => {
  const feed = new NotificationFeed();
  const live = notification("live");
  const snapshot = [notification("old"), live];
  assert.deepEqual(feed.accept(snapshot, live.id), [live]);
  assert.deepEqual(feed.accept(snapshot), []);
});

test("an active workspace suppresses only its current session and notices without a destination", () => {
  assert.equal(shouldPresentNotification(true, "one", "one"), false);
  assert.equal(shouldPresentNotification(true, "one", "two"), true);
  assert.equal(shouldPresentNotification(true, "one", undefined), false);
  assert.equal(shouldPresentNotification(false, "one", "one"), true);
  assert.equal(shouldPresentNotification(false, "one", "two"), true);
  assert.equal(shouldPresentNotification(false, "one", undefined), true);
});

test("a normal root reply produces one completion after the run settles", () => {
  const { feed, event, item } = replyFixture();
  assert.equal(feed.accept(event("run.started")), undefined);
  assert.equal(feed.accept(event("transcript.item.finished", { item })), undefined);
  feed.noteNotifications([{ ...notification("other"), source: { kind: "agent", sessionId: "other" } }]);
  assert.deepEqual(feed.accept(event("run.settled")), { sessionId: "main", body: item.text });
  assert.equal(feed.accept(event("run.settled")), undefined);
});

test("a tool notice replaces the automatic completion for only its own run", () => {
  const { feed, event, item } = replyFixture();
  feed.accept(event("run.started"));
  feed.noteNotifications([notification("explicit")]);
  feed.accept(event("transcript.item.finished", { item }));
  assert.equal(feed.accept(event("run.settled")), undefined);
  feed.accept(event("run.started"));
  feed.accept(event("transcript.item.finished", { item }));
  assert.deepEqual(feed.accept(event("run.settled")), { sessionId: "main", body: item.text });
});

test("aborted, failed, tool-only, internal and historical runs do not produce replies", () => {
  const { feed, event, item } = replyFixture();
  for (const incomplete of [
    { ...item, status: "aborted" },
    { ...item, status: "error" },
    { ...item, toolCalls: [{ id: "tool-call", name: "read", input: "{}" }] },
  ]) {
    feed.accept(event("run.started"));
    feed.accept(event("transcript.item.finished", { item: incomplete }));
    assert.equal(feed.accept(event("run.settled")), undefined);
  }
  feed.accept(event("run.started", { session: { sessionId: "main" } }));
  feed.accept(event("transcript.item.finished", { item }));
  assert.equal(feed.accept(event("run.settled")), undefined);

  feed.accept(event("run.started"));
  feed.accept(event("transcript.item.finished", { item }));
  feed.reset();
  assert.equal(feed.accept(event("run.settled")), undefined);
});

test("reply previews use only the final assistant text, with an empty body for a successful blank reply", () => {
  const { feed, event, item } = replyFixture();
  feed.accept(event("run.started"));
  feed.accept(event("transcript.item.finished", { item: { ...item, text: "Previous update" } }));
  feed.accept(event("transcript.item.finished", { item: {
    ...item, text: "Final result\nAnother detail", thinking: "Private reasoning",
  } }));
  assert.deepEqual(feed.accept(event("run.settled")), { sessionId: "main", body: "Final result\nAnother detail" });

  feed.accept(event("run.started"));
  feed.accept(event("transcript.item.finished", { item: { ...item, text: " \n ", thinking: "Private reasoning" } }));
  assert.deepEqual(feed.accept(event("run.settled")), { sessionId: "main", body: "" });
});

test("notification previews discard surrounding blank lines and shorten long text at a Unicode boundary", () => {
  assert.equal(notificationPreview("\n\n\n  \nResult\nCompleted.\n  "), "Result\nCompleted.");
  assert.equal(notificationPreview(undefined), undefined);
  assert.equal(notificationPreview(" \t\n "), undefined);
  const prefix = "中".repeat(510);
  assert.equal(notificationPreview(prefix + "😀 and more"), prefix + "…");
});

function replyFixture() {
  const ts = "2026-12-01T00:00:00Z";
  const item: TranscriptItem = { role: "assistant", text: "The work is ready.", status: "complete", id: "reply", ts };
  const session = { sessionId: "main", status: "idle", rootSession: { title: "Main", createdAt: ts, updatedAt: ts } };
  let seq = 0;
  const event = (type: string, extra = {}) =>
    toEventEnvelope({ id: String(++seq), ts, durable: true, type, payload: { sessionId: "main", session, ...extra } }, "stream", seq);
  return { feed: new ReplyCompletionFeed(), event, item };
}

test("notification route prioritizes explicit target, then agent/run source, and never guesses a missing session", () => {
  const state = createDesktopSmokeState(initialKernelState(), false);
  const main = state.sessions["main"]!;
  state.sessions = { ...state.sessions, other: { ...main, sessionId: "other" }, "run:job-1": { ...main, sessionId: "run:job-1" } };
  const record = notification("n");
  assert.equal(notificationSession(record, state), "main");
  record.target = { kind: "session", sessionId: "other" };
  assert.equal(notificationSession(record, state), "other");
  assert.equal(notificationSession(record, { ...state, sessions: { main } }), undefined);
  record.target = { kind: "local-notification" };
  record.source = { kind: "run", runId: "job-1" };
  assert.equal(notificationSession(record, state), "run:job-1");
  // A scheduled run reports into the session it opened, and only while that session exists.
  record.source = { kind: "run", runId: "job-2", sessionId: "session-run-job-2" };
  assert.equal(notificationSession(record, state), undefined);
  state.sessions = { ...state.sessions, "session-run-job-2": { ...main, sessionId: "session-run-job-2" } };
  assert.equal(notificationSession(record, state), "session-run-job-2");
  record.source = { kind: "agent", sessionId: "__proto__" };
  assert.equal(notificationSession(record, state), undefined);
});

test("notification navigation uses an existing session and safely ignores deleted targets", () => {
  const store = new DesktopStore();
  const state = createDesktopSmokeState(initialKernelState(), false);
  state.sessions = { ...state.sessions, destination: { ...state.sessions["main"]!, sessionId: "destination" } };
  store.applyFrame({ version: 1, kind: "snapshot", snapshot: state, cursors: {} });
  store.applyFrame({ version: 1, kind: "notification.open", sessionId: "destination" });
  assert.equal(store.snapshot().selectedSessionId, "destination");
  store.applyFrame({ version: 1, kind: "notification.open", sessionId: "deleted" });
  assert.equal(store.snapshot().selectedSessionId, "destination");
  store.applyFrame({ version: 1, kind: "event", event: toEventEnvelope({
    id: "removed", ts: notification("removed").ts, durable: true, type: "session.closed", payload: { sessionId: "destination" },
  }, "stream", 1) });
  assert.equal(store.snapshot().selectedSessionId, "main");
});

test("notification placement uses work area including taskbar and negative monitor origins", () => {
  assert.deepEqual(notificationBounds({ x: 0, y: 0, width: 1920, height: 1040 }), { x: 1472, y: 732, width: 432, height: 292 });
  assert.deepEqual(notificationBounds({ x: -1920, y: -200, width: 1920, height: 1080 }), { x: -448, y: 572, width: 432, height: 292 });
});
