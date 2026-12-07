import type { Stats } from "node:fs";
export declare const GLOBAL_MEMORY_FILE = "MEMORY.md";
export declare const USER_MEMORY_FILE = "USER.md";
export declare const SESSION_CHECKPOINT_FILE = "checkpoint.md";
export declare const SESSION_NOTES_FILE = "notes.md";
export declare const SESSION_PROGRESS_FILE = "progress.md";
export interface MemoryPathRoots {
    workspaceRoot: string;
    sessionsRoot?: string;
}
export type MemoryFileKind = "curated" | "user" | "history" | "session";
export declare function sessionMemoryDirectory(sessionsRoot: string): string;
export declare function memoryFileKind(roots: MemoryPathRoots, path: string): MemoryFileKind | undefined;
/** Inputs and real paths identify normal files. File identity also catches links to the two profile files. */
export declare function memoryPathMatcher(roots: MemoryPathRoots): Promise<(path: string, canonicalPath: string, metadata?: Stats) => MemoryFileKind | undefined>;
export declare function existingRealPath(path: string): Promise<string | undefined>;
//# sourceMappingURL=memory-paths.d.ts.map