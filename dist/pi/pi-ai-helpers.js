/** Extract and join text from message content, as pi-ai's `contentText` does. */
export function contentText(content, separator = "\n") {
    if (typeof content === "string")
        return content;
    return content
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join(separator);
}
/** pi-ai 0.84.1 `OVERFLOW_PATTERNS`: provider errors that mean the input exceeded the context window. */
export const CONTEXT_OVERFLOW_PATTERNS = [
    /prompt is too long/i,
    /request_too_large/i,
    /input is too long for requested model/i,
    /exceeds the context window/i,
    /exceeds (?:the )?(?:model'?s )?maximum context length(?: of [\d,]+ tokens?|\s*\([\d,]+\))/i,
    /input token count.*exceeds the maximum/i,
    /maximum prompt length is \d+/i,
    /reduce the length of the messages/i,
    /maximum context length is \d+ tokens/i,
    /exceeds (?:the )?maximum allowed input length of [\d,]+ tokens?/i,
    /input \(\d+ tokens\) is longer than the model'?s context length \(\d+ tokens\)/i,
    /exceeds the limit of \d+/i,
    /exceeds the available context size/i,
    /greater than the context length/i,
    /context window exceeds limit/i,
    /exceeded model token limit/i,
    /too large for model with \d+ maximum context length/i,
    /prompt has [\d,]+ tokens?, but the configured context size is [\d,]+ tokens?/i,
    /model_context_window_exceeded/i,
    /prompt too long; exceeded (?:max )?context length/i,
    /range of input length should be/i,
    /context[_ ]length[_ ]exceeded/i,
    /too many tokens/i,
    /token limit exceeded/i,
    /^4(?:00|13)\s*(?:status code)?\s*\(no body\)/i,
];
/** pi-ai 0.84.1 `NON_OVERFLOW_PATTERNS`: rate limits and outages that can share overflow wording. */
const NON_OVERFLOW_PATTERNS = [
    /^(Throttling error|Service unavailable):/i,
    /rate limit/i,
    /too many requests/i,
];
/**
 * Whether a failed assistant message reports a context overflow. This is
 * pi-ai's `isContextOverflow` for `stopReason: "error"`, the only case pSpore
 * checks; silent and length-stop overflows are left to Pi's own compaction.
 */
export function isContextOverflowError(message) {
    if (message.stopReason !== "error" || !message.errorMessage)
        return false;
    const error = message.errorMessage;
    return !NON_OVERFLOW_PATTERNS.some((pattern) => pattern.test(error))
        && CONTEXT_OVERFLOW_PATTERNS.some((pattern) => pattern.test(error));
}
//# sourceMappingURL=pi-ai-helpers.js.map