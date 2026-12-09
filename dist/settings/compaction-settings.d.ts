export interface AutoCompactionConfig {
    enabled: boolean;
    /** Compact after the active model context grows beyond this many tokens. */
    triggerTokens: number;
    reserveTokens: number;
    keepRecentTokens: number;
}
export declare const DEFAULT_AUTO_COMPACTION: Readonly<AutoCompactionConfig>;
export declare const MAX_COMPACTION_TOKENS = 1000000;
/**
 * Bounds of a per-session context window cap. The effective window is always
 * the smaller of the cap and the model's own window. Below 32K the default
 * reserve and kept-recent budgets leave almost nothing to compact.
 */
export declare const MIN_SESSION_CONTEXT_WINDOW = 32768;
export declare const MAX_SESSION_CONTEXT_WINDOW = 10000000;
//# sourceMappingURL=compaction-settings.d.ts.map