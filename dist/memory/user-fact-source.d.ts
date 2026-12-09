import { type UserFactBoundaries } from "./remember-intent.js";
export interface UserFactSource {
    readonly recording: string;
    readonly text: string;
}
export declare class UserFactSourceError extends Error {
}
export declare const QUOTED_SPAN: RegExp;
/** Compare complete prose units and write the matching user wording, preserving its scope and language. */
export declare function verifyUserFact(source: UserFactSource, fact: string): string;
/** Resolve a bounded selection to the whole user-authored statement, preserving all intervening words. */
export declare function selectUserFact(source: UserFactSource, selection: UserFactBoundaries): string;
export declare function createUserFactVerifier(source: UserFactSource, assertCurrentSource: () => void, signal?: AbortSignal): ((fact: string, candidates?: readonly string[]) => string | Promise<string>) & {
    confirmSource: () => void;
};
export declare function userProse(input: string): Iterable<string>;
//# sourceMappingURL=user-fact-source.d.ts.map