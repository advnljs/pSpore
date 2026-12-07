import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, realpath, rm, rmdir, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";

import { filterMemoryText } from "../memory/memory-privacy.js";
import { localPathKey, readOnlyOpenFlags } from "../platform/local-filesystem.js";
import { atomicWriteFile } from "../storage/atomic.js";
import { resolveSessionFile } from "./session-file.js";

const CHECKPOINT = "checkpoint.md";
const NOTES = "notes.md";
const MAX_FILE_BYTES = 32 * 1024;
const CHECKPOINT_BUDGET = { bytes: 6_000, tokens: 1_500 };
const NOTES_BUDGET = { bytes: 2_400, tokens: 600 };
type Budget = typeof CHECKPOINT_BUDGET;
const CHECKPOINT_HEADER = /^<!-- pSpore checkpoint: ([a-zA-Z0-9_.%-]+) -->\n/;

export interface WorkingMemorySnapshot {
  checkpoint: string;
  checkpointId: string | undefined;
  notes: string;
  readIssues: readonly ("directory" | "checkpoint.md" | "notes.md")[];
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

  async load(): Promise<WorkingMemorySnapshot> {
    const empty = { checkpoint: "", checkpointId: undefined, notes: "" };
    const ready = await this.#directoryReady(false).catch(() => undefined);
    if (!ready) return { ...empty, readIssues: ready === undefined ? ["directory"] : [] };
    const [checkpoint, notes] = await Promise.allSettled([
      this.#read(CHECKPOINT),
      this.#read(NOTES),
    ]);
    const rawCheckpoint = checkpoint.status === "fulfilled" ? checkpoint.value : "";
    const rawNotes = notes.status === "fulfilled" ? notes.value : "";
    const header = CHECKPOINT_HEADER.exec(rawCheckpoint);
    const readIssues: WorkingMemorySnapshot["readIssues"][number][] = [];
    if (checkpoint.status === "rejected") readIssues.push(CHECKPOINT);
    if (notes.status === "rejected") readIssues.push(NOTES);
    return {
      checkpoint: boundCheckpoint(header ? rawCheckpoint.slice(header[0].length) : rawCheckpoint),
      checkpointId: header?.[1],
      notes: boundMemory(rawNotes, NOTES_BUDGET),
      readIssues,
    };
  }

  async saveCheckpoint(compactionId: string, summary: string, previous: string): Promise<void> {
    if (!await this.#directoryReady(true)) throw new Error("Session working memory directory is unavailable");
    const path = join(this.directory, CHECKPOINT);
    const existing = await lstat(path).catch(onMissing);
    if (existing && (!existing.isFile() || existing.nlink !== 1)) throw new Error("Session checkpoint is not a regular private file");
    await writeFile(join(this.directory, NOTES), "", { flag: "wx", mode: 0o600 }).catch((error: unknown) => {
      if (errorCode(error) !== "EEXIST") throw error;
    });
    const checkpoint = boundCheckpoint(previous ? `${previous}\n\n${summary}` : summary);
    await atomicWriteFile(path, `<!-- pSpore checkpoint: ${encodeURIComponent(compactionId)} -->\n${checkpoint}\n`, 0o600);
  }

  async remove(): Promise<void> {
    if (!await this.#directoryReady(false)) return;
    await rm(join(this.directory, CHECKPOINT), { force: true });
    await rm(join(this.directory, NOTES), { force: true });
    await rmdir(this.directory).catch((error: unknown) => {
      if (errorCode(error) !== "ENOTEMPTY" && errorCode(error) !== "EEXIST") onMissing(error);
    });
  }

  async #directoryReady(create: boolean): Promise<boolean> {
    return await privateDirectory(this.#root, create) && await privateDirectory(this.directory, create);
  }

  async #read(name: string): Promise<string> {
    const path = join(this.directory, name);
    const before = await lstat(path).catch(onMissing);
    if (!before) return "";
    if (!before.isFile() || before.nlink !== 1 || before.size > MAX_FILE_BYTES) throw new Error("Session memory file is not readable within its limits");
    const nonblocking = process.platform === "win32" ? 0 : constants.O_NONBLOCK;
    const file = await open(path, readOnlyOpenFlags("no-follow") | nonblocking).catch(onMissing);
    if (!file) return "";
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
      if (offset !== current.size) throw new Error("Session memory file changed during reading");
      return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, offset));
    } finally {
      await file.close();
    }
  }
}

export function boundCheckpoint(text: string): string {
  return boundMemory(text, CHECKPOINT_BUDGET);
}

function boundMemory(text: string, budget: Budget): string {
  const sanitized = filterMemoryText(text.replace(/\r\n?|[\u0085\u2028\u2029]/g, "\n")).trim();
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
