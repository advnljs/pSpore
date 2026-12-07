import type { PinnedContextFile } from "../domain/runtime.js";
export { GLOBAL_MEMORY_FILE } from "./memory-paths.js";
export interface PinnedFileDiagnostic {
    path: string;
    status: "loaded" | "missing";
    estimatedTokens: number;
    sha256?: string;
}
export interface PinnedContextSnapshot {
    files: readonly PinnedContextFile[];
    diagnostics: readonly PinnedFileDiagnostic[];
    estimatedTokens: number;
    prefixSha256: string;
}
export interface PinnedContextLoaderOptions {
    workspaceRoot: string;
    sessionsRoot?: string;
    pinnedFiles: readonly string[];
    maxPinnedTokens: number;
    maxFileBytes?: number;
}
export declare class PinnedContextLoader {
    #private;
    constructor(options: PinnedContextLoaderOptions);
    load(): Promise<PinnedContextSnapshot>;
    validateMemoryUpdate(current: Buffer, proposed: Buffer): Promise<void>;
}
export declare function orderPinnedFiles(files: readonly string[]): string[];
//# sourceMappingURL=context-loader.d.ts.map