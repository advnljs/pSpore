import { constants } from "node:fs";
import { posix, win32 } from "node:path";
/** Preserve case on POSIX hosts and share file keys across Windows case aliases. */
export function localPathKey(path, platform = process.platform) {
    return platform === "win32" ? path.toLowerCase() : path;
}
export function matchesLocalPathGlob(path, glob, platform = process.platform) {
    const pathApi = platform === "win32" ? win32 : posix;
    const normalize = (value) => localPathKey(platform === "win32" ? value.replaceAll("\\", "/") : value, platform);
    const normalizedGlob = normalize(glob);
    return posix.matchesGlob(normalize(path), pathApi.isAbsolute(glob) ? normalizedGlob : `**/${normalizedGlob}`);
}
/** POSIX-only open flags preserve the distinct read and indexed scan requirements. */
export function readOnlyOpenFlags(safety, platform = process.platform) {
    if (platform === "win32")
        return constants.O_RDONLY;
    const flag = safety === "nonblocking" ? constants.O_NONBLOCK : constants.O_NOFOLLOW;
    return constants.O_RDONLY | flag;
}
//# sourceMappingURL=local-filesystem.js.map