import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { chmod, lstat, mkdir, open } from "node:fs/promises";
import { join } from "node:path";

import { defaultConfig } from "../config/config.js";
import { decodeUnicodeText, encodeUnicodeText } from "../documents/plain-text.js";
import { atomicWriteFile } from "../storage/atomic.js";
import { GLOBAL_MEMORY_FILE, PinnedContextLoader } from "./context-loader.js";
import { filterMemoryText } from "./memory-privacy.js";

export interface MemorySource {
  sessionId: string;
  runId?: string;
}

interface SourcedFact {
  fact: string;
  sources: readonly string[];
}

export type CuratedEntry =
  | (SourcedFact & { operation?: "add" })
  | (SourcedFact & { operation: "replace"; entryId: string; replaceSources?: boolean })
  | { operation: "remove"; entryId: string };

export interface MemoryServiceOptions {
  workspaceRoot: string;
  pinnedContext?: PinnedContextLoader;
  clock?: () => Date;
  idFactory?: () => string;
  timeZone?: string;
}

export const ENTRY_ID_PATTERN = "^[a-f0-9]{64}$";
export const SOURCE_REFERENCE_PATTERN = "^(?:session|run|file):[A-Za-z0-9._/:@-]{1,240}$";
const ENTRY_ID = new RegExp(ENTRY_ID_PATTERN);
const SOURCE_REFERENCE = new RegExp(SOURCE_REFERENCE_PATTERN);
const SENSITIVE_SOURCE_PATH = /(?:^|[/:])(?:\.env(?:\.[^/]*)?|credentials?|secrets?|\.ssh|\.gnupg)(?:\/|$)|\.(?:pem|key|p12|pfx)$/i;
const MANAGED_MARKER = /pSpore-memory-entry:([a-f0-9]{64})/g;

export class MemoryService {
  readonly #workspaceRoot: string;
  readonly #pinnedContext: PinnedContextLoader;
  readonly #clock: () => Date;
  readonly #idFactory: () => string;
  readonly #timeZone: string;
  #tail = Promise.resolve();

  constructor(options: MemoryServiceOptions) {
    this.#workspaceRoot = options.workspaceRoot;
    this.#pinnedContext = options.pinnedContext ?? new PinnedContextLoader({
      workspaceRoot: options.workspaceRoot,
      ...defaultConfig(options.workspaceRoot).context,
    });
    this.#clock = options.clock ?? (() => new Date());
    this.#idFactory = options.idFactory ?? randomUUID;
    this.#timeZone = options.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  }

  append(fact: string, source: MemorySource): Promise<{ path: string; id: string; sha256: string }> {
    return this.#serialize(async () => {
      const normalized = validateFact(fact);
      validateSourceId(source.sessionId, "sessionId");
      if (source.runId !== undefined) validateSourceId(source.runId, "runId");
      const now = this.#clock();
      const parts = dateParts(now, this.#timeZone);
      const directory = await ensureDailyDirectory(this.#workspaceRoot, ["memory", parts.year, parts.month]);
      const path = join(directory, `${parts.day}.md`);
      const id = this.#idFactory();
      const sourceText = `session:${source.sessionId}${source.runId ? ` run:${source.runId}` : ""}`;
      const line = `- ${now.toISOString()} [${sourceText}] ${normalized} <!-- pSpore-memory:${id} -->\n`;
      await assertUnlinkedRegularFile(path).catch((error: unknown) => {
        if (!isMissing(error)) throw error;
      });
      const flags = constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY |
        (process.platform === "win32" ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const file = await open(path, flags, 0o600);
      try {
        const metadata = await file.stat();
        if (!metadata.isFile() || metadata.nlink > 1) throw new Error("Memory must use a regular, unlinked file");
        await file.writeFile(line, "utf8");
        await file.sync();
      } finally {
        await file.close();
      }
      return { path, id, sha256: sha256(line) };
    });
  }

  curate(
    expectedSha256: string,
    entries: readonly CuratedEntry[],
  ): Promise<{ path: string; previousSha256: string; sha256: string; added: number; replaced: number; removed: number }> {
    return this.#serialize(async () => {
      if (entries.length === 0 || entries.length > 50) throw new Error("memory_curate requires 1 to 50 entries");
      if (!ENTRY_ID.test(expectedSha256)) throw new Error("Read MEMORY.md and use its exact SHA-256");
      const path = join(this.#workspaceRoot, GLOBAL_MEMORY_FILE);
      const current = await readMemoryFile(path);
      const previousSha256 = sha256(current);
      checkExpectedHash(expectedSha256, previousSha256);
      const decoded = decodeUnicodeText(current);
      if (!decoded) throw new Error("MEMORY.md must be valid Unicode text");

      const update = curateEntries(decoded.text, entries);
      const content = encodeUnicodeText(update.content, decoded);
      if (!content.equals(current)) {
        await this.#pinnedContext.validateMemoryUpdate(current, content);
        // Recheck after the temporary file is synced in case an editor saved while validating the proposal.
        await atomicWriteFile(path, content, 0o600, async () => {
          checkExpectedHash(expectedSha256, sha256(await readMemoryFile(path)));
        });
      }
      return { path, previousSha256, sha256: sha256(content), added: update.added, replaced: update.replaced, removed: update.removed };
    });
  }

  #serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#tail.then(operation, operation);
    this.#tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

