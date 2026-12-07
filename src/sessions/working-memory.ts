import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, realpath, rm, rmdir, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";

import { filterMemoryText } from "../memory/memory-privacy.js";
import { localPathKey, readOnlyOpenFlags } from "../platform/local-filesystem.js";
import { atomicWriteFile } from "../storage/atomic.js";
import { mergeCompactionMemory } from "./compaction-memory.js";
import { resolveSessionFile } from "./session-file.js";

const CHECKPOINT = "checkpoint.md";
const NOTES = "notes.md";
const PROGRESS = "progress.md";
export const SESSION_PROGRESS_MAX_CHARS = 3_000;
const MAX_FILE_BYTES = 32 * 1024;
const CHECKPOINT_BUDGET = { bytes: 6_000, tokens: 1_500 };
const EVIDENCE_BUDGET = { bytes: 1_300, tokens: 320 };
const NOTES_BUDGET = { bytes: 2_400, tokens: 600 };
const PROGRESS_BUDGET = { bytes: 4_000, tokens: 850 };
type Budget = typeof CHECKPOINT_BUDGET;
const CHECKPOINT_HEADER = /^<!-- pSpore checkpoint: ([a-zA-Z0-9_.%-]+) -->\n/;
type MemoryFile = { text: string; updatedAt: string; generation: string };
const progressWrites = new Map<string, Promise<void>>();

export interface SessionProgress {
  revision: string;
  text: string;
  cleared?: true;
  updatedAt?: string;
}

export interface WorkingMemorySnapshot {
  checkpoint: string;
  checkpointId: string | undefined;
  checkpointUpdatedAt?: string;
  notes: string;
  notesUpdatedAt?: string;
  progress?: SessionProgress;
  readIssues: readonly ("directory" | "checkpoint.md" | "notes.md" | "progress.md")[];
}

export class SessionWorkingMemory {
  readonly directory: string;
  readonly identity: string;
  readonly #root: string;

  private constructor(root: string, identity: string) {
    this.#root = root;
    this.identity = identity;
    this.directory = join(root, identity);
  }

