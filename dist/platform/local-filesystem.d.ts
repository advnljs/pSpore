/** Atomic replacement follows parent-directory links and replaces the leaf entry. */
export declare function atomicWriteTarget(absolutePath: string): Promise<string>;
/** Preserve case on POSIX hosts and share file keys across Windows case aliases. */
export declare function localPathKey(path: string, platform?: NodeJS.Platform): string;
export declare function matchesLocalPathGlob(path: string, glob: string, platform?: NodeJS.Platform): boolean;
/** Apply Windows path equivalence only when both values are absolute paths. */
export declare function localAbsolutePathComparison(left: string, right: string, platform?: NodeJS.Platform): {
    left: string;
    right: string;
    separator: string;
};
/** POSIX-only open flags preserve the distinct read and indexed scan requirements. */
export declare function readOnlyOpenFlags(safety: "nonblocking" | "no-follow", platform?: NodeJS.Platform): number;
//# sourceMappingURL=local-filesystem.d.ts.map