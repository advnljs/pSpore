export declare const MEMORY_REMEMBER_TOOL_NAME = "memory_remember";
export declare const REMEMBER_FACT_MAX_LENGTH = 2000;
export declare const REMEMBER_BOUNDARY_MIN_LENGTH = 8;
export declare const REMEMBER_BOUNDARY_MAX_LENGTH = 160;
export declare const REMEMBER_INPUT_ERROR = "Invalid memory_remember parameters. Supply only one field, sessionFact or crossSessionFact, with a concise fact.";
export interface UserFactBoundaries {
    start: string;
    end: string;
}
type RememberIntent = {
    target: "session";
    fact: string;
} | {
    target: "global";
    fact: string | UserFactBoundaries;
};
/** Select the destination identically for raw, prepared, and recorded calls. */
export declare function rememberIntent(input: unknown): RememberIntent | undefined;
export {};
//# sourceMappingURL=remember-intent.d.ts.map