  /** Tie memory to the canonical transcript, including each incarnation of main. */
  static async forTranscript(sessionFile: string, sessionsRoot: string): Promise<SessionWorkingMemory> {
    const root = await realpath(sessionsRoot);
    const transcript = await resolveSessionFile(sessionFile, { root, allowMissing: true });
    const identity = createHash("sha256").update(localPathKey(relative(root, transcript))).digest("hex");
    return new SessionWorkingMemory(join(dirname(root), "session-memory"), identity);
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

  async load(): Promise<WorkingMemorySnapshot> {
    const empty = { checkpoint: "", checkpointId: undefined, notes: "" };
    const ready = await this.#directoryReady(false).catch(() => undefined);
    if (!ready) return { ...empty, readIssues: ready === undefined ? ["directory"] : [] };
    const [checkpoint, notes, progress] = await Promise.allSettled([
      this.#read(CHECKPOINT),
      this.#read(NOTES),
      this.#read(PROGRESS),
    ]);
    const checkpointFile = checkpoint.status === "fulfilled" ? checkpoint.value : undefined;
    const notesFile = notes.status === "fulfilled" ? notes.value : undefined;
    const rawCheckpoint = checkpointFile?.text ?? "";
    const header = CHECKPOINT_HEADER.exec(rawCheckpoint);
    const readIssues: WorkingMemorySnapshot["readIssues"][number][] = [];
    if (checkpoint.status === "rejected") readIssues.push(CHECKPOINT);
    if (notes.status === "rejected") readIssues.push(NOTES);
    if (progress.status === "rejected") readIssues.push(PROGRESS);
    return {
      checkpoint: boundCheckpoint(header ? rawCheckpoint.slice(header[0].length) : rawCheckpoint),
      checkpointId: header?.[1],
      ...(checkpointFile ? { checkpointUpdatedAt: checkpointFile.updatedAt } : {}),
      notes: boundMemory(notesFile?.text ?? "", NOTES_BUDGET),
      ...(notesFile ? { notesUpdatedAt: notesFile.updatedAt } : {}),
      ...(progress.status === "fulfilled" && progress.value ? { progress: viewProgress(progress.value) } : {}),
      readIssues,
    };
  }

  async readProgress(): Promise<SessionProgress> {
    return viewProgress(await this.#directoryReady(false) ? await this.#read(PROGRESS) : undefined);
  }

  replaceProgress(expectedRevision: string, text: string, signal?: AbortSignal): Promise<SessionProgress> {
    const previous = progressWrites.get(this.directory) ?? Promise.resolve();
    const write = previous.then(async () => {
      signal?.throwIfAborted();
      const normalized = normalizeMemory(text);
      if (filterMemoryText(normalized) !== normalized) throw new Error("Session progress contains credential-like content");
      const trimmed = normalized.trim();
      const characters = [...trimmed];
      if (text.length > SESSION_PROGRESS_MAX_CHARS || boundedLength(characters, PROGRESS_BUDGET, 1) !== characters.length) {
        throw new Error("Session progress is too long; shorten the checkpoint and try again");
      }
      if (!await this.#directoryReady(true)) throw new Error("Session working memory directory is unavailable");
      const file = await this.#read(PROGRESS);
      const current = viewProgress(file);
      assertProgressRevision(expectedRevision, current.revision);
      const content = trimmed ? `${trimmed}\n` : "";
      if (file?.text === content) return current;
      await atomicWriteFile(join(this.directory, PROGRESS), content, 0o600, async () => {
        assertProgressRevision(expectedRevision, (await this.readProgress()).revision);
        signal?.throwIfAborted();
      });
      return this.readProgress();
    });
    const tail = write.then(() => undefined, () => undefined).finally(() => {
      if (progressWrites.get(this.directory) === tail) progressWrites.delete(this.directory);
    });
    progressWrites.set(this.directory, tail);
    return write;
  }

  async saveCheckpoint(compactionId: string, summary: string, previous: string): Promise<void> {
    if (!await this.#directoryReady(true)) throw new Error("Session working memory directory is unavailable");
    const path = join(this.directory, CHECKPOINT);
    const existing = await lstat(path).catch(onMissing);
    if (existing && (!existing.isFile() || existing.nlink !== 1)) throw new Error("Session checkpoint is not a regular private file");
    const checkpoint = boundCheckpoint(mergeCompactionMemory(previous, summary));
    await atomicWriteFile(path, `<!-- pSpore checkpoint: ${encodeURIComponent(compactionId)} -->\n${checkpoint}\n`, 0o600);
  }

  async remove(): Promise<void> {
    if (!await this.#directoryReady(false)) return;
    await rm(join(this.directory, CHECKPOINT), { force: true });
    await rm(join(this.directory, NOTES), { force: true });
    await rm(join(this.directory, PROGRESS), { force: true });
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
      return {
        text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buffer.subarray(0, offset)),
        updatedAt: current.mtime.toISOString(),
        generation: `${current.dev}:${current.ino}:${current.ctimeMs}`,
      };
    } finally {
      await file.close();
    }
  }
}

export function boundCheckpoint(text: string): string {
  return boundMemory(text, CHECKPOINT_BUDGET);
}

export function fitCheckpointContext(checkpoint: string, label: string, evidence: string): { checkpoint: string; evidence: string } {
  const renderedEvidence = boundMemory(evidence, EVIDENCE_BUDGET);
  if (!checkpoint) return { checkpoint: "", evidence: renderedEvidence };
  const reserved = `${label}\n${renderedEvidence ? `\n\n${renderedEvidence}` : ""}`;
  let units = 0;
  for (const character of reserved) units += Buffer.byteLength(character) === 1 ? 1 : 4;
  return {
    checkpoint: boundMemory(checkpoint, { bytes: CHECKPOINT_BUDGET.bytes - Buffer.byteLength(reserved), tokens: CHECKPOINT_BUDGET.tokens - Math.ceil(units / 4) }),
    evidence: renderedEvidence,
  };
}

function viewProgress(file: MemoryFile | undefined): SessionProgress {
  if (!file) return { revision: "new", text: "" };
  const revision = createHash("sha256").update(`${file.generation}\0`).update(file.text).digest("hex");
  return { revision, updatedAt: file.updatedAt, text: boundMemory(file.text, PROGRESS_BUDGET),
    ...(!file.text.trim() ? { cleared: true } : {}) };
}

function assertProgressRevision(expected: string, current: string): void {
  if (expected !== current) throw new Error(`Session progress changed (revision ${current}); read it before replacing it`);
}

function normalizeMemory(text: string): string {
  return text.replace(/\r\n?|[\u0085\u2028\u2029]/g, "\n");
}

function boundMemory(text: string, budget: Budget): string {
  const sanitized = filterMemoryText(normalizeMemory(text)).trim();
  const characters = [...sanitized];
  if (boundedLength(characters, budget, 1) === characters.length) return sanitized;

  // Keep both the goal and the closing steps when a model emits a long paragraph.
  const marker = "\n\n[Working memory truncated]\n\n";
  const half = { bytes: Math.floor((budget.bytes - marker.length) / 2), tokens: Math.floor((budget.tokens - marker.length) / 2) };
  const head = boundedLength(characters, half, 1);
  const tail = boundedLength(characters, half, -1);
  return characters.slice(0, head).join("").trimEnd() + marker + characters.slice(characters.length - tail).join("").trimStart();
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
