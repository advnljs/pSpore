import { tokenize } from "./tokenizer.js";
export function rankBm25(query, documents, options = {}) {
    const tokens = tokenize(query);
    if (tokens.length === 0)
        return [];
    return rankPreparedBm25(tokens, documents.map(({ id, text }) => prepareBm25Document(id, text)), options);
}
export function prepareBm25Document(id, text) {
    const tokens = tokenize(text);
    return { id, length: tokens.length, frequencies: frequenciesOf(tokens) };
}
export function rankPreparedBm25(tokens, documents, options = {}) {
    if (tokens.length === 0 || documents.length === 0)
        return [];
    const { scores } = scorePreparedBm25(tokens, documents, options);
    const ranked = [];
    for (const [index, document] of documents.entries()) {
        const score = scores[index] ?? 0;
        if (score > 0)
            ranked.push({ id: document.id, score });
    }
    return ranked.sort((left, right) => right.score - left.score || left.id.localeCompare(right.id));
}
/** Scores are in document order. The same frequency counts can inform passage selection. */
export function scorePreparedBm25(tokens, documents, options = {}) {
    const queryTokens = new Set(tokens);
    const documentFrequency = new Map();
    if (queryTokens.size === 0 || documents.length === 0)
        return { scores: new Float64Array(), documentFrequency };
    const k1 = options.k1 ?? 1.2;
    const b = options.b ?? 0.75;
    const averageLength = documents.reduce((sum, item) => sum + item.length, 0) / documents.length || 1;
    const scores = new Float64Array(documents.length);
    const indices = new Uint32Array(documents.length);
    const frequencies = new Float64Array(documents.length);
    // Reuse the same buffers for each term. Only matching documents need scoring.
    for (const token of queryTokens) {
        let foundIn = 0;
        let matchCount = 0;
        for (let index = 0; index < documents.length; index += 1) {
            const frequency = documents[index].frequencies.get(token);
            if (frequency === undefined)
                continue;
            foundIn += 1;
            if (frequency !== 0) {
                indices[matchCount] = index;
                frequencies[matchCount] = frequency;
                matchCount += 1;
            }
        }
        documentFrequency.set(token, foundIn);
        const inverseDocumentFrequency = Math.log(1 + (documents.length - foundIn + 0.5) / (foundIn + 0.5));
        for (let match = 0; match < matchCount; match += 1) {
            const index = indices[match];
            const frequency = frequencies[match];
            const denominator = frequency + k1 * (1 - b + b * (documents[index].length / averageLength));
            scores[index] = scores[index] + inverseDocumentFrequency * ((frequency * (k1 + 1)) / denominator);
        }
    }
    return { scores, documentFrequency };
}
function frequenciesOf(tokens) {
    const frequencies = new Map();
    for (const token of tokens)
        frequencies.set(token, (frequencies.get(token) ?? 0) + 1);
    return frequencies;
}
//# sourceMappingURL=bm25.js.map