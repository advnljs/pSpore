import { createHash } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { open, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

import { decodeUnicodeText } from "../documents/plain-text.js";
import type { PinnedContextFile, PinnedContextFiles } from "../domain/runtime.js";
import { localPathKey, readOnlyOpenFlags } from "../platform/local-filesystem.js";
import { renderCuratedMemory } from "./curated-memory.js";
import { GLOBAL_MEMORY_FILE, memoryFileKind, memoryPathMatcher, USER_MEMORY_FILE } from "./memory-paths.js";
import { filterMemoryText } from "./memory-privacy.js";
import { estimateTokens } from "./tokenizer.js";

export { GLOBAL_MEMORY_FILE } from "./memory-paths.js";

export interface PinnedFileDiagnostic {
  path: string;
  status: "loaded" | "missing";
  estimatedTokens: number;
  sha256?: string;
}

export interface PinnedContextSnapshot extends PinnedContextFiles {
  diagnostics: readonly PinnedFileDiagnostic[];
  estimatedTokens: number;
  prefixSha256: string;
}

export interface PinnedContextLoaderOptions {
  workspaceRoot: string;
  sessionsRoot?: string;
  pinnedFiles: readonly string[];
  maxPinnedTokens: number;
  maxFileBytes?: number;
}

const FIRST = ["AGENTS.md", "SOUL.md", USER_MEMORY_FILE];
const DEFAULT_MAX_FILE_BYTES = 512 * 1024;
const SENSITIVE_NAMES = /(^|\/)(\.env(?:\.|$)|credentials?|secrets?|\.ssh|\.gnupg)(\/|$)|\.(?:pem|key|p12|pfx)$/i;

interface MemoryPreview {
  proposedTokens: number;
}

interface LoadedPin {
  file: PinnedContextFile;
  configured: string;
  metadata: Stats;
  tokens: number;
  digest: string;
  managed: boolean;
}

interface CheckedPin {
  path: string;
  metadata: Stats;
}

export class PinnedContextLoader {
  readonly #options: PinnedContextLoaderOptions;

  constructor(options: PinnedContextLoaderOptions) {
    this.#options = options;
  }

  async load(): Promise<PinnedContextSnapshot> {
    return this.#load();
  }

  async validateMemoryUpdate(current: Buffer, proposed: Buffer): Promise<void> {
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

  async #load(preview?: MemoryPreview): Promise<PinnedContextSnapshot> {
    const workspace = await realpath(this.#options.workspaceRoot);
    const ordered = orderPinnedFiles(this.#options.pinnedFiles);
    const loaded: LoadedPin[] = [];
    const primary = ordered.find((file) => localPathKey(join(workspace, file)) === localPathKey(join(workspace, GLOBAL_MEMORY_FILE)));
    let primaryPosition = 0;
    let primaryPath: string | undefined;
    const diagnostics: PinnedFileDiagnostic[] = [];
    const seen = new Set<string>();
    const classifyMemory = await memoryPathMatcher(this.#options);
    let estimatedTokens = 0;
    let memoryTokens: number | undefined;
    for (const configured of ordered) {
      validateConfiguredPath(configured);
      const candidate = join(workspace, configured);
      if (configured === primary) primaryPosition = loaded.length;
      const pin = await checkPinnedPath(workspace, configured);
      if (!pin) {
        if (preview && memoryFileKind({ workspaceRoot: workspace }, candidate) === "curated") memoryTokens ??= 0;
        diagnostics.push({ path: candidate, status: "missing", estimatedTokens: 0 });
        continue;
      }
      const { path: canonical, metadata } = pin;
      if (configured === primary) primaryPath = canonical;
      const fileKey = localPathKey(canonical);
      if (seen.has(fileKey)) continue;
      seen.add(fileKey);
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
      if (isMemory) memoryTokens = fileTokens;
      estimatedTokens += fileTokens;
      diagnostics.push({ path: canonical, status: "loaded", estimatedTokens: fileTokens, sha256 });
      loaded.push({ file: { path: canonical, content }, configured, metadata, tokens: fileTokens, digest: sha256, managed: isMemory });
    }
    const maxPinnedTokens = this.#options.maxPinnedTokens;
    if (preview) {
      const proposedTotal = memoryTokens === undefined ? estimatedTokens : estimatedTokens - memoryTokens + preview.proposedTokens;
      // Permit shrinking existing over-budget memory without dropping any file content.
      if (proposedTotal > Math.max(maxPinnedTokens, estimatedTokens)) {
        throw new Error(`Curated memory would exceed the pinned context token budget (${proposedTotal} > ${maxPinnedTokens}). Shorten or remove an existing fact.`);
      }
    } else if (estimatedTokens > maxPinnedTokens) {
      const breakdown = diagnostics
        .filter((item) => item.status === "loaded")
        .map((item) => `${item.path}=${item.estimatedTokens}`)
        .join(", ");
      throw new Error(
        `Pinned context estimate ${estimatedTokens} exceeds maxPinnedTokens ${this.#options.maxPinnedTokens}; ${breakdown}`,
      );
    }
    const files = loaded.map((item) => item.file);
    const prefixSha256 = createHash("sha256")
      .update(files.map((file) => `${file.path}\0${file.content}`).join("\0"))
      .digest("hex");
    const refreshMemory = preview === undefined
      ? this.#memoryRefresh(workspace, loaded, files, primary, primaryPosition, primaryPath) : undefined;
    return { files, diagnostics, estimatedTokens, prefixSha256, ...(refreshMemory ? { refreshMemory } : {}) };
  }

  #memoryRefresh(workspace: string, loaded: readonly LoadedPin[], files: readonly PinnedContextFile[],
    primary: string | undefined, primaryPosition: number, primaryPath: string | undefined): PinnedContextFiles["refreshMemory"] {
    const managed = loaded.filter((item) => item.managed);
    if (primary === undefined && managed.length === 0) return undefined;
    const other = loaded.filter((item) => !item.managed);
    const staticFiles = managed.length ? other.map((item) => item.file) : files;
    const staticTokens = other.reduce((sum, item) => sum + item.tokens, 0);
    const slot = managed[0] ? loaded.indexOf(managed[0]) : primaryPosition;
    const candidates = primary ? [primary] : managed.map((item) => item.configured);
    let active = files;
    let currentPath = primaryPath ?? managed[0]?.file.path;
    let digest = managed.every((item) => item.digest === managed[0]?.digest) ? managed[0]?.digest : undefined;
    return async () => {
      try {
        if (localPathKey(await realpath(this.#options.workspaceRoot)) !== localPathKey(workspace)) {
          throw new Error("the workspace path changed after the session opened");
        }
        const memory = await readManagedMemory(workspace, candidates, primary !== undefined, other,
          this.#options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES);
        if (memory) {
          const nextDigest = createHash("sha256").update(memory.bytes).digest("hex");
          if (digest !== nextDigest || currentPath !== memory.path) {
            const { content, budgetTokens } = memorySnapshot(memory.bytes);
            if (staticTokens + budgetTokens > this.#options.maxPinnedTokens) {
              throw new Error("the updated MEMORY.md exceeds the remaining pinned context budget");
            }
            const existing = active.filter((file) => !staticFiles.includes(file));
            if (currentPath !== memory.path || existing.length === 0 || existing.some((file) => file.content !== content)) {
              active = staticFiles.toSpliced(slot, 0, { path: memory.path, content });
            }
            digest = nextDigest;
            currentPath = memory.path;
          }
          return { files: active };
        }
        active = staticFiles;
        digest = undefined;
        currentPath = undefined;
        return { files: active };
      } catch (error) {
        active = staticFiles;
        digest = undefined;
        currentPath = undefined;
        return { files: active, warning: `Pinned MEMORY.md was omitted: ${error instanceof Error ? error.message : String(error)}` };
      }
    };
  }
}

async function checkPinnedPath(workspace: string, configured: string): Promise<CheckedPin | undefined> {
  let path: string;
  try {
    path = await realpath(join(workspace, configured));
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return undefined;
    throw error;
  }
  if (!isWithin(workspace, path)) throw new Error(`Pinned context escapes workspace: ${configured}`);
  const workspaceRelative = relative(workspace, path).split(sep).join("/");
  if (SENSITIVE_NAMES.test(workspaceRelative)) throw new Error(`Sensitive path cannot be pinned: ${configured}`);
  const metadata = await stat(path);
  if (!metadata.isFile()) throw new Error(`Pinned context is not a regular file: ${configured}`);
  return { path, metadata };
}

async function readManagedMemory(workspace: string, candidates: readonly string[], primary: boolean,
  other: readonly LoadedPin[], maxBytes: number): Promise<{ path: string; bytes: Buffer } | undefined> {
  const root = primary ? undefined : await checkPinnedPath(workspace, GLOBAL_MEMORY_FILE);
  if (!primary && !root) return undefined;
  for (const configured of candidates) {
    const pin = await checkPinnedPath(workspace, configured);
    if (!pin || (root && !samePinnedFile(root, pin))) continue;
    if (other.some(({ file, metadata }) => samePinnedFile(pin, { path: file.path, metadata }))) {
      throw new Error("the updated MEMORY.md overlaps another fixed context file");
    }
    if (pin.metadata.size > maxBytes) throw new Error(`MEMORY.md exceeds ${maxBytes} bytes`);
    const nonblocking = process.platform === "win32" ? 0 : constants.O_NONBLOCK;
    const handle = await open(pin.path, readOnlyOpenFlags("no-follow") | nonblocking);
    try {
      const before = await handle.stat();
      if (!sameRevision(pin.metadata, before)) throw new Error("MEMORY.md changed while it was being opened");
      const data = Buffer.alloc(before.size + 1);
      let length = 0;
      while (length < data.length) {
        const { bytesRead } = await handle.read(data, length, data.length - length, length);
        if (!bytesRead) break;
        length += bytesRead;
      }
      const confirmed = await checkPinnedPath(workspace, configured);
      const confirmedRoot = root ? await checkPinnedPath(workspace, GLOBAL_MEMORY_FILE) : undefined;
      if (length !== before.size || !sameRevision(before, await handle.stat())
        || confirmed?.path !== pin.path || !sameRevision(before, confirmed.metadata)
        || (root && (!confirmedRoot || !samePinnedFile(confirmedRoot, pin)))) {
        throw new Error("MEMORY.md changed while it was being read");
      }
      return { path: pin.path, bytes: data.subarray(0, length) };
    } finally {
      await handle.close();
    }
  }
  if (root) throw new Error("The configured pinned alias no longer points to MEMORY.md");
  return undefined;
}

function samePinnedFile(a: CheckedPin, b: CheckedPin): boolean {
  return localPathKey(a.path) === localPathKey(b.path)
    || (a.metadata.ino !== 0 && a.metadata.ino === b.metadata.ino && a.metadata.dev === b.metadata.dev);
}

function sameRevision(a: Stats, b: Stats): boolean {
  return b.isFile() && a.dev === b.dev && a.ino === b.ino && a.size === b.size
    && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}

export function orderPinnedFiles(files: readonly string[]): string[] {
  const unique = [...new Set(files)];
  const first = FIRST.filter((name) => unique.includes(name));
  const middle = unique.filter((name) => !FIRST.includes(name) && name !== GLOBAL_MEMORY_FILE).sort((left, right) => left.localeCompare(right));
  return [...first, ...middle, ...(unique.includes(GLOBAL_MEMORY_FILE) ? [GLOBAL_MEMORY_FILE] : [])];
}

function memorySnapshot(bytes: Buffer, curated = true): { content: string; budgetTokens: number } {
  const decoded = decodeUnicodeText(bytes);
  if (!decoded) throw new Error(curated ? "MEMORY.md must be valid Unicode text" : "Pinned memory files must be valid Unicode text");
  const stored = filterMemoryText(decoded.text);
  const projected = curated ? renderCuratedMemory(decoded.text) : decoded.text;
  const content = projected === decoded.text ? stored : filterMemoryText(projected);
  // Budget the full stored text and the model view. Hiding metadata cannot grow the allowance.
  const budgetTokens = Math.max(estimateTokens(stored), estimateTokens(content));
  return { content, budgetTokens };
}

function validateConfiguredPath(path: string): void {
  if (!path.trim() || isAbsolute(path) || path.split(/[\\/]/).includes("..")) {
    throw new Error(`Pinned context path must be workspace-relative without traversal: ${path}`);
  }
}

function isWithin(root: string, target: string): boolean {
  const path = relative(root, target);
  return path === "" || (!path.startsWith(`..${sep}`) && path !== ".." && !isAbsolute(path));
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
