import { createHash } from "node:crypto";

import type { RunRecord } from "./types.js";

const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

/**
 * The root session an agent run of a scheduled job works in. Each run gets its own
 * session, which stays listed for the user once the run ends. Runs without a job,
 * such as the BOOT checklist, and command jobs have none.
 */
export function runSessionId(run: Pick<RunRecord, "id" | "jobId" | "activity">): string | undefined {
  if (run.jobId === undefined || run.activity.kind !== "agent") return undefined;
  const id = `session-run-${run.id}`;
  if (id.length <= 128 && SESSION_ID.test(id)) return id;
  return `session-run-${createHash("sha256").update(run.id).digest("hex").slice(0, 32)}`;
}
