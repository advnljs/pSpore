import type { KernelState } from "../kernel/state.js";

/** Desktop restarts must leave existing work alone, even in a hidden session. */
export function agentBusyForUpgrade(state: KernelState): boolean {
  return (state.daemon.phase !== "ready" && state.daemon.phase !== "degraded")
    || Object.values(state.sessions).some((session) => session.status === "running"
      || session.compaction?.status === "running"
      || session.queue.steering.length > 0
      || session.queue.followUp.length > 0)
    || Object.values(state.runs).some(({ status }) => status === "queued" || status === "running")
    || Object.values(state.agents).some(({ status }) => status === "queued" || status === "running")
    || Object.keys(state.approvals).length > 0;
}
