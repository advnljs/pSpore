export function reduceKernel(state, event) {
    switch (event.type) {
        case "indexing.status": {
            const status = structuredClone(event.status);
            const next = changed(state, { ...state, indexing: status });
            return broadcast(next, event, "indexing.status", { status, revision: next.revision }, true);
        }
        case "daemon.transition": {
            const next = changed(state, { ...state, daemon: structuredClone(event.daemon) });
            return broadcast(next, event, "daemon.state", { daemon: next.daemon, revision: next.revision }, true);
        }
        case "session.snapshot": {
            const snapshot = structuredClone(event.snapshot);
            const next = changed(state, {
                ...state,
                sessions: { ...state.sessions, [snapshot.sessionId]: snapshot },
            });
            return broadcast(next, event, "session.snapshot", { session: snapshot, revision: next.revision }, true);
        }
        case "session.closed": {
            const sessions = { ...state.sessions };
            delete sessions[event.sessionId];
            const next = changed(state, { ...state, sessions });
            return broadcast(next, event, "session.closed", { sessionId: event.sessionId, revision: next.revision }, true);
        }
        case "runtime.received": {
            const snapshot = event.snapshot ? structuredClone(event.snapshot) : undefined;
            const next = snapshot
                ? changed(state, { ...state, sessions: { ...state.sessions, [snapshot.sessionId]: snapshot } })
                : state;
            const session = snapshot === undefined
                ? undefined
                : event.publishTranscript === false ? withoutTranscript(snapshot) : snapshot;
            return broadcast(next, event, event.event.type, {
                sessionId: event.event.sessionId,
                upstreamSessionId: event.event.upstreamSessionId,
                ...event.event.payload,
                ...(snapshot ? { revision: next.revision } : {}),
                ...(session ? { session } : {}),
            }, !event.event.transient);
        }
        case "approval.requested": {
            const request = structuredClone(event.request);
            const next = changed(state, {
                ...state,
                approvals: { ...state.approvals, [request.id]: request },
            });
            return broadcast(next, event, "approval.requested", { request, revision: next.revision }, true);
        }
        case "automation.run": {
            const run = structuredClone(event.run);
            const next = changed(state, { ...state, runs: { ...state.runs, [run.id]: run } });
            return broadcast(next, event, "automation.run", { run, revision: next.revision }, true);
        }
        case "automation.jobs.changed": {
            const next = changed(state, { ...state });
            // Old desktops accept daemon.state and ignore its optional fields.
            return broadcast(next, event, "daemon.state", { daemon: next.daemon, revision: next.revision, jobsChanged: true }, true);
        }
        case "notification.created": {
            const notification = structuredClone(event.notification);
            const next = changed(state, {
                ...state,
                notifications: [...state.notifications, notification].slice(-200),
            });
            return broadcast(next, event, "notification.created", { notification, revision: next.revision }, true);
        }
        case "agent.updated": {
            const agent = structuredClone(event.agent);
            const next = changed(state, { ...state, agents: { ...state.agents, [agent.id]: agent } });
            return broadcast(next, event, "agent.updated", { agent, revision: next.revision }, true);
        }
        case "agent.deleted": {
            const { agentId, sessionId } = event;
            const agents = { ...state.agents };
            const sessions = { ...state.sessions };
            delete agents[agentId];
            delete sessions[sessionId];
            const agentMessages = state.agentMessages.filter((message) => message.senderId !== agentId && message.recipientId !== agentId);
            const next = changed(state, { ...state, agents, sessions, agentMessages });
            // Old desktops recognize session.closed and can still refresh their task list.
            return broadcast(next, event, "session.closed", { sessionId, deletedAgentId: agentId, revision: next.revision }, true);
        }
        case "agent.message": {
            const message = structuredClone(event.message);
            const next = changed(state, { ...state, agentMessages: [...state.agentMessages, message].slice(-500) });
            return broadcast(next, event, "agent.message", { message, revision: next.revision }, true);
        }
        case "mcp.health": {
            const health = structuredClone(event.health);
            const next = changed(state, { ...state, mcpServers: { ...state.mcpServers, [health.serverId]: health } });
            return broadcast(next, event, "mcp.health", { health, revision: next.revision }, true);
        }
        case "resource.health": {
            const health = structuredClone(event.health);
            const next = changed(state, { ...state, resources: { ...state.resources, [health.key]: health } });
            return broadcast(next, event, "resource.health", { health, revision: next.revision }, true);
        }
        case "approval.resolved": {
            const approvals = { ...state.approvals };
            delete approvals[event.request.id];
            const next = changed(state, { ...state, approvals });
            return broadcast(next, event, "approval.resolved", {
                approvalId: event.request.id,
                resolution: structuredClone(event.resolution),
                revision: next.revision,
            }, true);
        }
    }
}
/**
 * Session metadata without the transcript tail. Clients merge it into what they
 * already hold, so status, usage and queue stay current at constant cost.
 */
function withoutTranscript(view) {
    const { messages, messageOffset, ...metadata } = view;
    return metadata;
}
function changed(previous, next) {
    return { ...next, revision: previous.revision + 1 };
}
function broadcast(state, metadata, type, payload, durable) {
    const publicEvent = {
        id: metadata.id,
        ts: metadata.ts,
        durable,
        type,
        payload,
        ...(metadata.correlationId === undefined ? {} : { correlationId: metadata.correlationId }),
        ...(metadata.causationId === undefined ? {} : { causationId: metadata.causationId }),
    };
    return { state, effects: [{ type: "client.broadcast", event: publicEvent }] };
}
//# sourceMappingURL=reducer.js.map