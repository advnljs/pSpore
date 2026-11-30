import { constants } from "node:fs";
import { posix, win32 } from "node:path";

/** Preserve case on POSIX hosts and share file keys across Windows case aliases. */
export function localPathKey(path: string, platform = process.platform): string {
  return platform === "win32" ? path.toLowerCase() : path;
}

export function matchesLocalPathGlob(path: string, glob: string, platform = process.platform): boolean {
  const pathApi = platform === "win32" ? win32 : posix;
  const normalize = (value: string) => localPathKey(platform === "win32" ? value.replaceAll("\\", "/") : value, platform);
  const normalizedGlob = normalize(glob);
  return posix.matchesGlob(normalize(path), pathApi.isAbsolute(glob) ? normalizedGlob : `**/${normalizedGlob}`);
}

/** POSIX-only open flags preserve the distinct read and indexed scan requirements. */
export function readOnlyOpenFlags(safety: "nonblocking" | "no-follow", platform = process.platform): number {
  if (platform === "win32") return constants.O_RDONLY;
  const flag = safety === "nonblocking" ? constants.O_NONBLOCK : constants.O_NOFOLLOW;
  return constants.O_RDONLY | flag;
}
