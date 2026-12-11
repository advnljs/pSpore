import timers from "node:timers/promises";
import { isContextOverflowError } from "./pi-ai-helpers.js";
const RETRY_DELAY_MS = 10_000;
const MAX_RETRIES = 10;
export function retryModelRequests(stream, events) {
    return async (model, context, options) => {
        const signal = options?.signal;
        // This is the only retry loop. In particular, HTTP 429 must reach it
        // immediately so the delay and attempt count are visible to clients.
        const request = () => stream(model, context, { ...options, maxRetries: 0 });
        // Pi's ModelRuntime supplies a stream even if provider setup fails. Keep
        // its raw reader and wrap the two consumer methods on that stream.
        const initial = await request();
        let source = {
            [Symbol.asyncIterator]: initial[Symbol.asyncIterator].bind(initial),
            result: initial.result.bind(initial),
        };
        let resolveResult;
        const result = new Promise((resolve) => { resolveResult = resolve; });
        let reading = false;
        async function* forward() {
            let started = false;
            for (let attempt = 0;; attempt++) {
                let message;
                try {
                    if (attempt > 0)
                        source = await request();
                    for await (const event of source) {
                        if (event.type === "done" || event.type === "error")
                            break;
                        // Pi reserves one assistant slot per request. Sending a second
                        // start would append a second slot to the model's context.
                        if (event.type === "start") {
                            if (started)
                                continue;
                            started = true;
                        }
                        // Publishing the retry only after the last yielded delta has been
                        // consumed prevents a failed fragment from resurfacing afterward.
                        yield event;
                    }
                    message = await source.result();
                }
                catch (error) {
                    message = requestError(model, error instanceof Error ? error.message : String(error));
                }
                const aborted = signal?.aborted || message.stopReason === "aborted";
                const overflow = isContextOverflowError(message);
                if (aborted || overflow || message.stopReason !== "error" || attempt === MAX_RETRIES) {
                    if (attempt > 0) {
                        const outcome = aborted ? "aborted" : overflow ? "overflow" : message.stopReason === "error" ? "exhausted" : "succeeded";
                        events.completed(attempt, outcome);
                    }
                    if (aborted && message.stopReason !== "aborted") {
                        resolveResult({ ...message, content: [], stopReason: "aborted", errorMessage: "Request aborted" });
                    }
                    else if (attempt === MAX_RETRIES && message.stopReason === "error" && !overflow) {
                        // A provider can include request details or credentials in an error body.
                        resolveResult({ ...message, content: [], errorMessage: modelRetryFailure(attempt) });
                    }
                    else {
                        resolveResult(message);
                    }
                    return;
                }
                events.scheduled(attempt + 1, MAX_RETRIES, RETRY_DELAY_MS);
                try {
                    await timers.setTimeout(RETRY_DELAY_MS, undefined, { signal });
                }
                catch (error) {
                    if (!signal?.aborted)
                        throw error;
                    events.completed(attempt + 1, "aborted");
                    resolveResult({ ...message, content: [], stopReason: "aborted", errorMessage: "Request aborted" });
                    return;
                }
            }
        }
        const iterator = forward();
        return Object.assign(initial, {
            [Symbol.asyncIterator]() {
                reading = true;
                return iterator;
            },
            async result() {
                // Compaction consumes only the final result, without streaming chunks.
                if (!reading) {
                    reading = true;
                    for await (const _ of iterator) { /* drain the summary stream */ }
                }
                return result;
            },
        });
    };
}
export function modelRetryFailure(attempts) {
    return `LLM request failed after ${attempts} retries.`;
}
function requestError(model, errorMessage) {
    return {
        role: "assistant", api: model.api, provider: model.provider, model: model.id,
        content: [], stopReason: "error", errorMessage, timestamp: Date.now(),
        usage: {
            input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
    };
}
//# sourceMappingURL=model-retry.js.map