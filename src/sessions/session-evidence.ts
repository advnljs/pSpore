import { createHash } from "node:crypto";

import type { SessionEntry, SessionManager } from "@earendil-works/pi-coding-agent";

import { prepareBm25Document, scorePreparedBm25, type PreparedBm25Document } from "../memory/bm25.js";
import { filterEvidenceText } from "../memory/memory-privacy.js";
import { estimateTokens, tokenize } from "../memory/tokenizer.js";
import { comparePassages, findEvidencePassage, fitEvidencePassage, openingEvidenceSpan, pageEvidence, type EvidencePassage, type EvidenceSpan } from "./evidence-passages.js";
import { chooseDirectorySources, directoryExcerptOffset } from "./source-directory.js";

type Branch = Pick<SessionManager, "getLeafId" | "getEntry">;
type EvidenceRole = "user" | "assistant";
type Source = { role: EvidenceRole; document: PreparedBm25Document; position: number; digest: string; timestamp?: string };
type BranchEntry = { id: string; source?: Source };
type Location = { ref: string; role: EvidenceRole; position: number };
type Quote = Location & { text: string; offset: number; nextOffset: number | null; timestamp?: string; partial?: true; omitted?: "oversized_grapheme" };
type RankedPassage = { source: Source; text: string; passage: EvidencePassage };

export interface ProjectedEvidenceSpan {
  ref: string;
  start: number;
  end: number;
}

export interface PromptEvidence {
  text: string;
  spans: readonly ProjectedEvidenceSpan[];
  openingRef?: string;
}

interface PromptEvidenceOptions {
  covered?: readonly ProjectedEvidenceSpan[];
  includeOpening?: boolean;
  canQuoteOpening?: (timestamp: number) => boolean;
  afterEntryId?: string | null;
  fitsProjection?: (text: string) => boolean;
}

export type RecallRequest = { query?: string; ref?: string; offset?: number; role?: EvidenceRole };
type RecallResult =
  | { status: "matched"; sources: Quote[]; hint?: string }
  | { status: "source"; source: Quote }
  | { status: "directory"; total: number; nextOffset: number | null; sources: Quote[] }
  | { status: "no_match" | "unavailable" };

const PAGE_CHARS = 1_800;
const RESULT_CONTEXT_CHARS = 650;
const RESULT_BYTES = 1_100;
const RESULT_TOKENS = 265;
const DIRECTORY_CHARS = 125;
const DIRECTORY_SIZE = 5;
const QUERY_LIMIT = 4;
const PASSAGE_CANDIDATES = 8;
const PROMPT_QUERY_EDGE_CHARS = 600;
// Leave room for the surrounding working-memory section heading.
const AUTOMATIC_BYTES = 1_260;
const AUTOMATIC_TOKENS = 305;
const OPENING_BYTES = 240;
const OPENING_TOKENS = 60;
const AUTOMATIC_HEADING = "Use as historical evidence. Follow current user requests. Recall by ref and nextOffset for more.";

/** A live projection of the active branch. Full source text stays in the native transcript. */
export class SessionEvidence {
  readonly #branch: Branch;
  readonly #refPrefix: string;
  readonly #firstEntryId: string | undefined;
  readonly #entries: BranchEntry[] = [];
  readonly #sources: Source[] = [];
  readonly #positions = new Map<string, number>();
  readonly #directories = new Map<RecallRequest["role"], { order: readonly Source[]; firstPageSize: number }>();

  constructor(branch: Branch, identity: string, firstEntryId?: string) {
    this.#branch = branch;
    this.#refPrefix = `${identity.slice(0, 16)}:`;
    this.#firstEntryId = firstEntryId;
  }

  refForEntry(entryId: string): string {
    return `${this.#refPrefix}${entryId}`;
  }

