const WORD_PATTERN = /[\p{L}\p{N}_]+/gu;
const HAN_PATTERN = /\p{Script=Han}/u;
let chineseWordSegmenter;
export function tokenize(text, options = {}) {
    const normalized = text.normalize("NFKC").toLocaleLowerCase("und");
    const tokens = [];
    for (const match of normalized.matchAll(WORD_PATTERN)) {
        const value = match[0];
        if (!HAN_PATTERN.test(value)) {
            tokens.push(value);
            continue;
        }
        appendCjkTokens(tokens, value, options.forceCjkBigramFallback ?? false);
    }
    return tokens;
}
export function estimateTokens(text) {
    let cjk = 0;
    let other = 0;
    for (const character of text.normalize("NFC")) {
        if (/\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul}/u.test(character))
            cjk += 1;
        else
            other += Buffer.byteLength(character, "utf8") > 1 ? 1 : character.trim() ? 1 : 0;
    }
    return Math.max(1, cjk + Math.ceil(other / 4));
}
function appendCjkTokens(tokens, value, forceFallback) {
    const start = tokens.length;
    if (!forceFallback && typeof Intl.Segmenter === "function") {
        chineseWordSegmenter ??= new Intl.Segmenter("zh", { granularity: "word" });
        for (const { isWordLike, segment } of chineseWordSegmenter.segment(value)) {
            if (isWordLike && segment)
                tokens.push(segment);
        }
        if (tokens.length > start)
            return;
    }
    let previousHan;
    for (const character of value) {
        if (!HAN_PATTERN.test(character))
            continue;
        if (previousHan)
            tokens.push(previousHan + character);
        previousHan = character;
    }
    if (previousHan && tokens.length === start)
        tokens.push(previousHan);
}
//# sourceMappingURL=tokenizer.js.map