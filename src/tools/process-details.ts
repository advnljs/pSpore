import { Type } from "typebox";

import type { ToolAuthorizationResult } from "../domain/runtime.js";
import { defineTool } from "../pi/define-tool.js";
import type { LinuxProcessDiagnosticsResult } from "../shell/linux-process-diagnostics.js";
import type { WindowsProcessDiagnosticsResult } from "../shell/windows-process-diagnostics.js";

type Snapshot = LinuxProcessDiagnosticsResult | WindowsProcessDiagnosticsResult;
interface ProcessDiagnostics {
  query: (scope: "standard" | "administrator", signal?: AbortSignal) => Promise<Snapshot>;
  isFailure: (error: unknown) => error is Error & { code: string };
}

async function loadDiagnostics(platform: "linux" | "win32"): Promise<ProcessDiagnostics> {
  if (platform === "linux") {
    const { runLinuxProcessDiagnostics, LinuxProcessDiagnosticsError } = await import("../shell/linux-process-diagnostics.js");
    return { query: runLinuxProcessDiagnostics, isFailure: error => error instanceof LinuxProcessDiagnosticsError };
  }
  const { runWindowsProcessDiagnostics, WindowsProcessDiagnosticsError } = await import("../shell/windows-process-diagnostics.js");
  return { query: runWindowsProcessDiagnostics, isFailure: error => error instanceof WindowsProcessDiagnosticsError };
}

const parameters = Type.Object({
  requireImagePaths: Type.Optional(Type.Boolean({
    description: "Set true if the user's task needs executable paths, including protected paths. Leave false for memory rankings. The system checks actual access before requesting consent.",
  })),
}, { additionalProperties: false });

function toolResult(details: Snapshot & { administratorRequest?: { code: string; message: string } }) {
  return { content: [{ type: "text" as const, text: JSON.stringify(details) }], details };
}

export function createProcessDetails(platform: "linux" | "win32", context: {
  currentUserCommand: () => string | undefined;
  approve: (id: string, deniedPids: readonly number[]) => Promise<ToolAuthorizationResult>;
}, load = loadDiagnostics) {
  let attemptedCommand: string | undefined;
  return defineTool({
    name: "process_details",
    label: "Process memory",
    description: "Return the ten local processes using the most resident memory, their PIDs, names, bytes and available executable paths. Missing paths do not affect the ranking.",
    parameters,
    executionMode: "sequential",
    execute: async (toolCallId, params, signal) => {
      const commandId = context.currentUserCommand();
      const adapter = await load(platform);
      const normal = await adapter.query("standard", signal);
      if (!params.requireImagePaths || normal.permissionDeniedPids.length === 0) return toolResult(normal);
      const partial = (code: string, message: string) => toolResult({ ...normal, administratorRequest: { code, message } });
      signal?.throwIfAborted();
      if (!commandId || context.currentUserCommand() !== commandId) {
        return partial("not-interactive", "An interactive user request is required to inspect protected image paths.");
      }
      if (attemptedCommand === commandId) return partial("already-attempted", "This user request has already had one administrator attempt.");
      attemptedCommand = commandId;
      const authorization = await context.approve(toolCallId, normal.permissionDeniedPids);
      signal?.throwIfAborted();
      if (authorization.decision !== "allow" || context.currentUserCommand() !== commandId) {
        return partial("not-approved", "The privileged query did not run. Report the available measurements.");
      }
      try {
        const inspected = await adapter.query("administrator", signal);
        const denied = new Set(normal.permissionDeniedPids);
        const processes = normal.processes.map(row => {
          if (!denied.has(row.pid)) return row;
          const match = inspected.processes.find(other => other.pid === row.pid && other.name === row.name);
          return match?.imagePath ? { ...row, imagePath: match.imagePath } : row;
        });
        const remaining = processes.filter(row => denied.has(row.pid) && !row.imagePath).map(row => row.pid);
        const result = { ...inspected, processes, permissionDeniedPids: remaining };
        return remaining.length ? toolResult({ ...result, administratorRequest: {
          code: "paths-unavailable", message: "Some paths from the original memory snapshot remain unavailable.",
        } }) : toolResult(result);
      } catch (error) {
        signal?.throwIfAborted();
        if (!adapter.isFailure(error)) throw error;
        return partial(error.code, error.message);
      }
    },
  });
}
