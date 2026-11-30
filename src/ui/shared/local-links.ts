/** Find local paths in ordinary assistant prose, outside Markdown code spans. */
export type LocalTextPart = { text: string; href?: string };

const LOCAL_TARGET = /(?:file:\/\/\/|[a-z]:[\\/]|\/)[^\s<>"'`，。；：！？]*/gi;
const END_PUNCTUATION = /[.,;:!?，。；：！？)\]}）]+$/;
const WINDOWS_DRIVE = /^[a-z]:[\\/]/i;
const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$) *(?:\.|$)/i;

export function isWindowsDrivePath(path: string): boolean {
  return WINDOWS_DRIVE.test(path);
}

/** Restrict filesystem requests to ordinary drive-qualified Windows paths. */
export function isWindowsLocalPath(path: string): boolean {
  if (!isWindowsDrivePath(path) || /[<>:"|?*\x00-\x1f\x7f]/.test(path.slice(2))) return false;
  return path.slice(3).split(/[\\/]/).every((component) =>
    component === "." || component === ".." || !(/[. ]$/.test(component) || WINDOWS_RESERVED_NAME.test(component)),
  );
}

export function isLocalPathLink(path: string): boolean {
  return /^file:\/\//i.test(path) || path.startsWith("/") || isWindowsDrivePath(path);
}

export function localTextParts(value: string): LocalTextPart[] {
  const parts: LocalTextPart[] = [];
  let cursor = 0;
  for (const match of value.matchAll(LOCAL_TARGET)) {
    const start = match.index;
    const previous = value[start - 1];
    if (previous && !/[\s([{（]/.test(previous)) continue;
    const candidate = match[0];
    const href = candidate.replace(END_PUNCTUATION, "");
    if (href.length < 2 || /^file:\/\/\/$/i.test(href) || !isLocalPathLink(href)) continue;
    if (start > cursor) parts.push({ text: value.slice(cursor, start) });
    parts.push({ text: href, href });
    cursor = start + href.length;
  }
  if (cursor < value.length) parts.push({ text: value.slice(cursor) });
  return parts;
}
