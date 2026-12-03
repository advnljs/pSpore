import { Type } from "typebox";
import type { ToolAuthorizationResult } from "../domain/runtime.js";
import type { LinuxProcessDiagnosticsResult } from "../shell/linux-process-diagnostics.js";
import type { WindowsProcessDiagnosticsResult } from "../shell/windows-process-diagnostics.js";
type Snapshot = LinuxProcessDiagnosticsResult | WindowsProcessDiagnosticsResult;
interface ProcessDiagnostics {
    query: (scope: "standard" | "administrator", signal?: AbortSignal) => Promise<Snapshot>;
    isFailure: (error: unknown) => error is Error & {
        code: string;
    };
}
declare function loadDiagnostics(platform: "linux" | "win32"): Promise<ProcessDiagnostics>;
export declare function createProcessDetails(platform: "linux" | "win32", context: {
    currentUserCommand: () => string | undefined;
    approve: (id: string, deniedPids: readonly number[]) => Promise<ToolAuthorizationResult>;
}, load?: typeof loadDiagnostics): import("../pi/define-tool.js").ToolDefinition<Type.TObject<{
    requireImagePaths: Type.TOptional<Type.TBoolean>;
}>, Snapshot & {
    administratorRequest?: {
        code: string;
        message: string;
    };
}, any> & import("../pi/define-tool.js").ToolDefinition<any, any, any>;
export {};
//# sourceMappingURL=process-details.d.ts.map