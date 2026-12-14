import type { JobDefinition } from "./types.js";
export declare class JobStore {
    #private;
    constructor(options: {
        jobsDirectory: string;
        workspaceRoot: string;
    });
    loadAll(onInvalidJob?: (error: Error) => void, onNotice?: (message: string) => void): Promise<JobDefinition[]>;
    put(value: unknown, expectedSha256: string | null): Promise<JobDefinition>;
}
/** Windows PowerShell emits BOM-marked UTF-8 or UTF-16, depending on the writer. */
export declare function decodeJobSource(content: Buffer): unknown;
export interface ParseJobOptions {
    /**
     * The definition comes from a job file already on disk rather than a new write. Such a
     * file may predate the token minimum of agent jobs. It still loads: a budget with a
     * token limit below the minimum is treated as left out, and `onNotice` says so.
     */
    stored?: boolean;
    onNotice?: (message: string) => void;
}
export declare function parseJob(value: unknown, expectedId: string, workspaceRoot: string, options?: ParseJobOptions): Promise<JobDefinition>;
//# sourceMappingURL=job-store.d.ts.map