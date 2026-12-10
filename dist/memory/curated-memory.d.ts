export interface ManagedEntry {
    id: string;
    fact: string;
    sources: readonly string[];
    start: number;
    end: number;
    eol: string;
    finalEol: string;
}
export declare function changesManagedMemory(current: string, proposed: string): boolean;
export declare function renderCuratedMemory(content: string): string;
export declare function inspectMemory(content: string, exactFact?: string, reservedMetadata?: string[]): {
    managed: ManagedEntry[];
    facts: Map<string, number>;
    hasExactFact: boolean;
    insertionPoint: number | undefined;
    openFence: boolean;
};
export declare function normalizeFactForDedup(value: string): string;
//# sourceMappingURL=curated-memory.d.ts.map