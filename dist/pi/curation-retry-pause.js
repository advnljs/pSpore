import { ENTRY_ID_PATTERN } from "../memory/memory-service.js";
const CURATE_TOOL = "memory_curate";
const FAILED_BATCH_LIMIT = 3;
const ENTRY_ID = new RegExp(ENTRY_ID_PATTERN);
const PAUSED_NOTICE = "No global memory change succeeded in these attempts. memory_curate is unavailable for this response. "
    + "Continue other parts of the request with the remaining tools. If the correction remains unsaved, tell the user.";
/** Pause the next generation after repeated failed edits to a single entry. */
export function installCurationRetryPause(session, currentUserCommand) {
    if (!session.getActiveToolNames().includes(CURATE_TOOL))
        return;
    const agent = session.agent;
    const prepare = agent.prepareNextTurnWithContext;
    let command;
    let entry;
    let failures = 0;
    let restore;
    agent.subscribe((event) => {
        // Pi injects queued user messages after it builds the next-turn snapshot.
        // Restore that snapshot before a newly injected request reaches the model.
        if (event.type === "message_start" && event.message.role === "user") {
            restore?.();
            restore = undefined;
            failures = 0;
            entry = undefined;
        }
        else if (event.type === "agent_end") {
            restore?.();
            restore = undefined;
        }
    });
    agent.prepareNextTurnWithContext = async (turn, signal) => {
        const wasPaused = restore !== undefined;
        restore?.();
        restore = undefined;
        const next = await prepare?.(turn, signal);
        const active = currentUserCommand();
        const failed = active && !wasPaused && !signal?.aborted ? failedCurationEntry(turn) : undefined;
        if (active !== command || failed !== entry || failed === undefined)
            failures = 0;
        command = active;
        entry = failed;
        if (!failed)
            return next;
        failures++;
        if (failures < FAILED_BATCH_LIMIT)
            return next;
        failures = 0;
        const context = next?.context ?? turn.context;
        const originalTools = context.tools;
        if (!originalTools?.some(({ name }) => name === CURATE_TOOL))
            return next;
        const index = context.messages.findLastIndex((message) => message.role === "toolResult" && message.toolName === CURATE_TOOL);
        const original = context.messages[index];
        if (original?.role !== "toolResult" || !original.isError)
            return next;
        const tools = originalTools.filter(({ name }) => name !== CURATE_TOOL);
        const messages = context.messages.slice();
        messages[index] = { ...original, content: [...original.content, { type: "text", text: PAUSED_NOTICE }] };
        restore = () => {
            tools.splice(0, tools.length, ...originalTools);
            messages[index] = original;
        };
        return { ...next, context: { ...context, tools, messages } };
    };
}
function failedCurationEntry({ message, toolResults }) {
    if (!toolResults[0]?.isError || toolResults[0].toolName !== CURATE_TOOL)
        return undefined;
    const calls = message.content.filter((part) => part.type === "toolCall");
    if (calls.length !== toolResults.length)
        return undefined;
    let entry;
    for (const [index, call] of calls.entries()) {
        const result = toolResults[index];
        if (call.name !== CURATE_TOOL || result?.toolCallId !== call.id || !result.isError)
            return undefined;
        const entries = call.arguments["entries"];
        const item = Array.isArray(entries) && entries.length === 1 ? entries[0] : undefined;
        const id = item !== null && typeof item === "object" && "entryId" in item ? item.entryId : undefined;
        if (typeof id !== "string" || !ENTRY_ID.test(id) || (entry !== undefined && entry !== id))
            return undefined;
        entry = id;
    }
    return entry;
}
//# sourceMappingURL=curation-retry-pause.js.map