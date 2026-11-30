/** Find local paths in ordinary assistant prose, outside Markdown code spans. */
export type LocalTextPart = {
    text: string;
    href?: string;
};
export declare function isWindowsDrivePath(path: string): boolean;
/** Restrict filesystem requests to ordinary drive-qualified Windows paths. */
export declare function isWindowsLocalPath(path: string): boolean;
export declare function isLocalPathLink(path: string): boolean;
export declare function localTextParts(value: string): LocalTextPart[];
//# sourceMappingURL=local-links.d.ts.map