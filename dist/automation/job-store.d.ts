import type { JobDefinition } from "./types.js";
export declare class JobStore {
    #private;
    constructor(options: {
        jobsDirectory: string;
        workspaceRoot: string;
    });
    loadAll(onInvalidJob?: (error: Error) => void): Promise<JobDefinition[]>;
    put(value: unknown, expectedSha256: string | null): Promise<JobDefinition>;
}
/** Windows PowerShell emits BOM-marked UTF-8 or UTF-16, depending on the writer. */
export declare function decodeJobSource(content: Buffer): unknown;
export declare function parseJob(value: unknown, expectedId: string, workspaceRoot: string): Promise<JobDefinition>;
//# sourceMappingURL=job-store.d.ts.map