import { createHash } from "node:crypto";
import { open, readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { StringDecoder } from "node:string_decoder";

import { decodeUnicodeText } from "../documents/plain-text.js";
import { matchesLocalPathGlob, readOnlyOpenFlags } from "../platform/local-filesystem.js";
import { atomicWriteJson } from "../storage/atomic.js";
import { rankBm25 } from "./bm25.js";
import { memoryFileKind, memoryPathMatcher } from "./memory-paths.js";
import { filterMemoryText, MEMORY_REDACTION, splitMemoryLines } from "./memory-privacy.js";
import { estimateTokens, tokenize } from "./tokenizer.js";

export type SearchScope = "memory" | "sessions" | "workspace" | "project";
export type SearchMode = "auto" | "exact" | "bm25";

export interface SearchQuery {
  query: string;
  scopes?: readonly SearchScope[];
  mode?: SearchMode;
  pathPrefix?: string;
  glob?: string;
  maxResults: number;
  maxReturnedTokens: number;
}

export interface SearchHit {
  ref: string;
  scope: SearchScope;
  path: string;
  line: number;
  heading?: string;
  score: number;
  mtimeMs: number;
  snippet: string;
  contentSha256: string;
}

export interface SearchServiceOptions {
  workspaceRoot: string;
  sessionsRoot: string;
  cachePath: string;
  projectRoot?: string;
  maxFileBytes?: number;
  chunkTargetTokens?: number;
  chunkOverlapTokens?: number;
}

export interface ExactTextSearchOptions {
  query: string;
  path: string;
  glob?: string;
  maxResults: number;
  maxOutputBytes: number;
}

interface IndexedChunk {
  id: string;
  scope: SearchScope;
  path: string;
  line: number;
  heading?: string;
  text: string;
  contentSha256: string;
  mtimeMs: number;
}

interface IndexedFile {
  path: string;
  scope: SearchScope;
  size: number;
  mtimeMs: number;
  contentSha256: string;
  filtered: boolean;
  chunks: IndexedChunk[];
}

// Cached chunks must be rebuilt when their text filtering policy changes.
const SEARCH_CACHE_VERSION = 4;

interface SearchCache {
  version: typeof SEARCH_CACHE_VERSION;
  files: Record<string, IndexedFile>;
}

interface Candidate {
  path: string;
  scope: SearchScope;
}

const SKIP_DIRECTORIES = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "coverage",
  "cache",
  ".cache",
  "credentials",
  ".ssh",
  ".gnupg",
  "trash",
]);
const TEXT_EXTENSIONS = new Set([
  ".md",
  ".txt",
  ".jsonl",
  ".json",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".rs",
  ".go",
  ".java",
  ".c",
  ".h",
  ".cpp",
  ".hpp",
  ".sh",
  ".bash",
  ".zsh",
  ".ps1",
  ".psm1",
  ".psd1",
  ".cmd",
  ".bat",
  ".yaml",
  ".yml",
  ".toml",
  ".ini",
  ".sql",
  ".css",
  ".html",
  ".xml",
]);
const DEFAULT_MAX_FILE_BYTES = 2 * 1024 * 1024;
const EXACT_SEARCH_MAX_READ_BYTES = 64 * 1024 * 1024;
const SENSITIVE_FILE = /(^\.env(?:\.|$)|credentials?|secrets?|(?:api|openai|anthropic|deepseek|ds)[_.-]?keys?|id_(?:rsa|ed25519)|\.(?:pem|key|p12|pfx|crt|cer)$)/i;

export class SearchService {
  readonly #options: SearchServiceOptions;
  #cache: SearchCache | undefined;
  #indexing: Promise<void> | undefined;

  constructor(options: SearchServiceOptions) {
    this.#options = options;
  }

