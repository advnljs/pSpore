import { type FactSection } from "./progress-sections.js";
export declare const SESSION_FACT_REF: RegExp;
export declare const SAVED_FACT_LIST_PREFIX: RegExp;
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
export declare function savedSessionFacts(section: FactSection, visibleLines: readonly string[]): SavedSessionFact[];
export declare function readSavedSessionFacts(records: readonly SavedSessionFact[], revision: string, { ref, query, offset }: ReadSessionFacts): {
    status: string;
    revision: string;
    total?: never;
    records?: never;
    nextOffset?: never;
} | {
    nextOffset: number | null;
    omitted?: string;
    status: string;
    revision: string;
    ref: string;
    offset: number;
    text: string;
    total?: never;
    records?: never;
} | {
    status: string;
    revision: string;
    total: number;
    records: ({
        ref: string;
        text: string;
    } | {
        ref: string;
        openByRef: boolean;
    })[];
    nextOffset: number | null;
};
//# sourceMappingURL=session-facts.d.ts.map