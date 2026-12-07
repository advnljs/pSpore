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
export declare function rankBm25(query: string, documents: readonly Bm25Document[], options?: Bm25Options): Bm25Score[];
export declare function prepareBm25Document(id: string, text: string): PreparedBm25Document;
export declare function rankPreparedBm25(tokens: readonly string[], documents: readonly PreparedBm25Document[], options?: Bm25Options): Bm25Score[];
/** Scores are in document order. The same frequency counts can inform passage selection. */
export declare function scorePreparedBm25(tokens: Iterable<string>, documents: readonly PreparedBm25Document[], options?: Bm25Options): {
    scores: Float64Array;
    documentFrequency: ReadonlyMap<string, number>;
};
//# sourceMappingURL=bm25.d.ts.map