interface ManagedEntry extends SourcedFact {
  start: number;
  end: number;
  eol: string;
  finalEol: string;
}

function curateEntries(current: string, entries: readonly CuratedEntry[]) {
  const existing = inspectMemory(current);
  const eol = /\r?\n/.exec(current)?.[0] ?? "\n";
  const markerCounts = new Map<string, number>();
  for (const [, id] of current.matchAll(MANAGED_MARKER)) {
    if (id) markerCounts.set(id, (markerCounts.get(id) ?? 0) + 1);
  }
  const edits = new Map<string, { target: ManagedEntry; content: string }>();
  const additions: SourcedFact[] = [];
  const changedFacts: string[] = [];
  let replaced = 0;
  let removed = 0;
  for (const entry of entries) {
    if (entry.operation === undefined || entry.operation === "add") {
      additions.push({ fact: validateFact(entry.fact), sources: validateSources(entry.sources) });
      continue;
    }
    if (entry.operation !== "replace" && entry.operation !== "remove") throw new Error("Unknown memory curation operation");
    const id = entry.entryId;
    const target = ENTRY_ID.test(id) ? existing.managed.get(id) : undefined;
    if (!target || markerCounts.get(id) !== 1) {
      throw new Error("Memory conflict: the target marker does not identify one editable entry. Read MEMORY.md again.");
    }
    if (edits.has(id)) throw new Error("Each memory entry can be targeted only once per update");
    if (entry.operation === "remove") {
      edits.set(id, { target, content: "" });
      removed += 1;
    } else {
      const fact = validateFact(entry.fact);
      const incoming = validateSources(entry.sources);
      const references = entry.replaceSources ? incoming : [...new Set([...target.sources, ...incoming])];
      if (references.length > 20) {
        throw new Error("Memory source limit reached. Use replaceSources with up to 20 confirmed references to replace the source list.");
      }
      const sources = validateSources(references);
      const content = formatEntry(fact, sources, id, target.eol) + target.finalEol;
      edits.set(id, { target, content });
      if (current.slice(target.start, target.end) !== content) replaced += 1;
      if (normalizeFactForDedup(fact) !== normalizeFactForDedup(target.fact)) changedFacts.push(fact);
    }
  }

  let content = current;
  for (const { target, content: replacement } of [...edits.values()].sort((left, right) => right.target.start - left.target.start)) {
    content = content.slice(0, target.start) + replacement + content.slice(target.end);
  }

  const updated = edits.size ? inspectMemory(content) : existing;
  for (const fact of changedFacts) {
    if ((updated.facts.get(normalizeFactForDedup(fact)) ?? 0) > 1) throw duplicateFact();
  }
  const additionsText = additions.map(({ fact, sources }) => {
    const key = normalizeFactForDedup(fact);
    if (updated.facts.has(key)) throw duplicateFact();
    updated.facts.set(key, 1);
    let id = sha256(key);
    for (let suffix = 1; markerCounts.has(id); suffix += 1) id = sha256(`${key}\0${suffix}`);
    markerCounts.set(id, 1);
    return formatEntry(fact, sources, id, eol);
  });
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
  return { content, added: additions.length, replaced, removed };
}

