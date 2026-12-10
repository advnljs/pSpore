import { isCompactionDisplayField } from "./compaction-metadata.js";
const EMPTY_SPLIT_HISTORY = "No prior history.\n\n---\n\n**Turn Context (split turn):**\n\n";
/** Work from the SDK summary without changing the saved transcript or list preview. */
export function compactionMemoryText(summary, details) {
    const text = summary.replace(/\r\n?/g, "\n").trim();
    const { body, inventory } = splitSdkInventory(text, details);
    const content = stripDisplayFields(body.startsWith(EMPTY_SPLIT_HISTORY) ? body.slice(EMPTY_SPLIT_HISTORY.length) : body).trim();
    if (!inventory)
        return content;
    const read = inventory.read.filter((path) => !mentionsFile(content, path));
    const modified = inventory.modified.filter((path) => !listedFile(content, "modified-files", path));
    return [content, fileList("read-files", read), fileList("modified-files", modified)].filter(Boolean).join("\n\n");
}
/** Keep the latest copy of each exact block in the same Markdown section. */
export function mergeCompactionMemory(previous, current) {
    const existing = previous ? splitParagraphs(`${previous}\n\n`) : [];
    const paragraphs = [...existing, ...splitParagraphs(current)];
    const latest = new Map();
    const headings = [];
    let fence;
    const keys = paragraphs.map(({ text: paragraph }, index) => {
        if (index === existing.length) {
            headings.length = 0;
            fence = undefined;
        }
        if (!fence && (paragraph === "**Turn Context (split turn):**" || paragraph === "---")) {
            headings.length = 0;
            return undefined;
        }
        let literal = fence !== undefined;
        for (const line of paragraph.split("\n")) {
            const beforeFence = fence;
            fence = updateFence(line, fence);
            if (beforeFence || fence) {
                literal = true;
                continue;
            }
            const heading = /^(#{1,6})[ \t]+(.+)$/.exec(line);
            if (!heading)
                continue;
            const level = heading[1].length;
            headings.length = level - 1;
            headings.push(heading[2].trim());
        }
        if (literal || !paragraph.trim() || /^#{1,6}[^\n]*$/.test(paragraph))
            return undefined;
        const key = JSON.stringify([headings, paragraph.trim()]);
        latest.set(key, index);
        return key;
    });
    return paragraphs.filter((_, index) => keys[index] === undefined || latest.get(keys[index]) === index)
        .map(({ text, separator }) => text + separator).join("").trim();
}
function splitParagraphs(text) {
    const pieces = text.split(/(\n(?:[ \t]*\n)+)/);
    return pieces.flatMap((part, index) => index % 2 === 0 ? [{ text: part, separator: pieces[index + 1] ?? "" }] : []);
}
function updateFence(line, current) {
    const marker = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!marker)
        return current;
    const delimiter = marker[1];
    if (!current)
        return { character: delimiter[0], length: delimiter.length };
    return delimiter[0] === current.character && delimiter.length >= current.length && !marker[2].trim() ? undefined : current;
}
function stripDisplayFields(text) {
    let fence;
    return text.split("\n").filter((line) => {
        const before = fence;
        fence = updateFence(line, fence);
        return before || fence || !isCompactionDisplayField(line);
    }).join("\n");
}
function splitSdkInventory(text, details) {
    if (typeof details !== "object" || details === null || !("readFiles" in details) || !("modifiedFiles" in details)
        || !filePaths(details.readFiles) || !filePaths(details.modifiedFiles))
        return { body: text };
    const inventory = { read: details.readFiles, modified: details.modifiedFiles };
    const suffix = [fileList("read-files", inventory.read), fileList("modified-files", inventory.modified)].filter(Boolean).join("\n\n");
    if (!suffix || !text.endsWith(`\n\n${suffix}`))
        return { body: text };
    return { body: text.slice(0, -(suffix.length + 2)), inventory };
}
function filePaths(value) {
    return Array.isArray(value) && value.every((item) => typeof item === "string" && !/[\r\n]/.test(item));
}
function fileList(tag, paths) {
    return paths.length > 0 ? `<${tag}>\n${paths.join("\n")}\n</${tag}>` : "";
}
function listedFile(text, tag, path) {
    const blocks = text.split(`<${tag}>\n`);
    return blocks.slice(1).some((block) => {
        const end = block.indexOf(`\n</${tag}>`);
        return end >= 0 && block.slice(0, end).split("\n").includes(path);
    });
}
function mentionsFile(text, path) {
    if (!path)
        return false;
    // Require a delimiter at both ends so e.g. a.js never removes a.js.bak or src/a.js.
    for (let index = text.indexOf(path); index >= 0; index = text.indexOf(path, index + path.length)) {
        const before = text.charAt(index - 1);
        const after = text.charAt(index + path.length);
        const next = text.charAt(index + path.length + 1);
        if (before && !/[\s`'"([{]/u.test(before))
            continue;
        if (!after || /[\s`'"),\]}]/u.test(after) || (/[.;:]/u.test(after) && (!next || /\s/u.test(next))))
            return true;
    }
    return false;
}
//# sourceMappingURL=compaction-memory.js.map