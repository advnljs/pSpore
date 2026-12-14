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
  /** A `group` row heads the sessions of scheduled runs; its `sessionId` is not a session. */
  kind: "main" | "agent" | "group";
  pinned?: boolean;
  /** When the session was created, for display and ordering; absent for a placeholder. */
  createdAt?: string;
  /** Set on the scheduled group's header, on its sessions and on their child tasks. */
  group?: "scheduled";
  /** On a group header: how many sessions it holds, and whether they are listed. */
  count?: number;
  expanded?: boolean;
}

export interface SessionListOptions {
  /** The scheduled group starts collapsed; the selected session stays listed either way. */
  scheduledExpanded?: boolean;
}

export const SCHEDULED_GROUP_ID = "group:scheduled";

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

export function presentSessions(
  kernel: KernelState,
  selectedSessionId: string,
  options: SessionListOptions = {},
): SessionListItem[] {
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
  // Scheduled runs gather in one group after the pinned sessions. Pinning one lifts it out.
  const isScheduled = ([, session]: (typeof roots)[number]) =>
    session?.rootSession?.scheduled !== undefined && session.rootSession.pinned !== true;
  const scheduled = roots.filter(isScheduled);
  const ordinary = roots.filter((root) => !isScheduled(root));
  if (ordinary.length === 0) ordinary.push(["main", undefined]);
  const pinnedCount = ordinary.filter(([, session]) => session?.rootSession?.pinned === true).length;

  const result: SessionListItem[] = [];
  const appendedAgents = new Set<string>();
  const appendRoot = ([id, session]: (typeof roots)[number], group?: "scheduled") => {
    result.push(rootListItem(id, session, selectedSessionId, group));
    for (const agent of agents.filter((candidate) => candidate.rootId === id)) {
      result.push({ ...agentListItem(agent, kernel, selectedSessionId), ...(group ? { group } : {}) });
      appendedAgents.add(agent.id);
    }
  };
  ordinary.slice(0, pinnedCount).forEach((root) => appendRoot(root));
  if (scheduled.length > 0) {
    const expanded = options.scheduledExpanded === true;
    result.push({
      id: SCHEDULED_GROUP_ID,
      sessionId: SCHEDULED_GROUP_ID,
      status: scheduled.some(([, session]) => session?.status === "running") ? "running" : "idle",
      depth: 0,
      selected: false,
      active: true,
      kind: "group",
      group: "scheduled",
      count: scheduled.length,
      expanded,
    });
    const holdsSelection = (id: string) => id === selectedSessionId
      || agents.some((agent) => agent.rootId === id && agent.sessionId === selectedSessionId);
    for (const root of scheduled) {
      if (expanded || holdsSelection(root[0])) appendRoot(root, "scheduled");
      else for (const agent of agents) if (agent.rootId === root[0]) appendedAgents.add(agent.id);
    }
  }
  ordinary.slice(pinnedCount).forEach((root) => appendRoot(root));
  for (const agent of agents) {
    if (appendedAgents.has(agent.id)) continue;
    result.push(agentListItem(agent, kernel, selectedSessionId));
  }
  return result;
}

function rootListItem(
  id: string,
  session: KernelState["sessions"][string] | undefined,
  selectedSessionId: string,
  group?: "scheduled",
): SessionListItem {
  const name = rootSessionName(session?.rootSession);
  const summary = (session?.compactionSummary ?? session?.firstUserText)?.replace(/\s+/g, " ").trim();
  return {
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
    ...(group ? { group } : {}),
  };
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
  // While a run works in a session, it is counted once, as the run.
  const automationSessions = new Set(runs.flatMap(({ id, sessionId, status }) =>
    [`run:${id}`, ...(sessionId && status === "running" ? [sessionId] : [])]));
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
