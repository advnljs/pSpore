import type { RootSessionMetadata, RootSessionTitleSource, ScheduledSessionOrigin } from "../domain/runtime.js";
export interface RootSessionRecord extends Omit<RootSessionMetadata, "scheduled"> {
    id: string;
    sessionFile: string;
    cwd: string;
    titleSource: RootSessionTitleSource;
    /**
     * A scheduled job's run opened this session. `replied` is set once the user sends
     * it a message: the conversation is then theirs, and retention never removes it.
     */
    scheduled?: ScheduledSessionOrigin & {
        replied?: true;
    };
}
export interface SessionCatalogOptions {
    path: string;
    sessionsRoot: string;
    workspaceId: string;
    cwd: string;
    clock?: () => Date;
}
export declare class SessionCatalog {
    #private;
    private constructor();
    static open(options: SessionCatalogOptions): Promise<SessionCatalog>;
    list(): RootSessionRecord[];
    get(id: string): RootSessionRecord | undefined;
    idle(): Promise<void>;
    add(input: {
        id: string;
        sessionFile: string;
        cwd: string;
        title?: string;
        scheduled?: ScheduledSessionOrigin;
    }): Promise<RootSessionRecord>;
    initializeNotes(id: string): Promise<string | undefined>;
    /**
     * Forgets a root session and deletes the transcript it owns.
     *
     * The stored path is re-resolved against the sessions root before anything is
     * unlinked, so a catalog entry that points outside the root loses its record
     * without the filesystem being touched. Deleting is the point of the command,
     * so a transcript that is already gone is not an error.
     */
    remove(id: string): Promise<{
        record: RootSessionRecord;
        transcriptRemoved: boolean;
    } | undefined>;
    removeChildTranscript(path: string): Promise<void>;
    touch(id: string, options?: {
        prompt?: string;
        sessionFile?: string;
    }): Promise<RootSessionRecord | undefined>;
    updateMetadata(id: string, change: {
        title: string;
        source: "user" | "compaction";
    } | {
        pinned: boolean;
    } | {
        contextWindow: number | null;
    }): Promise<RootSessionRecord | undefined>;
    resolveTranscript(path: string): Promise<string>;
}
//# sourceMappingURL=session-catalog.d.ts.map