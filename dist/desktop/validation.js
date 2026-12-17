import { MAX_ACTIVE_TRANSCRIPT_CHARS, MAX_ACTIVE_TRANSCRIPTS } from "../protocol/active-transcripts.js";
import { MAX_PROTOCOL_COLLECTION_ENTRIES, MAX_PROTOCOL_DEPTH, MAX_PROTOCOL_NODES, MAX_PROTOCOL_STRING_CHARS, } from "../protocol/limits.js";
/**
 * Ceilings for anything the daemon sends this process. They exist to stop a
 * broken peer from exhausting memory, not to police size: the daemon bounds its
 * own output far below them, so a frame that trips one of these is a defect
 * rather than a large session. Keeping the headroom wide matters because a
 * rejected authoritative snapshot cannot be skipped — it returns on every
 * reconnect and locks the client out for good.
 */
const MAX_DEPTH = MAX_PROTOCOL_DEPTH;
const MAX_NODES = MAX_PROTOCOL_NODES;
const MAX_STRING_LENGTH = MAX_PROTOCOL_STRING_CHARS;
const MAX_COLLECTION_ENTRIES = MAX_PROTOCOL_COLLECTION_ENTRIES;
const EVENT_TYPES = new Set([
    "daemon.state",
    "indexing.status",
    "session.snapshot",
    "session.closed",
    "session.replaced",
    "run.started",
    "run.settled",
    "transcript.item.started",
    "transcript.delta",
    "transcript.item.finished",
    "tool.started",
    "tool.updated",
    "tool.completed",
    "article.preview",
    "queue.updated",
    "compaction.started",
    "compaction.completed",
    "retry.started",
    "retry.completed",
    "runtime.error",
    "approval.requested",
    "approval.resolved",
    "automation.run",
    "notification.created",
    "agent.updated",
    "agent.message",
    "mcp.health",
    "resource.health",
]);
const RUNTIME_EVENT_TYPES = new Set([
    "session.replaced",
    "run.started",
    "run.settled",
    "transcript.item.started",
    "transcript.delta",
    "transcript.item.finished",
    "tool.started",
    "tool.updated",
    "tool.completed",
    "article.preview",
    "queue.updated",
    "compaction.started",
    "compaction.completed",
    "retry.started",
    "retry.completed",
    "runtime.error",
]);
export function validateKernelState(value) {
    assertSafeProtocolValue(value);
    return validateClonedKernelState(structuredClone(value));
}
function validateClonedKernelState(value) {
    const state = record(value, "kernel state");
    exactKeys(state, ["revision", "daemon", "sessions", "activeTranscripts", "approvals", "runs", "notifications", "agents", "agentMessages", "mcpServers", "resources", "indexing"], "kernel state", ["activeTranscripts"]);
    nonNegativeInteger(state["revision"], "kernel state.revision");
    validateDaemon(state["daemon"]);
    validateSessionCollection(state["sessions"], "kernel state.sessions");
    if (state["activeTranscripts"] !== undefined)
        validateActiveTranscripts(state["activeTranscripts"]);
    validateRecordCollection(state["approvals"], "kernel state.approvals", "id");
    validateRecordCollection(state["runs"], "kernel state.runs", "id");
    validateArrayCollection(state["notifications"], "kernel state.notifications", "id");
    validateRecordCollection(state["agents"], "kernel state.agents", "id");
    validateArrayCollection(state["agentMessages"], "kernel state.agentMessages", "id");
    validateRecordCollection(state["mcpServers"], "kernel state.mcpServers", "serverId");
    validateRecordCollection(state["resources"], "kernel state.resources", "key");
    record(state["indexing"], "kernel state.indexing");
    return state;
}
function validateActiveTranscripts(value) {
    const path = "kernel state.activeTranscripts";
    if (!Array.isArray(value) || value.length > MAX_ACTIVE_TRANSCRIPTS)
        throw new Error(`${path} must be a bounded array`);
    for (const [index, entry] of value.entries()) {
        const itemPath = `${path}[${index}]`;
        const item = record(entry, itemPath);
        exactKeys(item, ["sessionId", "itemId", "text", "thinking"], itemPath);
        identifier(item["sessionId"], `${itemPath}.sessionId`);
        identifier(item["itemId"], `${itemPath}.itemId`);
        boundedString(item["text"], `${itemPath}.text`, MAX_ACTIVE_TRANSCRIPT_CHARS, true);
        boundedString(item["thinking"], `${itemPath}.thinking`, MAX_ACTIVE_TRANSCRIPT_CHARS, true);
    }
}
export function validateServerHello(value) {
    assertSafeProtocolValue(value);
    const hello = record(structuredClone(value), "server hello");
    exactKeys(hello, ["v", "kind", "id", "protocolVersion", "instanceId", "streamId", "latestSeq", "replayFromSeq", "snapshot", "capabilities"], "server hello", ["capabilities"]);
    if (hello["v"] !== 1 || hello["kind"] !== "hello_ack" || hello["protocolVersion"] !== 1) {
        throw new Error("Server hello has an unsupported protocol version or kind");
    }
    identifier(hello["id"], "server hello.id");
    identifier(hello["instanceId"], "server hello.instanceId");
    identifier(hello["streamId"], "server hello.streamId");
    nonNegativeInteger(hello["latestSeq"], "server hello.latestSeq");
    nonNegativeInteger(hello["replayFromSeq"], "server hello.replayFromSeq");
    const capabilities = hello["capabilities"];
    if (capabilities !== undefined) {
        if (!Array.isArray(capabilities) || capabilities.length > 128)
            throw new Error("server hello.capabilities must be a bounded array");
        for (const capability of capabilities)
            identifier(capability, "server hello.capabilities");
    }
    validateClonedKernelState(hello["snapshot"]);
    return hello;
}
export function validateEventEnvelope(value) {
    assertSafeProtocolValue(value);
    const event = record(structuredClone(value), "event");
    exactKeys(event, ["v", "kind", "id", "streamId", "seq", "ts", "correlationId", "causationId", "durable", "skipped", "type", "payload"], "event", ["correlationId", "causationId", "skipped"]);
    if (event["v"] !== 1 || event["kind"] !== "event")
        throw new Error("Event has an unsupported version or kind");
    identifier(event["id"], "event.id");
    identifier(event["streamId"], "event.streamId");
    nonNegativeInteger(event["seq"], "event.seq");
    boundedString(event["ts"], "event.ts", 64);
    optionalIdentifier(event["correlationId"], "event.correlationId");
    optionalIdentifier(event["causationId"], "event.causationId");
    if (typeof event["durable"] !== "boolean")
        throw new Error("event.durable must be boolean");
    if (event["skipped"] !== undefined)
        nonNegativeInteger(event["skipped"], "event.skipped");
    const type = boundedString(event["type"], "event.type", 128);
    if (!EVENT_TYPES.has(type))
        throw new Error(`Event type is not allowlisted: ${type}`);
    const payload = record(event["payload"], "event.payload");
    if (type === "transcript.delta") {
        identifier(payload["sessionId"], "event.payload.sessionId");
        identifier(payload["itemId"], "event.payload.itemId");
        if (payload["kind"] !== "text" && payload["kind"] !== "thinking") {
            throw new Error("event.payload.kind must be text or thinking");
        }
        boundedString(payload["delta"], "event.payload.delta", MAX_STRING_LENGTH, true);
    }
    if (type === "transcript.item.started" || type === "transcript.item.finished") {
        identifier(payload["sessionId"], "event.payload.sessionId");
        validateTranscriptItem(payload["item"], "event.payload.item");
    }
    validateEventPayload(type, payload);
    return event;
}
export function validateProtocolResult(value, command) {
    if (value !== undefined)
        assertSafeProtocolValue(value);
    const result = structuredClone(value);
    if (result !== null && (command === "session.open" || command === "session.transcript")) {
        validateMessageArray(record(result, command)["messages"], `${command}.messages`);
    }
    return result;
}
export function assertSafeProtocolValue(value) {
    const counter = { value: 0 };
    visit(value, 0, counter);
}
function visit(value, depth, counter) {
    counter.value += 1;
    if (counter.value > MAX_NODES)
        throw new Error(`Protocol value exceeds ${MAX_NODES} nodes`);
    if (depth > MAX_DEPTH)
        throw new Error(`Protocol value exceeds nesting depth ${MAX_DEPTH}`);
    if (value === null || typeof value === "boolean")
        return;
    if (typeof value === "number") {
        if (!Number.isFinite(value))
            throw new Error("Protocol value contains a non-finite number");
        return;
    }
    if (typeof value === "string") {
        if (value.length > MAX_STRING_LENGTH)
            throw new Error(`Protocol string exceeds ${MAX_STRING_LENGTH} characters`);
        return;
    }
    if (Array.isArray(value)) {
        if (value.length > MAX_COLLECTION_ENTRIES)
            throw new Error("Protocol array is too large");
        for (const item of value)
            visit(item, depth + 1, counter);
        return;
    }
    if (typeof value === "object") {
        const entries = Object.entries(value);
        if (entries.length > MAX_COLLECTION_ENTRIES)
            throw new Error("Protocol object is too large");
        for (const [key, item] of entries) {
            if (key.length > 256)
                throw new Error("Protocol object key is too long");
            visit(item, depth + 1, counter);
        }
        return;
    }
    throw new Error(`Protocol value contains unsupported ${typeof value}`);
}
function validateDaemon(value) {
    const daemon = record(value, "kernel state.daemon");
    exactKeys(daemon, ["phase", "instanceId", "startedAt", "error"], "kernel state.daemon", ["instanceId", "startedAt", "error"]);
    const phase = daemon["phase"];
    if (!new Set(["starting", "ready", "degraded", "draining", "failed", "stopped"]).has(phase)) {
        throw new Error("kernel state.daemon.phase is invalid");
    }
    optionalBoundedString(daemon["instanceId"], "kernel state.daemon.instanceId", 128);
    optionalBoundedString(daemon["startedAt"], "kernel state.daemon.startedAt", 64);
    optionalBoundedString(daemon["error"], "kernel state.daemon.error", 4_096);
}
function validateRecordCollection(value, path, identityField) {
    const collection = record(value, path);
    if (Object.keys(collection).length > MAX_COLLECTION_ENTRIES)
        throw new Error(`${path} is too large`);
    for (const [key, item] of Object.entries(collection)) {
        identifier(key, `${path} key`);
        const entry = record(item, `${path}.${key}`);
        const identity = identifier(entry[identityField], `${path}.${key}.${identityField}`);
        if (identity !== key)
            throw new Error(`${path}.${key}.${identityField} must match its collection key`);
    }
}
function validateSessionCollection(value, path) {
    const collection = record(value, path);
    if (Object.keys(collection).length > MAX_COLLECTION_ENTRIES)
        throw new Error(`${path} is too large`);
    for (const [key, item] of Object.entries(collection)) {
        identifier(key, `${path} key`);
        const sessionId = validateSessionView(item, `${path}.${key}`);
        if (sessionId !== key)
            throw new Error(`${path}.${key}.sessionId must match its collection key`);
    }
}
function validateArrayCollection(value, path, identityField) {
    if (!Array.isArray(value) || value.length > MAX_COLLECTION_ENTRIES)
        throw new Error(`${path} must be a bounded array`);
    for (const [index, item] of value.entries()) {
        const entry = record(item, `${path}[${index}]`);
        identifier(entry[identityField], `${path}[${index}].${identityField}`);
    }
}
/** A broadcast session is either the full view or metadata without a tail. */
function validateSessionPayload(value, path) {
    const candidate = record(value, path);
    return candidate["messages"] === undefined
        ? validateSessionMetadata(candidate, path)
        : validateSessionView(candidate, path);
}
function validateSessionMetadata(value, path) {
    const snapshot = record(value, path);
    const sessionId = identifier(snapshot["sessionId"], `${path}.sessionId`);
    identifier(snapshot["upstreamSessionId"], `${path}.upstreamSessionId`);
    boundedString(snapshot["cwd"], `${path}.cwd`, 4_096);
    const status = snapshot["status"];
    if (status !== "idle" && status !== "running" && status !== "failed")
        throw new Error(`${path}.status is invalid`);
    nonNegativeInteger(snapshot["messageCount"], `${path}.messageCount`);
    if (snapshot["interruptedRequestCount"] !== undefined) {
        nonNegativeInteger(snapshot["interruptedRequestCount"], `${path}.interruptedRequestCount`);
    }
    if (snapshot["rootSession"] !== undefined) {
        const root = record(snapshot["rootSession"], `${path}.rootSession`);
        boundedString(root["title"], `${path}.rootSession.title`, 120);
        const source = root["titleSource"];
        if (source !== undefined && source !== "default" && source !== "user" && source !== "prompt" && source !== "compaction") {
            throw new Error(`${path}.rootSession.titleSource is invalid`);
        }
        boundedString(root["createdAt"], `${path}.rootSession.createdAt`, 64);
        boundedString(root["updatedAt"], `${path}.rootSession.updatedAt`, 64);
        if (root["pinned"] !== undefined && typeof root["pinned"] !== "boolean")
            throw new Error(`${path}.rootSession.pinned must be boolean`);
        if (root["contextWindow"] !== undefined)
            nonNegativeInteger(root["contextWindow"], `${path}.rootSession.contextWindow`);
        if (root["scheduled"] !== undefined) {
            const scheduled = record(root["scheduled"], `${path}.rootSession.scheduled`);
            boundedString(scheduled["jobId"], `${path}.rootSession.scheduled.jobId`, 128);
            boundedString(scheduled["runId"], `${path}.rootSession.scheduled.runId`, 128);
        }
    }
    if (snapshot["context"] !== undefined) {
        const context = record(snapshot["context"], `${path}.context`);
        nonNegativeInteger(context["tokens"], `${path}.context.tokens`);
        nonNegativeInteger(context["window"], `${path}.context.window`);
        if (typeof context["estimated"] !== "boolean")
            throw new Error(`${path}.context.estimated is invalid`);
        if (context["triggerTokens"] !== undefined)
            nonNegativeInteger(context["triggerTokens"], `${path}.context.triggerTokens`);
        if (context["configuredTriggerTokens"] !== undefined) {
            nonNegativeInteger(context["configuredTriggerTokens"], `${path}.context.configuredTriggerTokens`);
        }
        if (context["modelWindow"] !== undefined)
            nonNegativeInteger(context["modelWindow"], `${path}.context.modelWindow`);
    }
    optionalBoundedString(snapshot["firstUserText"], `${path}.firstUserText`, MAX_STRING_LENGTH);
    optionalBoundedString(snapshot["compactionSummary"], `${path}.compactionSummary`, 200);
    if (snapshot["retired"] !== undefined && snapshot["retired"] !== true)
        throw new Error(`${path}.retired must be true when present`);
    if (snapshot["dormant"] !== undefined && snapshot["dormant"] !== true)
        throw new Error(`${path}.dormant must be true when present`);
    const queue = record(snapshot["queue"], `${path}.queue`);
    validateStringArray(queue["steering"], `${path}.queue.steering`);
    validateStringArray(queue["followUp"], `${path}.queue.followUp`);
    if (snapshot["queueRevision"] !== undefined)
        nonNegativeInteger(snapshot["queueRevision"], `${path}.queueRevision`);
    if (snapshot["compaction"] !== undefined) {
        const compaction = record(snapshot["compaction"], `${path}.compaction`);
        identifier(compaction["id"], `${path}.compaction.id`);
        if (!["running", "succeeded", "failed", "aborted"].includes(String(compaction["status"])))
            throw new Error(`${path}.compaction.status is invalid`);
        for (const field of ["reason", "startedAt"])
            boundedString(compaction[field], `${path}.compaction.${field}`, 256);
        optionalBoundedString(compaction["completedAt"], `${path}.compaction.completedAt`, 256);
        optionalBoundedString(compaction["error"], `${path}.compaction.error`, MAX_STRING_LENGTH);
        for (const field of ["tokensBefore", "tokensAfter"]) {
            if (compaction[field] !== undefined)
                nonNegativeInteger(compaction[field], `${path}.compaction.${field}`);
        }
    }
    if (snapshot["modelRetry"] !== undefined) {
        const retry = record(snapshot["modelRetry"], `${path}.modelRetry`);
        const attempt = nonNegativeInteger(retry["attempt"], `${path}.modelRetry.attempt`);
        if (attempt === 0)
            throw new Error(`${path}.modelRetry.attempt must be positive`);
        if (retry["status"] === "retrying") {
            const maximum = nonNegativeInteger(retry["maxAttempts"], `${path}.modelRetry.maxAttempts`);
            if (attempt > maximum)
                throw new Error(`${path}.modelRetry.attempt exceeds maxAttempts`);
            nonNegativeInteger(retry["retryAt"], `${path}.modelRetry.retryAt`);
        }
        else if (retry["status"] !== "failed") {
            throw new Error(`${path}.modelRetry.status is invalid`);
        }
    }
    const usage = record(snapshot["usage"], `${path}.usage`);
    for (const field of ["input", "output", "cacheRead", "cacheWrite", "total", "costUsd"]) {
        const amount = usage[field];
        if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0)
            throw new Error(`${path}.usage.${field} is invalid`);
    }
    return sessionId;
}
function validateSessionView(value, path) {
    const snapshot = record(value, path);
    const sessionId = validateSessionMetadata(snapshot, path);
    // A view carries a bounded tail of the transcript plus where that tail sits,
    // so a client can tell "these are the newest 200 of 5000" from "this is all".
    validateMessageArray(snapshot["messages"], `${path}.messages`);
    nonNegativeInteger(snapshot["messageOffset"], `${path}.messageOffset`);
    return sessionId;
}
function validateTranscriptItem(value, path) {
    const item = record(value, path);
    identifier(item["id"], `${path}.id`);
    boundedString(item["role"], `${path}.role`, 128);
    boundedString(item["text"], `${path}.text`, MAX_STRING_LENGTH, true);
    validateMessageDetails(item, path);
    const status = item["status"];
    if (status !== "streaming" && status !== "complete" && status !== "error" && status !== "aborted") {
        throw new Error(`${path}.status is invalid`);
    }
    boundedString(item["ts"], `${path}.ts`, 64);
}
function validateMessageArray(value, path) {
    if (!Array.isArray(value) || value.length > MAX_COLLECTION_ENTRIES)
        throw new Error(`${path} must be a bounded array`);
    for (const [index, item] of value.entries()) {
        const message = record(item, `${path}[${index}]`);
        boundedString(message["role"], `${path}[${index}].role`, 128);
        boundedString(message["text"], `${path}[${index}].text`, MAX_STRING_LENGTH, true);
        validateMessageDetails(message, `${path}[${index}]`);
    }
}
function validateMessageDetails(message, path) {
    if (message["thinking"] !== undefined)
        boundedString(message["thinking"], `${path}.thinking`, MAX_STRING_LENGTH, true);
    // A pre-0.1.83 daemon may still be running after a desktop upgrade. On the
    // private clone only, omit blank tool metadata without losing message offsets.
    for (const key of ["toolCallId", "toolName"]) {
        if (message[key] !== undefined && !boundedString(message[key], `${path}.${key}`, MAX_STRING_LENGTH, true).trim()) {
            delete message[key];
        }
    }
    if (message["isError"] !== undefined && typeof message["isError"] !== "boolean")
        throw new Error(`${path}.isError is invalid`);
    if (message["toolCalls"] === undefined)
        return;
    const calls = message["toolCalls"];
    if (!Array.isArray(calls) || calls.length > MAX_COLLECTION_ENTRIES)
        throw new Error(`${path}.toolCalls is invalid`);
    const complete = calls.filter((call, index) => {
        const value = record(call, `${path}.toolCalls[${index}]`);
        const id = boundedString(value["id"], `${path}.toolCalls[${index}].id`, MAX_STRING_LENGTH, true);
        const name = boundedString(value["name"], `${path}.toolCalls[${index}].name`, MAX_STRING_LENGTH, true);
        boundedString(value["input"], `${path}.toolCalls[${index}].input`, MAX_STRING_LENGTH, true);
        return id.trim().length > 0 && name.trim().length > 0;
    });
    if (complete.length === calls.length)
        return;
    if (complete.length)
        message["toolCalls"] = complete;
    else
        delete message["toolCalls"];
}
function validateStringArray(value, path) {
    if (!Array.isArray(value) || value.length > MAX_COLLECTION_ENTRIES)
        throw new Error(`${path} must be a bounded array`);
    for (const [index, item] of value.entries())
        boundedString(item, `${path}[${index}]`, MAX_STRING_LENGTH, true);
}
function validateEventPayload(type, payload) {
    if (RUNTIME_EVENT_TYPES.has(type)) {
        identifier(payload["sessionId"], "event.payload.sessionId");
        identifier(payload["upstreamSessionId"], "event.payload.upstreamSessionId");
        if (payload["session"] !== undefined)
            validateSessionPayload(payload["session"], "event.payload.session");
        optionalRevision(payload["revision"], "event.payload.revision");
        return;
    }
    switch (type) {
        case "daemon.state":
            validateDaemon(payload["daemon"]);
            requiredRevision(payload["revision"], "event.payload.revision");
            if (payload["jobsChanged"] !== undefined && payload["jobsChanged"] !== true) {
                throw new Error("event.payload.jobsChanged must be true when provided");
            }
            return;
        case "session.snapshot":
            validateSessionView(payload["session"], "event.payload.session");
            requiredRevision(payload["revision"], "event.payload.revision");
            return;
        case "session.closed": {
            const sessionId = identifier(payload["sessionId"], "event.payload.sessionId");
            if (payload["deletedAgentId"] !== undefined) {
                const agentId = identifier(payload["deletedAgentId"], "event.payload.deletedAgentId");
                if (sessionId !== `agent:${agentId}`)
                    throw new Error("event.payload.deletedAgentId does not match sessionId");
            }
            requiredRevision(payload["revision"], "event.payload.revision");
            return;
        }
        case "approval.requested":
            validateIdentityObject(payload["request"], "event.payload.request", "id");
            requiredRevision(payload["revision"], "event.payload.revision");
            return;
        case "approval.resolved":
            identifier(payload["approvalId"], "event.payload.approvalId");
            record(payload["resolution"], "event.payload.resolution");
            requiredRevision(payload["revision"], "event.payload.revision");
            return;
        case "automation.run":
            validateIdentityObject(payload["run"], "event.payload.run", "id");
            requiredRevision(payload["revision"], "event.payload.revision");
            return;
        case "notification.created":
            validateIdentityObject(payload["notification"], "event.payload.notification", "id");
            requiredRevision(payload["revision"], "event.payload.revision");
            return;
        case "agent.updated":
            validateIdentityObject(payload["agent"], "event.payload.agent", "id");
            requiredRevision(payload["revision"], "event.payload.revision");
            return;
        case "agent.message":
            validateIdentityObject(payload["message"], "event.payload.message", "id");
            requiredRevision(payload["revision"], "event.payload.revision");
            return;
        case "mcp.health":
            validateIdentityObject(payload["health"], "event.payload.health", "serverId");
            requiredRevision(payload["revision"], "event.payload.revision");
            return;
        case "resource.health":
            validateIdentityObject(payload["health"], "event.payload.health", "key");
            requiredRevision(payload["revision"], "event.payload.revision");
    }
}
function validateIdentityObject(value, path, identityField) {
    const item = record(value, path);
    identifier(item[identityField], `${path}.${identityField}`);
}
function requiredRevision(value, path) {
    nonNegativeInteger(value, path);
}
function optionalRevision(value, path) {
    if (value !== undefined)
        requiredRevision(value, path);
}
function record(value, path) {
    if (typeof value !== "object" || value === null || Array.isArray(value))
        throw new Error(`${path} must be an object`);
    return value;
}
function exactKeys(value, keys, path, optional = []) {
    const accepted = new Set(keys);
    const optionalSet = new Set(optional);
    const unknown = Object.keys(value).filter((key) => !accepted.has(key));
    if (unknown.length > 0)
        throw new Error(`${path} contains unknown fields: ${unknown.join(", ")}`);
    for (const key of keys) {
        if (!optionalSet.has(key) && !(key in value))
            throw new Error(`${path}.${key} is required`);
    }
}
function identifier(value, path) {
    const text = boundedString(value, path, 128);
    if (/[\u0000-\u001f]/.test(text))
        throw new Error(`${path} contains control characters`);
    return text;
}
function optionalIdentifier(value, path) {
    if (value !== undefined)
        identifier(value, path);
}
function boundedString(value, path, maximum, allowEmpty = false) {
    if (typeof value !== "string" || (!allowEmpty && !value) || value.length > maximum || /\u0000/.test(value)) {
        throw new Error(`${path} must be ${allowEmpty ? "a" : "a non-empty"} bounded string`);
    }
    return value;
}
function optionalBoundedString(value, path, maximum) {
    if (value !== undefined)
        boundedString(value, path, maximum);
}
function nonNegativeInteger(value, path) {
    if (!Number.isSafeInteger(value) || Number(value) < 0)
        throw new Error(`${path} must be a non-negative safe integer`);
    return Number(value);
}
//# sourceMappingURL=validation.js.map