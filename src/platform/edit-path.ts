import { lstat, mkdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { localPathKey } from "./local-filesystem.js";

export interface ResolvedEditPath {
  target: string;
  readTarget: string;
  missingParents: readonly string[];
}

export class EditPathError extends Error {}

// The Pi authorization hook receives the same validated args object as execute.
const authorizedPaths = new WeakMap<object, ResolvedEditPath>();
const PATH_ERRORS = new Set(["ENOENT", "ENOTDIR", "ELOOP", "EACCES", "EPERM", "ENAMETOOLONG", "EINVAL", "ERR_INVALID_ARG_VALUE"]);

export function authorizeEditPath(args: object, path: ResolvedEditPath): void {
  authorizedPaths.set(args, path);
}

export function authorizedEditPath(args: object): ResolvedEditPath | undefined {
  return authorizedPaths.get(args);
}

/** Resolve an edit target through the nearest existing ancestor, preserving absent components. */
export async function resolveEditPath(absolute: string): Promise<ResolvedEditPath> {
  const absent: string[] = [];
  let path = dirname(absolute);
  try {
    for (;;) {
      const resolved = await realPathIfPresent(path);
      if (resolved !== undefined) {
        if (!(await stat(resolved)).isDirectory()) {
          throw new EditPathError("Cannot resolve edit target: an ancestor is not a directory.");
        }
        const missingParents: string[] = [];
        let parent = resolved;
        for (const component of absent.reverse()) {
          parent = join(parent, component);
          missingParents.push(parent);
        }
        const target = join(parent, basename(absolute));
        const readTarget = missingParents.length === 0 ? await realPathIfPresent(target) ?? target : target;
        return { target, readTarget, missingParents };
      }

      const parent = dirname(path);
      if (parent === path) throw new EditPathError("Cannot resolve edit target: the filesystem root is unavailable.");
      absent.push(basename(path));
      path = parent;
    }
  } catch (error) {
    const code = errorCode(error);
    if (code !== undefined && PATH_ERRORS.has(code)) {
      throw new EditPathError(`Cannot resolve edit target (${code}). Check the parent directories and links.`);
    }
    throw error;
  }
}

/** Create one level at a time so a newly inserted link is never accepted as a directory. */
export async function createEditParents(path: ResolvedEditPath, signal?: AbortSignal): Promise<void> {
  for (const directory of path.missingParents) {
    signal?.throwIfAborted();
    await requireCanonicalDirectory(dirname(directory));
    try {
      await mkdir(directory);
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error;
    }
    await requireCanonicalDirectory(directory);
  }
}

export function requireSameEditPath(path: ResolvedEditPath, approved: ResolvedEditPath): void {
  if (localPathKey(path.target) !== localPathKey(approved.target) ||
    localPathKey(path.readTarget) !== localPathKey(approved.readTarget) ||
    path.missingParents.some((parent) => !approved.missingParents.some((allowed) => localPathKey(parent) === localPathKey(allowed)))) {
    throw new EditPathError("Edit target changed during authorization or execution. Check the path and retry the edit.");
  }
}

async function requireCanonicalDirectory(directory: string): Promise<void> {
  const metadata = await lstat(directory);
  if (!metadata.isDirectory() || localPathKey(await realpath(directory)) !== localPathKey(directory)) {
    throw new EditPathError("An edit parent directory changed. Check the path and retry the edit.");
  }
}

async function realPathIfPresent(path: string): Promise<string | undefined> {
  try {
    return await realpath(path);
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
  }
  try {
    await lstat(path);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return undefined;
    throw error;
  }
  throw new EditPathError("Cannot resolve edit target: a link or path ancestor is unavailable.");
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined;
}
