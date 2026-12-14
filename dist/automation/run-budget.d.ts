import type { RunBudget } from "./types.js";
/**
 * The budget of a root agent: an interactive session, and a scheduled agent job whose
 * definition leaves `budget` out.
 */
export declare const DEFAULT_ROOT_AGENT_BUDGET: Readonly<RunBudget>;
/**
 * Token limits add up every model request of a run, and each request resends the
 * instructions, tool definitions and the conversation so far. A scheduled agent job
 * set below these ends part way through even a short task, before it saves anything.
 */
export declare const MIN_AGENT_JOB_TOKENS: Readonly<Pick<RunBudget, "maxInputTokens" | "maxOutputTokens">>;
type TokenField = keyof typeof MIN_AGENT_JOB_TOKENS;
/** The token limits of an agent job budget that are below the minimum. */
export declare function agentJobTokenShortfalls(budget: RunBudget): TokenField[];
/** A budget from an older job file, with each limit below the minimum replaced by the default. */
export declare function raiseAgentJobTokens(budget: RunBudget): {
    budget: RunBudget;
    raised: TokenField[];
};
export declare function describeAgentJobBudgetRules(): string;
export {};
//# sourceMappingURL=run-budget.d.ts.map