import { spawn } from "node:child_process";
import { searchExactText } from "./search-service.js";
/** Search files directly when no indexed retrieval service is configured. */
export function searchStandaloneText(options, signal, platform = process.platform) {
    return platform === "win32" ? searchExactText(options, signal) : runRipgrep(options, signal);
}
async function runRipgrep(options, signal) {
    if (signal?.aborted)
        throw signal.reason instanceof Error ? signal.reason : new Error("Operation aborted");
    const args = ["--fixed-strings", "--with-filename", "--line-number", "--no-heading", "--color", "never"];
    if (options.glob)
        args.push("--glob", options.glob);
    args.push("--", options.query, options.path);
    const child = spawn("rg", args, { stdio: ["ignore", "pipe", "pipe"] });
    const chunks = [];
    let capturedBytes = 0;
    let completeLines = 0;
    let truncated = false;
    const capture = (chunk) => {
        if (truncated)
            return;
        const buffer = Buffer.from(chunk);
        let end = Math.min(buffer.length, options.maxOutputBytes - capturedBytes);
        if (completeLines === options.maxResults)
            end = 0;
        for (let index = 0; index < end; index++) {
            if (buffer[index] === 10 && ++completeLines === options.maxResults) {
                end = index + 1;
                break;
            }
        }
        const accepted = buffer.subarray(0, end);
        chunks.push(accepted);
        capturedBytes += accepted.byteLength;
        if (accepted.byteLength < buffer.byteLength) {
            truncated = true;
            child.kill("SIGTERM");
        }
    };
    child.stdout.on("data", capture);
    child.stderr.resume();
    const abort = () => child.kill("SIGTERM");
    signal?.addEventListener("abort", abort, { once: true });
    try {
        const { code, error } = await new Promise((resolveResult) => {
            let spawnError;
            child.once("error", (error) => {
                spawnError = error;
            });
            child.once("close", (code) => resolveResult({ code, ...(spawnError ? { error: spawnError } : {}) }));
        });
        if (error)
            throw error;
        if (signal?.aborted)
            throw signal.reason instanceof Error ? signal.reason : new Error("Search aborted");
        if (code !== 0 && code !== 1 && !truncated)
            throw new Error(`ripgrep exited with code ${String(code)}`);
        const output = Buffer.concat(chunks).toString("utf8").trimEnd();
        return {
            output: `${output}${truncated ? "\n[pSpore: search output truncated]" : ""}`.trimStart(),
            matchCount: output ? output.split("\n").length : 0,
            capturedBytes,
            truncated,
        };
    }
    finally {
        signal?.removeEventListener("abort", abort);
    }
}
//# sourceMappingURL=standalone-search.js.map