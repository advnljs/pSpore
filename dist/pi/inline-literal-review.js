import { curateLiteralReviewParameters } from "../memory/memory-tools.js";
import { visibleMessageText } from "../sessions/session-evidence.js";
/** Give the next ordinary generation a single transient memory decision. */
export function installInlineLiteralReview(session, take) {
    const agent = session.agent;
    const prepare = agent.prepareNextTurnWithContext;
    let restore;
    const clear = () => {
        restore?.();
        restore = undefined;
    };
    agent.subscribe((event) => {
        if ((event.type === "message_start" && event.message.role === "user") || event.type === "agent_end") {
            clear();
            take()?.discard();
        }
    });
    agent.prepareNextTurnWithContext = async (turn, signal) => {
        clear();
        const next = await prepare?.(turn, signal);
        const review = take();
        if (!review)
            return next;
        const abandon = () => {
            review.discard();
            return next;
        };
        if (signal?.aborted)
            return abandon();
        const context = next?.context ?? turn.context;
        const originalTools = context.tools;
        const current = context.messages.findLast((message) => message.role === "user");
        if (!current || !("psporeUserSource" in current) || current.psporeUserSource !== true
            || visibleMessageText(current.content) !== review.source)
            return abandon();
        const toolIndex = originalTools?.findIndex((tool) => tool.name === "memory_curate") ?? -1;
        const index = context.messages.findLastIndex((message) => message.role === "toolResult"
            && message.toolCallId === review.callId && message.toolName === "memory_curate");
        const original = context.messages[index];
        if (!originalTools || toolIndex < 0 || original?.role !== "toolResult")
            return abandon();
        try {
            await review.check();
        }
        catch {
            return abandon();
        }
        if (signal?.aborted)
            return abandon();
        const tools = originalTools.with(toolIndex, { ...originalTools[toolIndex], parameters: curateLiteralReviewParameters });
        const messages = context.messages.with(index, {
            ...original, content: [{ type: "text", text: "Nothing was saved for this batch. One local change is available for review.\n" + review.text }],
        });
        restore = () => {
            tools[toolIndex] = originalTools[toolIndex];
            messages[index] = original;
            review.discard();
        };
        return { ...next, context: { ...context, tools, messages } };
    };
}
//# sourceMappingURL=inline-literal-review.js.map