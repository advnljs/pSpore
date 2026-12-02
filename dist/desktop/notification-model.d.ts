import type { KernelState } from "../kernel/state.js";
import type { NotificationRecord } from "../notifications/notification-service.js";
import type { EventEnvelope } from "../protocol/schema.js";
/** The destination is resolved from authoritative state, never from popup IPC. */
export declare function notificationSession(record: NotificationRecord, state: KernelState): string | undefined;
export declare function shouldPresentNotification(workspaceActive: boolean, selectedSessionId: string | undefined, destination: string | undefined): boolean;
export declare function notificationPreview(body: unknown): string | undefined;
/** First connection is a baseline; subsequent snapshots recover missed notifications. */
export declare class NotificationFeed {
    #private;
    accept(records: readonly NotificationRecord[], liveId?: string): NotificationRecord[];
}
/** Tracks replies observed during this connection. Explicit agent notices take precedence. */
export declare class ReplyCompletionFeed {
    #private;
    noteNotifications(records: readonly NotificationRecord[]): void;
    reset(): void;
    accept(event: EventEnvelope): {
        sessionId: string;
        body: string;
    } | undefined;
}
export declare function notificationBounds(area: {
    x: number;
    y: number;
    width: number;
    height: number;
}): {
    x: number;
    y: number;
    width: number;
    height: number;
};
//# sourceMappingURL=notification-model.d.ts.map