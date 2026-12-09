import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { filterMemoryText, MEMORY_REDACTION } from "./memory-privacy.js";
import { QUOTED_SPAN, userProse } from "./user-fact-source.js";
export class MemoryPatchEditError extends Error {
    editIndex;
    constructor(message, editIndex) {
        super(message);
        this.editIndex = editIndex;
    }
}
export class MemoryPatchSourceError extends Error {
    invalid;
    fragments;
    supplements;
    fragmentFailures;
    constructor(invalid, fragments, supplements, fragmentFailures) {
        super(invalid ? "Supply concise, single-line patch text copied from the current user, without credentials."
            : PATCH_VALUE_UNVERIFIED);
        this.invalid = invalid;
        this.fragments = fragments;
        this.supplements = supplements;
        this.fragmentFailures = fragmentFailures;
    }
    describeFragment(index, derived) {
        if (this.invalid)
            return this.message;
        const context = derived ? "This checks the value extracted from the whole-entry patch. " : "";
        const reason = this.fragmentFailures?.get(index) ?? "unverified";
        return `${PATCH_VALUE_UNVERIFIED} ${context}${PATCH_FRAGMENT_GUIDANCE[reason]}`;
    }
}
export const MAX_MEMORY_PATCH_PARTS = 50;
export const MAX_MEMORY_PATCH_TEXT = 2_000;
export const PATCH_VALUE_UNVERIFIED = "Patch after value unverified.";
const MAX_DIAGNOSTIC_SOURCE_LENGTH = 8_192;
const MAX_FRAGMENT_DIAGNOSTICS = 6;
const MAX_DIAGNOSTIC_QUOTE_MARKS = 64;
const PATCH_FRAGMENT_GUIDANCE = {
    absent: "No exact match in the current direct user message. Use its exact new value or ask the user to state it.",
    excluded: "The literal is outside eligible user prose, such as quotes or code. Ask for the user's own standalone correction.",
    clause: "The literal crosses a sentence or clause boundary. Use one complete value from a single clause per edit.",
    token: "The literal cuts a word or token boundary. Use the complete changed value.",
    unverified: "Use an exact unquoted new value within the existing scope, or ask the user to state it.",
};
const WORDS = new Intl.Segmenter(undefined, { granularity: "word" });
const SENTENCES = new Intl.Segmenter(undefined, { granularity: "sentence" });
const CLAUSE_END = /[;；]/u;
const LIST_SEPARATOR = /[;；,，、]/u;
const CLAUSE_SEPARATOR = /[;；,，、]/gu;
const QUOTED_CLAUSE_START = /^["'`“‘«‹「『]/u;
const QUOTATION_DELIMITER = /["`“”‘«»‹›„‟「」『』〈〉《》]|(?<!\p{L})['’]/u;
const QUOTATION_DELIMITERS = new RegExp(QUOTATION_DELIMITER.source, "gu");
const MAX_SHORT_RECORD_WORDS = 16;
export function mayContainMultipleFacts(fact) {
    const masked = maskQuotations(fact);
    return LIST_SEPARATOR.test(masked) || [...SENTENCES.segment(masked)].length > 1
        || [...WORDS.segment(masked)].filter(({ isWordLike }) => isWordLike).length > MAX_SHORT_RECORD_WORDS;
}
export function preservesFactStructure(before, after) {
    const oldParts = factParts(before);
    const newParts = factParts(after);
    if (oldParts.length !== newParts.length)
        return false;
    const changed = oldParts.flatMap((part, index) => part === newParts[index] ? [] : [index]);
    if (changed.length !== 1)
        return false;
    const index = changed[0];
    // Keep leading qualifiers when the record has separated clauses.
    if (index === 0 && oldParts.length > 1)
        return false;
    const oldWords = [...WORDS.segment(oldParts[index])];
    const newWords = [...WORDS.segment(newParts[index])];
    if (oldWords.length !== newWords.length)
        return false;
    let matched = 0;
    let edited = 0;
    let consecutive = 0;
    let longest = 0;
    for (const [i, oldWord] of oldWords.entries()) {
        const newWord = newWords[i];
        if (oldWord.segment === newWord.segment) {
            if (oldWord.isWordLike) {
                matched += 1;
                longest = Math.max(longest, ++consecutive);
            }
        }
        else {
            if (!oldWord.isWordLike || !newWord.isWordLike || matched === 0)
                return false;
            edited += 1;
            consecutive = 0;
        }
    }
    return edited > 0 && longest >= 2 && matched > edited;
}
/** Recover a narrow edit when both versions retain the same literal frame around one value. */
export function narrowWholeEntryEdit({ before, after }) {
    if (before.length > MAX_MEMORY_PATCH_TEXT || after.length > MAX_MEMORY_PATCH_TEXT
        || mayContainMultipleFacts(before) || mayContainMultipleFacts(after)
        || maskQuotations(before) !== before || maskQuotations(after) !== after)
        return undefined;
    const previous = [...WORDS.segment(before)];
    const updated = [...WORDS.segment(after)];
    if (previous.length !== updated.length)
        return undefined;
    const first = previous.findIndex(({ segment }, index) => segment !== updated[index]?.segment);
    const last = previous.findLastIndex(({ segment }, index) => segment !== updated[index]?.segment);
    if (first < 1 || !previous.slice(0, first).some(({ isWordLike }) => isWordLike))
        return undefined;
    let changed = 0;
    let preserved = 0;
    for (const [index, old] of previous.entries()) {
        const next = updated[index];
        if (old.segment === next.segment) {
            if (old.isWordLike && index >= first && index <= last)
                return undefined;
            if (old.isWordLike)
                preserved += 1;
        }
        else {
            if (!old.isWordLike || !next.isWordLike)
                return undefined;
            changed += 1;
        }
    }
    if (preserved < 2 || preserved <= changed)
        return undefined;
    return {
        before: before.slice(previous[first].index, previous[last + 1]?.index ?? before.length),
        after: after.slice(updated[first].index, updated[last + 1]?.index ?? after.length),
    };
}
/** Isolate one typed value while preserving every byte around it. The caller must verify the entire new statement. */
export function narrowFramedLiteralEdit({ before, after }) {
    if (before.length > MAX_MEMORY_PATCH_TEXT || after.length > MAX_MEMORY_PATCH_TEXT)
        return undefined;
    const previous = literalSlots(before);
    const updated = literalSlots(after);
    if (previous.length !== updated.length || previous.length === 0)
        return undefined;
    const differences = previous.flatMap((slot, index) => slot.value === updated[index]?.value ? [] : [index]);
    if (differences.length !== 1)
        return undefined;
    const index = differences[0];
    const old = previous[index];
    const next = updated[index];
    if (old.kind !== next.kind || old.start !== next.start || !/[\p{L}\p{N}]/u.test(before.slice(0, old.start))
        || before.slice(0, old.start) !== after.slice(0, next.start)
        || before.slice(old.start + old.value.length) !== after.slice(next.start + next.value.length))
        return undefined;
    return { before: old.value, after: next.value };
}
function literalSlots(text) {
    const slots = [];
    const add = (value, start, delimited = false) => {
        const drive = /^[a-z]:[\\/]/iu.test(value);
        const rooted = value.startsWith("/") || drive || value.startsWith("\\\\");
        const path = drive ? value.slice(2) : value;
        // Without delimiters, adjacent non-Latin prose can look like part of a
        // filename. Keep that ambiguous case on the original verification path.
        const pathCharacters = delimited ? /^[\p{L}\p{M}\p{N} ._%+~\\/-]+$/u : /^[A-Za-z0-9._%+~\\/-]+$/u;
        if (rooted && pathCharacters.test(path) && /[\p{L}\p{N}]/u.test(path)) {
            slots.push({ value, start, kind: "path" });
        }
        else if (/^v?\d+(?:\.\d+)+(?:[-+][a-z0-9]+(?:[.+-][a-z0-9]+)*)?$/iu.test(value)) {
            slots.push({ value, start, kind: "version" });
        }
    };
    const addPlain = (span, start) => {
        for (const token of span.matchAll(/\S+/gu)) {
            add(token[0].replace(/[.,;!?。、；，！？]+$/u, ""), start + token.index);
        }
    };
    let cursor = 0;
    for (const quote of text.matchAll(QUOTED_SPAN)) {
        addPlain(text.slice(cursor, quote.index), cursor);
        const literal = quote[0].slice(1, -1);
        add(literal.trim(), quote.index + 1 + literal.length - literal.trimStart().length, true);
        cursor = quote.index + quote[0].length;
    }
    addPlain(text.slice(cursor), cursor);
    return slots;
}
function factParts(text) {
    const parts = [];
    for (const { segment, index } of SENTENCES.segment(maskQuotations(text))) {
        let start = index;
        for (const separator of segment.matchAll(CLAUSE_SEPARATOR)) {
            const end = index + separator.index;
            parts.push(text.slice(start, end), separator[0]);
            start = end + separator[0].length;
        }
        parts.push(text.slice(start, index + segment.length));
    }
    return parts;
}
export function applyMemoryPatch(fact, edits, supplement) {
    const boundaries = wordBoundaries(fact);
    const ranges = edits.map(({ before, after }, index) => {
        if (completeClauses(before).length > 1)
            throw new MemoryPatchEditError("Use separate exact fragments to edit different parts of an entry.", index);
        const start = fact.indexOf(before);
        const end = start + before.length;
        if (!before || before.length > MAX_MEMORY_PATCH_TEXT || !boundaries.has(start) || !boundaries.has(end)
            || fact.indexOf(before, start + 1) >= 0) {
            throw new MemoryPatchEditError("Each patch must identify one exact old fragment. Read MEMORY.md again and include more context if it repeats.", index);
        }
        return { start, end, after, index };
    }).sort((a, b) => a.start - b.start);
    let previousEnd = 0;
    let remaining = "";
    let updated = "";
    for (const { start, end, after, index } of ranges) {
        if (start < previousEnd)
            throw new MemoryPatchEditError("Old fragments in one patch must not overlap.", index);
        const unchanged = fact.slice(previousEnd, start);
        remaining += unchanged;
        updated += unchanged + after;
        previousEnd = end;
    }
    const tail = fact.slice(previousEnd);
    if (ranges.length && !/[\p{L}\p{N}]/u.test(remaining + tail)) {
        throw new MemoryPatchEditError("A patch must preserve part of the existing fact. Put only the exact old value from MEMORY.md in edits.before and the user's new value in edits.after. Use replace only for an explicit whole-entry replacement.", edits.length === 1 ? 0 : undefined);
    }
    updated += tail;
    if (supplement && !updated.endsWith(` ${supplement}`) && !completeClauses(updated).includes(supplement)) {
        updated += `${/[.?!。！？;；]$/u.test(updated) ? " " : "; "}${supplement}`;
    }
    return updated;
}
export async function verifyMemoryPatchSource(input, fragments, supplements, signal) {
    signal?.throwIfAborted();
    const values = new Set(fragments);
    const clauses = new Set(supplements);
    const invalid = new Set();
    for (const proposed of [...values, ...clauses]) {
        if (!proposed.trim() || proposed.length > MAX_MEMORY_PATCH_TEXT || proposed !== proposed.trim() || /[\r\n\u0085\u2028\u2029]/u.test(proposed)
            || filterMemoryText(proposed) !== proposed) {
            invalid.add(proposed);
        }
    }
    if (invalid.size)
        throw new MemoryPatchSourceError(true, indexesOf(fragments, invalid), indexesOf(supplements, invalid));
    let examined = 0;
    for (const paragraph of userProse(input)) {
        for (const clause of completeClauses(paragraph)) {
            clauses.delete(clause);
            if (values.size)
                matchFragments(clause, values);
            if (!values.size && !clauses.size)
                return;
            if (++examined % 128 === 0)
                await yieldToEventLoop(undefined, signal ? { signal } : undefined);
        }
    }
    signal?.throwIfAborted();
    if (values.size || clauses.size) {
        const indexes = indexesOf(fragments, values);
        throw new MemoryPatchSourceError(false, indexes, indexesOf(supplements, clauses), diagnoseFragments(input, fragments, indexes));
    }
}
function diagnoseFragments(input, fragments, indexes) {
    if (!indexes.length || input.length > MAX_DIAGNOSTIC_SOURCE_LENGTH
        // Avoid a second quotation scan on long runs of unmatched delimiters.
        || (input.match(QUOTATION_DELIMITERS)?.length ?? 0) > MAX_DIAGNOSTIC_QUOTE_MARKS
        || input.includes(MEMORY_REDACTION) || filterMemoryText(input) !== input)
        return undefined;
    const failures = new Map();
    const found = [];
    for (const index of indexes.slice(0, MAX_FRAGMENT_DIAGNOSTICS)) {
        const literal = input.includes(fragments[index]);
        failures.set(index, literal ? "excluded" : "absent");
        if (literal)
            found.push(index);
    }
    if (!found.length)
        return failures;
    for (const paragraph of userProse(input)) {
        const relevant = found.filter((index) => failures.get(index) !== "token" && paragraph.includes(fragments[index]));
        if (!relevant.length)
            continue;
        const prose = unquotedSections(paragraph);
        if (!prose || !input.includes(paragraph)) {
            for (const index of relevant)
                if (failures.get(index) === "excluded")
                    failures.set(index, "unverified");
            continue;
        }
        const matches = relevant.filter((index) => prose.some((text) => text.includes(fragments[index])));
        if (!matches.length)
            continue;
        const clauses = completeClauses(paragraph, true).map((clause) => ({
            eligible: !QUOTED_CLAUSE_START.test(clause), prose: unquotedSections(clause) ?? [],
        }));
        for (const index of matches) {
            const value = fragments[index];
            const containing = clauses.filter(({ prose }) => prose.some((text) => text.includes(value)));
            if (!containing.length)
                failures.set(index, "clause");
            else if (containing.some(({ eligible }) => eligible))
                failures.set(index, "token");
        }
    }
    return failures;
}
function unquotedSections(text) {
    const sections = [];
    let start = 0;
    for (const { 0: quoted, index } of text.matchAll(QUOTED_SPAN)) {
        const before = text.slice(start, index);
        if (QUOTATION_DELIMITER.test(before))
            return undefined;
        sections.push(before);
        start = index + quoted.length;
    }
    const tail = text.slice(start);
    if (QUOTATION_DELIMITER.test(tail))
        return undefined;
    sections.push(tail);
    return sections;
}
function indexesOf(parts, missing) {
    return parts.flatMap((part, index) => missing.has(part) ? [index] : []);
}
function completeClauses(text, includeQuoted = false) {
    const masked = maskQuotations(text);
    const result = [];
    for (const { segment, index } of SENTENCES.segment(masked)) {
        let position = index;
        for (const part of segment.split(CLAUSE_END)) {
            const raw = text.slice(position, position + part.length).trim();
            if (raw && (includeQuoted || !QUOTED_CLAUSE_START.test(raw)))
                result.push(raw);
            position += part.length + 1;
        }
    }
    return result;
}
function matchFragments(clause, values) {
    const quotes = [...clause.matchAll(QUOTED_SPAN)].map(({ 0: quoted, index }) => ({ start: index, end: index + quoted.length }));
    const boundaries = wordBoundaries(clause);
    for (const value of values) {
        for (let start = clause.indexOf(value); start >= 0; start = clause.indexOf(value, start + 1)) {
            const end = start + value.length;
            if (boundaries.has(start) && boundaries.has(end) && !quotes.some((quote) => start < quote.end && quote.start < end)) {
                values.delete(value);
                break;
            }
        }
    }
}
function wordBoundaries(text) {
    const boundaries = new Set([...WORDS.segment(text)].map(({ index }) => index));
    boundaries.add(text.length);
    return boundaries;
}
function maskQuotations(text) {
    return text.replace(QUOTED_SPAN, (quote) => "x".repeat(quote.length));
}
//# sourceMappingURL=curated-memory-patch.js.map