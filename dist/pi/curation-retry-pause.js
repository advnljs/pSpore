import { createHash } from "node:crypto";
import { PATCH_VALUE_UNVERIFIED } from "../memory/curated-memory-patch.js";
import { ENTRY_ID_PATTERN } from "../memory/memory-service.js";
import { prepareCurateParameters } from "../memory/memory-tools.js";
const CURATE_TOOL = "memory_curate";
const REPEATED_FAILURE_LIMIT = 3;
const ENTRY_ID = new RegExp(ENTRY_ID_PATTERN);
const MAX_PROPOSAL_CHARACTERS = 128_000;
const STALE_REVISION = /^Memory conflict: current SHA-256 is ([a-f0-9]{64})\. Read MEMORY\.md again\.$/;
const BATCH_REJECTION_HEADER = "Nothing was saved for this batch. Correct the listed fields and retry the same batch.\n";
const BATCH_ISSUE = /^entries\[(\d{1,2})\](\.(?:edits(?:\[\d{1,2}\]\.(?:before|after))?|fact|supplement|wholeEntryInstruction)) (.+)$/;
const DETERMINISTIC_EDIT_FAILURES = [
    "Each patch must identify one exact old fragment.",
    "Patch preserves the saved sources.",
    "A whole replacement could discard other saved facts.",
    "Copy each changed value from the current user's own words.",
    PATCH_VALUE_UNVERIFIED,
    "A supplement must be a complete statement with its scope.",
    "Supply concise, single-line patch text copied from the current user,",
    "Use separate exact fragments to edit different parts of an entry.",
    "Old fragments in one patch must not overlap.",
    "A patch must preserve part of the existing fact.",
];
const PAUSED_NOTICE = "No global memory change succeeded in these attempts. memory_curate is unavailable for this response. "
    + "Continue other parts of the request with the remaining tools. If the correction remains unsaved, tell the user.";
