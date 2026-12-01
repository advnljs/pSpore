export interface ResolveSessionFileOptions {
    root?: string;
    allowMissing?: boolean;
}
/**
 * Canonicalize a Pi JSONL session path without requiring the leaf file to
 * exist. Pi intentionally defers creating a new file until persistence starts,
 * so callers may validate the existing canonical parent first and materialize
 * the leaf afterwards.
 */
export declare function resolveSessionFile(path: string, options?: ResolveSessionFileOptions): Promise<string>;
/**
 * Separate the next record from an unterminated tail in an already loaded Pi
 * session. Pi can read a valid final record without LF and skips malformed
 * records, but its next append does not insert a separator before the record.
 */
export declare function ensureSessionAppendBoundary(path: string, root: string): Promise<void>;
//# sourceMappingURL=session-file.d.ts.map