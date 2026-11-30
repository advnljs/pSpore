/** Preserve case on POSIX hosts and share file keys across Windows case aliases. */
export declare function localPathKey(path: string, platform?: NodeJS.Platform): string;
export declare function matchesLocalPathGlob(path: string, glob: string, platform?: NodeJS.Platform): boolean;
/** POSIX-only open flags preserve the distinct read and indexed scan requirements. */
export declare function readOnlyOpenFlags(safety: "nonblocking" | "no-follow", platform?: NodeJS.Platform): number;
//# sourceMappingURL=local-filesystem.d.ts.map