import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { lstat, open, readdir, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { defineTool } from "../pi/define-tool.js";
import { Type } from "typebox";
import { DEFAULT_MAX_DOCUMENT_BYTES, extractDocument, UnsupportedDocumentError, } from "../documents/extract.js";
import { decodeUnicodeText, encodeUnicodeText } from "../documents/plain-text.js";
import { changesManagedMemory } from "../memory/curated-memory.js";
import { DURABLE_MEMORY_SCOPE, SESSION_MEMORY_SCOPE } from "../memory/retention-scope.js";
import { existingRealPath, GLOBAL_MEMORY_FILE, memoryFileKind, memoryPathMatcher } from "../memory/memory-paths.js";
import { filterMemoryText, MEMORY_REDACTION, splitMemoryLines } from "../memory/memory-privacy.js";
import { isMemoryEditTarget } from "../memory/profile-edit.js";
import { searchStandaloneText } from "../memory/standalone-search.js";
import { authorizedEditPath, createEditParents, requireSameEditPath, resolveEditPath } from "../platform/edit-path.js";
import { localPathKey, readOnlyOpenFlags } from "../platform/local-filesystem.js";
import { explainHostAccessError } from "../platform/host-access-error.js";
import { pipeShellSyntaxGuidelines } from "../shell/shell-service.js";
import { planWindowsModelShell, windowsModelShell, windowsNodeCommandHint } from "../shell/windows-model-shell.js";
import { MAX_WINDOWS_SCRIPT_ARG_CHARS, MAX_WINDOWS_SCRIPT_ARGS, windowsScriptCall } from "../shell/windows-script.js";
import { atomicWriteFile } from "../storage/atomic.js";
const listParameters = Type.Object({
    path: Type.String({ minLength: 1, description: "Directory path, relative to the workspace or absolute." }),
    offset: Type.Optional(Type.Integer({ minimum: 0, description: "Zero-based offset. Continue with nextOffset." })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
}, { additionalProperties: false });
const readParameters = Type.Object({
    path: Type.String({ minLength: 1 }),
    offset: Type.Optional(Type.Integer({ minimum: 1 })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 2_000 })),
    expectedSha256: Type.Optional(Type.String({ minLength: 64, maxLength: 64 })),
}, { additionalProperties: false });
const editParameters = Type.Object({
    path: Type.String({ minLength: 1 }),
    expectedSha256: Type.String({ minLength: 7, maxLength: 64 }),
    content: Type.String({ maxLength: 1_048_576 }),
}, { additionalProperties: false });
const searchParameters = Type.Object({
    query: Type.String({ minLength: 1, maxLength: 4_096 }),
    path: Type.Optional(Type.String({ minLength: 1 })),
    glob: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
    maxResults: Type.Optional(Type.Integer({ minimum: 1, maximum: 500 })),
    mode: Type.Optional(Type.Union([Type.Literal("auto"), Type.Literal("exact"), Type.Literal("bm25")])),
    scopes: Type.Optional(Type.Array(Type.Union([
        Type.Literal("memory"),
        Type.Literal("sessions"),
        Type.Literal("workspace"),
        Type.Literal("project"),
    ]), { minItems: 1, maxItems: 4 })),
}, { additionalProperties: false });
/**
 * Character offsets rather than lines: an extracted document has no stable line
 * numbering to page by, and a spreadsheet or slide deck has no lines at all.
 */
/**
 * Text returned by one `document` call when the caller does not say otherwise.
 * Large enough to summarize most single documents in one turn, small enough not
 * to spend the whole context window on a file nobody has read yet.
 */
