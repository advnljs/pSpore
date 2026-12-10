export declare const MEMORY_REDACTION = "[Credential-like memory omitted]";
export declare function splitMemoryLines(text: string): string[];
export declare function filterMemoryText(text: string, options?: {
    preserveLineNumbers?: boolean;
}): string;
/** Retain independently delimited prose only in read-only transcript evidence. */
export declare function filterEvidenceText(text: string): string;
//# sourceMappingURL=memory-privacy.d.ts.map