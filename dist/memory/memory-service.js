import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { chmod, lstat, mkdir, open } from "node:fs/promises";
import { join } from "node:path";
import { defaultConfig } from "../config/config.js";
import { decodeUnicodeText, encodeUnicodeText } from "../documents/plain-text.js";
import { atomicWriteFile } from "../storage/atomic.js";
import { PinnedContextLoader } from "./context-loader.js";
import { inspectMemory, normalizeFactForDedup } from "./curated-memory.js";
import { applyMemoryPatch, applyMemoryPatchWithChanges, MAX_MEMORY_PATCH_PARTS, MemoryPatchEditError, MemoryPatchSourceError, narrowFramedLiteralEdit, narrowWholeEntryEdit } from "./curated-memory-patch.js";
import { describeCurationChanges } from "./curation-receipt.js";
import { GLOBAL_MEMORY_FILE } from "./memory-paths.js";
import { filterMemoryText, splitMemoryLines } from "./memory-privacy.js";
import { UserFactSourceError } from "./user-fact-source.js";
export class InlineLiteralReviewRequired extends Error {
    draft;
    rejection;
    constructor(draft, rejection) {
        super(rejection.message);
        this.draft = draft;
        this.rejection = rejection;
    }
}
export const ENTRY_ID_PATTERN = "^[a-f0-9]{64}$";
export const SOURCE_REFERENCE_PATTERN = "^(?:session|run|file):[A-Za-z0-9._/:@-]{1,240}$";
const ENTRY_ID = new RegExp(ENTRY_ID_PATTERN);
const SOURCE_REFERENCE = new RegExp(SOURCE_REFERENCE_PATTERN);
const SENSITIVE_SOURCE_PATH = /(?:^|[/:])(?:\.env(?:\.[^/]*)?|credentials?|secrets?|\.ssh|\.gnupg)(?:\/|$)|\.(?:pem|key|p12|pfx)$/i;
const MANAGED_MARKER = /pSpore-memory-entry:([a-f0-9]{64})/g;
const MAX_CURATION_ISSUES = 6;
export class MemoryService {
    #workspaceRoot;
    #pinnedContext;
    #clock;
    #idFactory;
    #timeZone;
    #tail = Promise.resolve();
    constructor(options) {
        this.#workspaceRoot = options.workspaceRoot;
        this.#pinnedContext = options.pinnedContext ?? new PinnedContextLoader({
            workspaceRoot: options.workspaceRoot,
            ...defaultConfig(options.workspaceRoot).context,
        });
        this.#clock = options.clock ?? (() => new Date());
        this.#idFactory = options.idFactory ?? randomUUID;
        this.#timeZone = options.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    }
    append(fact, source) {
        return this.#serialize(async () => {
            const normalized = validateFact(fact);
            validateSourceId(source.sessionId, "sessionId");
            if (source.runId !== undefined)
                validateSourceId(source.runId, "runId");
            const now = this.#clock();
            const parts = dateParts(now, this.#timeZone);
            const directory = await ensureDailyDirectory(this.#workspaceRoot, ["memory", parts.year, parts.month]);
            const path = join(directory, `${parts.day}.md`);
            const id = this.#idFactory();
            const sourceText = `session:${source.sessionId}${source.runId ? ` run:${source.runId}` : ""}`;
            const line = `- ${now.toISOString()} [${sourceText}] ${normalized} <!-- pSpore-memory:${id} -->\n`;
            await unlinkedRegularFileExists(path);
            const flags = constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY |
                (process.platform === "win32" ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK);
            const file = await open(path, flags, 0o600);
            try {
                const metadata = await file.stat();
                if (!metadata.isFile() || metadata.nlink > 1)
                    throw new Error("Memory must use a regular, unlinked file");
                await file.writeFile(line, "utf8");
                await file.sync();
            }
            finally {
                await file.close();
            }
            return { path, id, sha256: sha256(line) };
        });
    }
    async curate(expectedSha256, entries, recordedIn, verifyFact, signal) {
        if (!ENTRY_ID.test(expectedSha256))
            throw new Error("Read MEMORY.md and use its exact SHA-256");
        return this.#writeCurated(entries, expectedSha256, signal, recordedIn, verifyFact);
    }
    async checkRevision(expectedSha256) {
        const current = await readMemoryFile(join(this.#workspaceRoot, GLOBAL_MEMORY_FILE), 512 * 1024);
        if (current === undefined)
            throw missingMemoryConflict();
        checkExpectedHash(expectedSha256, sha256(current));
    }
    async rememberFact(fact, sessionId, signal, verifyFact, confirmSource) {
        validateSourceId(sessionId, "sessionId");
        if (splitMemoryLines(fact).length > 1)
            throw new Error("Supply one concise fact on a single line.");
        const confirmed = verifyFact ? verifyFact(validateCuratedFact(fact, true)) : fact;
        return this.#writeCurated([{ fact: confirmed, sources: [`session:${sessionId}`] }], undefined, signal, undefined, undefined, confirmSource);
    }
    #writeCurated(entries, expectedSha256, signal, recordedIn, verifyFact, confirmSource) {
        return this.#serialize(async () => {
            signal?.throwIfAborted();
            confirmSource?.();
            if (entries.length === 0 || entries.length > 50)
                throw new Error("memory_curate requires 1 to 50 entries");
            const path = join(this.#workspaceRoot, GLOBAL_MEMORY_FILE);
            const existing = await readMemoryFile(path);
            if (existing === undefined && expectedSha256 !== undefined)
                throw missingMemoryConflict();
            const current = existing ?? Buffer.alloc(0);
            const previousSha256 = sha256(current);
            if (expectedSha256 !== undefined)
                checkExpectedHash(expectedSha256, previousSha256);
            const decoded = decodeUnicodeText(current);
            if (!decoded)
                throw new Error("MEMORY.md must be valid Unicode text");
            const update = await curateEntries(decoded.text, entries, expectedSha256 === undefined, recordedIn, verifyFact);
            const content = encodeUnicodeText(update.content, decoded);
            if (!content.equals(current)) {
                await this.#pinnedContext.validateMemoryUpdate(current, content);
                await atomicWriteFile(path, content, 0o600, async () => {
                    if (verifyFact?.confirmInlineLiteral) {
                        signal?.throwIfAborted();
                        await verifyFact.confirmInlineLiteral();
                        signal?.throwIfAborted();
                    }
                    if (existing === undefined) {
                        signal?.throwIfAborted();
                        confirmSource?.();
                        await reserveMemoryFile(path);
                    }
                    else {
                        // Recheck after syncing the temporary file in case an editor saved during validation.
                        const latest = await readMemoryFile(path);
                        if (latest === undefined)
                            throw missingMemoryConflict();
                        checkExpectedHash(previousSha256, sha256(latest));
                    }
                    signal?.throwIfAborted();
                    confirmSource?.();
                    verifyFact?.confirmSource?.();
                });
            }
            return { path, previousSha256, sha256: sha256(content), added: update.added, replaced: update.replaced, removed: update.removed,
                ...(update.metadataOnlyUpdated ? { metadataOnlyUpdated: update.metadataOnlyUpdated } : {}),
                ...(update.changeSummary ? { changeSummary: update.changeSummary } : {}),
                ...(verifyFact && recordedIn && (update.added || update.replacedFact) ? { recordedIn } : {}) };
        });
    }
    #serialize(operation) {
        const result = this.#tail.then(operation, operation);
        this.#tail = result.then(() => undefined, () => undefined);
        return result;
    }
}
async function curateEntries(current, entries, singleAddition, recordedIn, verifyFact) {
    const proposed = singleAddition ? entries[0] : undefined;
    const exactFact = proposed && "fact" in proposed ? proposed.fact.trim() : undefined;
    const existing = inspectMemory(current, exactFact);
    const eol = /\r?\n/.exec(current)?.[0] ?? "\n";
    const markerCounts = new Map();
    for (const [, id] of current.matchAll(MANAGED_MARKER)) {
        if (id)
            markerCounts.set(id, (markerCounts.get(id) ?? 0) + 1);
    }
    const findTarget = (id) => ENTRY_ID.test(id) && markerCounts.get(id) === 1
        ? existing.managed.find((item) => item.id === id) : undefined;
    const requireTarget = (id) => {
        const target = findTarget(id);
        if (!target)
            throw new Error("Memory conflict: the target marker does not identify one editable entry. Read MEMORY.md again.");
        return target;
    };
    const patches = entries.filter((entry) => entry.operation === "patch");
    const normalizedPatches = new Map();
    if (patches.length) {
        for (const patch of patches) {
            const target = requireTarget(patch.entryId);
            if (patch.expectedSources !== undefined) {
                const listed = validateMemorySources(patch.expectedSources);
                const saved = new Set(target.sources);
                if (listed.length !== saved.size || !listed.every((source) => saved.has(source))) {
                    throw new Error("Patch preserves the saved sources. Omit sources or copy the exact current source list from MEMORY.md. To change sources, use replace with the unchanged fact and replaceSources.");
                }
            }
            const [whole] = patch.edits;
            if (patch.edits.length === 1 && patch.supplement === undefined && whole?.before === target.fact) {
                const edit = narrowWholeEntryEdit(whole);
                if (edit) {
                    normalizedPatches.set(patch, { edit, statementToVerify: whole.after });
                }
                else {
                    const literal = narrowFramedLiteralEdit(whole);
                    if (literal && verifyFact?.verifiesWholePatchStatement?.(whole.after)) {
                        normalizedPatches.set(patch, { edit: literal });
                    }
                }
            }
        }
        const fragments = patches.flatMap((patch) => {
            const normalized = normalizedPatches.get(patch);
            if (!normalized)
                return patch.edits.map(({ after }) => after);
            return normalized.statementToVerify === undefined ? [] : [normalized.edit.after];
        });
        const supplements = patches.flatMap(({ supplement }) => supplement === undefined ? [] : [supplement]);
        if (fragments.length + supplements.length > MAX_MEMORY_PATCH_PARTS) {
            throw new Error(`memory_curate accepts at most ${MAX_MEMORY_PATCH_PARTS} patch parts per update.`);
        }
        if (!recordedIn || !verifyFact?.verifyPatch)
            throw new Error("A memory patch needs the current user's direct request.");
        try {
            await verifyFact.verifyPatch(fragments, supplements);
        }
        catch (error) {
            if (!(error instanceof MemoryPatchSourceError))
                throw error;
            const fragmentFields = [];
            const supplementFields = [];
            for (const [index, entry] of entries.entries()) {
                if (entry.operation !== "patch")
                    continue;
                const normalized = normalizedPatches.get(entry);
                if (!normalized || normalized.statementToVerify !== undefined) {
                    for (const [edit] of entry.edits.entries()) {
                        fragmentFields.push({ field: `entries[${index}].edits[${edit}].after`, derived: normalized !== undefined });
                    }
                }
                if (entry.supplement !== undefined)
                    supplementFields.push(`entries[${index}].supplement`);
            }
            const supplement = error.invalid ? error.message : "A supplement must be a complete statement with its scope.";
            const patch = entries.length === 1 ? patches[0] : undefined;
            const singleEdit = patch?.edits.length === 1 && patch.supplement === undefined ? patch.edits[0] : undefined;
            const draft = !error.invalid && patch && singleEdit && verifyFact.inlineLiteralReview
                ? inlineLiteralDraft(requireTarget(patch.entryId).fact, singleEdit) : undefined;
            const rejection = curationRejected([
                ...error.fragments.map((index) => {
                    const { field, derived } = fragmentFields[index];
                    if (!draft && verifyFact.inlineLiteralReview && !error.invalid && error.fragmentFailures?.get(index) === "excluded") {
                        return `${field} Patch after value unverified. Preserve the original qualifiers and isolate the exact old and new value only if the change is independent. Keep a required atomic batch together. No entry has been changed.`;
                    }
                    return `${field} ${error.describeFragment(index, derived)}`;
                }),
                ...error.supplements.map((index) => `${supplementFields[index]} ${supplement}`),
            ]);
            // Release the serialized file operation before asking the configured
            // model to assess meaning. A second attempt must pass the same CAS.
            if (!draft || !patch)
                throw rejection;
            const decision = verifyFact.inlineLiteralReview?.(draft);
            if (decision === "review")
                throw new InlineLiteralReviewRequired(draft, rejection);
            if (decision !== "approved")
                throw rejection;
            normalizedPatches.set(patch, { edit: draft.edit });
        }
    }
    let candidates;
    const verify = verifyFact && (async (fact, field) => {
        candidates ??= entries.flatMap((entry) => {
            if (entry.operation === "remove")
                return [];
            if (entry.operation === "patch") {
                const normalized = normalizedPatches.get(entry);
                return normalized?.statementToVerify === undefined ? [] : [normalized.statementToVerify];
            }
            const text = curatedFactText(entry.fact);
            if (entry.operation !== "replace")
                return [text];
            const target = findTarget(entry.entryId);
            return target && text !== target.fact
                ? [text, ...(entry.wholeEntryInstruction === undefined ? [] : [entry.wholeEntryInstruction])]
                : [];
        });
        try {
            return await verifyFact(fact, candidates.length > 1 ? candidates : undefined);
        }
        catch (error) {
            if (!(error instanceof UserFactSourceError))
                throw error;
            throw curationRejected([`${field} ${error.message}`]);
        }
    });
    const edits = new Map();
    const additions = [];
    const changedFacts = [];
    let replaced = 0;
    const changes = {};
    let metadataOnlyUpdated = 0;
    let removed = 0;
    let replacedFact = false;
    for (const [index, entry] of entries.entries()) {
        const field = `entries[${index}]`;
        if (entry.operation === undefined || entry.operation === "add") {
            const proposed = validateCuratedFact(entry.fact, singleAddition);
            const fact = verify ? validateCuratedFact(await verify(proposed, `${field}.fact`)) : proposed;
            additions.push({ fact, sources: validateMemorySources(entry.sources) });
            continue;
        }
        if (entry.operation !== "replace" && entry.operation !== "remove" && entry.operation !== "patch") {
            throw new Error("Unknown memory curation operation");
        }
        const id = entry.entryId;
        const target = requireTarget(id);
        if (edits.has(id))
            throw new Error("Each memory entry can be targeted only once per update");
        if (entry.operation === "remove") {
            edits.set(id, { target, content: "" });
            removed += 1;
        }
        else {
            let fact;
            let supplied;
            let replaceSources = false;
            let patched;
            if (entry.operation === "patch") {
                const normalized = normalizedPatches.get(entry);
                if (normalized?.statementToVerify !== undefined && verify)
                    await verify(normalized.statementToVerify, `${field}.edits[0].after`);
                try {
                    patched = applyMemoryPatchWithChanges(target.fact, normalized ? [normalized.edit] : entry.edits, entry.supplement);
                }
                catch (error) {
                    if (!(error instanceof MemoryPatchEditError))
                        throw error;
                    const fragment = error.editIndex === undefined ? ".edits" : `.edits[${error.editIndex}].before`;
                    throw curationRejected([`${field}${fragment} ${error.message}`]);
                }
                fact = validateCuratedFact(patched.text);
                supplied = validateMemorySources(recordedIn ? [recordedIn] : []);
            }
            else {
                const proposed = validateCuratedFact(entry.fact);
                if (verify && proposed !== target.fact) {
                    const instruction = entry.wholeEntryInstruction?.trim();
                    if (!instruction || overlapsCurationFact(instruction, entries)) {
                        throw curationRejected([`${field}.wholeEntryInstruction A whole replacement could discard other saved facts. Their scope may still apply. Use patch with supplement for an exception or edits for a value change within the same scope. If the user expressly replaces the whole entry, copy that separate request in wholeEntryInstruction.`]);
                    }
                    await verify(instruction, `${field}.wholeEntryInstruction`);
                }
                fact = verify && proposed !== target.fact ? validateCuratedFact(await verify(proposed, `${field}.fact`)) : proposed;
                supplied = validateMemorySources(entry.sources);
                replaceSources = entry.replaceSources ?? false;
            }
            const changed = fact !== target.fact;
            const incoming = verifyFact && !changed ? supplied.filter((source) => source !== recordedIn) : supplied;
            const unchanged = verifyFact || entry.operation === "patch" ? !changed : entry.fact.trim() === target.fact.trim();
            if (recordedIn && !replaceSources && unchanged &&
                incoming.every((source) => source === recordedIn || target.sources.includes(source))) {
                edits.set(id, { target, content: current.slice(target.start, target.end) });
                continue;
            }
            const references = replaceSources && incoming.length ? incoming : [...new Set([...target.sources, ...incoming])];
            if (references.length > 20) {
                throw new Error("Memory source limit reached. Use replaceSources with up to 20 confirmed references to replace the source list.");
            }
            const sources = validateMemorySources(references);
            const content = formatEntry(fact, sources, id, target.eol) + target.finalEol;
            edits.set(id, { target, content });
            if (current.slice(target.start, target.end) !== content) {
                replaced += 1;
                if (!changed) {
                    metadataOnlyUpdated += 1;
                }
                else {
                    const kind = !patched ? "whole" : patched.edited && patched.appended ? "editedAndAppended"
                        : patched.edited ? "edited" : patched.appended ? "appended" : "reformatted";
                    changes[kind] = (changes[kind] ?? 0) + 1;
                }
            }
            if (changed)
                replacedFact = true;
            if (normalizeFactForDedup(fact) !== normalizeFactForDedup(target.fact))
                changedFacts.push(fact);
        }
    }
    let content = current;
    for (const { target, content: replacement } of [...edits.values()].sort((left, right) => right.target.start - left.target.start)) {
        content = content.slice(0, target.start) + replacement + content.slice(target.end);
    }
    const updated = edits.size ? inspectMemory(content) : existing;
    for (const fact of changedFacts) {
        if ((updated.facts.get(normalizeFactForDedup(fact)) ?? 0) > 1)
            throw duplicateFact();
    }
    const additionsText = [];
    for (const { fact, sources } of additions) {
        if (singleAddition && updated.hasExactFact)
            continue;
        const key = normalizeFactForDedup(fact);
        if (updated.facts.has(key)) {
            if (!singleAddition)
                throw duplicateFact();
            throw new Error("Memory conflict: a similar fact has different text. Read MEMORY.md to verify the existing wording. Use that exact text to retry, or make an explicit correction to the existing entry.");
        }
        updated.facts.set(key, 1);
        let id = sha256(key);
        for (let suffix = 1; markerCounts.has(id); suffix += 1)
            id = sha256(`${key}\0${suffix}`);
        markerCounts.set(id, 1);
        additionsText.push(formatEntry(fact, sources, id, eol));
    }
    if (additionsText.length) {
        if (updated.insertionPoint === undefined && updated.openFence) {
            throw new Error("Close the unfinished code block in MEMORY.md before adding a curated entry");
        }
        const index = updated.insertionPoint ?? content.length;
        const prefix = content.slice(0, index);
        const suffix = content.slice(index);
        const spacing = !prefix || /\r?\n[ \t]*\r?\n$/.test(prefix) ? "" : prefix.endsWith("\n") ? eol : eol + eol;
        const heading = updated.insertionPoint === undefined ? `## Entries${eol}${eol}` : "";
        content = prefix + spacing + heading + additionsText.join(eol) + eol + (suffix ? eol + suffix : "");
    }
    const added = additionsText.length;
    const changeSummary = describeCurationChanges({ ...changes, added, removed, metadata: metadataOnlyUpdated });
    return { content, added, replaced, removed, replacedFact, metadataOnlyUpdated, changeSummary };
}
function overlapsCurationFact(instruction, entries) {
    const wording = instruction.normalize();
    return entries.some((entry) => {
        const value = "fact" in entry ? curatedFactText(entry.fact) : entry.operation === "patch" ? entry.supplement : undefined;
        const fact = value?.normalize();
        return Boolean(fact && (fact.includes(wording) || wording.includes(fact)));
    });
}
function inlineLiteralDraft(fact, edit) {
    try {
        const updated = edit.before === fact ? edit.after : applyMemoryPatch(fact, [edit], undefined);
        const narrowed = narrowFramedLiteralEdit({ before: fact, after: updated });
        if (!narrowed || applyMemoryPatch(fact, [narrowed], undefined) !== updated)
            return undefined;
        validateCuratedFact(updated);
        if (filterMemoryText(fact) !== fact)
            return undefined;
        return { fact, edit: narrowed };
    }
    catch (error) {
        if (error instanceof MemoryPatchEditError)
            return undefined;
        throw error;
    }
}
function curationRejected(issues) {
    const visible = issues.slice(0, MAX_CURATION_ISSUES);
    const remaining = issues.length - visible.length;
    return new Error(["Nothing was saved for this batch. Correct the listed fields and retry the same batch.",
        ...visible, ...(remaining ? [`${remaining} more fields failed this validation.`] : [])].join("\n"));
}
function formatEntry(fact, sources, id, eol) {
    return `- ${fact} _(sources: ${sources.map((source) => `\`${source}\``).join(", ")})_${eol}  <!-- pSpore-memory-entry:${id} -->`;
}
function curatedFactText(value, singleAddition = false) {
    // Revisioned writes historically accepted wrapped text and whitespace control characters by folding them.
    const preserveLiteral = singleAddition || (splitMemoryLines(value).length === 1 && !/[\t\v\f]/u.test(value));
    return factText(value, preserveLiteral);
}
function validateCuratedFact(value, singleAddition = false) {
    return validateFactText(value, curatedFactText(value, singleAddition));
}
function factText(value, preserveInternalSpacing) {
    return (preserveInternalSpacing ? value : value.replace(/\s+/g, " ")).trim();
}
function validateFact(value, preserveInternalSpacing = false) {
    return validateFactText(value, factText(value, preserveInternalSpacing));
}
function validateFactText(value, fact) {
    if (filterMemoryText(value) !== value || filterMemoryText(fact) !== fact) {
        throw new Error("Credential-like values cannot be stored in memory");
    }
    if (!fact || fact.length > 2_000)
        throw new Error("Memory fact must contain 1 to 2000 characters");
    if (/<!--|-->|[\u0000-\u001f\uD800-\uDFFF]/u.test(fact))
        throw new Error("Memory facts must be plain text without control characters or HTML comments");
    return fact;
}
export function validateMemorySources(values) {
    if (values.length === 0 || values.length > 20)
        throw new Error("Every curated memory entry requires 1 to 20 source references");
    return [...new Set(values.map((value) => {
            const source = value.trim();
            if (!SOURCE_REFERENCE.test(source))
                throw new Error("Invalid memory source reference. Use session:ID, run:ID, or file:path.");
            if (filterMemoryText(source) !== source || (source.startsWith("file:") && SENSITIVE_SOURCE_PATH.test(source))) {
                throw new Error("Sensitive values or paths cannot be used as memory source references");
            }
            return source;
        }))].sort();
}
function validateSourceId(value, name) {
    if (!/^[A-Za-z0-9._:@-]{1,128}$/.test(value) || filterMemoryText(value) !== value)
        throw new Error(`${name} is invalid`);
}
function duplicateFact() {
    return new Error("Duplicate curated memory fact. Keep one current entry for each durable fact.");
}
function checkExpectedHash(expectedSha256, currentSha256) {
    if (expectedSha256 !== currentSha256) {
        throw new Error(`Memory conflict: current SHA-256 is ${currentSha256}. Read MEMORY.md again.`);
    }
}
function sha256(value) {
    return createHash("sha256").update(value).digest("hex");
}
function missingMemoryConflict() {
    return new Error("Memory conflict: MEMORY.md is missing. For a user-authorized cross-session fact, call memory_remember with crossSessionFact.");
}
async function reserveMemoryFile(path) {
    const file = await open(path, "wx", 0o600).catch((error) => {
        if (error instanceof Error && "code" in error && error.code === "EEXIST") {
            throw new Error("Memory conflict: MEMORY.md was created while saving. Read MEMORY.md again.");
        }
        throw error;
    });
    // An interrupted commit can leave an ordinary empty file that the next save can use.
    // Close the handle before checking the destination so Windows can replace it.
    const reserved = await file.stat({ bigint: true }).finally(() => file.close());
    const latest = await lstat(path, { bigint: true }).catch((error) => {
        if (isMissing(error))
            return undefined;
        throw error;
    });
    if (!reserved.isFile() || reserved.size !== 0n || reserved.nlink !== 1n ||
        !latest?.isFile() || latest.size !== 0n || latest.nlink !== 1n ||
        latest.dev !== reserved.dev || latest.ino !== reserved.ino || latest.birthtimeNs !== reserved.birthtimeNs ||
        latest.mtimeNs !== reserved.mtimeNs || latest.ctimeNs !== reserved.ctimeNs) {
        throw new Error("Memory conflict: the reserved MEMORY.md changed while saving. Read MEMORY.md again.");
    }
}
async function readMemoryFile(path, maximumBytes) {
    if (!await unlinkedRegularFileExists(path))
        return undefined;
    const flags = constants.O_RDONLY | (process.platform === "win32" ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const file = await open(path, flags);
    try {
        const metadata = await file.stat();
        if (!metadata.isFile() || metadata.nlink > 1)
            throw new Error("Memory must use a regular, unlinked file");
        if (maximumBytes !== undefined) {
            if (metadata.size > maximumBytes)
                throw new Error("Memory is too large for inline value review");
            const content = Buffer.alloc(metadata.size + 1);
            let length = 0;
            while (length < content.length) {
                const { bytesRead } = await file.read(content, length, content.length - length, length);
                if (bytesRead === 0)
                    return content.subarray(0, length);
                length += bytesRead;
            }
            throw new Error("Memory changed during inline value review");
        }
        return await file.readFile();
    }
    finally {
        await file.close();
    }
}
async function unlinkedRegularFileExists(path) {
    const metadata = await lstat(path).catch((error) => {
        if (isMissing(error))
            return undefined;
        throw error;
    });
    if (metadata === undefined)
        return false;
    if (!metadata.isFile() || metadata.nlink > 1)
        throw new Error("Memory must use a regular, unlinked file");
    return true;
}
async function ensureDailyDirectory(workspace, parts) {
    let path = workspace;
    for (const part of parts) {
        path = join(path, part);
        try {
            await mkdir(path, { mode: 0o700 });
        }
        catch (error) {
            if (!(error instanceof Error && "code" in error && error.code === "EEXIST"))
                throw error;
        }
        if (!(await lstat(path)).isDirectory())
            throw new Error("Daily memory must use a regular directory within the workspace");
    }
    await chmod(path, 0o700);
    return path;
}
function isMissing(error) {
    return error instanceof Error && "code" in error && error.code === "ENOENT";
}
function dateParts(date, timeZone) {
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
    }).formatToParts(date);
    const get = (type) => parts.find((part) => part.type === type)?.value;
    const year = get("year");
    const month = get("month");
    const day = get("day");
    if (!year || !month || !day)
        throw new Error(`Could not format memory date in timezone ${timeZone}`);
    return { year, month, day };
}
//# sourceMappingURL=memory-service.js.map