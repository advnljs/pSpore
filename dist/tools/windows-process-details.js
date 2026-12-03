import { Type } from "typebox";
import { defineTool } from "../pi/define-tool.js";
import { runWindowsProcessDiagnostics, WindowsProcessDiagnosticsError } from "../shell/windows-process-diagnostics.js";
const parameters = Type.Object({
    scope: Type.Optional(Type.Union([Type.Literal("standard"), Type.Literal("administrator")], {
        description: "Use standard first. Administrator is only for missing executable paths explicitly needed for the user's diagnosis.",
    })),
}, { additionalProperties: false });
export function createWindowsProcessDetails(currentUserInput) {
    return defineTool({
        name: "windows_process_details",
        label: "Windows process memory",
        description: "Return the ten local processes with the largest working sets, including PID, name, working-set bytes and available executable paths. Use standard for memory rankings. A one-time Windows administrator request can retry protected image paths.",
        parameters,
        executionMode: "sequential",
        execute: async (_toolCallId, params, signal) => {
            const elevated = params.scope === "administrator";
            if (elevated && !currentUserInput?.())
                throw new Error("Administrator diagnostics require a current interactive user request.");
            const normal = await runWindowsProcessDiagnostics("standard", signal);
            const missing = normal.processes.some(row => row.pid > 4 && !row.imagePath);
            if (elevated && missing) {
                try {
                    const result = await runWindowsProcessDiagnostics("administrator", signal);
                    return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
                }
                catch (error) {
                    signal?.throwIfAborted();
                    if (!(error instanceof WindowsProcessDiagnosticsError))
                        throw error;
                    const details = { ...normal, administratorRequest: { code: error.code, message: error.message } };
                    return { content: [{ type: "text", text: JSON.stringify(details) }], details };
                }
            }
            return { content: [{ type: "text", text: JSON.stringify(normal) }], details: normal };
        },
    });
}
//# sourceMappingURL=windows-process-details.js.map