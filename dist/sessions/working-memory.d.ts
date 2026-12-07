export interface WorkingMemorySnapshot {
    checkpoint: string;
    checkpointId: string | undefined;
    notes: string;
    readIssues: readonly ("directory" | "checkpoint.md" | "notes.md")[];
}
export declare class SessionWorkingMemory {
    #private;
    readonly directory: string;
    readonly identity: string;
    private constructor();
    /** Tie memory to the canonical transcript, including each incarnation of main. */
    static forTranscript(sessionFile: string, sessionsRoot: string): Promise<SessionWorkingMemory>;
    load(): Promise<WorkingMemorySnapshot>;
    saveCheckpoint(compactionId: string, summary: string, previous: string): Promise<void>;
    remove(): Promise<void>;
}
export declare function boundCheckpoint(text: string): string;
//# sourceMappingURL=working-memory.d.ts.map