function inspectMemory(content: string) {
  const lines = content.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const managed = new Map<string, ManagedEntry>();
  const facts = new Map<string, number>();
  let offset = 0;
  let fence = "";
  let inEntries = false;
  let insertionPoint: number | undefined;
  for (const [index, line] of lines.entries()) {
    const start = offset;
    offset += line.length;
    const body = line.replace(/\r?\n$/, "");
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(body);
    if (fence) {
      const closing = fenceMatch?.[1];
      if (closing && closing[0] === fence[0] && closing.length >= fence.length && !fenceMatch[2]?.trim()) {
        fence = "";
        if (inEntries) insertionPoint = offset;
      }
      continue;
    }
    if (fenceMatch?.[1]) {
      // Insert above an unfinished fence when it occurs in the Entries section.
      if (inEntries) insertionPoint = start;
      fence = fenceMatch[1];
      continue;
    }
    if (/^ {0,3}#{1,2}(?:[ \t]|$)/.test(body)) {
      inEntries = /^ {0,3}##[ \t]+Entries(?:[ \t]+#+)?[ \t]*$/.test(body);
    }
    if (inEntries) insertionPoint = offset;

    const bullet = /^\s*-\s+(.+)$/.exec(body)?.[1];
    if (bullet === undefined) continue;
    const annotated = /^(.*) _\(sources: (`[^`]+`(?:, `[^`]+`)*)\)_[ \t]*$/.exec(bullet);
    const fact = annotated?.[1] ?? bullet;
    const key = normalizeFactForDedup(fact);
    facts.set(key, (facts.get(key) ?? 0) + 1);
    const markerLine = lines[index + 1] ?? "";
    const id = /^[ \t]+<!-- pSpore-memory-entry:([a-f0-9]{64}) -->[ \t]*(?:\r?\n)?$/.exec(markerLine)?.[1];
    if (id && body.startsWith("- ") && annotated?.[2]) {
      const sources = annotated[2].slice(1, -1).split("`, `");
      managed.set(id, {
        fact,
        sources,
        start,
        end: offset + markerLine.length,
        eol: line.slice(body.length),
        finalEol: /\r?\n$/.exec(markerLine)?.[0] ?? "",
      });
    }
  }
  if (!fence && inEntries) insertionPoint = content.length;
  return { managed, facts, insertionPoint, openFence: Boolean(fence) };
}

function formatEntry(fact: string, sources: readonly string[], id: string, eol: string): string {
  return `- ${fact} _(sources: ${sources.map((source) => `\`${source}\``).join(", ")})_${eol}  <!-- pSpore-memory-entry:${id} -->`;
}

function validateFact(value: string): string {
  const fact = value.replace(/\s+/g, " ").trim();
  if (filterMemoryText(value) !== value || filterMemoryText(fact) !== fact) {
    throw new Error("Credential-like values cannot be stored in memory");
  }
  if (!fact || fact.length > 2_000) throw new Error("Memory fact must contain 1 to 2000 characters");
  if (/<!--|-->|[\u0000-\u001f\uD800-\uDFFF]/u.test(fact)) throw new Error("Memory facts must be plain text without control characters or HTML comments");
  return fact;
}

function validateSources(values: readonly string[]): string[] {
  if (values.length === 0 || values.length > 20) throw new Error("Every curated memory entry requires 1 to 20 source references");
  return [...new Set(values.map((value) => {
    const source = value.trim();
    if (!SOURCE_REFERENCE.test(source)) throw new Error("Invalid memory source reference. Use session:ID, run:ID, or file:path.");
    if (filterMemoryText(source) !== source || (source.startsWith("file:") && SENSITIVE_SOURCE_PATH.test(source))) {
      throw new Error("Sensitive values or paths cannot be used as memory source references");
    }
    return source;
  }))].sort();
}

function validateSourceId(value: string, name: string): void {
  if (!/^[A-Za-z0-9._:@-]{1,128}$/.test(value) || filterMemoryText(value) !== value) throw new Error(`${name} is invalid`);
}

function normalizeFactForDedup(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase("und").replace(/\s+/g, " ").trim().replace(/[。.!！?？]+$/g, "").trimEnd();
}

function duplicateFact(): Error {
  return new Error("Duplicate curated memory fact. Keep one current entry for each durable fact.");
}

function checkExpectedHash(expectedSha256: string, currentSha256: string): void {
  if (expectedSha256 !== currentSha256) {
    throw new Error(`Memory conflict: current SHA-256 is ${currentSha256}. Read MEMORY.md again.`);
  }
}

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

async function readMemoryFile(path: string): Promise<Buffer> {
  await assertUnlinkedRegularFile(path);
  const flags = constants.O_RDONLY | (process.platform === "win32" ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const file = await open(path, flags);
  try {
    const metadata = await file.stat();
    if (!metadata.isFile() || metadata.nlink > 1) throw new Error("Memory must use a regular, unlinked file");
    return await file.readFile();
  } finally {
    await file.close();
  }
}

async function assertUnlinkedRegularFile(path: string): Promise<void> {
  const metadata = await lstat(path);
  if (!metadata.isFile() || metadata.nlink > 1) throw new Error("Memory must use a regular, unlinked file");
}

async function ensureDailyDirectory(workspace: string, parts: readonly string[]): Promise<string> {
  let path = workspace;
  for (const part of parts) {
    path = join(path, part);
    try {
      await mkdir(path, { mode: 0o700 });
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
    }
    if (!(await lstat(path)).isDirectory()) throw new Error("Daily memory must use a regular directory within the workspace");
  }
  await chmod(path, 0o700);
  return path;
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function dateParts(date: Date, timeZone: string): { year: string; month: string; day: string } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value;
  const year = get("year");
  const month = get("month");
  const day = get("day");
  if (!year || !month || !day) throw new Error(`Could not format memory date in timezone ${timeZone}`);
  return { year, month, day };
}
