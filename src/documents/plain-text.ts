import { isUtf8 } from "node:buffer";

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

const BOM_BYTES: Record<UnicodeEncoding, Buffer> = {
  "utf-8": Buffer.from([0xef, 0xbb, 0xbf]),
  "utf-16le": Buffer.from([0xff, 0xfe]),
  "utf-16be": Buffer.from([0xfe, 0xff]),
};
const UNICODE_ENCODINGS = Object.keys(BOM_BYTES) as UnicodeEncoding[];

/** Legacy encoding tried when the bytes are not valid UTF-8. */
const CHINESE_FALLBACK = "gb18030";

/** Only unambiguous encodings supported by Node for both reading and writing. */
export function decodeUnicodeText(buffer: Buffer): (UnicodeTextFormat & { text: string }) | undefined {
  const bom = byteOrderMark(buffer);
  const encoding = bom ?? "utf-8";
  const payload = bom ? buffer.subarray(BOM_BYTES[bom].length) : buffer;
  const text = encoding === "utf-8"
    ? isUtf8(payload) ? payload.toString("utf8") : undefined
    : decodeStrict(payload, encoding);
  return text === undefined || text.includes("\u0000") ? undefined : { text, encoding, bom: bom !== undefined };
}

export function encodeUnicodeText(text: string, format: UnicodeTextFormat = { encoding: "utf-8", bom: false }): Buffer {
  // Buffer's encoders can silently replace lone surrogates with U+FFFD.
  if (text.includes("\u0000") || /[\uD800-\uDFFF]/u.test(text)) {
    throw new Error("Edit content must be well-formed Unicode text without NUL characters");
  }
  const buffer = Buffer.from(text, format.encoding === "utf-8" ? "utf8" : "utf16le");
  if (format.encoding === "utf-16be") buffer.swap16();
  return format.bom ? Buffer.concat([BOM_BYTES[format.encoding], buffer]) : buffer;
}

export function decodeText(buffer: Buffer): DecodedText {
  const bom = byteOrderMark(buffer);
  if (bom) {
    const payload = buffer.subarray(BOM_BYTES[bom].length);
    return { text: new TextDecoder(bom, { ignoreBOM: true }).decode(payload), encoding: bom };
  }
  // UTF-8 is self-verifying: a byte sequence that decodes without producing a
  // replacement character is UTF-8 in practice, so it is tried before guessing.
  const utf8 = decodeStrict(buffer, "utf-8");
  if (utf8 !== undefined) return { text: utf8, encoding: "utf-8" };
  const legacy = decodeStrict(buffer, CHINESE_FALLBACK);
  if (legacy !== undefined) return { text: legacy, encoding: CHINESE_FALLBACK };
  // Nothing decoded cleanly. UTF-8 with replacement characters is the honest
  // result: it keeps the ASCII structure a reader can still use.
  return { text: buffer.toString("utf8"), encoding: "utf-8 (有无法解码的字节)" };
}

function byteOrderMark(buffer: Buffer): UnicodeEncoding | undefined {
  return UNICODE_ENCODINGS.find((encoding) => buffer.subarray(0, BOM_BYTES[encoding].length).equals(BOM_BYTES[encoding]));
}

/** Decodes only when every byte was representable; otherwise reports failure. */
function decodeStrict(buffer: Buffer, encoding: string): string | undefined {
  try {
    return new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(buffer);
  } catch {
    return undefined;
  }
}

/**
 * The document reader tolerates legacy encodings without a NUL. A Unicode BOM
 * also permits encodings like UTF-16 with zero-value bytes in ordinary text.
 */
export function looksLikeText(buffer: Buffer): boolean {
  return byteOrderMark(buffer) ? decodeUnicodeText(buffer) !== undefined : !buffer.includes(0);
}
