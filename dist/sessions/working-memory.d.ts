import { type ReadSessionFacts } from "./session-facts.js";
export declare const SESSION_PROGRESS_MAX_CHARS = 3000;
export declare const SESSION_FACT_STORAGE_BYTES = 12000;
declare const PROGRESS_SIZE_LIMIT: {
    utf16: number;
    bytes: number;
    units: number;
};
declare const PROGRESS_CLEAR = ".progress-clear";
type SavedCheckpoint = {
    digest: string;
    revisionHash?: string;
};
type ProgressAction = "append" | "replace" | "replace_facts";
type ProjectableProgressWrite = {
    parent: string;
    action: "append" | "replace";
};
type ProgressSize = typeof PROGRESS_SIZE_LIMIT;
type ProgressCapacity = Record<ProgressAction, ProgressSize>;
export interface SessionProgress {
    revision: string;
    text: string;
    facts?: string;
    factsIssue?: "malformed";
    factsIncomplete?: true;
    capacity?: ProgressCapacity;
    cleared?: true;
    updatedAt?: string;
}
export interface WorkingMemorySnapshot {
    checkpoint: string;
    checkpointId: string | undefined;
    checkpointRevision?: string | null;
    checkpointDigest?: string;
    checkpointUpdatedAt?: string;
    notes: string;
    notesUpdatedAt?: string;
    progress?: SessionProgress;
    progressWrite?: ProjectableProgressWrite;
    progressClearRevision?: string;
    readIssues: readonly ("directory" | "checkpoint.md" | "notes.md" | "progress.md" | typeof PROGRESS_CLEAR)[];
}
export declare class SessionWorkingMemory {
    #private;
    readonly directory: string;
    readonly identity: string;
    private constructor();
    /** Tie memory to the canonical transcript, including each incarnation of main. */
    static forTranscript(sessionFile: string, sessionsRoot: string, requireCanonicalPath?: boolean): Promise<SessionWorkingMemory>;
    initializeNotes(): Promise<void>;
    readInterruptedRequests(): Promise<{
        text: string;
        revision: string;
    } | undefined>;
    writeInterruptedRequests(content: string, expectedRevision: string | null): Promise<void>;
    load(): Promise<WorkingMemorySnapshot>;
    readProgress(includeCapacity?: boolean): Promise<SessionProgress>;
    readFacts(options: ReadSessionFacts): Promise<{
        status: string;
        revision: string;
        total?: never;
        records?: never;
        nextOffset?: never;
    } | {
        nextOffset: number | null;
        omitted?: string;
        status: string;
        revision: string;
        ref: string;
        offset: number;
        text: string;
        total?: never;
        records?: never;
    } | {
        status: string;
        revision: string;
        total: number;
        records: ({
            ref: string;
            text: string;
        } | {
            ref: string;
            openByRef: boolean;
        })[];
        nextOffset: number | null;
    }>;
    editFact(expectedRevision: string, ref: string, text: string, signal?: AbortSignal): Promise<SessionProgress>;
    replaceProgress(expectedRevision: string, text: string, signal?: AbortSignal): Promise<SessionProgress>;
    clearProgress(expectedRevision: string, signal?: AbortSignal): Promise<SessionProgress>;
    replaceProgressFacts(expectedRevision: string, text: string, signal?: AbortSignal): Promise<SessionProgress>;
    appendProgress(text: string, signal?: AbortSignal): Promise<SessionProgress & {
        added: boolean;
    }>;
    /** Returns the saved digest and confirmed revision, if still readable after the write. */
    saveCheckpoint(compactionId: string, summary: string, previous: string, expectedRevision: string | null): Promise<SavedCheckpoint | undefined>;
    remove(): Promise<void>;
}
export declare function checkpointRevisionHash(revision: string): string;
export declare function boundCheckpoint(text: string): string;
export declare function boundCheckpointContext(checkpoint: string, label: string, reserveEvidence: boolean): string;
export declare function boundEvidenceContext(excerpts: string): string;
export {};
//# sourceMappingURL=working-memory.d.ts.map