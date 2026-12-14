/**
 * The budget of a root agent: an interactive session, and a scheduled agent job whose
 * definition leaves `budget` out.
 */
export const DEFAULT_ROOT_AGENT_BUDGET = Object.freeze({
    maxTurns: 64,
    maxToolCalls: 256,
    maxInputTokens: 500_000,
    maxOutputTokens: 100_000,
    maxChildren: 32,
});
/**
 * Token limits add up every model request of a run, and each request resends the
 * instructions, tool definitions and the conversation so far. A scheduled agent job
 * set below these ends part way through even a short task, before it saves anything.
 */
export const MIN_AGENT_JOB_TOKENS = Object.freeze({
    maxInputTokens: 200_000,
    maxOutputTokens: 32_000,
});
const TOKEN_FIELDS = ["maxInputTokens", "maxOutputTokens"];
/** The token limits of an agent job budget that are below the minimum. */
export function agentJobTokenShortfalls(budget) {
    return TOKEN_FIELDS.filter((field) => budget[field] < MIN_AGENT_JOB_TOKENS[field]);
}
/** A budget from an older job file, with each limit below the minimum replaced by the default. */
export function raiseAgentJobTokens(budget) {
    const raised = agentJobTokenShortfalls(budget);
    const result = { ...budget };
    for (const field of raised)
        result[field] = DEFAULT_ROOT_AGENT_BUDGET[field];
    return { budget: result, raised };
}
export function describeAgentJobBudgetRules() {
    const defaults = DEFAULT_ROOT_AGENT_BUDGET;
    return `Leave budget out to use the defaults (maxTurns ${defaults.maxTurns}, maxToolCalls ${defaults.maxToolCalls}, `
        + `maxInputTokens ${defaults.maxInputTokens}, maxOutputTokens ${defaults.maxOutputTokens}, maxChildren ${defaults.maxChildren}). `
        + "Token limits add up every model request in the whole run, and each request resends the instructions, tools and conversation so far, "
        + `so an agent job needs at least maxInputTokens ${MIN_AGENT_JOB_TOKENS.maxInputTokens} and maxOutputTokens ${MIN_AGENT_JOB_TOKENS.maxOutputTokens}.`;
}
//# sourceMappingURL=run-budget.js.map