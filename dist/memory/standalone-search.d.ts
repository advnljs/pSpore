import { type ExactTextSearchOptions } from "./search-service.js";
/** Search files directly when no indexed retrieval service is configured. */
export declare function searchStandaloneText(options: ExactTextSearchOptions, signal?: AbortSignal, platform?: NodeJS.Platform): Promise<{
    output: string;
    matchCount: number;
    capturedBytes: number;
    truncated: boolean;
}>;
//# sourceMappingURL=standalone-search.d.ts.map