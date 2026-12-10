export interface ResolvedEditPath {
    target: string;
    readTarget: string;
    missingParents: readonly string[];
}
export declare class EditPathError extends Error {
}
export declare function authorizeEditPath(args: object, path: ResolvedEditPath): void;
export declare function authorizedEditPath(args: object): ResolvedEditPath | undefined;
/** Resolve an edit target through the nearest existing ancestor, preserving absent components. */
export declare function resolveEditPath(absolute: string): Promise<ResolvedEditPath>;
/** Create one level at a time so a newly inserted link is never accepted as a directory. */
export declare function createEditParents(path: ResolvedEditPath, signal?: AbortSignal): Promise<void>;
export declare function requireSameEditPath(path: ResolvedEditPath, approved: ResolvedEditPath): void;
//# sourceMappingURL=edit-path.d.ts.map