  async #includesPath(path: string): Promise<boolean> {
    const { workspaceRoot, sessionsRoot, projectRoot } = this.#options;
    for (const configured of [workspaceRoot, sessionsRoot, projectRoot]) {
      if (!configured) continue;
      const root = await canonicalSearchPath(configured);
      if (root && isWithin(root, path)) return true;
    }
    return false;
  }

  async search(query: SearchQuery, signal?: AbortSignal): Promise<SearchHit[]> {
    validateQuery(query);
    throwIfAborted(signal);
    const prefix = query.pathPrefix ? await canonicalPrefix(query.pathPrefix, this.#options.workspaceRoot) : undefined;
    if (prefix && !(await this.#includesPath(prefix))) {
      throw new Error(
        "Search path is outside the indexed workspace, sessions and optional project. " +
          "Use list for a directory inventory. Use read for an individual text file or document for a supported document file. Pass the path directly.",
      );
    }
    await this.ensureIndexed(signal);
    const cache = this.#cache ?? { version: SEARCH_CACHE_VERSION, files: {} };
    const scopes = new Set(query.scopes ?? ["memory", "sessions", "workspace", "project"]);
    const chunks = Object.values(cache.files)
      .flatMap((file) => file.chunks)
      .filter(
        (chunk) =>
          scopes.has(chunk.scope) &&
          (!prefix || isWithin(prefix, chunk.path)) &&
          (!query.glob || matchesLocalPathGlob(chunk.path, query.glob)),
      );
    const bm25 = new Map(
      rankBm25(
        query.query,
        chunks.map((chunk) => ({ id: chunk.id, text: `${chunk.heading ?? ""}\n${chunk.text}` })),
      ).map((score) => [score.id, score.score]),
    );
    const normalizedQuery = query.query.normalize("NFKC").toLocaleLowerCase("und");
    const queryTokens = [...new Set(tokenize(query.query))];
    const ranked = chunks
      .map((chunk) => {
        const searchable = `${chunk.heading ?? ""}\n${chunk.text}`.normalize("NFKC").toLocaleLowerCase("und");
        const exact = searchable.includes(normalizedQuery);
        const lexicalOverlap = queryTokens.filter((token) => searchable.includes(token)).length;
        const lexicalScore = bm25.get(chunk.id) ?? 0;
        const score = lexicalScore + (exact ? 8 : 0) + lexicalOverlap * 0.05;
        return { chunk, exact, score };
      })
      .filter((item) => {
        const mode = query.mode ?? "auto";
        if (mode === "exact") return item.exact;
        if (mode === "bm25") return (bm25.get(item.chunk.id) ?? 0) > 0;
        return item.score > 0;
      })
      .sort(
        (left, right) =>
          right.score - left.score ||
          left.chunk.path.localeCompare(right.chunk.path) ||
          left.chunk.line - right.chunk.line,
      );

    const hits: SearchHit[] = [];
    let returnedTokens = 0;
    for (const item of ranked) {
      if (hits.length >= query.maxResults) break;
      throwIfAborted(signal);
      let snippet = makeSnippet(item.chunk.text, query.query, 900);
      let tokens = estimateTokens(snippet);
      const remainingTokens = query.maxReturnedTokens - returnedTokens;
      if (remainingTokens <= 0) break;
      if (tokens > remainingTokens) {
        snippet = limitTextByTokens(snippet, remainingTokens);
        tokens = estimateTokens(snippet);
      }
      returnedTokens += tokens;
      hits.push({
        ref: `source:${item.chunk.contentSha256.slice(0, 16)}:${item.chunk.line}`,
        scope: item.chunk.scope,
        path: item.chunk.path,
        line: item.chunk.line,
        ...(item.chunk.heading === undefined ? {} : { heading: item.chunk.heading }),
        score: Number(item.score.toFixed(6)),
        mtimeMs: item.chunk.mtimeMs,
        snippet,
        contentSha256: item.chunk.contentSha256,
      });
    }
    return hits;
  }

  ensureIndexed(signal?: AbortSignal): Promise<void> {
    this.#indexing ??= this.#refresh(signal).finally(() => {
      this.#indexing = undefined;
    });
    return this.#indexing;
  }

  async #refresh(signal: AbortSignal | undefined): Promise<void> {
    const previous = this.#cache ?? (await loadCache(this.#options.cachePath));
    const classifyMemory = await memoryPathMatcher(this.#options);
    const candidates = await discoverCandidates(this.#options, signal);
    const files: Record<string, IndexedFile> = {};
    const previousFiles = previous?.files ?? {};
    let changed = !previous || Object.keys(previousFiles).length !== candidates.length;
    for (const candidate of candidates) {
      const file = await readBoundedTextFile(candidate.path, this.#options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES, signal);
      if (!file) continue;
      const { content, metadata } = file;
      const contentSha256 = createHash("sha256").update(content).digest("hex");
      const filtered = candidate.scope === "sessions" || classifyMemory(candidate.path, candidate.path, metadata) !== undefined;
      const cached = previousFiles[candidate.path];
      if (
        cached &&
        cached.scope === candidate.scope &&
        cached.filtered === filtered &&
        cached.size === metadata.size &&
        cached.mtimeMs === metadata.mtimeMs &&
        cached.contentSha256 === contentSha256
      ) {
        files[candidate.path] = cached;
        continue;
      }
      const decoded = decodeUnicodeText(content);
      if (!decoded) continue;
      changed = true;
      const chunks = chunkDocument(candidate, decoded.text, contentSha256, metadata.mtimeMs, {
        targetTokens: this.#options.chunkTargetTokens ?? 600,
        overlapTokens: this.#options.chunkOverlapTokens ?? 80,
      }, filtered);
      files[candidate.path] = {
        path: candidate.path,
        scope: candidate.scope,
        size: metadata.size,
        mtimeMs: metadata.mtimeMs,
        contentSha256,
        filtered,
        chunks,
      };
    }
    const next: SearchCache = { version: SEARCH_CACHE_VERSION, files };
    if (changed || Object.keys(files).length !== Object.keys(previousFiles).length || !(await cacheExists(this.#options.cachePath))) {
      await atomicWriteJson(this.#options.cachePath, next, 0o600);
    }
    this.#cache = next;
  }
}

/** File/line exact matching for standalone tools on hosts without ripgrep. */
export async function searchExactText(options: ExactTextSearchOptions, signal?: AbortSignal) {
  throwIfAborted(signal);
  const root = await realpath(options.path);
  const metadata = await stat(root);
  const found: string[] = [];
  let capturedBytes = 0;
  let searchedBytes = 0;
  let truncated = false;
  const candidates = hasSensitivePath(root) || hasSensitivePath(options.path)
    ? []
    : metadata.isDirectory()
      ? walkSearchFiles(root, root, signal)
      : metadata.isFile() && isTextCandidate(basename(root)) ? [root] : [];
  scan: for await (const path of candidates) {
    if (options.glob && !matchesLocalPathGlob(path, options.glob)) continue;
    const limit = Math.min(DEFAULT_MAX_FILE_BYTES, EXACT_SEARCH_MAX_READ_BYTES - searchedBytes);
    if (limit === 0) {
      truncated = true;
      break;
    }
    const file = await readBoundedTextFile(path, limit, signal);
    if (!file) continue;
    searchedBytes += file.content.length;
    const decoded = decodeUnicodeText(file.content);
    if (!decoded) continue;
    for (const [index, line] of decoded.text.split(/\r?\n/).entries()) {
      throwIfAborted(signal);
      if (!line.includes(options.query)) continue;
      if (found.length >= options.maxResults || capturedBytes >= options.maxOutputBytes) {
        truncated = true;
        break scan;
      }
      const match = Buffer.from(`${path}:${index + 1}:${line}\n`);
      const accepted = match.subarray(0, options.maxOutputBytes - capturedBytes);
      found.push(new StringDecoder("utf8").write(accepted));
      capturedBytes += accepted.length;
      if (accepted.length !== match.length) {
        truncated = true;
        break scan;
      }
    }
  }
  return {
    output: `${found.join("").trimEnd()}${truncated ? "\n[pSpore: search output truncated]" : ""}`.trimStart(),
    matchCount: found.length,
    capturedBytes,
    truncated,
  };
}

async function discoverCandidates(options: SearchServiceOptions, signal: AbortSignal | undefined): Promise<Candidate[]> {
  const workspace = await realpath(options.workspaceRoot);
  const sessions = await realpath(options.sessionsRoot);
  const roots: Array<{ root: string; defaultScope: SearchScope }> = [
    { root: workspace, defaultScope: "workspace" },
    { root: sessions, defaultScope: "sessions" },
  ];
  if (options.projectRoot) {
    const project = await realpath(options.projectRoot);
    if (project !== workspace && project !== sessions) roots.push({ root: project, defaultScope: "project" });
  }
  const found = new Map<string, Candidate>();
  for (const { root, defaultScope } of roots) {
    for await (const canonical of walkSearchFiles(root, root, signal)) {
      const kind = memoryFileKind({ workspaceRoot: workspace }, canonical);
      const scope = defaultScope === "workspace" && (kind === "curated" || kind === "history") ? "memory" : defaultScope;
      const existing = found.get(canonical);
      if (!existing || scopePriority(scope) < scopePriority(existing.scope)) found.set(canonical, { path: canonical, scope });
    }
  }
  return [...found.values()].sort((left, right) => left.path.localeCompare(right.path));
}

async function* walkSearchFiles(
  root: string,
  directory: string,
  signal: AbortSignal | undefined,
): AsyncGenerator<string> {
  throwIfAborted(signal);
  const entries = await readdir(directory, { withFileTypes: true }).catch((error: unknown) => {
    if (directory !== root && fileUnavailable(error)) return [];
    throw error;
  });
  entries.sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of entries) {
    throwIfAborted(signal);
    if (entry.isSymbolicLink() || SENSITIVE_FILE.test(entry.name)) continue;
    if (entry.isDirectory()) {
      if (SKIP_DIRECTORIES.has(entry.name.toLowerCase())) continue;
    } else if (!entry.isFile() || !isTextCandidate(entry.name)) {
      continue;
    }
    const path = join(directory, entry.name);
    const canonical = await canonicalSearchPath(path);
    if (!canonical || !isWithin(root, canonical) || relative(path, canonical) !== "") continue;
    if (entry.isDirectory()) yield* walkSearchFiles(root, canonical, signal);
    else yield canonical;
  }
}

async function readBoundedTextFile(path: string, limit: number, signal: AbortSignal | undefined) {
  throwIfAborted(signal);
  const canonical = await canonicalSearchPath(path);
  if (!canonical || relative(path, canonical) !== "") return undefined;
  const handle = await open(path, readOnlyOpenFlags("no-follow")).catch((error: unknown) => {
    if (fileUnavailable(error)) return undefined;
    throw error;
  });
  if (!handle) return undefined;
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size > limit) return undefined;
    const buffer = Buffer.allocUnsafe(metadata.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      throwIfAborted(signal);
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    return offset === metadata.size ? { content: buffer.subarray(0, offset), metadata } : undefined;
  } finally {
    await handle.close();
  }
}

function canonicalSearchPath(path: string): Promise<string | undefined> {
  return realpath(path).catch((error: unknown) => {
    if (fileUnavailable(error)) return undefined;
    throw error;
  });
}

function fileUnavailable(error: unknown): boolean {
  return error instanceof Error && "code" in error &&
    (error.code === "ENOENT" || error.code === "EACCES" || error.code === "EPERM" || error.code === "ELOOP");
}

function hasSensitivePath(path: string): boolean {
  return path.split(sep).some((part) => SENSITIVE_FILE.test(part) || [".ssh", ".gnupg"].includes(part.toLowerCase()));
}

function chunkDocument(
  candidate: Candidate,
  text: string,
  contentSha256: string,
  mtimeMs: number,
  budget: { targetTokens: number; overlapTokens: number },
  filtered: boolean,
): IndexedChunk[] {
  const extension = extname(candidate.path).toLowerCase();
  const units = extension === ".jsonl"
    ? jsonlUnits(text, filtered)
    : textUnits(
      filtered
        ? splitMemoryLines(filterMemoryText(text, { preserveLineNumbers: true })).map((line) => line === MEMORY_REDACTION ? "" : line)
        : text.split(/\r?\n/),
      extension === ".md",
    );
  const chunks: IndexedChunk[] = [];
  let current: DocumentUnit[] = [];
  let currentTokens = 0;
  const flush = () => {
    if (current.length === 0) return;
    const content = current.map((unit) => unit.text).join("\n\n");
    const first = current[0];
    if (!first) return;
    const index = chunks.length;
    chunks.push({
      id: createHash("sha256").update(`${candidate.path}\0${contentSha256}\0${index}`).digest("hex"),
      scope: candidate.scope,
      path: candidate.path,
      line: first.line,
      ...(first.heading ? { heading: first.heading } : {}),
      text: content,
      contentSha256,
      mtimeMs,
    });
  };
  for (const unit of units) {
    const unitTokens = estimateTokens(unit.text);
    if (current.length > 0 && currentTokens + unitTokens > budget.targetTokens) {
      flush();
      const overlap: DocumentUnit[] = [];
      let overlapTokens = 0;
      for (const prior of [...current].reverse()) {
        const priorTokens = estimateTokens(prior.text);
        if (overlap.length > 0 && overlapTokens + priorTokens > budget.overlapTokens) break;
        overlap.unshift(prior);
        overlapTokens += priorTokens;
      }
      current = overlap;
      currentTokens = overlapTokens;
    }
    current.push(unit);
    currentTokens += unitTokens;
  }
  flush();
  return chunks;
}

interface DocumentUnit {
  line: number;
  heading?: string;
  text: string;
}

function textUnits(lines: readonly string[], markdown: boolean): DocumentUnit[] {
  const units: DocumentUnit[] = [];
  let heading: string | undefined;
  let paragraph: string[] = [];
  let paragraphLine = 1;
  const flush = () => {
    const content = paragraph.join("\n").trim();
    if (content) units.push({ line: paragraphLine, ...(heading ? { heading } : {}), text: content });
    paragraph = [];
  };
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    const match = markdown ? /^(#{1,6})\s+(.+)$/.exec(line) : undefined;
    if (match) {
      flush();
      heading = match[2]?.trim();
      paragraphLine = index + 2;
      continue;
    }
    if (!line.trim()) {
      flush();
      paragraphLine = index + 2;
    } else {
      if (paragraph.length === 0) paragraphLine = index + 1;
      paragraph.push(line);
    }
  }
  flush();
  return units;
}

function jsonlUnits(text: string, filtered: boolean): DocumentUnit[] {
  const lines = text.split("\n");
  const lastContentIndex = lines.findLastIndex((line) => Boolean(line?.trim()));
  const units: DocumentUnit[] = [];
  for (let index = 0; index <= lastContentIndex; index++) {
    const line = lines[index]?.trim();
    if (!line) continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      if (index === lastContentIndex) break;
      throw new Error(`Malformed JSONL at line ${index + 1}`);
    }
    const rendered = renderJsonlEntry(value);
    if (!rendered) continue;
    const message = filtered ? filterMemoryText(rendered.text) : rendered.text;
    const heading = filtered ? filterMemoryText(rendered.heading) : rendered.heading;
    if (message.trim()) units.push({ line: index + 1, ...(heading ? { heading } : {}), text: message });
  }
  return units;
}

function renderJsonlEntry(value: unknown): { heading: string; text: string } | undefined {
  if (!isRecord(value)) return undefined;
  const type = typeof value["type"] === "string" ? value["type"] : "entry";
  const message = isRecord(value["message"]) ? value["message"] : value;
  const role = typeof message["role"] === "string" ? message["role"] : type;
  const text = extractText(message["content"] ?? message["text"] ?? value["summary"]);
  return text ? { heading: `${type}:${role}`, text } : undefined;
}

function extractText(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value
    .map((item) => (isRecord(item) && typeof item["text"] === "string" ? item["text"] : ""))
    .filter(Boolean)
    .join("\n");
}

function makeSnippet(text: string, query: string, maxCharacters: number): string {
  if (text.length <= maxCharacters) return text;
  const normalizedText = text.normalize("NFKC").toLocaleLowerCase("und");
  const normalizedQuery = query.normalize("NFKC").toLocaleLowerCase("und");
  const match = normalizedText.indexOf(normalizedQuery);
  const center = match >= 0 ? match : 0;
  const start = Math.max(0, center - Math.floor(maxCharacters / 3));
  const end = Math.min(text.length, start + maxCharacters);
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

async function loadCache(path: string): Promise<SearchCache | undefined> {
  try {
    const value: unknown = JSON.parse(await readFile(path, "utf8"));
    return isSearchCache(value) ? value as unknown as SearchCache : undefined;
  } catch {
    return undefined;
  }
}

async function cacheExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

function isTextCandidate(name: string): boolean {
  if (SENSITIVE_FILE.test(name)) return false;
  return TEXT_EXTENSIONS.has(extname(name).toLowerCase());
}

function scopePriority(scope: SearchScope): number {
  return { memory: 0, sessions: 1, workspace: 2, project: 3 }[scope];
}

function validateQuery(query: SearchQuery): void {
  if (!query.query.trim() || query.query.length > 4_096) throw new Error("Search query must contain 1 to 4096 characters");
  if (!Number.isSafeInteger(query.maxResults) || query.maxResults < 1 || query.maxResults > 500) {
    throw new Error("Search maxResults must be between 1 and 500");
  }
  if (!Number.isSafeInteger(query.maxReturnedTokens) || query.maxReturnedTokens < 1) {
    throw new Error("Search maxReturnedTokens must be a positive safe integer");
  }
}

function limitTextByTokens(text: string, maxTokens: number): string {
  if (estimateTokens(text) <= maxTokens) return text;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (estimateTokens(text.slice(0, middle)) <= maxTokens) low = middle;
    else high = middle - 1;
  }
  let result = `${text.slice(0, low).trimEnd()}…`;
  while (result.length > 1 && estimateTokens(result) > maxTokens) result = `${result.slice(0, -2).trimEnd()}…`;
  return result;
}

async function canonicalPrefix(path: string, workspace: string): Promise<string> {
  return realpath(isAbsolute(path) ? path : resolve(workspace, path));
}

function isWithin(root: string, target: string): boolean {
  const path = relative(root, target);
  return path === "" || (!path.startsWith(`..${sep}`) && path !== ".." && !isAbsolute(path));
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error("Search aborted");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSearchCache(value: unknown): value is SearchCache {
  if (!isRecord(value) || value["version"] !== SEARCH_CACHE_VERSION || !isRecord(value["files"])) return false;
  return Object.entries(value["files"]).every(([path, file]) => {
    if (!isRecord(file) || file["path"] !== path || !Array.isArray(file["chunks"])) return false;
    return (
      typeof file["scope"] === "string" &&
      typeof file["size"] === "number" &&
      typeof file["mtimeMs"] === "number" &&
      typeof file["contentSha256"] === "string" &&
      file["chunks"].every(
        (chunk) =>
          isRecord(chunk) &&
          typeof chunk["id"] === "string" &&
          typeof chunk["path"] === "string" &&
          typeof chunk["scope"] === "string" &&
          typeof chunk["line"] === "number" &&
          typeof chunk["text"] === "string" &&
          typeof chunk["contentSha256"] === "string" &&
          typeof chunk["mtimeMs"] === "number",
      )
    );
  });
}
