export interface AutoCompactionConfig {
  enabled: boolean;
  /** Compact after the active model context grows beyond this many tokens. */
  triggerTokens: number;
  reserveTokens: number;
  keepRecentTokens: number;
}

export const DEFAULT_AUTO_COMPACTION: Readonly<AutoCompactionConfig> = {
  enabled: true,
  triggerTokens: 100_000,
  reserveTokens: 16_384,
  keepRecentTokens: 20_000,
};

export const MAX_COMPACTION_TOKENS = 1_000_000;

/**
 * Bounds of a per-session context window cap. The effective window is always
 * the smaller of the cap and the model's own window. Below 32K the default
 * reserve and kept-recent budgets leave almost nothing to compact.
 */
export const MIN_SESSION_CONTEXT_WINDOW = 32_768;
export const MAX_SESSION_CONTEXT_WINDOW = 10_000_000;
