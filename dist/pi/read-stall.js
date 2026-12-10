import { createHash } from "node:crypto";
import { SESSION_CHECKPOINT_TOOL_NAME } from "../memory/session-checkpoint-tool.js";
const MAX_READ_FINGERPRINTS = 256;
const MAX_FINGERPRINT_TEXT = 256 * 1024;
const DEFAULT_SEARCH_SCOPES = ["memory", "project", "sessions", "workspace"];
const STALLED_COMPACTIONS_BEFORE_RECOVERY = 2;
/** Only spans one live, directly received user request. */
export class ReadStall {
    #seen = new Set();
    #compactionsWithoutProgress = 0;
    #repeatedRead = false;
    #madeProgress = false;
    #offeredRecovery = false;
    observe(tool, input, result) {
        const fingerprint = readFingerprint(tool, input, result);
        if (fingerprint !== undefined && this.#seen.has(fingerprint)) {
            this.#repeatedRead = true;
            return;
        }
        if (fingerprint !== undefined) {
            if (this.#seen.size >= MAX_READ_FINGERPRINTS)
                this.#seen.delete(this.#seen.values().next().value);
            this.#seen.add(fingerprint);
        }
        // Unrecognized operations may have done work. A novel read also earns
        // another chance, including a different page or a changed source.
        this.#madeProgress = true;
        this.#compactionsWithoutProgress = 0;
        this.#offeredRecovery = false;
    }
    completedCompaction() {
        this.#compactionsWithoutProgress = this.#repeatedRead && !this.#madeProgress
            ? this.#compactionsWithoutProgress + 1 : 0;
        this.#repeatedRead = false;
        this.#madeProgress = false;
    }
    offerRecovery() {
        if (this.#repeatedRead || this.#madeProgress || this.#compactionsWithoutProgress < STALLED_COMPACTIONS_BEFORE_RECOVERY)
            return false;
        this.#offeredRecovery = true;
        return true;
    }
    shouldStop() {
        return this.#offeredRecovery && this.#repeatedRead && !this.#madeProgress;
    }
}
function readFingerprint(tool, input, result) {
    if (tool === "read") {
        const { path, sha256, offset, returnedLines } = object(result.details);
        if (typeof path !== "string" || typeof sha256 !== "string" || typeof offset !== "number" || typeof returnedLines !== "number") {
            return undefined;
        }
        return createHash("sha256").update(JSON.stringify([tool, path, sha256, offset, returnedLines])).digest("hex");
    }
    const target = readTarget(tool, object(input), object(result.details));
    if (!target || result.content.length > 16)
        return undefined;
    const hash = createHash("sha256").update(JSON.stringify([tool, ...target]));
    let remaining = MAX_FINGERPRINT_TEXT;
    for (const part of result.content) {
        const { type, text } = object(part);
        if (type !== "text" || typeof text !== "string" || text.length > remaining)
            return undefined;
        remaining -= text.length;
        hash.update(String(text.length)).update(":").update(text);
    }
    return hash.digest("hex");
}
function readTarget(tool, input, details) {
    let target;
    switch (tool) {
        case "list":
        case "document":
            // The effective path in the receipt also covers equivalent relative and absolute paths.
            // The requested offset still matters when two different pages return no rows.
            target = [details["path"] ?? input["path"], input["offset"] ?? 0];
            break;
        case "search": {
            const { query, path, glob, mode, scopes } = input;
            if (scopes != null && (!Array.isArray(scopes) || scopes.length > DEFAULT_SEARCH_SCOPES.length
                || !scopes.every((scope) => DEFAULT_SEARCH_SCOPES.includes(scope))))
                return undefined;
            target = [query, path, glob, mode ?? "auto"];
            if (!target.every(boundedTargetValue))
                return undefined;
            // Retrieval treats scopes as a set. The result already identifies the actual returned page.
            return [...target, scopes == null ? DEFAULT_SEARCH_SCOPES : [...new Set(scopes)].sort()];
        }
        case SESSION_CHECKPOINT_TOOL_NAME: {
            const { action, query, ref, revision, offset } = input;
            if (action === "read")
                return [action];
            if (action !== "recall" && action !== "read_facts")
                return undefined;
            target = [action, query, ref, revision, offset ?? 0];
            break;
        }
        default:
            return undefined;
    }
    return target.every(boundedTargetValue) ? target : undefined;
}
function boundedTargetValue(value) {
    return value == null || (typeof value === "string" && value.length <= 4_096) || Number.isSafeInteger(value);
}
function object(value) {
    return value && typeof value === "object" ? value : {};
}
//# sourceMappingURL=read-stall.js.map