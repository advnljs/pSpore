import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { filterMemoryText, MEMORY_REDACTION, splitMemoryLines } from "./memory-privacy.js";
import { REMEMBER_FACT_MAX_LENGTH } from "./remember-intent.js";
const SOURCE_REQUIRED = "Copy a complete fact in the current user's own words and original language, with its stated scope. For a reference or proposal, ask the user to state the exact fact and future-session use, or keep it in this session.";
const BOUNDARIES_REQUIRED = "To select original text by start and end, use exact opening and closing words of the whole current user statement, including its scope and final punctuation. This option accepts one standalone, unquoted sentence. Otherwise copy a complete standalone fact or ask the user for one.";
const LIST_MARKER = /^ {0,3}(?:[-+*]|\p{Nd}{1,9}[.)、])[ \t]+/u;
const CODE_INDENT = /^(?: {4}| {0,3}\t)/u;
const FENCE = /^(`{3,}|~{3,})(.*)$/u;
const QUOTE_START = /^(?:>|["'`“‘«‹„‟「『〈《]|<\/?[A-Za-z!])/u;
export const QUOTED_SPAN = /"[^"]*"|“[^”]*”|‘[^’]*’|«[^»]*»|‹[^›]*›|„[^“]*“|「[^」]*」|『[^』]*』|〈[^〉]*〉|《[^》]*》|`[^`]*`|(?<!\p{L})'[^']*'(?!\p{L})/gu;
const QUOTATION_PUNCTUATION = /["`“”‘«»‹›„‟「」『』〈〉《》]|(?<!\p{L})['’]/u;
const SENTENCES = new Intl.Segmenter(undefined, { granularity: "sentence" });
/** Compare complete prose units and write the matching user wording, preserving its scope and language. */
export function verifyUserFact(source, fact) {
    const wanted = displayProse(fact).normalize();
    for (const unit of matchingProse(source.text)) {
        if (unit.normalize() === wanted)
            return unit;
    }
    throw new Error(SOURCE_REQUIRED);
}
/** Resolve a bounded selection to the whole user-authored statement, preserving all intervening words. */
export function selectUserFact(source, selection) {
    const start = selection.start.normalize();
    const end = selection.end.normalize();
    const original = source.text.normalize();
    const startAt = original.indexOf(start);
    const endAt = original.indexOf(end);
    if (startAt < 0 || endAt < startAt + start.length || original.lastIndexOf(start) !== startAt
        || original.lastIndexOf(end) !== endAt)
        throw new Error(BOUNDARIES_REQUIRED);
    const wanted = original.slice(startAt, endAt + end.length);
    if (wanted.length <= REMEMBER_FACT_MAX_LENGTH) {
        for (const unit of matchingProse(source.text)) {
            if (unit.normalize() === wanted && !QUOTATION_PUNCTUATION.test(unit) && !/[?？؟]$/u.test(unit)
                && Array.from(SENTENCES.segment(unit)).length === 1)
                return unit;
        }
    }
    throw new Error(BOUNDARIES_REQUIRED);
}
export function createUserFactVerifier(source, assertCurrentSource, signal) {
    let matches;
    const verify = (fact, candidates) => {
        if (candidates === undefined)
            return verifyUserFact(source, fact);
        matches ??= matchUserFacts(source.text, candidates, signal).then((found) => {
            assertCurrentSource();
            return found;
        });
        return matches.then((found) => {
            signal?.throwIfAborted();
            const original = found.get(displayProse(fact).normalize());
            if (original === undefined)
                throw new Error(SOURCE_REQUIRED);
            return original;
        });
    };
    return Object.assign(verify, {
        confirmSource: () => { if (matches !== undefined)
            assertCurrentSource(); },
    });
}
async function matchUserFacts(input, candidates, signal) {
    signal?.throwIfAborted();
    const remaining = new Set(candidates.map((fact) => displayProse(fact).normalize()));
    const matches = new Map();
    let examined = 0;
    for (const unit of matchingProse(input)) {
        const key = unit.normalize();
        if (remaining.delete(key)) {
            matches.set(key, unit);
            if (remaining.size === 0)
                break;
        }
        if (++examined % 128 === 0)
            await yieldToEventLoop(undefined, signal ? { signal } : undefined);
    }
    signal?.throwIfAborted();
    return matches;
}
function* matchingProse(input) {
    for (const whole of userProse(input)) {
        yield whole;
        // Sentence boundaries inside inline quotes cannot isolate quoted material.
        const masked = whole.replace(QUOTED_SPAN, (quotation) => "x".repeat(quotation.length));
        for (const { segment, index } of SENTENCES.segment(masked)) {
            const sentence = displayProse(whole.slice(index, index + segment.length));
            if (!QUOTE_START.test(sentence))
                yield sentence;
        }
    }
}
export function* userProse(input) {
    const lines = splitMemoryLines(input);
    const safe = splitMemoryLines(filterMemoryText(input, { preserveLineNumbers: true }));
    let paragraph = "";
    let fence;
    let quoted = false;
    for (const [index, line] of lines.entries()) {
        const text = displayProse(line);
        const delimiter = FENCE.exec(text);
        if (fence === undefined && delimiter === null) {
            if (!text)
                quoted = false;
            else if (QUOTE_START.test(text))
                quoted = true;
        }
        // A block quote can continue on an unmarked line until a blank line.
        const excluded = !text || quoted || CODE_INDENT.test(line) || /^#{1,6}\s/u.test(text)
            || safe[index] !== line || line.includes(MEMORY_REDACTION) || fence !== undefined || delimiter !== null;
        if ((excluded || LIST_MARKER.test(line)) && paragraph) {
            yield paragraph;
            paragraph = "";
        }
        const marker = delimiter?.[1];
        if (marker) {
            if (fence === undefined)
                fence = marker;
            else if (marker[0] === fence[0] && marker.length >= fence.length && !delimiter?.[2]?.trim())
                fence = undefined;
        }
        if (!excluded)
            paragraph = paragraph ? `${paragraph} ${text}` : text;
    }
    if (paragraph)
        yield paragraph;
}
function displayProse(text) {
    const trimmed = text.replace(LIST_MARKER, "").trim();
    const strong = /^(\*\*|__)([^\n]+)\1$/u.exec(trimmed);
    return strong?.[2]?.trim() ?? trimmed;
}
//# sourceMappingURL=user-fact-source.js.map