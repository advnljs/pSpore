const GOAL = /^#{1,6}[ \t]+(?:Goal|目标)[ \t]*\r?\n(?:[ \t]*\r?\n)*([^\r\n#][^\r\n]*)/im;
const ORIGINAL_REQUEST = /^#{1,6}[ \t]+(?:Original Request|原始请求)[ \t]*\r?\n(?:[ \t]*\r?\n)*([^\r\n#][^\r\n]*)/im;
const EARLY_PROGRESS = /^#{1,6}[ \t]+(?:Early Progress|早期进展)[ \t]*\r?\n(?:[ \t]*\r?\n)*([^\r\n#][^\r\n]*)/im;
const SESSION_TITLE = /^[ \t]*(?:#{1,6}[ \t]+)?\*{0,2}Session title\*{0,2}[:：]\*{0,2}[ \t]*(\S[^\r\n]*)/gim;
const SESSION_SUMMARY = /^[ \t]*(?:#{1,6}[ \t]+)?\*{0,2}Session summary\*{0,2}[:：]\*{0,2}[ \t]*(\S[^\r\n]*)/gim;

/** Last explicit field wins when Pi includes an older summary in a split turn. */
export function titleFromCompaction(summary: string): string | undefined {
  const explicit = [...summary.matchAll(SESSION_TITLE)].at(-1)?.[1];
  return previewLine(explicit ?? GOAL.exec(summary)?.[1] ?? ORIGINAL_REQUEST.exec(summary)?.[1], 72);
}

export function summaryFromCompaction(summary: string): string | undefined {
  const explicit = [...summary.matchAll(SESSION_SUMMARY)].at(-1)?.[1];
  return previewLine(explicit ?? EARLY_PROGRESS.exec(summary)?.[1] ?? GOAL.exec(summary)?.[1] ?? ORIGINAL_REQUEST.exec(summary)?.[1], 200);
}

export function isCompactionDisplayField(line: string): boolean {
  return [...line.matchAll(SESSION_TITLE), ...line.matchAll(SESSION_SUMMARY)].length > 0;
}

function previewLine(value: string | undefined, maxLength: number): string | undefined {
  const line = value?.trim()
    .replace(/^[-*]\s+/, "")
    .replace(/^[*`"“]+|[*`"”]+$/g, "")
    .replace(/\s+/g, " ")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim();
  if (!line) return undefined;
  if (line.length <= maxLength) return line;
  return `${line.slice(0, maxLength - 1).replace(/[\uD800-\uDBFF]$/, "").trimEnd()}…`;
}
