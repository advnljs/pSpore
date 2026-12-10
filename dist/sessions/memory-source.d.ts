export declare function recordingSessionId(sessionId: string, entryId?: string): string | undefined;
export interface SessionMemorySource {
    sessionFile: string;
    line: number;
    role: "session" | "user";
}
/** Operator-only lookup. Reads session metadata and emits a location, never transcript content. */
export declare function locateSessionMemorySource(sessionsRoot: string, source: string): Promise<SessionMemorySource | undefined>;
//# sourceMappingURL=memory-source.d.ts.map