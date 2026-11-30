import { realpath, stat } from "node:fs/promises";
import { isAbsolute, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { isWindowsLocalPath } from "../ui/shared/local-links.js";
import { mt } from "./main-i18n.js";
const INVALID_PATH_CHARACTERS = /[\x00-\x1f\x7f]/;
const WINDOWS_SHELL_EXTENSIONS = new Set([
    ".appref-ms", ".application", ".appx", ".appxbundle", ".bat", ".chm", ".cmd", ".com", ".cpl", ".dll",
    ".exe", ".hta", ".inf", ".ins", ".jar", ".js", ".jse", ".library-ms", ".lnk", ".msc", ".msi", ".msix",
    ".msixbundle", ".msp", ".mst", ".pif", ".ps1", ".ps1xml", ".psc1", ".psd1", ".psm1", ".reg", ".scf",
    ".scr", ".sct", ".search-ms", ".searchconnector-ms", ".settingcontent-ms", ".sh", ".shb", ".shs", ".url",
    ".vb", ".vbe", ".vbs", ".website", ".ws", ".wsc", ".wsf", ".wsh",
]);
function isWindowsShellExecutable(path) {
    const extension = win32.extname(path).toLowerCase();
    return WINDOWS_SHELL_EXTENSIONS.has(extension) ||
        (process.env["PATHEXT"] ?? "").toLowerCase().split(";").filter(Boolean).includes(extension);
}
/** A string is the original click payload: open the path. */
export function decodeLocalPathRequest(value) {
    if (typeof value === "string")
        return { path: value, action: "open" };
    if (typeof value !== "object" || value === null || Array.isArray(value))
        throw new Error(mt("无效的本地路径"));
    const record = value;
    for (const key of Object.keys(record)) {
        if (key !== "path" && key !== "action")
            throw new Error(mt("无效的本地路径"));
    }
    if (record["action"] !== "open" && record["action"] !== "reveal")
        throw new Error(mt("无效的打开方式"));
    if (typeof record["path"] !== "string")
        throw new Error(mt("无效的本地路径"));
    return { path: record["path"], action: record["action"] };
}
/**
 * The renderer may request only a local, existing regular file or directory.
 * Opening an executable is refused — the system opener may run it — but
 * revealing it in the file manager does not.
 */
export async function resolveLocalPath(value, action) {
    if (typeof value !== "string" || value.length === 0 || value.length > 4_096 || INVALID_PATH_CHARACTERS.test(value)) {
        throw new Error(mt("无效的本地路径"));
    }
    const windows = process.platform === "win32";
    let path = value;
    if (/^file:/i.test(value)) {
        try {
            const url = new URL(value);
            if (url.hostname)
                throw new Error();
            path = fileURLToPath(url);
        }
        catch {
            throw new Error(mt("只支持本机 file:// 链接"));
        }
    }
    if (INVALID_PATH_CHARACTERS.test(path))
        throw new Error(mt("无效的本地路径"));
    if (!(windows ? isWindowsLocalPath(path) : isAbsolute(path)))
        throw new Error(mt("只支持绝对本地路径"));
    if (windows) {
        try {
            path = await realpath(path);
        }
        catch {
            throw new Error(mt("文件或目录不存在，或无法访问"));
        }
        if (!isWindowsLocalPath(path))
            throw new Error(mt("只支持绝对本地路径"));
    }
    let details;
    try {
        details = await stat(path);
    }
    catch {
        throw new Error(mt("文件或目录不存在，或无法访问"));
    }
    if (!details.isFile() && !details.isDirectory())
        throw new Error(mt("只支持普通文件和目录"));
    if (action === "open" && details.isFile() && (windows
        ? isWindowsShellExecutable(value) || isWindowsShellExecutable(path)
        : (details.mode & 0o111) !== 0 || path.toLowerCase().endsWith(".desktop"))) {
        throw new Error(mt("可执行文件不能通过对话链接直接打开"));
    }
    return path;
}
export async function decodeOpenLocalPath(value) {
    const request = decodeLocalPathRequest(value);
    return resolveLocalPath(request.path, request.action);
}
//# sourceMappingURL=local-path.js.map