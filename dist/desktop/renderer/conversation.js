import { parseChildResultMessage } from "../../agents/child-result.js";
import { t } from "./i18n.js";
export function isToolMessage(message) {
    return message.role === "tool" || message.role === "toolResult";
}
/** Group only consecutive work; user messages and final answers are boundaries. */
export function conversationRows(messages, offset, running, tasks = {}) {
    const rows = [];
    const dispatched = new Map((tasks.dispatched ?? []).map((task) => [task.agentId, task]));
    let process;
    const add = (entry) => {
        if (!process) {
            process = { kind: "process", key: `process:${entry.index}`, entries: [], active: false };
            rows.push(process);
        }
        process.entries.push(entry);
    };
    messages.forEach((message, relativeIndex) => {
        const index = offset + relativeIndex;
        const next = messages[relativeIndex + 1];
        if (message.role === "user" && index === 0 && tasks.brief) {
            process = undefined;
            rows.push({ kind: "brief", key: `brief:${tasks.brief.agentId}`, entry: { message, index }, agentId: tasks.brief.agentId, text: tasks.brief.objective });
            return;
        }
        const delivered = message.role === "user" ? parseChildResultMessage(message.text) : undefined;
        if (delivered) {
            // The task's own record already says it finished; its delivery is not a user turn.
            process = undefined;
            const task = dispatched.get(delivered.agentId);
            // A task with no dispatch position (or no record any more) shows where its result arrived.
            if (task?.after === undefined && !rows.some((row) => row.kind === "dispatch" && row.agentId === delivered.agentId)) {
                rows.push(task
                    ? { kind: "dispatch", key: `dispatch:${delivered.agentId}`, agentId: delivered.agentId, text: task.objective }
                    : { kind: "dispatch", key: `dispatch:${delivered.agentId}`, agentId: delivered.agentId, text: "", status: delivered.status });
            }
            return;
        }
        if (isToolMessage(message) || (message.role === "assistant" && (message.toolCalls?.length || (next && isToolMessage(next))))) {
            add({ message, index });
            return;
        }
        if (message.role === "assistant" && message.thinking) {
            add({ message: { role: message.role, text: "", thinking: message.thinking }, index });
        }
        if (message.role === "assistant" && !message.text.trim())
            return;
        process = undefined;
        rows.push({ kind: "message", key: `message:${index}`, entry: { message: { ...message, thinking: "" }, index } });
    });
    if (process)
        process.active = running;
    return placeDispatches(rows, [...dispatched.values()], offset);
}
/** Puts each dispatched task right after the row holding the message it followed. */
function placeDispatches(rows, tasks, offset) {
    if (tasks.length === 0)
        return rows;
    const placed = [...rows];
    for (const task of tasks) {
        if (placed.some((row) => row.kind === "dispatch" && row.agentId === task.agentId))
            continue;
        const row = { kind: "dispatch", key: `dispatch:${task.agentId}`, agentId: task.agentId, text: task.objective };
        const after = task.after;
        // A task recorded without its dispatch position would otherwise sit under
        // whatever comes last, live work included; the session list still has it.
        if (after === undefined)
            continue;
        // Followed history that is not loaded yet: it appears when that page is.
        if (after < offset - 1)
            continue;
        let position = placed.length;
        // Just before the loaded window (or before any message) leads it; otherwise
        // it follows the row holding that message, after records already there.
        const holder = after < offset ? -1 : placed.findIndex((candidate) => lastIndex(candidate) >= after);
        if (holder >= 0 || after < offset) {
            position = holder + 1;
            while (placed[position]?.kind === "dispatch")
                position += 1;
        }
        placed.splice(position, 0, row);
    }
    return placed;
}
function lastIndex(row) {
    if (row.kind === "process")
        return row.entries.at(-1)?.index ?? -1;
    return row.kind === "dispatch" ? -1 : row.entry.index;
}
/** The same source strings the renderer makes searchable, in display order. */
export function conversationRowText(row) {
    if (row.kind === "message")
        return row.entry.message.text;
    if (row.kind === "brief" || row.kind === "dispatch")
        return row.text;
    const results = new Map(row.entries.flatMap(({ message }) => message.toolCallId ? [[message.toolCallId, message]] : []));
    const calls = new Set(row.entries.flatMap(({ message }) => message.toolCalls?.map((call) => call.id) ?? []));
    return row.entries.flatMap(({ message }) => {
        if (isToolMessage(message) && message.toolCallId && calls.has(message.toolCallId))
            return [];
        return [message.thinking ?? "", message.text, ...(message.toolCalls?.flatMap((call) => [call.name, call.input, results.get(call.id)?.text ?? ""]) ?? [])];
    }).filter(Boolean).join("\n");
}
/** Prefer the action's target over generic byte counts; preserve full input below. */
export function toolCallSummary(call) {
    let input;
    try {
        input = JSON.parse(call.input);
    }
    catch {
        return compact(call.input);
    }
    if (!input || typeof input !== "object" || Array.isArray(input))
        return compact(call.input);
    const values = input;
    const fields = ["command", "script", "path", "file_path", "query", "url", "title", "serverId", "toolName", "action", "pattern", "objective", "agentId", "sessionId", "id"];
    const parts = fields.flatMap((field) => typeof values[field] === "string" && values[field] ? [String(values[field])] : []);
    return compact(parts.length ? parts.slice(0, 2).join(" · ") : call.input === "{}" ? t("无参数") : call.input);
}
function compact(value) {
    const line = value.replace(/\s+/g, " ").trim();
    return line.length > 160 ? `${line.slice(0, 159)}…` : line;
}
//# sourceMappingURL=conversation.js.map