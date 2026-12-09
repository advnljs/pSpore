import { tokenize } from "../memory/tokenizer.js";

export interface EvidenceSpan {
  start: number;
  end: number;
  partial?: true;
  omittedThrough?: number;
}

type Unit = EvidenceSpan & { group: number };

export interface EvidencePassage {
  units: readonly Unit[];
  first: number;
  last: number;
  matches: number;
  repeatedQuestion: boolean;
}

const sentenceSegmenter = new Intl.Segmenter(undefined, { granularity: "sentence" });
const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const wordSegmenter = new Intl.Segmenter(undefined, { granularity: "word" });
const PARAGRAPH = /[^\S\n]*\S[^\n]*(?:\n[^\S\n]*\S[^\n]*)*/gu;
const MARKDOWN_LINE = /^[ \t]*(?:#{1,6}[ \t]+|(?:[-+*]|\p{Nd}{1,9}[.)）．、])[ \t]+|>[ \t]?|`{3,}|~{3,}|\|[^\n]*\|[ \t]*$)/gmu;
const QUESTION_END = /[?？؟՞]\s*[\p{Pe}\p{Pf}"']*$/u;

export function findEvidencePassage(text: string, terms: ReadonlySet<string>, questionTerms: ReadonlySet<string>,
  accepts?: (span: EvidenceSpan) => boolean): EvidencePassage | undefined {
  const units = naturalUnits(text);
  let best: EvidencePassage | undefined;
  for (const [index, unit] of units.entries()) {
    const content = text.slice(unit.start, unit.end);
    const words = new Set(tokenize(content));
    const matches = overlap(words, terms);
    if (matches === 0) continue;
    const shared = overlap(words, questionTerms);
    const novel = words.size - shared;
    const question = QUESTION_END.test(content);
    const echoed = question && shared >= words.size * 0.7 && novel <= 2;
    const next = units[index + 1];
    const following = next?.group === unit.group ? text.slice(next.start, next.end) : "";
    // Keep an adjacent answer with the question that makes it understandable.
    const hasAnswer = question && following && !QUESTION_END.test(following)
      && tokenize(following).some((term) => !questionTerms.has(term));
    const candidate = { units, first: index, last: hasAnswer ? index + 1 : index, matches, repeatedQuestion: echoed && !hasAnswer };
    if (accepts && !accepts({ start: unit.start, end: units[candidate.last]!.end })) continue;
    if (!best || comparePassages(candidate, best) < 0) best = candidate;
  }
  return best;
}

export function comparePassages(left: EvidencePassage, right: EvidencePassage): number {
  return Number(left.repeatedQuestion) - Number(right.repeatedQuestion) || right.matches - left.matches;
}

export function fitEvidencePassage(text: string, passage: EvidencePassage, terms: ReadonlySet<string>, contextChars: number,
  fits: (span: EvidenceSpan) => boolean): EvidenceSpan | undefined {
  const { units, first, last } = passage;
  const anchor = units[first]!;
  const core = { start: anchor.start, end: units[last]!.end };
  if (!fits(core)) {
    const target = units[last]!;
    if (last > first && fits(target)) return target;
    const word = firstMatchingWord(text.slice(target.start, target.end), terms);
    const matchedAt = target.start + (word?.index ?? 0);
    const start = matchedAt - target.start > 100 ? matchedAt : target.start;
    const end = longestPrefix(text, start, target.end, fits);
    return end > Math.max(start, matchedAt + (word?.segment.length ?? 0) - 1) ? { start, end, partial: true } : undefined;
  }
  let selected = core;
  const neighbors = [units[last + 1], units[first - 1]];
  for (const neighbor of neighbors) {
    if (!neighbor || neighbor.group !== anchor.group || QUESTION_END.test(text.slice(neighbor.start, neighbor.end))) continue;
    const expanded = { start: Math.min(selected.start, neighbor.start), end: Math.max(selected.end, neighbor.end) };
    if (expanded.end - expanded.start <= contextChars && fits(expanded)) selected = expanded;
  }
  return selected;
}

export function openingEvidenceSpan(text: string, fits: (span: EvidenceSpan) => boolean): EvidenceSpan | undefined {
  const scanEnd = characterBoundary(text, Math.min(text.length, 512));
  const complete = naturalUnits(text.slice(0, scanEnd));
  // A unit at the clipped edge might not be complete.
  if (scanEnd < text.length) complete.pop();
  const units = complete.slice(0, 3);
  let passage: EvidenceSpan | undefined;
  for (const unit of units) {
    const span = { start: units[0]!.start, end: unit.end };
    if (!fits(span)) break;
    // Keep a short heading with the first complete unit it introduces.
    if (!/^(?:#{1,6}\s|[^\n]+[:：]$)/u.test(text.slice(unit.start, unit.end))) passage = span;
  }
  return passage;
}

export function pageEvidence(text: string, offset: number, size: number): EvidenceSpan {
  const start = characterBoundary(text, offset);
  const limit = characterBoundary(text, Math.min(text.length, start + size));
  if (limit === text.length) return { start, end: limit };
  const scannedEnd = characterBoundary(text, Math.min(text.length, limit + 256));
  const units = naturalUnits(text.slice(start, scannedEnd));
  const complete = units.findLast((unit) => unit.end <= limit - start && (unit.end < scannedEnd - start || scannedEnd === text.length));
  if (complete) return { start, end: start + complete.end };
  return limit > start ? { start, end: limit, partial: true }
    : { start, end: start, partial: true, omittedThrough: nextCharacterBoundary(text, start) };
}

function naturalUnits(text: string): Unit[] {
  const units: Unit[] = [];
  let group = 0;
  for (const match of text.matchAll(PARAGRAPH)) {
    const body = match[0];
    const start = match.index;
    const markers = [...body.matchAll(MARKDOWN_LINE)].map(({ index }) => index);
    const proseEnd = markers[0] ?? body.length;
    for (const sentence of sentenceSegmenter.segment(body.slice(0, proseEnd))) {
      const offset = start + sentence.index;
      units.push(trimUnit(text, offset, offset + sentence.segment.length, group, false));
    }
    for (const [index, offset] of markers.entries()) {
      units.push(trimUnit(text, start + offset, start + (markers[index + 1] ?? body.length), group, true));
    }
    group += 1;
  }
  return units.filter(({ start, end }) => end > start);
}

function trimUnit(text: string, start: number, end: number, group: number, markdown: boolean): Unit {
  const value = text.slice(start, end);
  // Markdown indentation is part of the original structure.
  const left = markdown ? start : start + value.length - value.trimStart().length;
  return { start: left, end: start + value.trimEnd().length, group };
}

function firstMatchingWord(text: string, terms: ReadonlySet<string>) {
  for (const word of wordSegmenter.segment(text)) {
    if (word.isWordLike && tokenize(word.segment).some((term) => terms.has(term))) return word;
  }
  return undefined;
}

function overlap(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  let count = 0;
  for (const term of left) if (right.has(term)) count += 1;
  return count;
}

function longestPrefix(text: string, start: number, end: number, fits: (span: EvidenceSpan) => boolean): number {
  // UTF-16 positions are used for paging, but the quoted content ends at a grapheme boundary.
  const graphemes = graphemeSegmenter.segment(text);
  let low = start;
  let high = end;
  let result = start;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const cut = graphemes.containing(middle)?.index ?? middle;
    if (fits({ start, end: cut, partial: true })) {
      result = cut;
      low = middle + 1;
    } else high = middle - 1;
  }
  return result;
}

function characterBoundary(text: string, offset: number): number {
  return graphemeSegmenter.segment(text).containing(offset)?.index ?? offset;
}

function nextCharacterBoundary(text: string, offset: number): number {
  return offset + (graphemeSegmenter.segment(text).containing(offset)?.segment.length ?? 0);
}
