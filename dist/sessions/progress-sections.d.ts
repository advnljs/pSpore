export declare const PROGRESS_LINE: RegExp;
export declare const PROGRESS_FACTS_HEADING = "## Confirmed session facts";
export interface FactSection {
    markerLines: readonly [number, number];
    start: number;
    end: number;
    factsEnd: number;
    facts: string;
    heading: boolean;
}
export declare function inspectProgressSections(text: string): FactSection | "malformed" | undefined;
export declare function writeFactSection(original: string, section: FactSection | undefined, facts: string): string;
export declare function appendFactSection(original: string, section: FactSection | undefined, fact: string): string;
//# sourceMappingURL=progress-sections.d.ts.map