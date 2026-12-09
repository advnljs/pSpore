declare const changeLabels: readonly [readonly ["whole", "whole entry replaced", "whole entries replaced"], readonly ["edited", "entry edited in place", "entries edited in place"], readonly ["appended", "supplement appended", "supplements appended"], readonly ["editedAndAppended", "entry edited and supplemented", "entries edited and supplemented"], readonly ["reformatted", "entry reformatted", "entries reformatted"], readonly ["removed", "entry removed", "entries removed"], readonly ["added", "entry added", "entries added"], readonly ["metadata", "metadata update", "metadata updates"]];
export type CurationChangeCounts = Partial<Record<typeof changeLabels[number][0], number>>;
export declare function describeCurationChanges(counts: CurationChangeCounts): string | undefined;
/** Only runtime-defined labels and counts may reach the activity card as a receipt. */
export declare function verifiedCurationSummary(value: unknown, added: number, replaced: number, removed: number, metadata: number): string | undefined;
export {};
//# sourceMappingURL=curation-receipt.d.ts.map