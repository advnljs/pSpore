import { constants } from "node:fs";
import { realpath } from "node:fs/promises";
import { basename, dirname, join, posix, sep, win32 } from "node:path";

/** Atomic replacement follows parent-directory links and replaces the leaf entry. */
export async function atomicWriteTarget(absolutePath: string): Promise<string> {
  return join(await realpath(dirname(absolutePath)), basename(absolutePath));
}

/** Preserve case on POSIX hosts and share file keys across Windows case aliases. */
export function localPathKey(path: string, platform = process.platform): string {
  return platform === "win32" ? path.toLowerCase() : path;
}

export function matchesLocalPathGlob(path: string, glob: string, platform = process.platform): boolean {
  const pathApi = platform === "win32" ? win32 : posix;
  const normalizedGlob = slashPathKey(glob, platform);
  return posix.matchesGlob(slashPathKey(path, platform), pathApi.isAbsolute(glob) ? normalizedGlob : `**/${normalizedGlob}`);
}

/** Apply Windows path equivalence only when both values are absolute paths. */
export function localAbsolutePathComparison(left: string, right: string, platform = process.platform) {
  if (platform === "win32" && win32.isAbsolute(left) && win32.isAbsolute(right)) {
    return { left: slashPathKey(left, platform), right: slashPathKey(right, platform), separator: "/" };
  }
  return { left, right, separator: sep };
}

function slashPathKey(path: string, platform: NodeJS.Platform): string {
  return localPathKey(platform === "win32" ? path.replaceAll("\\", "/") : path, platform);
}

/** POSIX-only open flags preserve the distinct read and indexed scan requirements. */
export function readOnlyOpenFlags(safety: "nonblocking" | "no-follow", platform = process.platform): number {
  if (platform === "win32") return constants.O_RDONLY;
  const flag = safety === "nonblocking" ? constants.O_NONBLOCK : constants.O_NOFOLLOW;
  return constants.O_RDONLY | flag;
}
