import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { decodeUnicodeText } from "../documents/plain-text.js";
import { localPathKey } from "../platform/local-filesystem.js";
import { renderCuratedMemory } from "./curated-memory.js";
import { GLOBAL_MEMORY_FILE, memoryFileKind, memoryPathMatcher, USER_MEMORY_FILE } from "./memory-paths.js";
import { filterMemoryText } from "./memory-privacy.js";
import { estimateTokens } from "./tokenizer.js";
export { GLOBAL_MEMORY_FILE } from "./memory-paths.js";
const FIRST = ["AGENTS.md", "SOUL.md", USER_MEMORY_FILE];
const DEFAULT_MAX_FILE_BYTES = 512 * 1024;
const SENSITIVE_NAMES = /(^|\/)(\.env(?:\.|$)|credentials?|secrets?|\.ssh|\.gnupg)(\/|$)|\.(?:pem|key|p12|pfx)$/i;
export class PinnedContextLoader {
    #options;
    constructor(options) {
        this.#options = options;
    }
    async load() {
        return this.#load();
    }
    async validateMemoryUpdate(current, proposed) {
        const maxFileBytes = this.#options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
        if (proposed.byteLength > Math.max(maxFileBytes, current.byteLength)) {
            throw new Error(`Curated memory exceeds the file limit of ${maxFileBytes} bytes. Shorten or remove an existing fact.`);
        }
        const currentTokens = memorySnapshot(current).budgetTokens;
        const proposedTokens = memorySnapshot(proposed).budgetTokens;
        if (proposedTokens > Math.max(this.#options.maxPinnedTokens, currentTokens)) {
            throw new Error(`Curated memory exceeds its token budget (${proposedTokens} > ${this.#options.maxPinnedTokens}). Shorten or remove an existing fact.`);
        }
        await this.#load({ proposedTokens });
    }
    async #load(preview) {
        const workspace = await realpath(this.#options.workspaceRoot);
        const ordered = orderPinnedFiles(this.#options.pinnedFiles);
        const files = [];
        const diagnostics = [];
        const seen = new Set();
        const classifyMemory = await memoryPathMatcher(this.#options);
        let estimatedTokens = 0;
        let memoryTokens;
        for (const configured of ordered) {
            validateConfiguredPath(configured);
            const candidate = join(workspace, configured);
            let canonical;
            try {
                canonical = await realpath(candidate);
            }
            catch (error) {
                if (isNodeError(error) && error.code === "ENOENT") {
                    if (preview && memoryFileKind({ workspaceRoot: workspace }, candidate) === "curated")
                        memoryTokens ??= 0;
                    diagnostics.push({ path: candidate, status: "missing", estimatedTokens: 0 });
                    continue;
                }
                throw error;
            }
            if (!isWithin(workspace, canonical))
                throw new Error(`Pinned context escapes workspace: ${configured}`);
            const workspaceRelative = relative(workspace, canonical).split(sep).join("/");
            if (SENSITIVE_NAMES.test(workspaceRelative))
                throw new Error(`Sensitive path cannot be pinned: ${configured}`);
            const fileKey = localPathKey(canonical);
            if (seen.has(fileKey))
                continue;
            seen.add(fileKey);
            const metadata = await stat(canonical);
            if (!metadata.isFile())
                throw new Error(`Pinned context is not a regular file: ${configured}`);
            const kind = classifyMemory(candidate, canonical, metadata);
            const isMemory = kind === "curated";
            const maxFileBytes = this.#options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
            if (metadata.size > maxFileBytes && !(preview && isMemory)) {
                throw new Error(`Pinned context exceeds ${maxFileBytes} bytes: ${configured}`);
            }
            const diskBytes = await readFile(canonical);
            const memory = kind ? memorySnapshot(diskBytes, isMemory) : undefined;
            const content = memory?.content ?? diskBytes.toString("utf8");
            const sha256 = createHash("sha256").update(diskBytes).digest("hex");
            const fileTokens = memory?.budgetTokens ?? estimateTokens(content);
            if (isMemory)
                memoryTokens = fileTokens;
            estimatedTokens += fileTokens;
            diagnostics.push({ path: canonical, status: "loaded", estimatedTokens: fileTokens, sha256 });
            files.push({ path: canonical, content });
        }
        const maxPinnedTokens = this.#options.maxPinnedTokens;
        if (preview) {
            const proposedTotal = memoryTokens === undefined ? estimatedTokens : estimatedTokens - memoryTokens + preview.proposedTokens;
            // Permit shrinking existing over-budget memory without dropping any file content.
            if (proposedTotal > Math.max(maxPinnedTokens, estimatedTokens)) {
                throw new Error(`Curated memory would exceed the pinned context token budget (${proposedTotal} > ${maxPinnedTokens}). Shorten or remove an existing fact.`);
            }
        }
        else if (estimatedTokens > maxPinnedTokens) {
            const breakdown = diagnostics
                .filter((item) => item.status === "loaded")
                .map((item) => `${item.path}=${item.estimatedTokens}`)
                .join(", ");
            throw new Error(`Pinned context estimate ${estimatedTokens} exceeds maxPinnedTokens ${this.#options.maxPinnedTokens}; ${breakdown}`);
        }
        const prefixSha256 = createHash("sha256")
            .update(files.map((file) => `${file.path}\0${file.content}`).join("\0"))
            .digest("hex");
        return { files, diagnostics, estimatedTokens, prefixSha256 };
    }
}
export function orderPinnedFiles(files) {
    const unique = [...new Set(files)];
    const first = FIRST.filter((name) => unique.includes(name));
    const middle = unique.filter((name) => !FIRST.includes(name) && name !== GLOBAL_MEMORY_FILE).sort((left, right) => left.localeCompare(right));
    return [...first, ...middle, ...(unique.includes(GLOBAL_MEMORY_FILE) ? [GLOBAL_MEMORY_FILE] : [])];
}
function memorySnapshot(bytes, curated = true) {
    const decoded = decodeUnicodeText(bytes);
    if (!decoded)
        throw new Error(curated ? "MEMORY.md must be valid Unicode text" : "Pinned memory files must be valid Unicode text");
    const stored = filterMemoryText(decoded.text);
    const projected = curated ? renderCuratedMemory(decoded.text) : decoded.text;
    const content = projected === decoded.text ? stored : filterMemoryText(projected);
    // Budget the full stored text and the model view. Hiding metadata cannot grow the allowance.
    const budgetTokens = Math.max(estimateTokens(stored), estimateTokens(content));
    return { content, budgetTokens };
}
function validateConfiguredPath(path) {
    if (!path.trim() || isAbsolute(path) || path.split(/[\\/]/).includes("..")) {
        throw new Error(`Pinned context path must be workspace-relative without traversal: ${path}`);
    }
}
function isWithin(root, target) {
    const path = relative(root, target);
    return path === "" || (!path.startsWith(`..${sep}`) && path !== ".." && !isAbsolute(path));
}
function isNodeError(error) {
    return error instanceof Error && "code" in error;
}
//# sourceMappingURL=context-loader.js.map