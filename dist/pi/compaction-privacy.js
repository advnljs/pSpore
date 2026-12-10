import { contentText } from "@earendil-works/pi-ai";
import { filterEvidenceText, filterMemoryText, MEMORY_REDACTION } from "../memory/memory-privacy.js";
/** Match the SDK's serialization boundaries without changing stored messages. */
export function filterCompactionOutput(message) {
    if (message.role === "toolResult") {
        const text = contentText(message.content, "");
        const safe = filterOutputText(text);
        return safe === text ? message : {
            ...message,
            content: [{ type: "text", text: safe }, ...message.content.filter((part) => part.type !== "text")],
        };
    }
    if (message.role !== "assistant")
        return message;
    const text = contentText(message.content);
    const thinking = message.content.flatMap((part) => part.type === "thinking" ? [part.thinking] : []).join("\n");
    const safeText = filterOutputText(text);
    const safeThinking = filterEvidenceText(thinking);
    let replaceText = safeText !== text;
    let replaceThinking = safeThinking !== thinking;
    const content = [];
    for (const part of message.content) {
        if (part.type === "text" && safeText !== text) {
            if (replaceText)
                content.push({ ...part, text: safeText });
            replaceText = false;
        }
        else if (part.type === "thinking" && safeThinking !== thinking) {
            if (replaceThinking)
                content.push({ ...part, thinking: safeThinking });
            replaceThinking = false;
        }
        else if (part.type === "toolCall") {
            content.push({ ...part, arguments: filterToolArguments(part.arguments) });
        }
        else {
            content.push(part);
        }
    }
    return { ...message, content };
}
function filterOutputText(text) {
    // Tool output often arrives as one dense JSON line. Preserve unrelated
    // fields rather than treating that whole line as a single assignment.
    if (/^\s*[[{]/u.test(text)) {
        try {
            const data = JSON.parse(text);
            const projected = JSON.stringify(data, filterJsonFields);
            return projected === JSON.stringify(data) ? text : projected;
        }
        catch {
            // Malformed JSON is still visible text and uses the normal filter.
        }
    }
    return filterEvidenceText(text);
}
function filterToolArguments(value) {
    try {
        return JSON.parse(JSON.stringify(value, filterJsonFields));
    }
    catch {
        // Preserve the call and its pairing if the arguments cannot be serialized.
        return {};
    }
}
function filterJsonFields(_name, value) {
    if (typeof value === "string")
        return filterEvidenceText(value);
    if (!value || typeof value !== "object" || Array.isArray(value))
        return value;
    return Object.fromEntries(Object.entries(value).flatMap(([key, field]) => {
        if (filterMemoryText(key) !== key)
            return [];
        const label = `${key.trim()}: ""`;
        return [[key, filterMemoryText(label) === label ? field : MEMORY_REDACTION]];
    }));
}
//# sourceMappingURL=compaction-privacy.js.map