export type WindowsProcessDiagnosticsScope = "standard" | "administrator";
export type WindowsProcessDiagnosticsErrorCode = "cancelled" | "not-interactive" | "elevation-unverified" | "consent-unavailable" | "protected-install-required" | "script-policy-restricted" | "script-signature-required" | "failed" | "unsupported";
export interface WindowsProcessDiagnosticsResult {
    scope: WindowsProcessDiagnosticsScope;
    runtime: "node" | "powershell";
    processes: {
        pid: number;
        name: string;
        workingSetBytes: number;
        imagePath: string | null;
    }[];
    permissionDeniedPids: number[];
}
export declare class WindowsProcessDiagnosticsError extends Error {
    readonly code: WindowsProcessDiagnosticsErrorCode;
    constructor(code: WindowsProcessDiagnosticsErrorCode);
}
/** Build input for the single protected Windows PowerShell diagnostic helper. */
export declare function windowsProcessDiagnosticsWorkerScript(): string;
/** The broker accepts only a generated request identity and a fixed query. */
export declare function windowsProcessDiagnosticsScript(scope: WindowsProcessDiagnosticsScope, requestId: string): string;
export declare function decodeWindowsProcessDiagnostics(source: string, expectedScope: WindowsProcessDiagnosticsScope, requestId: string): WindowsProcessDiagnosticsResult;
/** Run one fixed local query. The administrator path requires the desktop's explicit UAC action. */
export declare function runWindowsProcessDiagnostics(scope: WindowsProcessDiagnosticsScope, signal?: AbortSignal): Promise<WindowsProcessDiagnosticsResult>;
//# sourceMappingURL=windows-process-diagnostics.d.ts.map