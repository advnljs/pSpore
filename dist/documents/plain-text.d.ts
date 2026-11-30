/**
 * Decoding for files that are already text.
 *
 * Encoding cannot be assumed to be UTF-8 here. Documents that reach this agent
 * are the user's own, written on Windows or by WPS, where a Chinese plain-text
 * file is routinely GB18030; decoding one as UTF-8 yields a page of replacement
 * characters that reads as corruption rather than as a wrong guess.
 */
export interface DecodedText {
    text: string;
    /** Encoding the bytes were read as, so a reader can see what was assumed. */
    encoding: string;
}
type UnicodeEncoding = "utf-8" | "utf-16le" | "utf-16be";
export interface UnicodeTextFormat {
    encoding: UnicodeEncoding;
    bom: boolean;
}
/** Only unambiguous encodings supported by Node for both reading and writing. */
export declare function decodeUnicodeText(buffer: Buffer): (UnicodeTextFormat & {
    text: string;
}) | undefined;
export declare function encodeUnicodeText(text: string, format?: UnicodeTextFormat): Buffer;
export declare function decodeText(buffer: Buffer): DecodedText;
/**
 * The document reader tolerates legacy encodings without a NUL. A Unicode BOM
 * also permits encodings like UTF-16 with zero-value bytes in ordinary text.
 */
export declare function looksLikeText(buffer: Buffer): boolean;
export {};
//# sourceMappingURL=plain-text.d.ts.map