const RETRY_NOTICE = "The same proposed memory edit was rejected again. Use the failure detail to change the rejected part before retrying.";
/** Intervene once per direct user request when a verified correction failure repeats. */
export function installCurationRetryPause(session, currentUserCommand) {
    if (!session.getActiveToolNames().includes(CURATE_TOOL))
        return;
    const agent = session.agent;
    const prepare = agent.prepareNextTurnWithContext;
    let command;
    let lastFailure;
    let failures = 0;
    let intervened = false;
    let restore;
    agent.subscribe((event) => {
        // Pi injects queued user messages after it builds the next-turn snapshot.
        // Restore that snapshot before a newly injected request reaches the model.
        if (event.type === "message_start" && event.message.role === "user") {
            restore?.();
            restore = undefined;
            failures = 0;
            lastFailure = undefined;
            intervened = false;
        }
        else if (event.type === "agent_end") {
            restore?.();
            restore = undefined;
        }
    });
    agent.prepareNextTurnWithContext = async (turn, signal) => {
        restore?.();
        restore = undefined;
        const next = await prepare?.(turn, signal);
        const active = currentUserCommand();
        if (active !== command) {
            command = active;
            failures = 0;
            intervened = false;
        }
        if (!active || intervened || signal?.aborted)
            return next;
        const failed = failedCurationAttempt(turn);
        if (!failed || failed.key !== lastFailure)
            failures = 0;
        lastFailure = failed?.key;
        if (!failed || ++failures < REPEATED_FAILURE_LIMIT)
            return next;
        const context = next?.context ?? turn.context;
        const originalTools = context.tools;
        if (!originalTools?.some(({ name }) => name === CURATE_TOOL))
            return next;
        const index = context.messages.findLastIndex((message) => message.role === "toolResult" && message.toolName === CURATE_TOOL);
        const original = context.messages[index];
        if (original?.role !== "toolResult" || !original.isError)
            return next;
        const tools = failed.pause ? originalTools.filter(({ name }) => name !== CURATE_TOOL) : originalTools;
        const messages = context.messages.slice();
        const notice = failed.pause ? PAUSED_NOTICE : RETRY_NOTICE;
        messages[index] = { ...original, content: [...original.content, { type: "text", text: notice }] };
        intervened = true;
        restore = () => {
            if (failed.pause)
                tools.splice(0, tools.length, ...originalTools);
            messages[index] = original;
        };
        return { ...next, context: { ...context, tools, messages } };
    };
}
function failedCurationAttempt({ message, toolResults }) {
    if (!toolResults[0]?.isError || toolResults[0].toolName !== CURATE_TOOL)
        return undefined;
    const calls = message.content.filter((part) => part.type === "toolCall");
    if (calls.length !== toolResults.length)
        return undefined;
    let failure;
    for (const [index, call] of calls.entries()) {
        const result = toolResults[index];
        if (call.name !== CURATE_TOOL || result?.toolCallId !== call.id || !result.isError)
            return undefined;
        const current = curationFailure(call.arguments, result.content);
        if (!current || (failure !== undefined && current.key !== failure.key))
            return undefined;
        failure = current;
    }
    return failure;
}
function curationFailure(input, content) {
    const entries = input["entries"];
    if (!Array.isArray(entries) || !entries.length || entries.length > 50)
        return undefined;
    const targets = [];
    for (const item of entries) {
        if (!item || typeof item !== "object" || !("entryId" in item))
            return undefined;
        if (typeof item.entryId !== "string" || !ENTRY_ID.test(item.entryId))
            return undefined;
        if (!("operation" in item)
            || (item.operation !== "replace" && item.operation !== "patch" && item.operation !== "remove"))
            return undefined;
        targets.push(item.entryId);
    }
    if (new Set(targets).size !== targets.length || content.length !== 1 || content[0]?.type !== "text")
        return undefined;
    const error = content[0].text;
    if (!error || error.length > 2_048)
        return undefined;
    const revision = input["expectedSha256"];
    const currentRevision = STALE_REVISION.exec(error)?.[1];
    if (currentRevision && typeof revision === "string" && ENTRY_ID.test(revision) && revision !== currentRevision) {
        return { key: digest([targets.sort(), "stale", currentRevision]), pause: true };
    }
    if ((typeof revision !== "string" || !ENTRY_ID.test(revision)) && error.startsWith("Invalid memory_curate parameters.")) {
        return { key: digest([targets.sort(), "revision-format"]), pause: true };
    }
    const issues = curationIssues(error, targets);
    if (!issues)
        return undefined;
    try {
        const prepared = prepareCurateParameters(input);
        if ("fact" in prepared)
            return undefined;
        let remaining = MAX_PROPOSAL_CHARACTERS;
        const operations = [];
        for (const entry of prepared.entries) {
            const edits = entry.edits?.map(({ before, after }) => [before, after]) ?? [];
            const text = [entry.fact, entry.wholeEntryInstruction, entry.supplement, ...(entry.sources ?? []), ...edits.flat()];
            remaining -= text.reduce((length, value) => length + (value?.length ?? 0), 0);
            if (remaining < 0)
                return undefined;
            operations.push([entry.entryId, entry.operation, entry.fact, entry.sources, entry.replaceSources,
                entry.wholeEntryInstruction, edits, entry.supplement]);
        }
        operations.sort(([left], [right]) => left.localeCompare(right));
        return { key: digest([prepared.expectedSha256, operations, issues]), pause: false };
    }
    catch {
        // An unclassified or ambiguous attempt should stay available.
        return undefined;
    }
}
function curationIssues(error, targets) {
    const knownReason = (detail) => DETERMINISTIC_EDIT_FAILURES.find((prefix) => detail.startsWith(prefix));
    if (!error.startsWith(BATCH_REJECTION_HEADER)) {
        const reason = knownReason(error);
        return reason ? [reason] : undefined;
    }
    const issues = [];
    for (const line of error.slice(BATCH_REJECTION_HEADER.length).split("\n")) {
        const match = BATCH_ISSUE.exec(line);
        if (!match)
            return undefined;
        const target = targets[Number(match[1])];
        const reason = knownReason(match[3]);
        if (!target || !reason)
            return undefined;
        // Store the real entry ID and field. Reordering otherwise identical requests
        // can move that field's index, or expose a different rejected entry.
        issues.push(target + match[2] + " " + reason);
    }
    return issues.sort();
}
function digest(fields) {
    return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}
//# sourceMappingURL=curation-retry-pause.js.map