export interface UserFactSource {
    readonly recording: string;
    readonly text: string;
}
/** Compare complete prose units and write the matching user wording, preserving its scope and language. */
export declare function verifyUserFact(source: UserFactSource, fact: string): string;
//# sourceMappingURL=user-fact-source.d.ts.map