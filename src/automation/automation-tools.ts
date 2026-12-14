import { defineTool, type ToolDefinition } from "../pi/define-tool.js";
import { Type } from "typebox";

import type { AutomationControl } from "../application/agent-application.js";
import { describeAgentJobBudgetRules } from "./run-budget.js";
import type { JobDefinition } from "./types.js";

const parameters = Type.Object(
  {
    action: Type.Union([Type.Literal("list"), Type.Literal("put")]),
    job: Type.Optional(Type.Unknown({
      description: 'For put: {version:1,id,enabled,schedule:{cron,timezone},cwd,policyRef,concurrency,misfire,timeoutMs,budget?,delivery,kind,payload}. '
        + 'Use a five-field cron and an IANA timezone, cwd "." for the workspace, and policyRef "default". '
        + 'Use concurrency "forbid", "replace" or "allow", and misfire "skip" or "run_once". '
        + 'budget is optional. When set, give maxTurns, maxToolCalls, maxInputTokens, maxOutputTokens and maxChildren (0 disables child agents). '
        + `${describeAgentJobBudgetRules()} `
        + 'Delivery: {kind:"local-notification"}, {kind:"session",sessionId} or {kind:"none"}. '
        + 'For kind "agent" use payload {prompt}; for kind "command" use payload {command} in the local shell syntax.',
    })),
    expectedSha256: Type.Optional(Type.Union([Type.Null(), Type.String({ minLength: 64, maxLength: 64 })])),
  },
  { additionalProperties: false },
);

export function createAutomationTools(control: () => AutomationControl): readonly ToolDefinition[] {
  return [
    defineTool<typeof parameters, { jobs?: JobDefinition[]; job?: JobDefinition }>({
      name: "schedule",
      label: "Schedule",
      description:
        "List or atomically create/update pSpore scheduled jobs on this machine, including Windows. List first; use expectedSha256 null for a new job or the listed source hash for an update.",
      parameters,
      executionMode: "sequential",
      execute: async (_toolCallId, params, signal) => {
        if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error("Schedule operation aborted");
        if (params.action === "list") {
          if (params.job !== undefined || params.expectedSha256 !== undefined) {
            throw new Error("schedule list does not accept job or expectedSha256");
          }
          const jobs = control().listJobs();
          return { content: [{ type: "text", text: JSON.stringify(jobs, null, 2) }], details: { jobs } };
        }
        if (params.job === undefined || params.expectedSha256 === undefined) {
          throw new Error("schedule put requires job and expectedSha256 (null for create)");
        }
        const job = await control().putJob(params.job, params.expectedSha256);
        return { content: [{ type: "text", text: JSON.stringify(job, null, 2) }], details: { job } };
      },
    }),
  ];
}
