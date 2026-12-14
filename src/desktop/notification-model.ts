import type { SessionMetadata, TranscriptItem } from "../domain/runtime.js";
import type { KernelState } from "../kernel/state.js";
import type { NotificationRecord } from "../notifications/notification-service.js";
import type { EventEnvelope } from "../protocol/schema.js";

/** The destination is resolved from authoritative state, never from popup IPC. */
export function notificationSession(record: NotificationRecord, state: KernelState): string | undefined {
  const id = record.target.kind === "session" ? record.target.sessionId
    : record.source.kind === "agent" ? record.source.sessionId : record.source.sessionId ?? `run:${record.source.runId}`;
  return Object.hasOwn(state.sessions, id) ? id : undefined;
}

export function shouldPresentNotification(workspaceActive: boolean, selectedSessionId: string | undefined, destination: string | undefined): boolean {
  return !workspaceActive || (destination !== undefined && selectedSessionId !== undefined && destination !== selectedSessionId);
}

const PREVIEW_LENGTH = 512;

export function notificationPreview(body: unknown): string | undefined {
  if (typeof body !== "string") return undefined;
  const text = body.trim();
  if (!text) return undefined;
  if (text.length <= PREVIEW_LENGTH) return text;
  const prefix = text.slice(0, PREVIEW_LENGTH - 1);
  // Leave room for the ellipsis without splitting a UTF-16 surrogate pair.
  const last = prefix.charCodeAt(prefix.length - 1);
  return (last >= 0xd800 && last <= 0xdbff ? prefix.slice(0, -1) : prefix).trimEnd() + "…";
}

/** First connection is a baseline; subsequent snapshots recover missed notifications. */
export class NotificationFeed {
  readonly #seen = new Set<string>();
  #initialized = false;

  accept(records: readonly NotificationRecord[], liveId?: string): NotificationRecord[] {
    const fresh = records.filter((record) => !this.#seen.has(record.id));
    for (const record of records) this.#seen.add(record.id);
    // The daemon retains 200 records. Keep a wider bounded replay guard.
    while (this.#seen.size > 2_000) this.#seen.delete(this.#seen.values().next().value!);
    if (!this.#initialized) {
      this.#initialized = true;
      // The bridge can forward a live event just before the initial snapshot.
      return fresh.filter((record) => record.id === liveId);
    }
    return fresh;
  }
}

/** Tracks replies observed during this connection. Explicit agent notices take precedence. */
export class ReplyCompletionFeed {
  readonly #running = new Map<string, { reply?: string; notified: boolean }>();

  noteNotifications(records: readonly NotificationRecord[]): void {
    for (const record of records) {
      if (record.source.kind !== "agent") continue;
      const run = this.#running.get(record.source.sessionId);
      if (run) run.notified = true;
    }
  }

  reset(): void { this.#running.clear(); }

  accept(event: EventEnvelope): { sessionId: string; body: string } | undefined {
    // DaemonBridge validates runtime events before forwarding them.
    const { sessionId, session, item, aborted } = event.payload as {
      sessionId?: string;
      session?: SessionMetadata;
      item?: TranscriptItem;
      aborted?: boolean;
    };
    if (!sessionId) return undefined;
    const run = this.#running.get(sessionId);
    switch (event.type) {
      case "run.started":
        if (session?.rootSession) this.#running.set(sessionId, { notified: false });
        break;
      case "transcript.item.finished":
        if (run) {
          if (item?.role === "assistant" && item.status === "complete" && !item.toolCalls?.length) {
            run.reply = notificationPreview(item.text) ?? "";
          } else {
            delete run.reply;
          }
        }
        break;
      case "compaction.completed":
        if (run && aborted) delete run.reply;
        break;
      case "runtime.error":
      case "session.closed":
      case "session.replaced":
        this.#running.delete(sessionId);
        break;
      case "run.settled":
        this.#running.delete(sessionId);
        if (run?.reply !== undefined && !run.notified && session?.status === "idle") return { sessionId, body: run.reply };
        break;
    }
    return undefined;
  }
}

export function notificationBounds(area: { x: number; y: number; width: number; height: number }): {
  x: number; y: number; width: number; height: number;
} {
  const margin = 16;
  const width = Math.min(432, area.width - margin * 2);
  const height = Math.min(292, area.height - margin * 2);
  return { x: area.x + area.width - width - margin, y: area.y + area.height - height - margin, width, height };
}
