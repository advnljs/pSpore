import type { KernelState } from "../../kernel/state.js";
import type { AgentRecord } from "../../agents/types.js";
import type { RootSessionMetadata } from "../../domain/runtime.js";

export interface SessionListItem {
  id: string;
  sessionId: string;
  name?: string;
  summary?: string;
  status: string;
  depth: number;
  selected: boolean;
  active: boolean;
  kind: "main" | "agent";
  pinned?: boolean;
  /** When the session was created, for display and ordering; absent for a placeholder. */
  createdAt?: string;
}

export interface KernelMetrics {
  sessions: number;
  runningSessions: number;
  runningTasks: number;
  pendingApprovals: number;
  runs: number;
  activeRuns: number;
  readyMcpServers: number;
  mcpServers: number;
  activeResources: number;
  resources: number;
}

export type ComposerMode = "auto" | "prompt" | "steer" | "follow_up";
export type ConversationIntent =
  | { target: "main"; sessionId: string; text: string; mode: ComposerMode }
  | { target: "agent"; agentId: string; sessionId: string; text: string; mode: "next" | "steer" | "follow_up" };

export function presentSessions(kernel: KernelState, selectedSessionId: string): SessionListItem[] {
  const agents = Object.values(kernel.agents).sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  const agentSessionIds = new Set(agents.map((agent) => agent.sessionId));
  // Pinned roots come first. Within each group, recent sessions are easiest to find.
  const roots: Array<[string, KernelState["sessions"][string] | undefined]> = Object.entries(kernel.sessions)
    .filter(([id, session]) => session.rootSession || (!agentSessionIds.has(id) && !id.startsWith("agent:") && !id.startsWith("run:")))
    .sort(([leftId, left], [rightId, right]) => {
      const pinOrder = Number(right?.rootSession?.pinned === true) - Number(left?.rootSession?.pinned === true);
      if (pinOrder !== 0) return pinOrder;
      // A session with no catalog record has no creation time; it sorts last
      // rather than jumping to the top of a descending order.
      const leftAt = left?.rootSession?.createdAt ?? "";
      const rightAt = right?.rootSession?.createdAt ?? "";
      if (leftAt !== rightAt) return leftAt === "" ? 1 : rightAt === "" ? -1 : rightAt.localeCompare(leftAt);
      return leftId.localeCompare(rightId);
    });
  if (roots.length === 0) roots.push(["main", undefined]);

  const result: SessionListItem[] = [];
  const appendedAgents = new Set<string>();
  for (const [id, session] of roots) {
    const name = rootSessionName(session?.rootSession);
    const summary = (session?.compactionSummary ?? session?.firstUserText)?.replace(/\s+/g, " ").trim();
    result.push({
      id,
      sessionId: id,
      ...(name ? { name } : {}),
      ...(summary ? { summary } : {}),
      status: session?.status ?? "idle",
      depth: 0,
      selected: selectedSessionId === id,
      active: true,
      kind: "main",
      ...(session?.rootSession?.pinned ? { pinned: true } : {}),
      ...(session?.rootSession?.createdAt === undefined ? {} : { createdAt: session.rootSession.createdAt }),
    });
    for (const agent of agents.filter((candidate) => candidate.rootId === id)) {
      result.push(agentListItem(agent, kernel, selectedSessionId));
      appendedAgents.add(agent.id);
    }
  }
  for (const agent of agents) {
    if (appendedAgents.has(agent.id)) continue;
    result.push(agentListItem(agent, kernel, selectedSessionId));
  }
  return result;
}

function agentListItem(agent: AgentRecord, kernel: KernelState, selectedSessionId: string): SessionListItem {
    const session = kernel.sessions[agent.sessionId];
    return {
      id: agent.id,
      sessionId: agent.sessionId,
      ...(agent.objective ? { summary: agent.objective } : {}),
      status: agent.status,
      depth: Math.min(agent.depth, 5),
      selected: selectedSessionId === agent.sessionId,
      active: Boolean(session),
      kind: "agent",
    };
}

