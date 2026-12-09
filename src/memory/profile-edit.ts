import { lstat, readdir } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";

import type { ResolvedEditPath } from "../platform/edit-path.js";
import { localPathKey } from "../platform/local-filesystem.js";
import { existingRealPath, GLOBAL_MEMORY_FILE, USER_MEMORY_FILE } from "./memory-paths.js";
import { DURABLE_MEMORY_SCOPE, SESSION_MEMORY_SCOPE } from "./retention-scope.js";

export const PROFILE_EDIT_GUIDANCE = `${SESSION_MEMORY_SCOPE} Use memory_remember sessionFact for confirmed task facts. `
  + `${DURABLE_MEMORY_SCOPE} Use memory_remember crossSessionFact for such additions in this turn. `
  + "For an existing global correction, read MEMORY.md. Use memory_curate patch for local changes or replace for an explicit whole-entry correction. The runtime records the session source.";

export async function isMemoryEditTarget(workspaceRoot: string, file: typeof USER_MEMORY_FILE | typeof GLOBAL_MEMORY_FILE,
  path: string, { target, readTarget }: ResolvedEditPath): Promise<boolean> {
  const managed = join(workspaceRoot, file);
  const managedKey = localPathKey(managed);
  const targetKey = localPathKey(target);
  if (localPathKey(path) === managedKey || targetKey === managedKey) return true;
  const canonicalKey = localPathKey(readTarget);
  const backing = await existingRealPath(managed);
  const backingKey = backing && localPathKey(backing);
  if (canonicalKey !== managedKey && canonicalKey !== backingKey) return false;
  if (targetKey === backingKey) return true;
  // A case alias can resolve to the same leaf on a case-insensitive volume. A
  // leaf symlink at any other path is replaced without editing its referent.
  if (!(await lstat(target)).isSymbolicLink()) return true;
  if (dirname(target) !== workspaceRoot || basename(target).toLowerCase() !== file.toLowerCase()) return false;
  return !(await readdir(workspaceRoot)).includes(basename(target));
}

export function namesUserProfile(workspaceRoot: string, path: string, requestedPath: string, userInput: string | undefined): boolean {
  if (!userInput) return false;
  const fromWorkspace = relative(workspaceRoot, path);
  const spellings = new Set([
    USER_MEMORY_FILE, `./${USER_MEMORY_FILE}`, join(workspaceRoot, USER_MEMORY_FILE),
    path, requestedPath, fromWorkspace, `./${fromWorkspace}`,
  ]);
  const input = normalizedPathText(unquotedText(userInput));
  return [...spellings].some((spelling) => spelling && mentionsPath(input, normalizedPathText(spelling)));
}

function normalizedPathText(text: string): string {
  return process.platform === "win32" ? localPathKey(text).replaceAll("\\", "/") : text;
}

function unquotedText(text: string): string {
  let fence: string | undefined;
  return text.split(/\r?\n/).filter((line) => {
    if (/^[ \t]*>/.test(line)) return false;
    const delimiter = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (delimiter) {
      const token = delimiter[1]!;
      if (!fence) fence = token;
      else if (fence[0] === token[0] && token.length >= fence.length && !delimiter[2]!.trim()) fence = undefined;
      return false;
    }
    return fence === undefined;
  }).join("\n");
}

const PATH_CHARACTER = /[A-Za-z0-9_./\\~-]/;

function mentionsPath(input: string, spelling: string): boolean {
  for (let index = input.indexOf(spelling); index >= 0; index = input.indexOf(spelling, index + spelling.length)) {
    const end = index + spelling.length;
    if (PATH_CHARACTER.test(input.charAt(index - 1))) continue;
    const following = input.charAt(end);
    if (!PATH_CHARACTER.test(following) || (following === "." && !PATH_CHARACTER.test(input.charAt(end + 1)))) return true;
  }
  return false;
}
