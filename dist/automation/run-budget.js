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
export function describeAgentJobBudgetRules() {
    return "Leave budget out unless the user asks for a limit: each run of an agent job is a new session the user can open, "
        + "it compacts its context as it grows like any other session, and timeoutMs bounds the whole run. "
        + "Token limits add up every model request in the whole run, and each request resends the instructions, tools and conversation so far, "
        + `so a budget for an agent job needs at least maxInputTokens ${MIN_AGENT_JOB_TOKENS.maxInputTokens} `
        + `and maxOutputTokens ${MIN_AGENT_JOB_TOKENS.maxOutputTokens}.`;
}
//# sourceMappingURL=run-budget.js.map