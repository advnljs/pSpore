import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { TextContent, ImageContent } from "@earendil-works/pi-ai";
import { atomicWriteFile } from "../storage/atomic.js";

/** A single read/MCP result must not consume most of a 100k context. */
export const MAX_TOOL_RESULT_CHARS = 24_000;
/** Pi's compaction serializes only the first 2000 characters of a tool result. */
const SUMMARY_TAIL_PREVIEW_CHARS = 512;
const TOOL_EXCERPT_PREFIX = "[pSpore: tool output excerpt;";
const END_PREVIEW = "\n\n[End of output preview]\n";
const BEGIN_OUTPUT = "\n\n[Beginning of output]\n";
const OMITTED_MIDDLE = "\n\n[... middle omitted ...]\n\n";

/** Keep complete results locally; only the bounded excerpt enters model history. */
export async function boundToolResult(
  content: (TextContent | ImageContent)[],
  artifactDirectory: string,
): Promise<(TextContent | ImageContent)[]> {
  const text = content.filter((block): block is TextContent => block.type === "text").map((block) => block.text).join("\n");
  if (text.length <= MAX_TOOL_RESULT_CHARS) return content;
  const path = join(artifactDirectory, `${randomUUID()}.txt`);
  let location: string;
  try {
    await mkdir(artifactDirectory, { recursive: true, mode: 0o700 });
    await atomicWriteFile(path, text, 0o600);
    location = `Full output: ${path}. Read selected lines with read offset/limit, or use shell to search/slice long lines; avoid loading the whole file.`;
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || typeof error.code !== "string") throw error;
    // The tool may have already changed files or sent a request. An artifact
    // storage failure must not misreport its successful execution as a failure
    // and encourage the model to repeat those side effects.
    location = `Full output could not be saved (${error.code}). The tool already completed; do not repeat actions just to recreate this output.`;
  }
  // Keep the retrieval reference and a brief tail *before* the large excerpt.
  // Otherwise Pi's own summary truncation would drop both and make a completed
  // action's evidence unavailable to the next turn after compaction.
  const prefix = `${TOOL_EXCERPT_PREFIX} ${text.length} characters total. ${location}]${END_PREVIEW}${safeSlice(text, Math.max(0, text.length - SUMMARY_TAIL_PREVIEW_CHARS), text.length)}${BEGIN_OUTPUT}`;
  const budget = Math.max(0, MAX_TOOL_RESULT_CHARS - prefix.length - OMITTED_MIDDLE.length);
  const head = Math.floor(budget * 2 / 3);
  const tail = text.length - (budget - head);
  const excerpt = `${prefix}${safeSlice(text, 0, head)}${OMITTED_MIDDLE}${safeSlice(text, tail, text.length)}`;
  // Keep images and their order; replace text blocks with one bounded excerpt.
  let replaced = false;
  return content.flatMap((block): (TextContent | ImageContent)[] => {
    if (block.type !== "text") return [block];
    if (replaced) return [];
    replaced = true;
    return [{ type: "text", text: excerpt }];
  });
}

/** The work model sees the real tail. Keep the early duplicate for Pi's summary and the stored excerpt. */
export function withoutDuplicateToolPreview(text: string): string {
  if (!text.startsWith(TOOL_EXCERPT_PREFIX)) return text;
  const start = text.indexOf(END_PREVIEW);
  if (start < 0) return text;
  const preview = start + END_PREVIEW.length;
  const end = text.indexOf(BEGIN_OUTPUT, preview);
  if (end < 0 || end - preview > SUMMARY_TAIL_PREVIEW_CHARS || !text.includes(OMITTED_MIDDLE, end)) return text;
  const duplicate = text.slice(preview, end);
  return duplicate && text.endsWith(duplicate) ? text.slice(0, start) + text.slice(end) : text;
}

function safeSlice(text: string, start: number, end: number): string {
  return text.slice(splitsSurrogatePair(text, start) ? start + 1 : start, splitsSurrogatePair(text, end) ? end - 1 : end);
}

function splitsSurrogatePair(text: string, index: number): boolean {
  return /[\uD800-\uDBFF]/.test(text.charAt(index - 1)) && /[\uDC00-\uDFFF]/.test(text.charAt(index));
}

/** Fallback only: count non-ASCII text conservatively when no fresh usage exists. */
export function estimateTextTokens(text: string): number {
  let units = 0;
  for (const character of text) units += character.codePointAt(0)! <= 0x7f ? 1 : 4;
  return Math.ceil(units / 4);
}
