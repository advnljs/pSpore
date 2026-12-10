import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { filterMemoryText, MEMORY_REDACTION, splitMemoryLines } from "./memory-privacy.js";
import { REMEMBER_FACT_MAX_LENGTH } from "./remember-intent.js";
export class UserFactSourceError extends Error {
}
const COPY_SOURCE = "Copy a complete fact in the current user's own words and original language, with its stated scope.";
const SOURCE_REQUIRED = `${COPY_SOURCE} For a reference or proposal, ask the user to state the exact fact and future-session use, or keep it in this session.`;
const BOUNDARIES_REQUIRED = "To select original text by start and end, use exact opening and closing words of the whole current user statement, including its scope and final punctuation. This option accepts one standalone, unquoted sentence. Otherwise copy a complete standalone fact or ask the user for one.";
const LIST_MARKER = /^ {0,3}(?:[-+*]|\p{Nd}{1,9}[.)、])[ \t]+/u;
const CODE_INDENT = /^(?: {4}| {0,3}\t)/u;
const FENCE = /^(`{3,}|~{3,})(.*)$/u;
const QUOTE_START = /^(?:>|["'`“‘«‹„‟「『〈《]|<\/?[A-Za-z!])/u;
export const QUOTED_SPAN = /"[^"]*"|“[^”]*”|‘[^’]*’|«[^»]*»|‹[^›]*›|„[^“]*“|「[^」]*」|『[^』]*』|〈[^〉]*〉|《[^》]*》|`[^`]*`|(?<!\p{L})'[^']*'(?!\p{L})/gu;
const QUOTATION_PUNCTUATION = /["`“”‘«»‹›„‟「」『』〈〉《》]|(?<!\p{L})['’]/u;
const UNSAFE_HINT_TEXT = /[<>\u0000-\u001f\uD800-\uDFFF]/u;
const QUESTION_END = /[?？؟]$/u;
const SENTENCES = new Intl.Segmenter(undefined, { granularity: "sentence" });
/** Compare complete prose units and write the matching user wording, preserving its scope and language. */
export function verifyUserFact(source, fact) {
    const wanted = displayProse(fact).normalize();
    for (const unit of matchingProse(source.text)) {
        if (unit.normalize() === wanted)
            return unit;
    }
    throw completeFactError(source.text, wanted);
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
            if (unit.normalize() !== wanted || QUOTATION_PUNCTUATION.test(unit) || QUESTION_END.test(unit))
                continue;
            const sentences = Array.from(SENTENCES.segment(unit));
            if (sentences.length === 1)
                return unit;
            if (!UNSAFE_HINT_TEXT.test(unit) && sentences.every(({ segment }) => !QUESTION_END.test(segment.trim()))) {
                throw new Error("This whole current user statement contains multiple sentences. Select one complete sentence at a time, keeping its scope. Save only the user's intended durable facts.");
            }
        }
        const hint = userFactCompletionHint(source.text, wanted);
        if (hint)
            throw new Error(`Select the whole current user statement. ${hint}`);
    }
    throw new Error(BOUNDARIES_REQUIRED);
}
function completeFactError(input, wanted) {
    const hint = userFactCompletionHint(input, wanted);
    return new UserFactSourceError(hint ? `${COPY_SOURCE} ${hint}` : SOURCE_REQUIRED);
}
/** Give a location only. The omitted words may qualify or negate the submitted words. */
function userFactCompletionHint(input, wanted) {
    if (!/[\p{L}\p{N}]/u.test(wanted))
        return undefined;
    const original = input.normalize();
    const at = original.indexOf(wanted);
    if (at < 0 || original.lastIndexOf(wanted) !== at)
        return undefined;
    for (const paragraph of userProse(input)) {
        // An unmarked line can continue a quote. Skip the entire paragraph when it contains quotation markers.
        if (QUOTATION_PUNCTUATION.test(paragraph) || UNSAFE_HINT_TEXT.test(paragraph))
            continue;
        for (const { segment } of SENTENCES.segment(paragraph)) {
            const unit = displayProse(segment);
            if (unit.length > REMEMBER_FACT_MAX_LENGTH || QUESTION_END.test(unit))
                continue;
            const sentence = unit.normalize();
            if (sentence.length <= wanted.length)
                continue;
            const start = sentence.indexOf(wanted);
            const sentenceAt = at - start;
            // The original must contain this very sentence, not a line-joined reconstruction.
            if (start < 0 || sentenceAt < 0 || !original.startsWith(sentence, sentenceAt))
                continue;
            const line = splitMemoryLines(original.slice(0, sentenceAt)).length;
            const missingEnd = start + wanted.length < sentence.length;
            const missing = start > 0 ? (missingEnd ? "both the beginning and the end" : "the beginning") : "the end";
            return `On line ${line} of the current user's message, the selection omits ${missing} of one sentence. Keep its qualifiers, scope and punctuation. Retry with the full sentence only if it expresses the user's intended durable fact.`;
        }
    }
    return undefined;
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
            const wanted = displayProse(fact).normalize();
            const original = found.get(wanted);
            if (original === undefined)
                throw completeFactError(source.text, wanted);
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