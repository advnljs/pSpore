import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, realpath, rm, rmdir, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";

import { decodeUnicodeText, encodeUnicodeText } from "../documents/plain-text.js";
import {
  SESSION_CHECKPOINT_FILE as CHECKPOINT,
  SESSION_NOTES_FILE as NOTES,
  SESSION_PROGRESS_FILE as PROGRESS,
  sessionMemoryDirectory,
} from "../memory/memory-paths.js";
import { filterMemoryText, MEMORY_REDACTION, splitMemoryLines } from "../memory/memory-privacy.js";
import { localPathKey, readOnlyOpenFlags } from "../platform/local-filesystem.js";
import { atomicWriteFile } from "../storage/atomic.js";
import { mergeCompactionMemory } from "./compaction-memory.js";
import { appendFactSection, type FactSection, inspectProgressSections, PROGRESS_FACTS_HEADING, writeFactSection } from "./progress-sections.js";
import { readSavedSessionFacts, type ReadSessionFacts, SAVED_FACT_LIST_PREFIX, savedSessionFacts } from "./session-facts.js";
import { resolveSessionFile } from "./session-file.js";

export const SESSION_PROGRESS_MAX_CHARS = 3_000;
const MAX_FILE_BYTES = 32 * 1024;
export const SESSION_FACT_STORAGE_BYTES = 12_000;
const CHECKPOINT_BUDGET = { bytes: 6_000, tokens: 1_500 };
const EVIDENCE_BUDGET = { bytes: 1_300, tokens: 320 };
const NOTES_BUDGET = { bytes: 2_400, tokens: 600 };
const PROGRESS_BUDGET = { bytes: 4_000, tokens: 850 };
const PROGRESS_SIZE_LIMIT = { utf16: SESSION_PROGRESS_MAX_CHARS, bytes: PROGRESS_BUDGET.bytes, units: PROGRESS_BUDGET.tokens * 4 };
const PROGRESS_CAPACITY_THRESHOLD = 0.75;
const MEMORY_TRUNCATION = "\n\n[Working memory truncated]\n\n";
type Budget = typeof CHECKPOINT_BUDGET;
const CHECKPOINT_HEADER = /^<!-- pSpore checkpoint: ([a-zA-Z0-9_.%-]+) -->(?:\n|$)/;
const PROGRESS_CLEAR = ".progress-clear";
const INTERRUPTED_REQUESTS = ".interrupted-requests.json";
type MemoryFile = { decoded: ReturnType<typeof decodeUnicodeText>; updatedAt: string; generation: string; digest: string };
type SavedCheckpoint = { digest: string; revisionHash?: string };
const progressWrites = new Map<string, Promise<void>>();

type ProgressAction = "append" | "replace" | "replace_facts";
type ProjectableProgressWrite = { parent: string; action: "append" | "replace" };
type ProgressSize = typeof PROGRESS_SIZE_LIMIT;
type ProgressCapacity = Record<ProgressAction, ProgressSize>;

export interface SessionProgress {
  revision: string;
  text: string;
  facts?: string;
  factsIssue?: "malformed";
  factsIncomplete?: true;
  capacity?: ProgressCapacity;
  cleared?: true;
  updatedAt?: string;
}

export interface WorkingMemorySnapshot {
  checkpoint: string;
  checkpointId: string | undefined;
  checkpointRevision?: string | null;
  checkpointDigest?: string;
  checkpointUpdatedAt?: string;
  notes: string;
  notesUpdatedAt?: string;
  progress?: SessionProgress;
  progressWrite?: ProjectableProgressWrite;
  progressClearRevision?: string;
  readIssues: readonly ("directory" | "checkpoint.md" | "notes.md" | "progress.md" | typeof PROGRESS_CLEAR)[];
}

export class SessionWorkingMemory {
  readonly directory: string;
  readonly identity: string;
  readonly #root: string;
  #projectableWrite: { revision: string; source: ProjectableProgressWrite } | undefined;

  private constructor(root: string, identity: string) {
    this.#root = root;
    this.identity = identity;
    this.directory = join(root, identity);
  }

