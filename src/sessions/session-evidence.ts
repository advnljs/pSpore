import { createHash } from "node:crypto";

import type { SessionEntry, SessionManager } from "@earendil-works/pi-coding-agent";

import { prepareBm25Document, rankPreparedBm25, type PreparedBm25Document } from "../memory/bm25.js";
import { filterMemoryText } from "../memory/memory-privacy.js";
import { estimateTokens, tokenize } from "../memory/tokenizer.js";
import { chooseDirectorySources, directoryExcerptOffset } from "./source-directory.js";

type Branch = Pick<SessionManager, "getLeafId" | "getEntry">;
type EvidenceRole = "user" | "assistant";
type Source = { role: EvidenceRole; document: PreparedBm25Document; position: number; digest: string };
type BranchEntry = { id: string; source?: Source };
type Location = { ref: string; role: EvidenceRole; position: number };
type Quote = Location & { text: string; offset: number; nextOffset: number | null };

export type RecallRequest = { query?: string; ref?: string; offset?: number };
type RecallResult =
  | { status: "matched"; sources: Quote[] }
  | { status: "source"; source: Quote }
  | { status: "directory"; total: number; nextOffset: number | null; sources: Quote[] }
  | { status: "no_match" | "unavailable" };

const PAGE_CHARS = 1_800;
const RESULT_CHARS = 440;
const DIRECTORY_CHARS = 125;
const DIRECTORY_SIZE = 5;
const QUERY_LIMIT = 4;
const PROMPT_QUERY_EDGE_CHARS = 600;
// Leave room for the surrounding working-memory section heading.
const AUTOMATIC_BYTES = 1_260;
const AUTOMATIC_TOKENS = 305;
const AUTOMATIC_HEADING = "Verify these historical quotes against the latest user direction.";

/** A live projection of the active branch. Full source text stays in the native transcript. */
export class SessionEvidence {
  readonly #branch: Branch;
  readonly #refPrefix: string;
  readonly #entries: BranchEntry[] = [];
  readonly #sources: Source[] = [];
  readonly #positions = new Map<string, number>();

  constructor(branch: Branch, identity: string) {
    this.#branch = branch;
    this.#refPrefix = `${identity.slice(0, 16)}:`;
  }

