import { filterMemoryText, MEMORY_REDACTION, splitMemoryLines } from "./memory-privacy.js";
const SOURCE_REQUIRED = "Copy a complete fact in the current user's own words and original language, with its stated scope. For a reference or proposal, ask the user to state the exact fact and future-session use, or keep it in this session.";
const LIST_MARKER = /^ {0,3}(?:[-+*]|\p{Nd}{1,9}[.)、])[ \t]+/u;
const CODE_INDENT = /^(?: {4}| {0,3}\t)/u;
const FENCE = /^(`{3,}|~{3,})(.*)$/u;
const QUOTE_START = /^(?:>|["'`“‘«‹„‟「『〈《]|<\/?[A-Za-z!])/u;
const QUOTED_SPAN = /"[^"]*"|“[^”]*”|‘[^’]*’|«[^»]*»|‹[^›]*›|„[^“]*“|「[^」]*」|『[^』]*』|〈[^〉]*〉|《[^》]*》|`[^`]*`|(?<!\p{L})'[^']*'(?!\p{L})/gu;
const SENTENCES = new Intl.Segmenter(undefined, { granularity: "sentence" });
/** Compare complete prose units and write the matching user wording, preserving its scope and language. */
export function verifyUserFact(source, fact) {
    const wanted = displayProse(fact).normalize();
    for (const whole of userProse(source.text)) {
        if (whole.normalize() === wanted)
            return whole;
        // Sentence boundaries inside inline quotes cannot isolate quoted material.
        const masked = whole.replace(QUOTED_SPAN, (quotation) => "x".repeat(quotation.length));
        for (const { segment, index } of SENTENCES.segment(masked)) {
            const sentence = displayProse(whole.slice(index, index + segment.length));
            if (!QUOTE_START.test(sentence) && sentence.normalize() === wanted)
                return sentence;
        }
    }
    throw new Error(SOURCE_REQUIRED);
}
function* userProse(input) {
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