  /** Tie memory to the canonical transcript, including each incarnation of main. */
  static async forTranscript(sessionFile: string, sessionsRoot: string, requireCanonicalPath = false): Promise<SessionWorkingMemory> {
    const root = await realpath(sessionsRoot);
    const transcript = await resolveSessionFile(sessionFile, { root, allowMissing: true });
    if (requireCanonicalPath && transcript !== sessionFile) throw new Error("Session transcript no longer matches its recorded path");
    const identity = createHash("sha256").update(localPathKey(relative(root, transcript))).digest("hex");
    return new SessionWorkingMemory(sessionMemoryDirectory(root), identity);
  }

  async initializeNotes(): Promise<void> {
    if (!await this.#directoryReady(true)) throw new Error("Session working memory directory is unavailable");
    const path = join(this.directory, NOTES);
    await writeFile(path, "", { flag: "wx", mode: 0o600 }).catch(async (error: unknown) => {
      if (errorCode(error) !== "EEXIST") throw error;
      const current = await lstat(path);
      if (!current.isFile() || current.nlink !== 1) throw new Error("Session notes are not a regular private file");
    });
  }

  async readInterruptedRequests(): Promise<{ text: string; revision: string } | undefined> {
    if (!await this.#directoryReady(false)) return undefined;
    const file = await this.#read(INTERRUPTED_REQUESTS);
    if (file && !file.decoded) throw new Error("Interrupted requests file is not readable");
    return file?.decoded ? { text: file.decoded.text, revision: `${file.generation}:${file.digest}` } : undefined;
  }

  async writeInterruptedRequests(content: string, expectedRevision: string | null): Promise<void> {
    if (!await this.#directoryReady(true)) throw new Error("Session directory is unavailable");
    await atomicWriteFile(join(this.directory, INTERRUPTED_REQUESTS), content, 0o600, async () => {
      const current = await this.readInterruptedRequests();
      if ((current?.revision ?? null) !== expectedRevision) throw new Error("Interrupted requests changed on disk. Refresh and retry.");
    });
  }

  async load(): Promise<WorkingMemorySnapshot> {
    const empty = { checkpoint: "", checkpointId: undefined, notes: "" };
    const ready = await this.#directoryReady(false).catch(() => undefined);
    if (ready === undefined) return { ...empty, readIssues: ["directory"] };
    if (!ready) return { ...empty, checkpointRevision: null, readIssues: [] };
    const [checkpoint, notes, progress] = await Promise.allSettled([
      this.#read(CHECKPOINT),
      this.#read(NOTES),
      this.#read(PROGRESS),
    ]);
    const checkpointFile = checkpoint.status === "fulfilled" ? checkpoint.value : undefined;
    const notesFile = notes.status === "fulfilled" ? notes.value : undefined;
    const progressFile = progress.status === "fulfilled" ? progress.value : undefined;
    const rawCheckpoint = normalizeMemory(checkpointFile?.decoded?.text ?? "");
    const header = CHECKPOINT_HEADER.exec(rawCheckpoint);
    const readIssues: WorkingMemorySnapshot["readIssues"][number][] = [];
    if (checkpoint.status === "rejected" || (checkpointFile && !checkpointFile.decoded)) readIssues.push(CHECKPOINT);
    if (notes.status === "rejected" || (notesFile && !notesFile.decoded)) readIssues.push(NOTES);
    if (progress.status === "rejected" || (progressFile && !progressFile.decoded)) readIssues.push(PROGRESS);
    const current = progressFile?.decoded ? viewProgress(progressFile, true) : undefined;
    // Read the marker after progress. A tool replacing an empty progress file
    // saves the marker before making the replacement visible.
    let progressClearRevision: string | undefined;
    try {
      progressClearRevision = await this.#readProgressClear();
      if (current?.cleared && current.revision !== progressClearRevision) {
        await this.#serializeProgress(async () => {
          if ((await this.readProgress()).revision === current.revision) await this.#rememberProgressClear(current.revision);
        });
      }
    } catch {
      readIssues.push(PROGRESS_CLEAR);
    }
    if (current?.cleared) progressClearRevision = current.revision;
    return {
      checkpoint: boundCheckpoint(header ? rawCheckpoint.slice(header[0].length) : rawCheckpoint),
      checkpointId: header?.[1],
      ...(checkpoint.status === "fulfilled" ? { checkpointRevision: checkpointRevision(checkpointFile) } : {}),
      ...(checkpointFile ? { checkpointUpdatedAt: checkpointFile.updatedAt, checkpointDigest: checkpointFile.digest } : {}),
      notes: boundMemory(notesFile?.decoded?.text ?? "", NOTES_BUDGET),
      ...(notesFile ? { notesUpdatedAt: notesFile.updatedAt } : {}),
      ...(current ? { progress: current } : {}),
      ...(this.#projectableWrite && current?.revision === this.#projectableWrite.revision
        ? { progressWrite: this.#projectableWrite.source } : {}),
      ...(progressClearRevision ? { progressClearRevision } : {}),
      readIssues,
    };
  }

  async readProgress(includeCapacity = false): Promise<SessionProgress> {
    return viewProgress(await this.#directoryReady(false) ? await this.#read(PROGRESS) : undefined, includeCapacity);
  }

  async readFacts(options: ReadSessionFacts) {
    const file = await this.#directoryReady(false) ? await this.#read(PROGRESS) : undefined;
    const progress = viewProgress(file, false);
    if (options.revision !== undefined) assertProgressRevision(options.revision, progress.revision);
    const original = file?.decoded?.text ?? "";
    const section = inspectProgressSections(original);
    if (section === "malformed") throw new Error("The session fact markers need repair in the editor.");
    return readSavedSessionFacts(section ? savedSessionFacts(section, filteredProgressLines(original)) : [], progress.revision, options);
  }

  async editFact(expectedRevision: string, ref: string, text: string, signal?: AbortSignal): Promise<SessionProgress> {
    signal?.throwIfAborted();
    const replacement = validateProgressInput(text, "edit_fact");
    if (text !== "" && !replacement) throw new Error("Use an explicitly empty string to withdraw a fact.");
    const { progress } = await this.#updateProgress((file, current) => {
      assertProgressRevision(expectedRevision, current.revision);
      const original = file?.decoded?.text ?? "";
      const section = writableFactSection(original);
      const record = section && savedSessionFacts(section, filteredProgressLines(original)).find((fact) => fact.ref === ref);
      if (!record || !section) throw new Error("Saved session fact is unavailable. Read facts to obtain a current reference and revision.");
      if (replacement === record.text.trim()) return undefined;
      const originalRecord = original.slice(record.start, record.end);
      const ending = /(?:\r\n|[\r\n\u0085\u2028\u2029])$/u.exec(originalRecord)?.[0] ?? "";
      const prefix = SAVED_FACT_LIST_PREFIX.test(replacement) ? "" : SAVED_FACT_LIST_PREFIX.exec(originalRecord)?.[0] ?? "";
      const updated = replacement ? withExistingNewlines(prefix + replacement, original) + ending : "";
      const next = !replacement && !original.slice(section.factsEnd - section.facts.length, record.start).trim()
        && !original.slice(record.end, section.factsEnd).trim()
        ? writeFactSection(original, section, "")
        : original.slice(0, record.start) + updated + original.slice(record.end);
      validateStoredFacts(next, section, current.revision);
      if (replacement) {
        const editedSection = writableFactSection(next);
        const keptRange = editedSection && savedSessionFacts(editedSection, filteredProgressLines(next))
          .some(({ start, end }) => start === record.start && end === record.start + updated.length);
        if (!keptRange) throw new Error("Replacement must fit one saved fact record without merging adjacent records.");
      }
      return next;
    }, signal);
    return progress;
  }

  async replaceProgress(expectedRevision: string, text: string, signal?: AbortSignal): Promise<SessionProgress> {
    signal?.throwIfAborted();
    const trimmed = validateProgressInput(text, "replace");
    const { progress } = await this.#updateProgress((file, current) => {
      assertProgressRevision(expectedRevision, current.revision);
      const original = file?.decoded?.text ?? "";
      const section = writableFactSection(original);
      const milestones = section ? original.slice(0, section.start) + original.slice(section.end) : original;
      if (section && normalizeMemory(milestones).trim() === trimmed) return original;
      const content = writeProgressMilestones(original, section, trimmed);
      if (section) validateStoredFacts(content, section, current.revision);
      return content;
    }, signal, trimmed ? "replace" : undefined);
    return progress;
  }