  recall({ query, ref, offset }: RecallRequest): RecallResult {
    if (!this.#refresh()) return { status: "unavailable" };
    if (ref !== undefined) {
      if (!ref.startsWith(this.#refPrefix)) return { status: "unavailable" };
      const position = this.#positions.get(ref.slice(this.#refPrefix.length));
      const source = position === undefined ? undefined : this.#entries[position]?.source;
      const text = source && this.#sourceText(source);
      if (!source || text === undefined || (offset ?? 0) >= text.length) return { status: "unavailable" };
      return { status: "source", source: this.#quote(source, text, offset ?? 0, PAGE_CHARS) };
    }
    const sources = this.#sources;
    if (query !== undefined) {
      const tokens = new Set(tokenize(sanitizeEvidenceText(query)));
      const matches = this.#rank(sources, tokens).slice(0, QUERY_LIMIT).flatMap((source) => {
        const quote = this.#preview(source, tokens, RESULT_CHARS);
        return quote ? [quote] : [];
      });
      return matches.length ? { status: "matched", sources: matches } : { status: "no_match" };
    }
    const selected = offset === undefined
      ? chooseDirectorySources(sources, DIRECTORY_SIZE)
      : sources.slice(offset, offset + DIRECTORY_SIZE);
    return {
      status: "directory", total: sources.length,
      nextOffset: offset === undefined ? (sources.length > selected.length ? 0 : null)
        : offset + selected.length < sources.length ? offset + selected.length : null,
      sources: selected.flatMap((source) => {
        const text = this.#sourceText(source);
        return text ? [this.#quote(source, text, directoryExcerptOffset(text, source.document, DIRECTORY_CHARS), DIRECTORY_CHARS)] : [];
      }),
    };
  }

  forPrompt(query: string, firstKeptEntryId: string, currentMemory: string): string {
    if (!this.#refresh()) return "";
    const cutoff = this.#positions.get(firstKeptEntryId);
    if (cutoff === undefined || cutoff === 0) return "";
    const sources = this.#sources;
    const visible = new Set(sources.filter((source) => source.position >= cutoff).map((source) => source.digest));
    const history = sources.filter((source) => source.position < cutoff && !visible.has(source.digest));
    const sanitizedQuery = sanitizeEvidenceText(query);
    const queryHead = sanitizedQuery.slice(0, PROMPT_QUERY_EDGE_CHARS);
    const queryTail = sanitizedQuery.length > PROMPT_QUERY_EDGE_CHARS * 2 ? sanitizedQuery.slice(-PROMPT_QUERY_EDGE_CHARS)
      : sanitizedQuery.slice(PROMPT_QUERY_EDGE_CHARS);
    const tokens = new Set(tokenize(`${queryHead}\n${queryTail}`));
    // Require at least one term that distinguishes some of the available sources.
    // A source directory handles requests without lexical overlap.
    const commonThreshold = Math.max(1, Math.floor(sources.length / 2));
    const informative = new Set([...tokens].filter((token) =>
      sources.filter(({ document }) => document.frequencies.has(token)).length <= commonThreshold));
    const normalizedMemory = normalizeWhitespace(currentMemory);
    const parts: { text: string; position: number }[] = [];
    const included = new Set<string>();
    for (const source of this.#rank(history, informative).slice(0, QUERY_LIMIT)) {
      const quote = this.#preview(source, informative, 190);
      if (!quote) continue;
      const normalized = normalizeWhitespace(quote.text);
      if (!normalized || normalizedMemory.includes(normalized) || included.has(normalized)) continue;
      const part = `[${quote.role} #${quote.position}, ref ${quote.ref}]\n${quote.text}`;
      const context = [AUTOMATIC_HEADING, ...parts.map(({ text }) => text), part].join("\n\n");
      if (Buffer.byteLength(context) > AUTOMATIC_BYTES || estimateTokens(context) > AUTOMATIC_TOKENS) continue;
      included.add(normalized);
      parts.push({ text: part, position: quote.position });
      if (parts.length === 2) break;
    }
    return parts.length ? [AUTOMATIC_HEADING, ...parts.sort((left, right) => left.position - right.position).map(({ text }) => text)]
      .join("\n\n") : "";
  }

  #refresh(): boolean {
    let id = this.#branch.getLeafId();
    const additions: SessionEntry[] = [];
    const seen = new Set<string>();
    while (id !== null && !this.#positions.has(id)) {
      const entry = this.#branch.getEntry(id);
      if (!entry || seen.has(id)) return false;
      additions.push(entry);
      seen.add(id);
      id = entry.parentId;
    }
    const shared = id === null ? 0 : this.#positions.get(id)! + 1;
    for (const removed of this.#entries.splice(shared)) this.#positions.delete(removed.id);
    while ((this.#sources.at(-1)?.position ?? -1) >= shared) this.#sources.pop();
    for (const entry of additions.reverse()) {
      const position = this.#entries.length;
      this.#positions.set(entry.id, position);
      const visible = visibleEvidence(entry);
      const source = visible && {
        role: visible.role, position, document: prepareBm25Document(entry.id, visible.text),
        digest: createHash("sha256").update(normalizeWhitespace(visible.text)).digest("hex"),
      };
      if (source) this.#sources.push(source);
      this.#entries.push({ id: entry.id, ...(source ? { source } : {}) });
    }
    return true;
  }

  #sourceText(source: Source): string | undefined {
    return visibleEvidence(this.#branch.getEntry(source.document.id))?.text;
  }

  #rank(sources: readonly Source[], tokens: ReadonlySet<string>): Source[] {
    const byId = new Map(sources.map((source) => [source.document.id, source]));
    return rankPreparedBm25([...tokens], sources.map(({ document }) => document))
      .map(({ id, score }) => ({ source: byId.get(id)!, score }))
      .sort((left, right) => right.score * sourceWeight(right.source.role) - left.score * sourceWeight(left.source.role)
        || right.source.position - left.source.position)
      .map(({ source }) => source);
  }

  #preview(source: Source, terms: ReadonlySet<string>, length: number): Quote | undefined {
    const text = this.#sourceText(source);
    if (!text) return undefined;
    let bestOffset = 0;
    let bestScore = -1;
    const step = Math.floor(length / 2);
    for (let offset = 0; offset < text.length; offset += step) {
      const sample = text.slice(offset, offset + length);
      const score = [...new Set(tokenize(sample))].filter((term) => terms.has(term)).length;
      if (score > bestScore) {
        bestScore = score;
        bestOffset = offset;
      }
      if (offset + length >= text.length || bestScore === terms.size) break;
    }
    return this.#quote(source, text, bestOffset, length);
  }

  #quote(source: Source, text: string, offset: number, length: number): Quote {
    const start = safeBoundary(text, offset);
    const end = safeBoundary(text, Math.min(start + length, text.length));
    return {
      ref: `${this.#refPrefix}${source.document.id}`, role: source.role, position: source.position + 1,
      text: text.slice(start, end), offset: start, nextOffset: end < text.length ? end : null,
    };
  }
}

function visibleEvidence(entry: SessionEntry | undefined): { role: EvidenceRole; text: string } | undefined {
  if (entry?.type !== "message") return undefined;
  const { message } = entry;
  if (message.role !== "user" && (message.role !== "assistant" || message.stopReason !== "stop")) return undefined;
  const provenance = message.role === "user" && "psporeUserSource" in message ? message.psporeUserSource : undefined;
  if (provenance === false) return undefined;
  const content = visibleMessageText(message.content);
  // The original arguments of an expanded skill are not recoverable in legacy transcripts.
  if (message.role === "user" && provenance === undefined && /^<skill name="[^"\n]+" location="/.test(content)) return undefined;
  const text = sanitizeEvidenceText(content);
  return text ? { role: message.role, text } : undefined;
}

export function visibleMessageText(content: unknown): string {
  return typeof content === "string" ? content : Array.isArray(content) ? content.flatMap((block: unknown) =>
    typeof block === "object" && block !== null && "type" in block && block.type === "text"
      && "text" in block && typeof block.text === "string" ? [block.text] : []).join("\n") : "";
}

export function sanitizeEvidenceText(text: string): string {
  return filterMemoryText(text.replace(/\r\n?|[\u0085\u2028\u2029]/g, "\n")).trim();
}

function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

function safeBoundary(text: string, offset: number): number {
  return /[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(text.slice(Math.max(0, offset - 1), offset + 1)) ? offset - 1 : offset;
}

function sourceWeight(role: EvidenceRole): number {
  return role === "user" ? 1 : 0.75;
}
