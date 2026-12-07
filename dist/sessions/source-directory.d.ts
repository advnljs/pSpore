import type { PreparedBm25Document } from "../memory/bm25.js";
type DirectorySource = {
    role: "user" | "assistant";
    position: number;
    digest: string;
    document: PreparedBm25Document;
};
/** Choose one useful landmark per part of the active conversation. */
export declare function chooseDirectorySources<T extends DirectorySource>(sources: readonly T[], limit: number): T[];
/** Point to a contiguous passage with distinctive wording, using bounded work per preview. */
export declare function directoryExcerptOffset(text: string, document: PreparedBm25Document, length: number): number;
export {};
//# sourceMappingURL=source-directory.d.ts.map