  async clearProgress(expectedRevision: string, signal?: AbortSignal): Promise<SessionProgress> {
    if (expectedRevision === "new") throw new Error("Read progress to obtain its saved revision before clearing it.");
    const { progress } = await this.#updateProgress((file, current) => {
      assertProgressRevision(expectedRevision, current.revision);
      writableFactSection(file?.decoded?.text ?? "");
      return "";
    }, signal);
    return progress;
  }

  async replaceProgressFacts(expectedRevision: string, text: string, signal?: AbortSignal): Promise<SessionProgress> {
    signal?.throwIfAborted();
    const facts = validateProgressInput(text, "replace_facts");
    if (facts.includes(MEMORY_REDACTION) || facts.includes(MEMORY_TRUNCATION.trim())) {
      throw new Error("Use the actual facts without redaction or truncation placeholders.");
    }
    const { progress } = await this.#updateProgress((file, current) => {
      assertProgressRevision(expectedRevision, current.revision);
      const original = file?.decoded?.text ?? "";
      const section = writableFactSection(original);
      if (current.factsIncomplete) throw new Error("The saved facts extend beyond the current view. Read facts and use edit_fact for specific changes.");
      if (!facts && !section) return undefined;
      const content = writeFactSection(original, section, facts);
      validateStoredFacts(content, section, current.revision);
      return content;
    }, signal);
    return progress;
  }

  async appendProgress(text: string, signal?: AbortSignal): Promise<SessionProgress & { added: boolean }> {
    signal?.throwIfAborted();
    const fact = progressFact(validateProgressInput(text, "append"));
    if (fact.includes(MEMORY_REDACTION)) throw new Error("Append requires the actual fact without redaction placeholders.");
    if (!fact || /^[。.!！?？]+$/u.test(fact) || fact.includes("\n")) {
      throw new Error("Append requires one confirmed fact on a single line.");
    }
    const { progress, changed } = await this.#updateProgress((file, current) => {
      const original = file?.decoded?.text ?? "";
      if (file && !normalizeMemory(original).trim()) throw new Error("Session progress was cleared. Use read and replace with the latest revision to start fresh.");
      const section = writableFactSection(original);
      const facts = normalizeMemory(section?.facts ?? "");
      if (facts.split("\n").some((line) => progressFact(line) === fact)) return undefined;
      const content = appendFactSection(original, section, fact);
      validateStoredFacts(content, section, current.revision);
      return content;
    }, signal, "append");
    return { ...progress, added: changed };
  }

  #updateProgress(
    change: (file: MemoryFile | undefined, current: SessionProgress) => string | undefined,
    signal: AbortSignal | undefined,
    projectableAction?: ProjectableProgressWrite["action"],
  ): Promise<{ progress: SessionProgress; changed: boolean }> {
    return this.#serializeProgress(async () => {
      signal?.throwIfAborted();
      if (!await this.#directoryReady(true)) throw new Error("Session working memory directory is unavailable");
      const file = await this.#read(PROGRESS);
      const current = viewProgress(file, true);
      const content = change(file, current);
      const encoded = content === undefined ? undefined : encodeUnicodeText(content, file?.decoded);
      if (encoded && encoded.byteLength > MAX_FILE_BYTES) {
        throw new Error(`Session progress file is too long (${encoded.byteLength}/${MAX_FILE_BYTES} stored bytes). Saved revision ${current.revision}. Withdraw an obsolete fact to free room.`);
      }
      // Recover a legacy or interrupted clear before overwriting its empty file.
      if (current.cleared) await this.#rememberProgressClear(current.revision);
      if (!encoded || file?.decoded?.text === content) return { progress: current, changed: false };
      signal?.throwIfAborted();
      await atomicWriteFile(join(this.directory, PROGRESS), encoded, 0o600, async () => {
        assertProgressRevision(current.revision, (await this.readProgress()).revision);
        signal?.throwIfAborted();
      });
      const saved = await this.#read(PROGRESS);
      const progress = viewProgress(saved, true);
      if (saved?.decoded?.text !== content) {
        throw new Error(`Session progress changed (revision ${progress.revision}); read it before writing again`);
      }
      if (progress.cleared) await this.#rememberProgressClear(progress.revision);
      this.#projectableWrite = projectableAction ? {
        revision: progress.revision, source: { parent: current.revision, action: projectableAction },
      } : undefined;
      return { progress, changed: true };
    });
  }

  #serializeProgress<T>(update: () => Promise<T>): Promise<T> {
    const previous = progressWrites.get(this.directory) ?? Promise.resolve();
    const write = previous.then(update);
    const tail = write.then(() => undefined, () => undefined).finally(() => {
      if (progressWrites.get(this.directory) === tail) progressWrites.delete(this.directory);
    });
    progressWrites.set(this.directory, tail);
    return write;
  }

  async #readProgressClear(): Promise<string | undefined> {
    const file = await this.#read(PROGRESS_CLEAR);
    if (!file) return undefined;
    const revision = file.decoded?.text.trim();
    if (!revision || !/^[a-f0-9]{64}$/.test(revision)) throw new Error("Session progress clear revision is invalid");
    return revision;
  }

  async #rememberProgressClear(revision: string): Promise<void> {
    if (await this.#readProgressClear() !== revision) await atomicWriteFile(join(this.directory, PROGRESS_CLEAR), revision, 0o600);
  }

  /** Returns the saved digest and confirmed revision, if still readable after the write. */
  async saveCheckpoint(compactionId: string, summary: string, previous: string, expectedRevision: string | null): Promise<SavedCheckpoint | undefined> {
    if (!await this.#directoryReady(true)) throw new Error("Session working memory directory is unavailable");
    const path = join(this.directory, CHECKPOINT);
    const existing = await this.#read(CHECKPOINT);
    if (checkpointRevision(existing) !== expectedRevision) return undefined;
    const checkpoint = boundCheckpoint(mergeCompactionMemory(previous, summary));
    const content = withExistingNewlines(`<!-- pSpore checkpoint: ${encodeURIComponent(compactionId)} -->\n${checkpoint}\n`, existing?.decoded?.text ?? "");
    const bytes = encodeUnicodeText(content, existing?.decoded);
    try {
      await atomicWriteFile(path, bytes, 0o600, async () => {
        if (checkpointRevision(await this.#read(CHECKPOINT)) !== expectedRevision) throw new CheckpointChanged();
      });
      const digest = createHash("sha256").update(bytes).digest("hex");
      const saved = await this.#read(CHECKPOINT).catch(() => undefined);
      const revision = saved?.digest === digest ? checkpointRevision(saved) : null;
      return revision ? { digest, revisionHash: checkpointRevisionHash(revision) } : { digest };
    } catch (error) {
      if (error instanceof CheckpointChanged) return undefined;
      throw error;
    }
  }

  async remove(): Promise<void> {
    if (!await this.#directoryReady(false)) return;
    await rm(join(this.directory, CHECKPOINT), { force: true });
    await rm(join(this.directory, NOTES), { force: true });
    await rm(join(this.directory, PROGRESS), { force: true });
    await rm(join(this.directory, PROGRESS_CLEAR), { force: true });
    await rm(join(this.directory, INTERRUPTED_REQUESTS), { force: true });
    await rmdir(this.directory).catch((error: unknown) => {
      if (errorCode(error) !== "ENOTEMPTY" && errorCode(error) !== "EEXIST") onMissing(error);
    });
  }

  async #directoryReady(create: boolean): Promise<boolean> {
    return await privateDirectory(this.#root, create) && await privateDirectory(this.directory, create);
  }

  async #read(name: string): Promise<MemoryFile | undefined> {
    const path = join(this.directory, name);
    const before = await lstat(path).catch(onMissing);
    if (!before) return undefined;
    if (!before.isFile() || before.nlink !== 1 || before.size > MAX_FILE_BYTES) throw new Error("Session memory file is not readable within its limits");
    const nonblocking = process.platform === "win32" ? 0 : constants.O_NONBLOCK;
    const file = await open(path, readOnlyOpenFlags("no-follow") | nonblocking).catch(onMissing);
    if (!file) return undefined;
    try {
      const current = await file.stat();
      if (!current.isFile() || current.nlink !== 1 || current.dev !== before.dev || current.ino !== before.ino
        || current.size > MAX_FILE_BYTES) throw new Error("Session memory file changed before reading");
      const buffer = Buffer.alloc(current.size + 1);
      let offset = 0;
      while (offset < buffer.length) {
        const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset);
        if (bytesRead === 0) break;
        offset += bytesRead;
      }
      // Sanitize complete files. A partial read could lose part of a credential block.
      const after = await file.stat();
      if (offset !== current.size || after.mtimeMs !== current.mtimeMs || after.ctimeMs !== current.ctimeMs) {
        throw new Error("Session memory file changed during reading");
      }
      const bytes = buffer.subarray(0, offset);
      return {
        decoded: decodeUnicodeText(bytes),
        updatedAt: current.mtime.toISOString(),
        generation: `${current.dev}:${current.ino}:${current.ctimeMs}`,
        digest: createHash("sha256").update(bytes).digest("hex"),
      };
    } finally {
      await file.close();
    }
  }
}

class CheckpointChanged extends Error {}

function checkpointRevision(file: MemoryFile | undefined): string | null {
  return file ? `${file.generation}:${file.digest}` : null;
}

export function checkpointRevisionHash(revision: string): string {
  return createHash("sha256").update(revision).digest("hex");
}

function withExistingNewlines(text: string, original: string): string {
  const newline = /\r\n|\r|\n/.exec(original)?.[0] ?? "\n";
  return newline === "\n" ? text : text.replaceAll("\n", newline);
}

export function boundCheckpoint(text: string): string {
  return boundMemory(text, CHECKPOINT_BUDGET);
}

export function boundCheckpointContext(checkpoint: string, label: string, reserveEvidence: boolean): string {
  if (!checkpoint) return "";
  const reserved = reserveEvidence ? `${label}\n\n\n` : `${label}\n`;
  let units = 0;
  for (const character of reserved) units += Buffer.byteLength(character) === 1 ? 1 : 4;
  // The summary is a stable part of the provider prefix. Save the same space
  // for excerpts on every eligible turn, even when a query finds no evidence.
  return boundMemory(checkpoint, {
    bytes: CHECKPOINT_BUDGET.bytes - Buffer.byteLength(reserved) - (reserveEvidence ? EVIDENCE_BUDGET.bytes : 0),
    tokens: CHECKPOINT_BUDGET.tokens - Math.ceil(units / 4) - (reserveEvidence ? EVIDENCE_BUDGET.tokens : 0),
  });
}

export function boundEvidenceContext(excerpts: string): string {
  return boundMemory(excerpts, EVIDENCE_BUDGET);
}

function viewProgress(file: MemoryFile | undefined, includeCapacity: boolean): SessionProgress {
  if (!file) return { revision: "new", text: "" };
  const decoded = file.decoded;
  if (!decoded) throw new Error("Session progress is not valid Unicode text");
  // Keep old progress revisions stable so existing clear markers still match after an upgrade.
  const legacyBom = decoded.encoding === "utf-8" && decoded.bom ? "\uFEFF" : "";
  const revision = createHash("sha256").update(`${file.generation}\0`).update(legacyBom + decoded.text).digest("hex");
  const normalized = normalizeMemory(decoded.text);
  const trimmed = normalized.trim();
  const sections = inspectProgressSections(decoded.text);
  const metadata = (factsIncomplete = false) => {
    const factBytes = sections && sections !== "malformed" ? Buffer.byteLength(sections.facts) : 0;
    const milestones = sections && sections !== "malformed"
      ? decoded.text.slice(0, sections.start) + decoded.text.slice(sections.end) : decoded.text;
    const reportCapacity = includeCapacity && trimmed && sections !== "malformed"
      && (nearProgressLimit(progressSize(milestones)) || factBytes >= SESSION_FACT_STORAGE_BYTES * PROGRESS_CAPACITY_THRESHOLD
        || Buffer.byteLength(decoded.text, decoded.encoding === "utf-8" ? "utf8" : "utf16le") >= MAX_FILE_BYTES * PROGRESS_CAPACITY_THRESHOLD)
      && filterMemoryText(normalized) === normalized;
    return {
      revision, updatedAt: file.updatedAt,
      ...(!trimmed ? { cleared: true as const } : {}),
      ...(factsIncomplete ? { factsIncomplete: true as const } : {}),
      ...(reportCapacity ? { capacity: progressCapacity(decoded, sections, factsIncomplete) } : {}),
    };
  };
  if (!sections || sections === "malformed") {
    return { ...metadata(), text: boundMemory(decoded.text, PROGRESS_BUDGET),
      ...(sections === "malformed" ? { factsIssue: sections } : {}) };
  }

  const sanitized = filteredProgressLines(decoded.text);
  const [begin, end] = sections.markerLines;
  const factLines = sanitized.slice(begin + (sections.heading ? 2 : 1), end);
  const visible = (lines: readonly string[]) => lines.filter((line) => line !== MEMORY_REDACTION).join("\n").trim();
  const label = `\n\n${PROGRESS_FACTS_HEADING}\n`;
  const facts = visible(factLines);
  const milestones = visible([...sanitized.slice(0, begin), ...sanitized.slice(end + 1)]);
  if (!facts && !factLines.includes(MEMORY_REDACTION)) return { ...metadata(), text: boundMemory(milestones, PROGRESS_BUDGET) };
  if (fitsProgressView(milestones + label + facts) && !factLines.includes(MEMORY_REDACTION)) {
    return { ...metadata(), text: milestones, ...(facts ? { facts } : {}) };
  }

  const text = boundMemory(milestones, PROGRESS_BUDGET);
  const selected: string[] = [];
  for (const record of savedSessionFacts(sections, sanitized)) {
    if (!fitsProgressView(text + label + [...selected, record.text].join("\n"))) break;
    selected.push(record.text);
  }
  return { ...metadata(true), text, ...(selected.length ? { facts: selected.join("\n") } : {}) };
}

function filteredProgressLines(text: string): string[] {
  // Filter across section boundaries before exposing any complete record.
  return splitMemoryLines(filterMemoryText(text, { preserveLineNumbers: true }));
}

function fitsProgressView(text: string): boolean {
  const { bytes, units } = progressSize(text);
  return bytes <= PROGRESS_BUDGET.bytes && units <= PROGRESS_BUDGET.tokens * 4;
}

function writableFactSection(original: string): FactSection | undefined {
  const section = inspectProgressSections(original);
  if (section === "malformed") {
    throw new Error("The session fact markers are incomplete or repeated. Repair the original progress.md in a local editor.");
  }
  return section;
}

function validateProgressInput(text: string, action: ProgressAction | "edit_fact"): string {
  if (inspectProgressSections(text)) throw new Error("Supply progress or fact text without storage markers.");
  return validateProgressText(text, action);
}

function assertProgressRevision(expected: string, current: string): void {
  if (expected !== current) throw new Error(`Session progress changed (revision ${current}); read it before replacing it`);
}

function writeProgressMilestones(original: string, section: FactSection | undefined, text: string): string {
  const written = text ? withExistingNewlines(`${text}\n${section ? "\n" : ""}`, original) : "";
  return written + (section ? original.slice(section.start, section.end) : "");
}

function progressSize(text: string, normalized = normalizeMemory(text).trim()): ProgressSize {
  let units = 0;
  for (const character of normalized) units += character.charCodeAt(0) <= 127 ? 1 : 4;
  return { utf16: text.length, bytes: Buffer.byteLength(normalized), units };
}

function nearProgressLimit(size: ProgressSize): boolean {
  return size.utf16 >= PROGRESS_SIZE_LIMIT.utf16 * PROGRESS_CAPACITY_THRESHOLD
    || size.bytes >= PROGRESS_SIZE_LIMIT.bytes * PROGRESS_CAPACITY_THRESHOLD
    || size.units >= PROGRESS_SIZE_LIMIT.units * PROGRESS_CAPACITY_THRESHOLD;
}

function progressCapacity(decoded: NonNullable<MemoryFile["decoded"]>, section: FactSection | undefined,
  factsIncomplete: boolean): ProgressCapacity {
  const utf8 = decoded.encoding === "utf-8";
  const original = decoded.text;
  const factLimit = Math.max(SESSION_FACT_STORAGE_BYTES, Buffer.byteLength(section?.facts ?? ""));
  const allowance = (example: string, writesFacts: boolean): ProgressSize => {
    // Measure an ASCII placeholder using the same storage encoding and separators.
    const encoded = utf8 ? Buffer.byteLength(example) + (decoded.bom ? 3 : 0) : example.length * 2 + (decoded.bom ? 2 : 0);
    const encodedRoom = Math.max(0, MAX_FILE_BYTES - encoded + (utf8 ? 1 : 2));
    const factRoom = writesFacts ? Math.max(0, factLimit - Buffer.byteLength(writableFactSection(example)?.facts ?? "") + 1)
      : PROGRESS_SIZE_LIMIT.bytes;
    const bytes = Math.min(PROGRESS_SIZE_LIMIT.bytes, factRoom, utf8 ? encodedRoom : PROGRESS_SIZE_LIMIT.bytes);
    const utf16 = Math.min(PROGRESS_SIZE_LIMIT.utf16, bytes, utf8 ? PROGRESS_SIZE_LIMIT.utf16 : Math.floor(encodedRoom / 2));
    return { utf16, bytes, units: utf16 > 0 ? PROGRESS_SIZE_LIMIT.units : 0 };
  };
  // The milestone example keeps the raw saved fact section, including newlines.
  const milestoneExample = writeProgressMilestones(original, section, "x");
  return {
    append: allowance(appendFactSection(original, section, "x"), true),
    replace: allowance(milestoneExample, false),
    replace_facts: factsIncomplete ? { utf16: 0, bytes: 0, units: 0 } : allowance(writeFactSection(original, section, "x"), true),
  };
}

function validateStoredFacts(text: string, existing: FactSection | undefined, revision: string): void {
  const normalized = normalizeMemory(text);
  if (filterMemoryText(normalized) !== normalized) throw new Error("Session progress contains credential-like content");
  const proposed = writableFactSection(text);
  const bytes = Buffer.byteLength(proposed?.facts ?? "");
  const limit = Math.max(SESSION_FACT_STORAGE_BYTES, Buffer.byteLength(existing?.facts ?? ""));
  if (bytes > limit) {
    throw new Error(`Session fact storage is too long (${bytes}/${limit} UTF-8 bytes). Saved revision ${revision}. Read facts and withdraw an obsolete fact.`);
  }
}

function validateProgressText(text: string, action: ProgressAction | "edit_fact"): string {
  const normalized = normalizeMemory(text);
  if (filterMemoryText(normalized) !== normalized) throw new Error("Session progress contains credential-like content");
  const trimmed = normalized.trim();
  const size = progressSize(text, trimmed);
  const limits = [
    ["UTF-16", size.utf16, PROGRESS_SIZE_LIMIT.utf16],
    ["UTF-8 bytes", size.bytes, PROGRESS_SIZE_LIMIT.bytes],
    ["estimate units", size.units, PROGRESS_SIZE_LIMIT.units],
  ] as const;
  const excess = limits.filter(([, actual, limit]) => actual > limit)
    .map(([unit, actual, limit]) => `${actual}/${limit} ${unit}`);
  if (excess.length) throw new Error(`Session progress is too long for ${action} (${excess.join(", ")}). Shorten the submitted text.`);
  return trimmed;
}

function progressFact(text: string): string {
  return text.trim().replace(/^(?:[-*+]|[0-9]+[.)])(?:[ \t]+|$)/, "").trim();
}

