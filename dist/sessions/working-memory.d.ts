export declare const SESSION_PROGRESS_MAX_CHARS = 3000;
export interface SessionProgress {
    revision: string;
    text: string;
    cleared?: true;
    updatedAt?: string;
}
export interface WorkingMemorySnapshot {
    checkpoint: string;
    checkpointId: string | undefined;
    checkpointUpdatedAt?: string;
    notes: string;
    notesUpdatedAt?: string;
    progress?: SessionProgress;
    readIssues: readonly ("directory" | "checkpoint.md" | "notes.md" | "progress.md")[];
}
export declare class SessionWorkingMemory {
    #private;
    readonly directory: string;
    readonly identity: string;
    private constructor();
    /** Tie memory to the canonical transcript, including each incarnation of main. */
    static forTranscript(sessionFile: string, sessionsRoot: string): Promise<SessionWorkingMemory>;
    initializeNotes(): Promise<void>;
    load(): Promise<WorkingMemorySnapshot>;
    readProgress(): Promise<SessionProgress>;
    replaceProgress(expectedRevision: string, text: string, signal?: AbortSignal): Promise<SessionProgress>;
    saveCheckpoint(compactionId: string, summary: string, previous: string): Promise<void>;
    remove(): Promise<void>;
}
export declare function boundCheckpoint(text: string): string;
export declare function fitCheckpointContext(checkpoint: string, label: string, evidence: string): {
    checkpoint: string;
    evidence: string;
};
//# sourceMappingURL=working-memory.d.ts.map