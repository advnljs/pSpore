import type { Stats } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";

import { localPathKey } from "../platform/local-filesystem.js";

export const GLOBAL_MEMORY_FILE = "MEMORY.md";
export const USER_MEMORY_FILE = "USER.md";
export const SESSION_CHECKPOINT_FILE = "checkpoint.md";
export const SESSION_NOTES_FILE = "notes.md";
export const SESSION_PROGRESS_FILE = "progress.md";

export interface MemoryPathRoots {
  workspaceRoot: string;
  sessionsRoot?: string;
}

export type MemoryFileKind = "curated" | "user" | "history" | "session";

export function sessionMemoryDirectory(sessionsRoot: string): string {
  return join(dirname(resolve(sessionsRoot)), "session-memory");
}

export function memoryFileKind(roots: MemoryPathRoots, path: string): MemoryFileKind | undefined {
  const workspacePath = localPathKey(relative(roots.workspaceRoot, path).split(sep).join("/"));
  if (workspacePath === localPathKey(GLOBAL_MEMORY_FILE)) return "curated";
  if (workspacePath === localPathKey(USER_MEMORY_FILE)) return "user";
  if (workspacePath.startsWith("memory/")) return "history";
  if (roots.sessionsRoot) {
    const sessionPath = localPathKey(relative(sessionMemoryDirectory(roots.sessionsRoot), path).split(sep).join("/"));
    const [identity, name, ...rest] = sessionPath.split("/");
    if (identity && /^[a-f0-9]{64}$/.test(identity) && rest.length === 0 &&
      (name === SESSION_CHECKPOINT_FILE || name === SESSION_NOTES_FILE || name === SESSION_PROGRESS_FILE)) {
      return "session";
    }
  }
  return undefined;
}

/** Inputs and real paths identify normal files. File identity also catches links to the two profile files. */
export async function memoryPathMatcher(roots: MemoryPathRoots) {
  const [workspaceRoot, sessionsRoot, curated, user] = await Promise.all([
    existingRealPath(roots.workspaceRoot),
    roots.sessionsRoot ? existingRealPath(roots.sessionsRoot) : undefined,
    stat(join(roots.workspaceRoot, GLOBAL_MEMORY_FILE)).catch(onUnavailable),
    stat(join(roots.workspaceRoot, USER_MEMORY_FILE)).catch(onUnavailable),
  ]);
  const canonicalRoots = {
    workspaceRoot: workspaceRoot ?? roots.workspaceRoot,
    ...(sessionsRoot ? { sessionsRoot } : {}),
  };
  return (path: string, canonicalPath: string, metadata?: Stats): MemoryFileKind | undefined => {
    const kind = memoryFileKind(roots, path) ?? memoryFileKind(canonicalRoots, canonicalPath);
    if (kind) return kind;
    if (sameFile(curated, metadata)) return "curated";
    if (sameFile(user, metadata)) return "user";
    return undefined;
  };
}

export function existingRealPath(path: string): Promise<string | undefined> {
  return realpath(path).catch(onUnavailable);
}

function sameFile(left: Stats | undefined, right: Stats | undefined): boolean {
  return Boolean(left?.isFile() && right?.ino && left.ino === right.ino && left.dev === right.dev);
}

function onUnavailable(error: unknown): undefined {
  if (error instanceof Error && "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR" || error.code === "EACCES" || error.code === "EPERM" || error.code === "ELOOP")) {
    return undefined;
  }
  throw error;
}
