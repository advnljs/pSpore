export interface EvidenceSpan {
    start: number;
    end: number;
    partial?: true;
    omittedThrough?: number;
}
type Unit = EvidenceSpan & {
    group: number;
};
export interface EvidencePassage {
    units: readonly Unit[];
    first: number;
    last: number;
    matches: number;
    repeatedQuestion: boolean;
}
export declare function findEvidencePassage(text: string, terms: ReadonlySet<string>, questionTerms: ReadonlySet<string>, accepts?: (span: EvidenceSpan) => boolean): EvidencePassage | undefined;
export declare function comparePassages(left: EvidencePassage, right: EvidencePassage): number;
export declare function fitEvidencePassage(text: string, passage: EvidencePassage, terms: ReadonlySet<string>, contextChars: number, fits: (span: EvidenceSpan) => boolean): EvidenceSpan | undefined;
export declare function openingEvidenceSpan(text: string, fits: (span: EvidenceSpan) => boolean): EvidenceSpan | undefined;
export declare function pageEvidence(text: string, offset: number, size: number): EvidenceSpan;
export {};
//# sourceMappingURL=evidence-passages.d.ts.map