function normalizeMemory(text: string): string {
  return text.replace(/\r\n?|[\u0085\u2028\u2029]/g, "\n");
}

function boundMemory(text: string, budget: Budget): string {
  const sanitized = filterMemoryText(normalizeMemory(text)).trim();
  const characters = [...sanitized];
  if (boundedLength(characters, budget, 1) === characters.length) return sanitized;

  // Keep both the goal and the closing steps when a model emits a long paragraph.
  if (budget.bytes < MEMORY_TRUNCATION.length || budget.tokens < MEMORY_TRUNCATION.length) return "";
  const half = {
    bytes: Math.floor((budget.bytes - MEMORY_TRUNCATION.length) / 2),
    tokens: Math.floor((budget.tokens - MEMORY_TRUNCATION.length) / 2),
  };
  const head = boundedLength(characters, half, 1);
  const tail = boundedLength(characters, half, -1);
  return characters.slice(0, head).join("").trimEnd() + MEMORY_TRUNCATION + characters.slice(characters.length - tail).join("").trimStart();
}

function boundedLength(characters: readonly string[], budget: Budget, direction: 1 | -1): number {
  let bytes = budget.bytes;
  let units = budget.tokens * 4;
  let length = 0;
  for (let index = direction === 1 ? 0 : characters.length - 1; index >= 0 && index < characters.length; index += direction) {
    const size = Buffer.byteLength(characters[index]!);
    bytes -= size;
    units -= size === 1 ? 1 : 4;
    if (bytes < 0 || units < 0) break;
    length++;
  }
  return length;
}

async function privateDirectory(path: string, create: boolean): Promise<boolean> {
  if (create) {
    await mkdir(path, { mode: 0o700 }).catch((error: unknown) => {
      if (errorCode(error) !== "EEXIST") throw error;
    });
  }
  const info = await lstat(path).catch(onMissing);
  if (!info) return false;
  if (!info.isDirectory() || localPathKey(await realpath(path)) !== localPathKey(path)) throw new Error("Session memory directory is unsafe");
  return true;
}

function onMissing(error: unknown): undefined {
  if (errorCode(error) === "ENOENT") return undefined;
  throw error;
}

function errorCode(error: unknown): unknown {
  return error instanceof Error && "code" in error ? error.code : undefined;
}
