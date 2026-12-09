export interface UserFactSource {
    readonly recording: string;
    readonly text: string;
}
/** Compare complete prose units and write the matching user wording, preserving its scope and language. */
export declare function verifyUserFact(source: UserFactSource, fact: string): string;
export declare function createUserFactVerifier(source: UserFactSource, assertCurrentSource: () => void, signal?: AbortSignal): ((fact: string, candidates?: readonly string[]) => string | Promise<string>) & {
    confirmSource: () => void;
};
//# sourceMappingURL=user-fact-source.d.ts.map