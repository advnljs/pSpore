import { tokenize } from "./tokenizer.js";

export interface Bm25Document {
  id: string;
  text: string;
}

export interface Bm25Score {
  id: string;
  score: number;
}

export interface PreparedBm25Document {
  id: string;
  length: number;
  frequencies: ReadonlyMap<string, number>;
}

export interface Bm25Options {
  k1?: number;
  b?: number;
}

export function rankBm25(query: string, documents: readonly Bm25Document[], options: Bm25Options = {}): Bm25Score[] {
  const tokens = tokenize(query);
  if (tokens.length === 0) return [];
  return rankPreparedBm25(tokens, documents.map(({ id, text }) => prepareBm25Document(id, text)), options);
}

export function prepareBm25Document(id: string, text: string): PreparedBm25Document {
  const tokens = tokenize(text);
  return { id, length: tokens.length, frequencies: frequenciesOf(tokens) };
}

export function rankPreparedBm25(tokens: readonly string[], documents: readonly PreparedBm25Document[], options: Bm25Options = {}): Bm25Score[] {
  if (documents.length === 0) return [];
  const queryTokens = [...new Set(tokens)];
  if (queryTokens.length === 0) return [];
  const k1 = options.k1 ?? 1.2;
  const b = options.b ?? 0.75;
  const averageLength = documents.reduce((sum, item) => sum + item.length, 0) / documents.length || 1;
  const documentFrequency = new Map<string, number>();
  for (const token of queryTokens) {
    documentFrequency.set(token, documents.filter((item) => item.frequencies.has(token)).length);
  }
  const scores: Bm25Score[] = [];
  for (const item of documents) {
    let score = 0;
    for (const token of queryTokens) {
      const frequency = item.frequencies.get(token) ?? 0;
      if (frequency === 0) continue;
      const foundIn = documentFrequency.get(token) ?? 0;
      const inverseDocumentFrequency = Math.log(1 + (documents.length - foundIn + 0.5) / (foundIn + 0.5));
      const denominator = frequency + k1 * (1 - b + b * (item.length / averageLength));
      score += inverseDocumentFrequency * ((frequency * (k1 + 1)) / denominator);
    }
    if (score > 0) scores.push({ id: item.id, score });
  }
  return scores.sort((left, right) => right.score - left.score || left.id.localeCompare(right.id));
}

function frequenciesOf(tokens: readonly string[]): Map<string, number> {
  const frequencies = new Map<string, number>();
  for (const token of tokens) frequencies.set(token, (frequencies.get(token) ?? 0) + 1);
  return frequencies;
}
