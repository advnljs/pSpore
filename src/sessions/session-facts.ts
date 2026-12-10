import { prepareBm25Document, rankPreparedBm25 } from "../memory/bm25.js";
import { MEMORY_REDACTION } from "../memory/memory-privacy.js";
import { tokenize } from "../memory/tokenizer.js";
import { pageEvidence } from "./evidence-passages.js";
import { type FactSection, PROGRESS_LINE } from "./progress-sections.js";

export const SESSION_FACT_REF = /^fact:\d{1,5}$/u;
const FACT_QUOTE_BYTES = 1_200;
const FACT_PAGE_SIZE = 8;
const FACT_CHUNK_CHARS = 350;
export const SAVED_FACT_LIST_PREFIX = /^(?:[-+*]|\p{Nd}{1,9}[.)）．、])[ \t]+/u;
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/u;

export interface SavedSessionFact {
  ref: string;
  start: number;
  end: number;
  text: string;
}

export interface ReadSessionFacts {
  revision?: string;
  query?: string;
  ref?: string;
  offset?: number;
}

/** Ties a complete Markdown record to the byte-preserving editor range of this revision. */
export function savedSessionFacts(section: FactSection, visibleLines: readonly string[]): SavedSessionFact[] {
  const lines = [...section.facts.matchAll(PROGRESS_LINE)];
  const factLine = section.markerLines[0] + (section.heading ? 2 : 1);
  const facts: SavedSessionFact[] = [];
  let start: number | undefined;
  let last: number | undefined;
  let gap = false;
  let fence: string | undefined;

  const finish = () => {
    if (start === undefined || last === undefined) return;
    const excerpt = visibleLines.slice(factLine + start, factLine + last + 1);
    const first = lines[start]!;
    const final = lines[last]!;
    const position = section.factsEnd - section.facts.length + first.index;
    if (!excerpt.includes(MEMORY_REDACTION)) {
      facts.push({
        ref: `fact:${first.index}`,
        start: position,
        end: section.factsEnd - section.facts.length + final.index + final[0].length,
        text: excerpt.join("\n").trimEnd(),
      });
    }
    start = undefined;
    last = undefined;
  };

  for (const [index, [line]] of lines.entries()) {
    const raw = line.trimEnd();
    const delimiter = FENCE.exec(raw);
    if (fence) {
      last = index;
      const closer = delimiter?.[1];
      if (closer && closer[0] === fence[0] && closer.length >= fence.length && !delimiter?.[2]?.trim()) fence = undefined;
      continue;
    }
    if (!raw) {
      gap = true;
      continue;
    }
    if (SAVED_FACT_LIST_PREFIX.test(raw) || (gap && !/^[ \t]/u.test(raw))) finish();
    if (start === undefined) start = index;
    last = index;
    gap = false;
    if (delimiter?.[1]) fence = delimiter[1];
  }
  finish();
  return facts;
}

export function readSavedSessionFacts(records: readonly SavedSessionFact[], revision: string,
  { ref, query, offset = 0 }: ReadSessionFacts) {
  if (ref !== undefined) {
    const selected = records.find((record) => record.ref === ref);
    if (!selected || offset >= selected.text.length) return { status: "unavailable", revision };
    const page = pageEvidence(selected.text, offset, FACT_CHUNK_CHARS);
    const next = page.omittedThrough ?? page.end;
    return { status: "fact", revision, ref, offset: page.start, text: selected.text.slice(page.start, page.end),
      ...(page.omittedThrough !== undefined ? { omitted: "oversized_grapheme" } : {}),
      nextOffset: next < selected.text.length ? next : null };
  }

  let ranked = records;
  if (query) {
    const match = query.toLowerCase();
    const exact = records.filter((record) => record.text.toLowerCase().includes(match));
    const byRef = new Map(records.map((record) => [record.ref, record]));
    ranked = exact.length ? exact : rankPreparedBm25(tokenize(query),
      records.map(({ ref, text }) => prepareBm25Document(ref, text))).map(({ id }) => byRef.get(id)!);
  }
  const page = [];
  let bytes = 0;
  for (const record of ranked.slice(offset, offset + FACT_PAGE_SIZE)) {
    const quote = { ref: record.ref, text: record.text };
    const quoteBytes = Buffer.byteLength(JSON.stringify(quote));
    const item = quoteBytes > FACT_QUOTE_BYTES ? { ref: record.ref, openByRef: true } : quote;
    const itemBytes = item === quote ? quoteBytes : Buffer.byteLength(JSON.stringify(item));
    if (page.length > 0 && bytes + itemBytes > FACT_QUOTE_BYTES) break;
    page.push(item);
    bytes += itemBytes;
  }
  const next = offset + page.length;
  return { status: "facts", revision, total: ranked.length, records: page, nextOffset: next < ranked.length ? next : null };
}