export function kernelMetrics(kernel: KernelState): KernelMetrics {
  const sessions = Object.values(kernel.sessions);
  const agents = Object.values(kernel.agents);
  const runs = Object.values(kernel.runs);
  const childSessions = new Set(agents.map(({ sessionId }) => sessionId));
  const automationSessions = new Set(runs.map(({ id }) => `run:${id}`));
  // The child and automation runtime views belong to their execution records.
  const runningRoots = sessions.filter((session) => {
    const { sessionId } = session;
    const root = session.rootSession || (!sessionId.startsWith("agent:") && !sessionId.startsWith("run:"));
    return root && !childSessions.has(sessionId) && !automationSessions.has(sessionId)
      && (session.status === "running" || session.compaction?.status === "running");
  }).length;
  const mcpServers = Object.values(kernel.mcpServers);
  const resources = Object.values(kernel.resources);
  return {
    sessions: sessions.length,
    runningSessions: sessions.filter((session) => session.status === "running").length,
    runningTasks: runningRoots + agents.filter(({ status }) => status === "running").length
      + runs.filter(({ status }) => status === "running").length,
    pendingApprovals: Object.keys(kernel.approvals).length,
    runs: runs.length,
    activeRuns: runs.filter((run) => run.status === "queued" || run.status === "running").length,
    readyMcpServers: mcpServers.filter((server) => server.status === "ready").length,
    mcpServers: mcpServers.length,
    activeResources: resources.filter((resource) => resource.status === "active" || resource.status === "ready").length,
    resources: resources.length,
  };
}

export function selectedAgent(kernel: KernelState, selectedSessionId: string): AgentRecord | undefined {
  return Object.values(kernel.agents).find((agent) => agent.sessionId === selectedSessionId);
}

export function conversationIntent(
  kernel: KernelState,
  selectedSessionId: string,
  text: string,
  mode: ComposerMode,
): ConversationIntent {
  const agent = selectedAgent(kernel, selectedSessionId);
  if (agent) {
    return {
      target: "agent",
      agentId: agent.id,
      sessionId: agent.sessionId,
      text,
      mode: mode === "auto" || mode === "prompt" ? "next" : mode,
    };
  }
  const sessionId = kernel.sessions[selectedSessionId] ? selectedSessionId : "main";
  return { target: "main", sessionId, text, mode };
}

export function rootSessionName(root: RootSessionMetadata | undefined): string | undefined {
  if (root?.titleSource === "default" || root?.titleSource === "prompt") return undefined;
  // Old Daemons did not send a source. Honor the title they supplied.
  return root?.title;
}

export function terminalAgentStatus(value: string): boolean {
  return value === "succeeded" || value === "failed" || value === "cancelled" || value === "budget_exhausted";
}

export function shortId(value: string): string {
  return value.length > 15 ? `${value.slice(0, 7)}…${value.slice(-5)}` : value;
}

export function formatTokens(value: number): string {
  return value >= 1_000 ? `${(value / 1_000).toFixed(value >= 10_000 ? 0 : 1)}k` : String(value);
}

export function formatBytes(value: number): string {
  if (value >= 1_048_576) return `${(value / 1_048_576).toFixed(1)} MB`;
  if (value >= 1_024) return `${(value / 1_024).toFixed(1)} KB`;
  return `${value} B`;
}

/**
 * A timestamp for a list row, where the column is narrow and the reader mostly
 * wants to know "how recent". Today shows the time, this year the date, and
 * anything older the year as well, so no two rows are ambiguous.
 */
export function listTime(value: string, now: Date = new Date()): string {
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return "";
  const sameDay = date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate();
  if (sameDay) return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const day = `${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  return date.getFullYear() === now.getFullYear() ? day : `${date.getFullYear()}-${day}`;
}

export function clockTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? value.slice(0, 8) : date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