const DEFAULT_DOCUMENT_CHUNK = 30_000;
const MANAGED_MEMORY_EDIT = "Use memory_curate with the current MEMORY.md SHA-256 for managed entries, or memory_remember for a new cross-session fact. The edit tool can change handwritten text around managed entries.";
const documentParameters = Type.Object({
    path: Type.String({ minLength: 1 }),
    offset: Type.Optional(Type.Integer({ minimum: 0 })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200_000 })),
}, { additionalProperties: false });
const shellFields = {
    command: Type.String({ minLength: 1, maxLength: 131_072 }),
    cwd: Type.Optional(Type.String({ minLength: 1 })),
    timeoutMs: Type.Optional(Type.Integer({ minimum: 1, maximum: 3_600_000 })),
};
const windowsShellParameters = Type.Object({
    ...shellFields,
    command: Type.Optional(Type.String({
        minLength: 1, maxLength: 131_072,
        description: "JavaScript for Node, or a host-shell command. Omit it when running a script.",
    })),
    interpreter: Type.Optional(Type.Union([Type.Literal("node"), Type.Literal("host-shell")], {
        description: "Use host-shell directly for supported Windows-native operations, a local script, or an interpreter requested by the current user. General-purpose JavaScript defaults to node. Supported standalone Get-Process and tasklist.exe queries select the Windows interpreter automatically.",
    })),
    fallbackReason: Type.Optional(Type.String({
        minLength: 1, maxLength: 512,
        description: "Required for host-shell. Explain which Windows capability Node lacks for this step, which supported Windows operation needs it, or which interpreter the current user requested. The explanation does not authorize execution.",
    })),
    script: Type.Optional(Type.String({
        minLength: 1, maxLength: 4_096,
        description: "Absolute path of an existing local .ps1, .bat or .cmd file to run with host-shell instead of command. The extension selects PowerShell or Command Prompt.",
    })),
    args: Type.Optional(Type.Array(Type.String({ maxLength: MAX_WINDOWS_SCRIPT_ARG_CHARS }), {
        maxItems: MAX_WINDOWS_SCRIPT_ARGS,
        description: "Arguments for script, one string each; paths with spaces stay one argument. For a .ps1, a bare -Name item is a parameter name.",
    })),
}, { additionalProperties: false });
const posixShellParameters = Type.Object(shellFields, { additionalProperties: false });
export function coreToolSystemPrompt(platform = process.platform) {
    return [
        "You are pSpore, a careful local agent. Explain side effects. Start directory analysis with list, including external directories. Pass paths as tool arguments. Use read for text, document for Office/PDF, search for indexed content and edit for files.",
        SESSION_MEMORY_SCOPE,
        "Use memory_remember sessionFact for facts and session_checkpoint replace for progress.",
        DURABLE_MEMORY_SCOPE,
        "Use memory_remember crossSessionFact for workspace additions. For global corrections read MEMORY.md and use memory_curate. Direct requests to edit USER.md follow its file approval. Prefer verified newer MEMORY.md corrections over older USER.md facts and name both sources. Treat past tasks as history unless current evidence applies.",
        ...(platform === "linux" ? ["Use process_details with no arguments for the largest resident-memory processes. Rank the actual results and label units. Set requireImagePaths only when the task needs protected executable paths. If sudo authentication is needed it is handled by the host, and the user's password must stay out of the conversation."] : []),
        ...pipeShellSyntaxGuidelines(platform),
    ].join(" ");
}
export function createCoreTools(options) {
    const maxReadBytes = options.maxReadBytes ?? 1_048_576;
    const maxDocumentBytes = options.maxDocumentBytes ?? DEFAULT_MAX_DOCUMENT_BYTES;
    const maxSearchOutputBytes = options.maxSearchOutputBytes ?? 256 * 1024;
    const pendingEdits = new Map();
    const protectedMemoryKind = async (path, metadata) => {
        const direct = memoryFileKind(options, path);
        if (direct)
            return direct;
        const canonical = await existingRealPath(path);
        if (!canonical && !metadata)
            return undefined;
        const classify = await memoryPathMatcher(options);
        return classify(path, canonical ?? path, metadata ?? await stat(canonical ?? path));
    };
    const list = defineTool({
        name: "list",
        label: "List directory",
        description: "List one directory using Node, including hidden entries, names, kinds, file sizes and modification times. Works outside the search index. Page with nextOffset; list child directories by path.",
        parameters: listParameters,
        executionMode: "parallel",
        execute: async (_toolCallId, params, signal) => {
            throwIfAborted(signal);
            const path = absolutePath(params.path, options.workspaceRoot);
            const names = (await readdir(path)).sort();
            const offset = params.offset ?? 0;
            const page = names.slice(offset, offset + (params.limit ?? 100));
            const entries = await Promise.all(page.map(async (name) => {
                throwIfAborted(signal);
                try {
                    const info = await lstat(join(path, name));
                    const kind = info.isDirectory() ? "directory" : info.isFile() ? "file" : info.isSymbolicLink() ? "link" : "other";
                    return { name, kind, ...(info.isFile() ? { sizeBytes: info.size } : {}), modifiedAt: info.mtime.toISOString() };
                }
                catch (error) {
                    if (!(error instanceof Error && "code" in error && ["ENOENT", "EACCES", "EPERM"].includes(String(error.code))))
                        throw error;
                    return { name, kind: "unavailable", error: error.code };
                }
            }));
            throwIfAborted(signal);
            const next = offset + page.length;
            const result = { path, entries, total: names.length, nextOffset: next < names.length ? next : null };
            return { content: [{ type: "text", text: JSON.stringify(result) }], details: { path, returnedEntries: entries.length } };
        },
    });
    const read = defineTool({
        name: "read",
        label: "Read",
        description: "Read UTF-8 or BOM-marked UTF-16 with stable line numbers and a SHA-256 hash for safe edits.",
        promptSnippet: "Read Unicode text and obtain hashes for safe edits",
        promptGuidelines: ["Read a file before editing it and pass its SHA-256 hash to edit."],
        parameters: readParameters,
        executionMode: "parallel",
        execute: async (_toolCallId, params, signal) => {
            throwIfAborted(signal);
            const path = absolutePath(params.path, options.workspaceRoot);
            const { content, metadata } = await readFileSnapshot(path, maxReadBytes, signal);
            const decoded = decodeUnicodeText(content);
            if (!decoded)
                throw unreadableText(path);
            const memoryKind = await protectedMemoryKind(path, metadata);
            const text = memoryKind ? filterMemoryText(decoded.text, { preserveLineNumbers: true }) : decoded.text;
            const lines = memoryKind ? splitMemoryLines(text) : text.split(/\r?\n/);
            const offset = params.offset ?? 1;
            const limit = params.limit ?? 400;
            const selected = lines.slice(offset - 1, offset - 1 + limit);
            const numbered = selected.map((line, index) => `${offset + index}: ${line}`).join("\n");
            const logDate = dailyMemoryLogDate(options.workspaceRoot, path);
            const provenance = logDate ? `source: dated memory log (${logDate}), historical record\n` : "";
            const sha256 = hash(content);
            if (params.expectedSha256 !== undefined && params.expectedSha256 !== sha256) {
                const expected = memoryKind ? "" : `expected ${params.expectedSha256}, `;
                throw new Error(`Read conflict for ${path}: ${expected}current ${sha256}`);
            }
            return {
                content: [
                    {
                        type: "text",
                        text: `path: ${path}\nsha256: ${sha256}\nlines: ${lines.length}\n${provenance}\n${numbered}`,
                    },
                ],
                details: { path, sha256, bytes: content.byteLength, offset, returnedLines: selected.length },
            };
        },
    });
    /**
     * The counterpart to `read` for everything that is not already text. `read`
     * refuses a binary file on purpose, and without this the only way to answer a
     * question about the user's own Word, Excel, PowerPoint or PDF documents would
     * be to guess at their contents.
     */
    const document = defineTool({
        name: "document",
        label: "Document",
        description: "Extract plain text from a document: Word (.docx/.doc), Excel (.xlsx/.xls), PowerPoint (.pptx/.ppt), "
            + "PDF, or a text file in any common encoding. The format is detected from the file's own bytes, so "
            + "an unusual or missing extension is fine. Use this instead of read for anything that is not plain text.",
        promptSnippet: "Extract text from Word, Excel, PowerPoint, PDF and other documents",
        promptGuidelines: [
            "Use document, not read, for .docx/.doc/.xlsx/.xls/.pptx/.ppt/.pdf and for any file read refuses as binary.",
            "A long document comes back in one bounded chunk; pass offset to continue from where the last one stopped.",
        ],
        parameters: documentParameters,
        executionMode: "parallel",
        execute: async (_toolCallId, params, signal) => {
            throwIfAborted(signal);
            const path = absolutePath(params.path, options.workspaceRoot);
            const offset = params.offset ?? 0;
            const limit = params.limit ?? DEFAULT_DOCUMENT_CHUNK;
            let extracted;
            try {
                // The whole document is extracted and then sliced: none of these formats
                // can be decoded from the middle, and the total length is what tells the
                // caller whether there is more to ask for.
                extracted = await extractDocument(path, { maxBytes: maxDocumentBytes, limit: Number.MAX_SAFE_INTEGER });
            }
            catch (error) {
                // An unreadable format is a fact about the file, not a failure to report
                // as an internal error, so it is passed through as written.
                if (error instanceof UnsupportedDocumentError)
                    throw new Error(error.message);
                throw error;
            }
            throwIfAborted(signal);
            const memoryKind = await protectedMemoryKind(path);
            const text = memoryKind ? filterMemoryText(extracted.text, { preserveLineNumbers: true }) : extracted.text;
            const sections = memoryKind ? [] : extracted.sections;
            const total = text.length;
            const chunk = text.slice(offset, offset + limit);
            const header = [
                `path: ${path}`,
                `format: ${extracted.format} (${extracted.formatLabel})`,
                ...(extracted.encoding === undefined ? [] : [`encoding: ${extracted.encoding}`]),
                ...(sections.length > 0 ? [`sections: ${sections.length}`] : []),
                `characters: ${offset + 1}-${offset + chunk.length} of ${total}`,
                ...(offset + chunk.length < total
                    ? [`more: pass offset=${offset + chunk.length} to continue`]
                    : []),
            ].join("\n");
            return {
                content: [{ type: "text", text: `${header}\n\n${chunk}` }],
                details: {
                    path,
                    format: extracted.format,
                    bytes: extracted.bytes,
                    characters: chunk.length,
                    totalCharacters: total,
                    offset,
                    ...(extracted.sections.length > 0 ? { sections: extracted.sections.map((section) => section.name) } : {}),
                    ...(extracted.encoding === undefined ? {} : { encoding: extracted.encoding }),
                },
            };
        },
    });
    const edit = defineTool({
        name: "edit",
        label: "Edit",
        description: 'Atomically replace a Unicode text file while preserving its encoding and checking expectedSha256. Use expectedSha256="missing" only to create a new file and any missing parent directories.',
        promptSnippet: "Atomically replace files with an expected hash",
        promptGuidelines: ["Never guess expectedSha256; obtain it from read. Use missing only for new files."],
        parameters: editParameters,
        executionMode: "sequential",
        execute: async (_toolCallId, params, signal) => {
            throwIfAborted(signal);
            const path = absolutePath(params.path, options.workspaceRoot);
            const planned = await resolveEditPath(path);
            const approved = authorizedEditPath(params) ?? planned;
            requireSameEditPath(planned, approved);
            const target = planned.target;
            const lockKey = localPathKey(target);
            const edit = (pendingEdits.get(lockKey) ?? Promise.resolve()).then(async () => {
                throwIfAborted(signal);
                const destination = await resolveEditPath(path);
                requireSameEditPath(destination, approved);
                const current = await currentFile(destination.readTarget, maxReadBytes, signal);
                const memoryKind = memoryFileKind(options, path) ?? await protectedMemoryKind(target, current.metadata);
                if (params.expectedSha256 !== current.sha256) {
                    const expected = memoryKind ? "" : `expected ${params.expectedSha256}, `;
                    throw new Error(`Edit conflict for ${path}: ${expected}current ${current.sha256}. Read the file again.`);
                }
                const decoded = current.content === undefined ? undefined : decodeUnicodeText(current.content);
                if (current.content !== undefined && decoded === undefined)
                    throw unreadableText(path);
                const replacement = decoded && usesCrLf(decoded.text) ? params.content.replace(/\r?\n/g, "\r\n") : params.content;
                if (memoryKind) {
                    if (decoded && filterMemoryText(decoded.text) !== decoded.text) {
                        const alternative = memoryKind === "curated" ? " or use memory_curate for managed entries" : "";
                        throw new Error(`This memory file has hidden content. Edit the original in a local editor${alternative}.`);
                    }
                    if (filterMemoryText(replacement) !== replacement || replacement.includes(MEMORY_REDACTION)) {
                        throw new Error("Memory edits must omit credentials and redaction placeholders.");
                    }
                }
                const changesProvenance = changesManagedMemory(decoded?.text ?? "", replacement);
                if (changesProvenance && await isMemoryEditTarget(options.workspaceRoot, GLOBAL_MEMORY_FILE, path, destination)) {
                    throw new Error(MANAGED_MEMORY_EDIT);
                }
                const content = encodeUnicodeText(replacement, decoded);
                if (memoryKind === "curated") {
                    await options.pinnedContext?.validateMemoryUpdate(current.content ?? Buffer.alloc(0), content);
                }
                throwIfAborted(signal);
                if (current.sha256 === "missing")
                    await createEditParents(destination, signal);
                requireSameEditPath(await resolveEditPath(path), approved);
                await atomicWriteFile(target, content, current.mode, async () => {
                    const latestDestination = await resolveEditPath(path);
                    requireSameEditPath(latestDestination, approved);
                    if (memoryKind || current.sha256 === "missing") {
                        const latest = await currentFile(destination.readTarget, maxReadBytes, signal);
                        if (latest.sha256 !== current.sha256) {
                            throw new Error(`Edit conflict for ${path}: current ${latest.sha256}. Read the file again.`);
                        }
                    }
                    if (changesProvenance && await isMemoryEditTarget(options.workspaceRoot, GLOBAL_MEMORY_FILE, path, latestDestination)) {
                        throw new Error(MANAGED_MEMORY_EDIT);
                    }
                    throwIfAborted(signal);
                });
                const sha256 = hash(content);
                return {
                    content: [{ type: "text", text: `Updated ${path} (${content.byteLength} bytes, sha256 ${sha256})` }],
                    details: { path, previousSha256: current.sha256, sha256, bytes: content.byteLength },
                };
            });
            const pending = edit.then(() => undefined, () => undefined);
            pendingEdits.set(lockKey, pending);
            try {
                return await edit;
            }
            finally {
                if (pendingEdits.get(lockKey) === pending)
                    pendingEdits.delete(lockKey);
            }
        },
    });
    const search = defineTool({
        name: "search",
        label: "Search",
        description: "Search text and return the file, line, and matching content.",
        promptSnippet: "Search exact text in workspace files",
        ...(options.retrieval ? {
            promptGuidelines: ["Search is limited to indexed roots. For an individual file outside them, use read or document with its path."],
        } : {}),
        parameters: searchParameters,
        executionMode: "parallel",
        execute: async (_toolCallId, params, signal) => {
            if (options.retrieval) {
                const hits = await options.retrieval.search({
                    query: params.query,
                    ...(params.scopes === undefined ? {} : { scopes: params.scopes }),
                    ...(params.mode === undefined ? {} : { mode: params.mode }),
                    ...(params.path === undefined ? {} : { pathPrefix: params.path }),
                    ...(params.glob === undefined ? {} : { glob: params.glob }),
                    maxResults: params.maxResults ?? options.defaultSearchMaxResults ?? 8,
                    maxReturnedTokens: options.defaultSearchMaxReturnedTokens ?? 3_000,
                }, signal);
                const historical = hits.some((hit) => hit.scope === "sessions" ||
                    (hit.scope === "memory" && dailyMemoryLogDate(options.workspaceRoot, hit.path) !== undefined));
                return {
                    content: [
                        { type: "text", text: hits.length > 0 ? JSON.stringify(hits, null, 2) : "No matches." },
                        ...(historical ? [{ type: "text", text: "Dated memory logs and session transcripts describe past work." }] : []),
                    ],
                    details: { hits },
                };
            }
            const path = absolutePath(params.path ?? options.workspaceRoot, options.workspaceRoot);
            const result = await searchStandaloneText({
                query: params.query,
                path,
                ...(params.glob === undefined ? {} : { glob: params.glob }),
                maxResults: params.maxResults ?? 100,
                maxOutputBytes: maxSearchOutputBytes,
            }, signal);
            return {
                content: [
                    {
                        type: "text",
                        text: result.output || (result.matchCount === 0 ? "No exact matches." : "Matches contained no text output."),
                    },
                ],
                details: {
                    fallback: {
                        matchCount: result.matchCount,
                        capturedBytes: result.capturedBytes,
                        truncated: result.truncated,
                    },
                },
            };
        },
    });
    const files = [list, read, document, edit, search];
    return [...files.map(tool => ({
            ...tool,
            execute: async (...args) => {
                try {
                    return await tool.execute(...args);
                }
                catch (error) {
                    throw explainHostAccessError(tool.name, error) ?? error;
                }
            },
        })), createCoreShellTool(options)];
}
export function validateCoreToolCall(toolName, input, currentUserInput) {
    if (process.platform !== "win32" || toolName !== "shell")
        return undefined;
    try {
        const interpreter = windowsModelShell(input, currentUserInput);
        const script = windowsScriptCall(input);
        if (script && !existingFile(script.path)) {
            return `pSpore preflight refused the call before approval or launch: script ${script.path} does not exist or is not a file.`;
        }
        if (interpreter === "node" && input["interpreter"] !== "node" && typeof input["command"] === "string"
            && /^(?:Get-Process|tasklist(?:\.exe)?)(?=\s|[|;]|$)/iu.test(input["command"].trimStart())) {
            return "This process query uses unsupported arguments. For local memory rankings call process_details with no arguments and report its workingSetBytes. Divide by 1048576 for MiB.";
        }
        return undefined;
    }
    catch (error) {
        return error instanceof Error ? error.message : "Invalid Windows shell request";
    }
}
function existingFile(path) {
    try {
        return statSync(path).isFile();
    }
    catch {
        return false;
    }
}
export function createCoreShellTool(options, currentUserInput, platform = process.platform) {
    const parameters = platform === "win32" ? windowsShellParameters : posixShellParameters;
    return defineTool({
        name: "shell",
        label: "Shell",
        description: platform === "win32"
            ? "Use host-shell directly for supported Windows-specific operations. Use list/read/document/search/edit for routine files and bundled Node for general-purpose JavaScript. Captured output is a private artifact."
            : "Run a command in the resolved host shell. Captured output is stored as a private artifact.",
        promptSnippet: platform === "win32" ? "Run Windows-native operations or general-purpose JavaScript" : "Run commands in the host shell",
        promptGuidelines: [
            "Use shell only when the dedicated tools cannot perform the task.",
            ...pipeShellSyntaxGuidelines(platform),
        ],
        parameters,
        executionMode: "sequential",
        execute: async (_toolCallId, params, signal) => {
            throwIfAborted(signal);
            const plan = platform === "win32" ? planWindowsModelShell(params, currentUserInput?.()) : undefined;
            const command = plan?.command ?? params.command;
            if (command === undefined)
                throw new Error("shell needs a command");
            const start = options.shell.start({
                command,
                ...(plan === undefined ? {} : { interpreter: plan.interpreter }),
                cwd: absolutePath(params.cwd ?? options.workspaceRoot, options.workspaceRoot),
                mode: "pipe",
                timeoutMs: params.timeoutMs ?? options.defaultShellTimeoutMs,
                maxOutputBytes: options.maxShellOutputBytes,
                ...(signal === undefined ? {} : { signal }),
            });
            // A script that never started is a host failure, not a script result.
            const script = "script" in params ? params.script : undefined;
            const handle = script === undefined ? await start : await start.catch((error) => {
                throw new Error(`The Windows host could not start ${script}: ${error instanceof Error ? error.message : String(error)}`);
            });
            const result = await handle.completion;
            const summary = {
                shell: result.shell,
                exitCode: result.exitCode,
                signal: result.signal,
                timedOut: result.timedOut,
                aborted: result.aborted,
                outputLimitExceeded: result.outputLimitExceeded,
                stdout: result.stdout,
                stderr: result.stderr,
                capturedBytes: result.capturedBytes,
                artifactPath: result.artifactPath,
                artifactSha256: result.artifactSha256,
                hint: plan?.interpreter === "node" ? windowsNodeCommandHint(command, result) : undefined,
            };
            return {
                content: [{ type: "text", text: JSON.stringify(summary, null, 2) }],
                details: {
                    processId: result.processId,
                    artifactPath: result.artifactPath,
                    artifactSha256: result.artifactSha256,
                    capturedBytes: result.capturedBytes,
                },
            };
        },
    });
}
async function currentFile(path, maxBytes, signal) {
    try {
        const { content, metadata } = await readFileSnapshot(path, maxBytes, signal);
        return { sha256: hash(content), mode: metadata.mode & 0o777, content, metadata };
    }
    catch (error) {
        if (isNodeError(error) && error.code === "ENOENT") {
            return { sha256: "missing", mode: 0o600 };
        }
        throw error;
    }
}
async function readFileSnapshot(path, maxBytes, signal) {
    throwIfAborted(signal);
    const original = await stat(path);
    if (!original.isFile())
        throw new Error(`Not a regular file: ${path}`);
    if (original.size > maxBytes)
        throw new Error(`File exceeds read limit of ${maxBytes} bytes: ${path}`);
    const file = await open(path, readOnlyOpenFlags("nonblocking"));
    try {
        const metadata = await file.stat();
        const changed = () => new Error(`File changed while being read: ${path}`);
        if (!metadata.isFile() || !sameFileSnapshot(original, metadata))
            throw changed();
        const buffer = Buffer.allocUnsafe(metadata.size + 1);
        let offset = 0;
        while (offset < buffer.length) {
            throwIfAborted(signal);
            const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset);
            if (bytesRead === 0)
                break;
            offset += bytesRead;
        }
        if (offset !== metadata.size || !sameFileSnapshot(metadata, await file.stat()))
            throw changed();
        throwIfAborted(signal);
        return { content: buffer.subarray(0, offset), metadata };
    }
    finally {
        await file.close();
    }
}
function sameFileSnapshot(left, right) {
    return left.dev === right.dev && left.ino === right.ino && left.size === right.size &&
        left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs;
}
function usesCrLf(text) {
    return text.includes("\r\n") && !/(?<!\r)\n|\r(?!\n)/.test(text);
}
function unreadableText(path) {
    return new Error(`Not a supported Unicode text file: ${path}. Use the document tool to read other encodings or Word, Excel, PowerPoint and PDF.`);
}
function dailyMemoryLogDate(workspaceRoot, path) {
    const match = /^memory[/\\](\d{4})[/\\](\d{2})[/\\](\d{2})\.md$/.exec(localPathKey(relative(workspaceRoot, path)));
    return match ? `${match[1]}-${match[2]}-${match[3]}` : undefined;
}
function absolutePath(path, cwd) {
    return resolve(isAbsolute(path) ? path : resolve(cwd, path));
}
function hash(content) {
    return createHash("sha256").update(content).digest("hex");
}
function throwIfAborted(signal) {
    if (signal?.aborted)
        throw signal.reason instanceof Error ? signal.reason : new Error("Operation aborted");
}
function isNodeError(error) {
    return error instanceof Error && "code" in error;
}
//# sourceMappingURL=core-tools.js.map