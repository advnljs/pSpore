export type LinuxProcessDiagnosticsScope = "standard" | "administrator";
type ErrorCode = "cancelled" | "authentication-unavailable" | "authorization-incomplete" | "executable-paths-unavailable" | "failed" | "unsupported";
export interface LinuxProcessRow {
    pid: number;
    name: string;
    workingSetBytes: number;
    imagePath: string | null;
}
export interface LinuxProcessDiagnosticsResult {
    scope: LinuxProcessDiagnosticsScope;
    runtime: "node" | "ps";
    processes: LinuxProcessRow[];
    permissionDeniedPids: number[];
}
export declare class LinuxProcessDiagnosticsError extends Error {
    readonly code: ErrorCode;
    constructor(code: ErrorCode);
}
export declare function parseLinuxProcessStatus(status: string, pid: number): Omit<LinuxProcessRow, "imagePath"> | undefined;
export declare function parseLinuxProcessPs(output: string): LinuxProcessRow[];
export declare function isActiveLinuxGraphicalSession(properties: string, uid: number): boolean;
type Authentication = {
    kind: "sudo" | "pkexec";
    file: string;
    arguments: string[];
    env: NodeJS.ProcessEnv;
};
export declare function selectLinuxProcessAuthentication(input: {
    sudo?: string;
    terminal?: boolean;
    askpass?: NodeJS.ProcessEnv;
    pkexec?: string;
    activeGraphicalSession?: boolean;
}, ps: string): Authentication | undefined;
export declare function linuxProcessAuthenticationFailure(kind: Authentication["kind"], code: unknown, signal: unknown): ErrorCode;
export declare function runLinuxProcessDiagnostics(scope: LinuxProcessDiagnosticsScope, signal?: AbortSignal): Promise<LinuxProcessDiagnosticsResult>;
export {};
//# sourceMappingURL=linux-process-diagnostics.d.ts.map