import { readFile, readdir, realpath, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { MAX_SESSION_CONTEXT_WINDOW, MIN_SESSION_CONTEXT_WINDOW } from "../settings/compaction-settings.js";
import { atomicWriteJson } from "../storage/atomic.js";
import { resolveSessionFile } from "./session-file.js";
import { SessionWorkingMemory } from "./working-memory.js";
export class SessionCatalog {
    #path;
    #sessionsRoot;
    #workspaceId;
    #cwd;
    #clock;
    #records = new Map();
    #tail = Promise.resolve();
    constructor(options, sessionsRoot, cwd) {
        this.#path = options.path;
        this.#sessionsRoot = sessionsRoot;
        this.#workspaceId = options.workspaceId;
        this.#cwd = cwd;
        this.#clock = options.clock ?? (() => new Date());
    }
    static async open(options) {
        const catalog = new SessionCatalog(options, await realpath(options.sessionsRoot), await realpath(options.cwd));
        await catalog.#initialize();
        return catalog;
    }
    list() {
        return [...this.#records.values()]
            .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id))
            .map((record) => structuredClone(record));
    }
    get(id) {
        const record = this.#records.get(id);
        return record ? structuredClone(record) : undefined;
    }
    async idle() {
        await this.#tail;
    }
    async add(input) {
        const id = sessionId(input.id, "session.id");
        const sessionFile = await this.resolveTranscript(input.sessionFile);
        const cwd = await realpath(input.cwd);
        const now = this.#clock().toISOString();
        const suppliedTitle = input.title?.trim();
        const record = {
            id,
            sessionFile,
            cwd,
            title: suppliedTitle ? boundedTitle(suppliedTitle) : defaultTitle(id),
            titleSource: suppliedTitle ? "user" : "default",
            ...(input.scheduled === undefined ? {} : { scheduled: scheduledOrigin(input.scheduled, "session.scheduled") }),
            createdAt: now,
            updatedAt: now,
        };
        await this.#mutate(async (next) => {
            if (next.has(id))
                throw new Error(`Root session already exists: ${id}`);
            await this.#initializeNotes(sessionFile);
            next.set(id, record);
        });
        return structuredClone(record);
    }
    async initializeNotes(id) {
        const record = this.#records.get(id);
        return record ? this.#initializeNotes(record.sessionFile) : undefined;
    }
    /**
     * Forgets a root session and deletes the transcript it owns.
     *
     * The stored path is re-resolved against the sessions root before anything is
     * unlinked, so a catalog entry that points outside the root loses its record
     * without the filesystem being touched. Deleting is the point of the command,
     * so a transcript that is already gone is not an error.
     */
    async remove(id) {
        const existing = this.#records.get(id);
        if (!existing)
            return undefined;
        const record = structuredClone(existing);
        await this.#mutate((records) => {
            records.delete(id);
        });
        let transcriptRemoved = false;
        try {
            const path = await this.resolveTranscript(record.sessionFile);
            await rm(path, { force: true });
            transcriptRemoved = true;
            const memory = await SessionWorkingMemory.forTranscript(path, this.#sessionsRoot);
            await memory.remove();
        }
        catch {
            // The record is gone either way; an unreachable or out-of-root transcript
            // is left on disk rather than resolved through an unchecked path.
        }
        return { record, transcriptRemoved };
    }
    async removeChildTranscript(path) {
        await this.idle();
        const target = await this.resolveTranscript(path);
        if (target !== path || [...this.#records.values()].some((record) => record.sessionFile === path)) {
            throw new Error("Child task transcript no longer matches its recorded path");
        }
        const memory = await SessionWorkingMemory.forTranscript(target, this.#sessionsRoot, true);
        await memory.remove();
        await rm(path, { force: true });
    }
    async touch(id, options = {}) {
        const existing = this.#records.get(id);
        if (!existing)
            return undefined;
        const nextSessionFile = options.sessionFile === undefined ? undefined : await this.resolveTranscript(options.sessionFile);
        let updated;
        await this.#mutate((records) => {
            const current = records.get(id);
            if (!current)
                return;
            const promptTitle = current.titleSource === "default" && options.prompt
                ? titleFromPrompt(options.prompt)
                : undefined;
            updated = {
                ...current,
                sessionFile: nextSessionFile ?? current.sessionFile,
                updatedAt: this.#clock().toISOString(),
                ...(promptTitle ? { title: promptTitle, titleSource: "prompt" } : {}),
                // Only the user's own prompts carry text here; a scheduled run prompts the runtime directly.
                ...(options.prompt && current.scheduled ? { scheduled: { ...current.scheduled, replied: true } } : {}),
            };
            records.set(id, updated);
        });
        return updated ? structuredClone(updated) : undefined;
    }
    async updateMetadata(id, change) {
        let updated;
        await this.#mutate((records) => {
            const current = records.get(id);
            if (!current)
                return false;
            updated = current;
            if ("title" in change) {
                if (change.source === "compaction" && current.titleSource === "user")
                    return false;
                const title = boundedTitle(change.title);
                if (title === current.title && change.source === current.titleSource)
                    return false;
                updated = { ...current, title, titleSource: change.source, updatedAt: this.#clock().toISOString() };
            }
            else if ("contextWindow" in change) {
                const tokens = change.contextWindow === null ? undefined : contextWindow(change.contextWindow, "contextWindow");
                if (tokens === current.contextWindow)
                    return false;
                updated = { ...current, updatedAt: this.#clock().toISOString() };
                if (tokens === undefined)
                    delete updated.contextWindow;
                else
                    updated.contextWindow = tokens;
            }
            else {
                if (change.pinned === (current.pinned ?? false))
                    return false;
                updated = { ...current, updatedAt: this.#clock().toISOString() };
                if (change.pinned)
                    updated.pinned = true;
                else
                    delete updated.pinned;
            }
            records.set(id, updated);
        });
        return updated ? structuredClone(updated) : undefined;
    }
    async #initialize() {
        let value;
        try {
            value = JSON.parse(await readFile(this.#path, "utf8"));
        }
        catch (error) {
            if (!isNodeError(error) || error.code !== "ENOENT")
                throw error;
            const legacy = await this.#discoverLegacy();
            if (legacy)
                this.#records.set(legacy.id, legacy);
            await this.#write(this.#records);
            return;
        }
        const parsed = parseCatalog(value);
        const records = new Map();
        for (const record of parsed.sessions) {
            const sessionFile = await this.resolveTranscript(record.sessionFile);
            const cwd = await realpath(record.cwd);
            if (records.has(record.id))
                throw new Error(`Session catalog contains duplicate id: ${record.id}`);
            records.set(record.id, { ...record, sessionFile, cwd });
        }
        this.#records = records;
    }
    async #discoverLegacy() {
        const directory = join(this.#sessionsRoot, this.#workspaceId);
        let entries;
        try {
            entries = await readdir(directory, { withFileTypes: true });
        }
        catch (error) {
            if (isNodeError(error) && error.code === "ENOENT")
                return undefined;
            throw error;
        }
        const candidates = await Promise.all(entries
            .filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"))
            .map(async (entry) => {
            const path = await this.resolveTranscript(join(directory, entry.name));
            return { path, stats: await stat(path) };
        }));
        candidates.sort((left, right) => right.stats.mtimeMs - left.stats.mtimeMs || left.path.localeCompare(right.path));
        const latest = candidates[0];
        if (!latest)
            return undefined;
        const created = latest.stats.birthtimeMs > 0 ? latest.stats.birthtime : latest.stats.mtime;
        return {
            id: "main",
            sessionFile: latest.path,
            cwd: this.#cwd,
            title: defaultTitle("main"),
            titleSource: "default",
            createdAt: created.toISOString(),
            updatedAt: latest.stats.mtime.toISOString(),
        };
    }
    async resolveTranscript(path) {
        return resolveSessionFile(path, { root: this.#sessionsRoot, allowMissing: true });
    }
    async #initializeNotes(sessionFile) {
        const memory = await SessionWorkingMemory.forTranscript(sessionFile, this.#sessionsRoot);
        await memory.initializeNotes();
        return memory.directory;
    }
    #mutate(operation) {
        const task = this.#tail.then(async () => {
            const next = new Map([...this.#records].map(([id, record]) => [id, structuredClone(record)]));
            if (await operation(next) === false)
                return;
            await this.#write(next);
            this.#records = next;
        });
        this.#tail = task.catch(() => undefined);
        return task;
    }
    async #write(records) {
        const file = {
            version: 1,
            sessions: [...records.values()]
                .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id)),
        };
        await atomicWriteJson(this.#path, file, 0o600);
    }
}
function parseCatalog(value) {
    const file = object(value, "session catalog");
    exactKeys(file, ["version", "sessions"], "session catalog");
    if (file["version"] !== 1)
        throw new Error("Session catalog version must be 1");
    // No size limit: the daemon loads only the sessions in use, so a long history never stops it starting.
    if (!Array.isArray(file["sessions"]))
        throw new Error("Session catalog sessions must be an array");
    return {
        version: 1,
        sessions: file["sessions"].map((value, index) => parseRecord(value, `session catalog.sessions[${index}]`)),
    };
}
function parseRecord(value, path) {
    const record = object(value, path);
    exactKeys(record, ["id", "sessionFile", "cwd", "title", "titleSource", "createdAt", "updatedAt"], path, ["pinned", "contextWindow", "scheduled"]);
    const titleSource = record["titleSource"];
    if (titleSource !== "default" && titleSource !== "user" && titleSource !== "prompt" && titleSource !== "compaction") {
        throw new Error(`${path}.titleSource is invalid`);
    }
    const pinned = record["pinned"];
    if (pinned !== undefined && typeof pinned !== "boolean")
        throw new Error(`${path}.pinned must be boolean`);
    return {
        id: sessionId(record["id"], `${path}.id`),
        sessionFile: boundedString(record["sessionFile"], `${path}.sessionFile`, 4_096),
        cwd: boundedString(record["cwd"], `${path}.cwd`, 4_096),
        title: boundedTitle(boundedString(record["title"], `${path}.title`, 120)),
        titleSource,
        ...(pinned ? { pinned } : {}),
        ...(record["contextWindow"] === undefined ? {} : { contextWindow: contextWindow(record["contextWindow"], `${path}.contextWindow`) }),
        ...(record["scheduled"] === undefined ? {} : { scheduled: scheduledRecord(record["scheduled"], `${path}.scheduled`) }),
        createdAt: timestamp(record["createdAt"], `${path}.createdAt`),
        updatedAt: timestamp(record["updatedAt"], `${path}.updatedAt`),
    };
}
function object(value, path) {
    if (typeof value !== "object" || value === null || Array.isArray(value))
        throw new Error(`${path} must be an object`);
    return value;
}
function exactKeys(value, expectedKeys, path, optionalKeys = []) {
    const expected = new Set([...expectedKeys, ...optionalKeys]);
    const actual = Object.keys(value);
    const unknown = actual.filter((key) => !expected.has(key));
    const missing = expectedKeys.filter((key) => !(key in value));
    if (unknown.length > 0)
        throw new Error(`${path} contains unknown fields: ${unknown.join(", ")}`);
    if (missing.length > 0)
        throw new Error(`${path} is missing fields: ${missing.join(", ")}`);
}
function scheduledOrigin(value, path) {
    const origin = object(value, path);
    exactKeys(origin, ["jobId", "runId"], path);
    return {
        jobId: boundedString(origin["jobId"], `${path}.jobId`, 128),
        runId: boundedString(origin["runId"], `${path}.runId`, 128),
    };
}
function scheduledRecord(value, path) {
    const origin = object(value, path);
    exactKeys(origin, ["jobId", "runId"], path, ["replied"]);
    if (origin["replied"] !== undefined && origin["replied"] !== true)
        throw new Error(`${path}.replied must be true when present`);
    return {
        ...scheduledOrigin({ jobId: origin["jobId"], runId: origin["runId"] }, path),
        ...(origin["replied"] === true ? { replied: true } : {}),
    };
}
function contextWindow(value, path) {
    if (!Number.isSafeInteger(value) || value < MIN_SESSION_CONTEXT_WINDOW || value > MAX_SESSION_CONTEXT_WINDOW) {
        throw new Error(`${path} must be an integer from ${MIN_SESSION_CONTEXT_WINDOW} to ${MAX_SESSION_CONTEXT_WINDOW}`);
    }
    return value;
}
function sessionId(value, path) {
    const id = boundedString(value, path, 128);
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(id))
        throw new Error(`${path} contains unsupported characters`);
    return id;
}
function boundedString(value, path, maximum) {
    if (typeof value !== "string" || !value || value.length > maximum || /[\u0000-\u001f]/.test(value)) {
        throw new Error(`${path} must be a non-empty string of at most ${maximum} characters without controls`);
    }
    return value;
}
function boundedTitle(value) {
    const normalized = value.replace(/\s+/g, " ").trim();
    return boundedString(normalized, "Session title", 120);
}
function titleFromPrompt(value) {
    const normalized = value.replace(/\s+/g, " ").replace(/[\u0000-\u001f\u007f]/g, "").trim();
    if (!normalized)
        return "";
    return truncateTitle(normalized);
}
function truncateTitle(title) {
    if (title.length <= 72)
        return title;
    const prefix = title.slice(0, 71).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
    return `${prefix}…`;
}
function defaultTitle(id) {
    return id === "main" ? "Main session" : "New session";
}
function timestamp(value, path) {
    const text = boundedString(value, path, 64);
    const date = new Date(text);
    if (Number.isNaN(date.valueOf()) || date.toISOString() !== text)
        throw new Error(`${path} must be an ISO timestamp`);
    return text;
}
function isNodeError(error) {
    return error instanceof Error && "code" in error;
}
//# sourceMappingURL=session-catalog.js.map