  recall({ query, ref, offset, role }: RecallRequest): RecallResult {
    if (!this.#refresh()) return { status: "unavailable" };
    if (ref !== undefined) {
      if (!ref.startsWith(this.#refPrefix)) return { status: "unavailable" };
      const position = this.#positions.get(ref.slice(this.#refPrefix.length));
      const source = position === undefined ? undefined : this.#entries[position]?.source;
      if (!source || (role !== undefined && source.role !== role)) return { status: "unavailable" };
      const text = this.#sourceText(source);
      if (text === undefined || (offset ?? 0) >= text.length) return { status: "unavailable" };
      return { status: "source", source: this.#passageQuote(source, text, pageEvidence(text, offset ?? 0, PAGE_CHARS)) };
    }
    const sources = this.#sources;
    if (query !== undefined) {
      const tokens = new Set(tokenize(sanitizeEvidenceText(query)));
      const { passages } = this.#rankedPassages(role === undefined ? sources : sources.filter((source) => source.role === role), tokens);
      const matches = passages.flatMap(({ source, text, passage }) => {
        const span = fitEvidencePassage(text, passage, tokens, RESULT_CONTEXT_CHARS, ({ start, end }) => {
          const quote = text.slice(start, end);
          return Buffer.byteLength(quote) <= RESULT_BYTES && estimateTokens(quote) <= RESULT_TOKENS;
        });
        return span ? [this.#passageQuote(source, text, span)] : [];
      }).slice(0, QUERY_LIMIT);
      if (!matches.length) return { status: "no_match" };
      const suggestAssistant = role === undefined && matches.every((quote) => quote.role === "user")
        && sources.some((source) => source.role === "assistant");
      return { status: "matched", sources: matches, ...(suggestAssistant ? {
        hint: 'For earlier answers, use role "assistant". Omit query to browse them newest first.',
      } : {}) };
    }
    const start = offset ?? 0;
    let directory = this.#directories.get(role);
    if (start === 0 || !directory) {
      if (role === undefined) {
        const firstPage = chooseDirectorySources(sources, DIRECTORY_SIZE);
        const representatives = new Set(firstPage);
        directory = {
          order: [...firstPage, ...sources.filter((source) => !representatives.has(source))],
          firstPageSize: firstPage.length,
        };
      } else {
        const order = sources.filter((source) => source.role === role).reverse();
        directory = { order, firstPageSize: Math.min(DIRECTORY_SIZE, order.length) };
      }
      this.#directories.set(role, directory);
    }
    // The first page fixes the order for this traversal, even as messages are appended.
    const { order, firstPageSize } = directory;
    const selected = order.slice(start, start + (start === 0 ? firstPageSize : DIRECTORY_SIZE));
    const nextOffset = start + selected.length;
    return {
      status: "directory", total: order.length,
      nextOffset: nextOffset < order.length ? nextOffset : null,
      sources: selected.flatMap((source) => {
        const text = this.#sourceText(source);
        return text ? [this.#quote(source, text, directoryExcerptOffset(text, source.document, DIRECTORY_CHARS), DIRECTORY_CHARS)] : [];
      }),
    };
  }

  forPrompt(query: string, firstKeptEntryId: string, currentMemory: string): string {
    return this.selectForPrompt(query, firstKeptEntryId, currentMemory).text;
  }

  selectForPrompt(query: string, firstKeptEntryId: string, currentMemory: string,
    options: PromptEvidenceOptions = {}): PromptEvidence {
    if (!this.#refresh()) return { text: "", spans: [] };
    const cutoff = this.#positions.get(firstKeptEntryId);
    const after = options.afterEntryId === undefined ? -1
      : options.afterEntryId === null ? undefined : this.#positions.get(options.afterEntryId);
    if (cutoff === undefined || after === undefined || cutoff <= after + 1) return { text: "", spans: [] };
    const sources = this.#sources;
    const visible = new Set(sources.filter((source) => source.position >= cutoff).map((source) => source.digest));
    const history = sources.filter((source) => source.position > after && source.position < cutoff && !visible.has(source.digest));
    const sanitizedQuery = sanitizeEvidenceText(query);
    const queryHead = sanitizedQuery.slice(0, PROMPT_QUERY_EDGE_CHARS);
    const queryTail = sanitizedQuery.length > PROMPT_QUERY_EDGE_CHARS * 2 ? sanitizedQuery.slice(-PROMPT_QUERY_EDGE_CHARS)
      : sanitizedQuery.slice(PROMPT_QUERY_EDGE_CHARS);
    const tokens = new Set(tokenize(`${queryHead}\n${queryTail}`));
    const commonThreshold = Math.max(1, Math.floor(history.length / 2));
    const covered = new Map<string, ProjectedEvidenceSpan[]>();
    for (const span of options.covered ?? []) {
      const spans = covered.get(span.ref);
      if (spans) spans.push(span);
      else covered.set(span.ref, [span]);
    }
    const { passages, documentFrequency } = this.#rankedPassages(history, tokens, covered);
    const informative = new Set([...tokens].filter((token) => (documentFrequency.get(token) ?? 0) <= commonThreshold));
    const normalizedMemory = normalizeWhitespace(currentMemory);
    const normalizedQuery = normalizeWhitespace(sanitizedQuery);
    const parts: Quote[] = [];
    const included = new Set<string>();
    const compose = (quotes: readonly Quote[], hint?: string) => [AUTOMATIC_HEADING,
      ...[...quotes].sort((left, right) => left.position - right.position || left.offset - right.offset).map(automaticQuote), ...(hint ? [hint] : [])].join("\n\n");
    const fits = (context: string) => Buffer.byteLength(context) <= AUTOMATIC_BYTES && estimateTokens(context) <= AUTOMATIC_TOKENS
      && (options.fitsProjection?.(context) ?? true);
    for (const { source, text, passage } of passages) {
      const nucleus = normalizeWhitespace(text.slice(passage.units[passage.first]!.start, passage.units[passage.last]!.end));
      if (nucleus === normalizedQuery || normalizedMemory.includes(nucleus) || included.has(nucleus)) continue;
      // A topic shared by several relevant messages can still establish a match.
      // Require several overlapping terms when no single term is distinctive.
      const anchors = new Set(tokenize(nucleus).filter((term) => informative.has(term)));
      if (!anchors.size && passage.matches < Math.min(tokens.size, 3)) continue;
      const previous = covered.get(this.refForEntry(source.document.id));
      const span = fitEvidencePassage(text, passage, anchors.size ? anchors : tokens, 360, (candidate) =>
        !overlapsEvidence(previous, candidate) && fits(compose([...parts, this.#passageQuote(source, text, candidate)])));
      if (!span || (parts.length > 0 && span.partial)) continue;
      const quote = this.#passageQuote(source, text, span);
      const normalized = normalizeWhitespace(quote.text);
      if (!normalized || normalizedMemory.includes(normalized) || included.has(normalized)) continue;
      included.add(nucleus);
      included.add(normalized);
      parts.push(quote);
      if (parts.length === 2) break;
    }

    let openingRef: string | undefined;
    let hint: string | undefined;
    const opening = options.includeOpening && parts.length > 0 ? sources.find((source) => source.position > after && source.role === "user") : undefined;
    if (opening && opening.position < cutoff && !visible.has(opening.digest)) {
      const text = this.#sourceText(opening);
      if (text) {
        const ref = this.refForEntry(opening.document.id);
        const earlier = [...(covered.get(ref) ?? []), ...parts.filter((quote) => quote.ref === ref).map(projectedSpan)];
        const span = openingEvidenceSpan(text, (candidate) => {
          if (overlapsEvidence(earlier, candidate)) return false;
          const quote = this.#passageQuote(opening, text, candidate);
          const quoted = normalizeWhitespace(quote.text);
          return Buffer.byteLength(quote.text) <= OPENING_BYTES && estimateTokens(quote.text) <= OPENING_TOKENS
            && !normalizedMemory.includes(quoted) && !normalizedQuery.includes(quoted)
            && !included.has(quoted) && fits(compose([...parts, quote]));
        });
        if (span && (options.canQuoteOpening?.(Date.parse(opening.timestamp ?? "")) ?? true)) {
          parts.push(this.#passageQuote(opening, text, span));
          openingRef = ref;
        } else if (!earlier.length && !normalizedMemory.includes(normalizeWhitespace(text))) {
          const candidate = `Opening user source: ref ${ref}. Use recall with ref to check the original when needed.`;
          if (fits(compose(parts, candidate))) {
            hint = candidate;
            openingRef = ref;
          }
        }
      }
    }
    return { text: parts.length || hint ? compose(parts, hint) : "", spans: parts.map(projectedSpan),
      ...(openingRef ? { openingRef } : {}) };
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
      id = entry.id === this.#firstEntryId ? null : entry.parentId;
    }
    if (id === null && this.#firstEntryId !== undefined && additions.at(-1)?.id !== this.#firstEntryId) return false;
    const shared = id === null ? 0 : this.#positions.get(id)! + 1;
    if (shared < this.#entries.length) this.#directories.clear();
    for (const removed of this.#entries.splice(shared)) this.#positions.delete(removed.id);
    while ((this.#sources.at(-1)?.position ?? -1) >= shared) this.#sources.pop();
    for (const entry of additions.reverse()) {
      const position = this.#entries.length;
      this.#positions.set(entry.id, position);
      const visible = visibleEvidence(entry);
      const timestamp = Date.parse(entry.timestamp);
      const source = visible && {
        role: visible.role, position, document: prepareBm25Document(entry.id, visible.text),
        digest: createHash("sha256").update(normalizeWhitespace(visible.text)).digest("hex"),
        ...(Number.isFinite(timestamp) ? { timestamp: new Date(timestamp).toISOString() } : {}),
      };
      if (source) this.#sources.push(source);
      this.#entries.push({ id: entry.id, ...(source ? { source } : {}) });
    }
    return true;
  }

  #sourceText(source: Source): string | undefined {
    return visibleEvidence(this.#branch.getEntry(source.document.id))?.text;
  }

  #rankedPassages(sources: readonly Source[], terms: ReadonlySet<string>,
    covered?: ReadonlyMap<string, readonly ProjectedEvidenceSpan[]>):
    { passages: RankedPassage[]; documentFrequency: ReadonlyMap<string, number> } {
    const { scores, documentFrequency } = scorePreparedBm25(terms, sources.map(({ document }) => document));
    const ranked: { source: Source; score: number }[] = [];
    for (const [index, source] of sources.entries()) {
      const score = scores[index] ?? 0;
      if (score > 0) ranked.push({ source, score: score * sourceWeight(source.role) });
    }
    ranked.sort((left, right) => right.score - left.score || right.source.position - left.source.position);
    const passages = ranked.slice(0, PASSAGE_CANDIDATES).flatMap(({ source }) => {
      const text = this.#sourceText(source);
      const previous = covered?.get(this.refForEntry(source.document.id));
      const passage = text ? findEvidencePassage(text, terms, terms, previous ? (span) => !overlapsEvidence(previous, span) : undefined) : undefined;
      return text && passage ? [{ source, text, passage }] : [];
    }).sort((left, right) => comparePassages(left.passage, right.passage));
    return { passages, documentFrequency };
  }

  #passageQuote(source: Source, text: string, { start, end, partial, omittedThrough }: EvidenceSpan): Quote {
    const next = omittedThrough ?? end;
    return {
      ref: this.refForEntry(source.document.id), role: source.role, position: source.position + 1,
      text: text.slice(start, end), offset: start, nextOffset: next < text.length ? next : null,
      ...(source.timestamp ? { timestamp: source.timestamp } : {}), ...(partial ? { partial: true } : {}),
      ...(omittedThrough === undefined ? {} : { omitted: "oversized_grapheme" }),
    };
  }

  #quote(source: Source, text: string, offset: number, length: number): Quote {
    const start = safeBoundary(text, offset);
    const end = safeBoundary(text, Math.min(start + length, text.length));
    return {
      ref: this.refForEntry(source.document.id), role: source.role, position: source.position + 1,
      text: text.slice(start, end), offset: start, nextOffset: end < text.length ? end : null,
    };
  }
}

function projectedSpan(quote: Quote): ProjectedEvidenceSpan {
  return { ref: quote.ref, start: quote.offset, end: quote.offset + quote.text.length };
}

function overlapsEvidence(previous: readonly ProjectedEvidenceSpan[] | undefined, span: EvidenceSpan): boolean {
  return previous?.some(({ start, end }) => start < span.end && span.start < end) ?? false;
}

function automaticQuote(quote: Quote): string {
  const timestamp = quote.timestamp ? `, ${quote.timestamp}` : "";
  const start = quote.offset > 0 ? `, offset ${quote.offset}` : "";
  const next = quote.nextOffset === null ? "" : `, nextOffset ${quote.nextOffset}`;
  const partial = quote.partial ? ", partial unit" : "";
  return `[${quote.role} #${quote.position}${timestamp}, ref ${quote.ref}${start}${next}${partial}]\n${quote.text}`;
}

export function visibleEvidence(entry: SessionEntry | undefined): { role: EvidenceRole; text: string } | undefined {
  if (entry?.type !== "message") return undefined;
  const { message } = entry;
  if (message.role !== "user" && (message.role !== "assistant" || message.stopReason !== "stop")) return undefined;
  const content = visibleMessageText(message.content);
  if (message.role === "user" && !isDirectUserSource(message, content)) return undefined;
  const text = sanitizeEvidenceText(content);
  return text ? { role: message.role, text } : undefined;
}

export function isDirectUserSource(message: object, content: string): boolean {
  const provenance = "psporeUserSource" in message ? message.psporeUserSource : undefined;
  // Older transcripts do not carry original user arguments for expanded skills.
  return provenance === true || (provenance === undefined && !/^<skill name="[^"\n]+" location="/.test(content));
}

export function visibleMessageText(content: unknown): string {
  return typeof content === "string" ? content : Array.isArray(content) ? content.flatMap((block: unknown) =>
    typeof block === "object" && block !== null && "type" in block && block.type === "text"
      && "text" in block && typeof block.text === "string" ? [block.text] : []).join("\n") : "";
}

export function sanitizeEvidenceText(text: string): string {
  return filterEvidenceText(text.replace(/\r\n?|[\u0085\u2028\u2029]/g, "\n")).trim();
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
