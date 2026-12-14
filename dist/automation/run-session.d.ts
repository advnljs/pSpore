import type { RunRecord } from "./types.js";
/**
 * The root session an agent run of a scheduled job works in. Each run gets its own
 * session, which stays listed for the user once the run ends. Runs without a job,
 * such as the BOOT checklist, and command jobs have none.
 */
export declare function runSessionId(run: Pick<RunRecord, "id" | "jobId" | "activity">): string | undefined;
//# sourceMappingURL=run-session.d.ts.map