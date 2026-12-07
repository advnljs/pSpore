import { lstat, readdir } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import { atomicWriteTarget, localPathKey } from "../platform/local-filesystem.js";
import { existingRealPath, USER_MEMORY_FILE } from "./memory-paths.js";
export const PROFILE_EDIT_GUIDANCE = "Use session_checkpoint to save working facts in this session's progress, including details needed later in the session. "
    + "Use memory_curate to save durable facts in MEMORY.md. If the user wants a profile change, ask them to name USER.md so the edit can be confirmed.";
export async function isUserProfileTarget(workspaceRoot, path, canonicalTarget) {
    const profile = join(workspaceRoot, USER_MEMORY_FILE);
    const profileKey = localPathKey(profile);
    if (localPathKey(path) === profileKey)
        return true;
    const canonicalKey = localPathKey(canonicalTarget);
    const backing = await existingRealPath(profile);
    if (canonicalKey !== profileKey && (!backing || canonicalKey !== localPathKey(backing)))
        return false;
    const target = await atomicWriteTarget(path);
    const targetKey = localPathKey(target);
    if (targetKey === profileKey || (backing && targetKey === localPathKey(backing)))
        return true;
    // A case alias can resolve to the same leaf on a case-insensitive volume. A
    // leaf symlink at any other path is replaced without editing its referent.
    if (!(await lstat(target)).isSymbolicLink())
        return true;
    if (dirname(target) !== workspaceRoot || basename(target).toLowerCase() !== USER_MEMORY_FILE.toLowerCase())
        return false;
    return !(await readdir(workspaceRoot)).includes(basename(target));
}
export function namesUserProfile(workspaceRoot, path, requestedPath, userInput) {
    if (!userInput)
        return false;
    const fromWorkspace = relative(workspaceRoot, path);
    const spellings = new Set([
        USER_MEMORY_FILE, `./${USER_MEMORY_FILE}`, join(workspaceRoot, USER_MEMORY_FILE),
        path, requestedPath, fromWorkspace, `./${fromWorkspace}`,
    ]);
    const input = normalizedPathText(unquotedText(userInput));
    return [...spellings].some((spelling) => spelling && mentionsPath(input, normalizedPathText(spelling)));
}
function normalizedPathText(text) {
    return process.platform === "win32" ? localPathKey(text).replaceAll("\\", "/") : text;
}
function unquotedText(text) {
    let fence;
    return text.split(/\r?\n/).filter((line) => {
        if (/^[ \t]*>/.test(line))
            return false;
        const delimiter = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
        if (delimiter) {
            const token = delimiter[1];
            if (!fence)
                fence = token;
            else if (fence[0] === token[0] && token.length >= fence.length && !delimiter[2].trim())
                fence = undefined;
            return false;
        }
        return fence === undefined;
    }).join("\n");
}
const PATH_CHARACTER = /[A-Za-z0-9_./\\~-]/;
function mentionsPath(input, spelling) {
    for (let index = input.indexOf(spelling); index >= 0; index = input.indexOf(spelling, index + spelling.length)) {
        const end = index + spelling.length;
        if (PATH_CHARACTER.test(input.charAt(index - 1)))
            continue;
        const following = input.charAt(end);
        if (!PATH_CHARACTER.test(following) || (following === "." && !PATH_CHARACTER.test(input.charAt(end + 1))))
            return true;
    }
    return false;
}
//# sourceMappingURL=profile-edit.js.map