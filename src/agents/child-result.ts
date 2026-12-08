import type { AgentResult } from "./types.js";

/** Longest message the agent mailbox carries. */
export const MAX_AGENT_MESSAGE_CHARS = 8_000;

const OPENING = /^<child-task-result id="([A-Za-z0-9][A-Za-z0-9._-]{0,127})" status="(succeeded|failed|cancelled|budget_exhausted)">\n/;
const CLOSING = "\n</child-task-result>";
const SHORTENED = "\n[Shortened. agent_join returns the full result.]";

export interface ChildResultReference {
  agentId: string;
  status: AgentResult["status"];
}

/**
 * The message that hands a finished child task's result to the agent that
 * started it. The tag names the task, so a client can show the delivery as a
 * link to the child rather than as text the user wrote.
 */
export function childResultMessage(agentId: string, result: AgentResult): string {
  const opening = `<child-task-result id="${agentId}" status="${result.status}">\n`;
  const whole = opening + JSON.stringify(result) + CLOSING;
  if (whole.length <= MAX_AGENT_MESSAGE_CHARS) return whole;
  // A long final reply must not cost the parent the whole delivery.
  const rest = JSON.stringify({ ...result, summary: "" }).length + opening.length + CLOSING.length + SHORTENED.length;
  let summary = result.summary.slice(0, Math.max(0, MAX_AGENT_MESSAGE_CHARS - rest));
  // JSON escaping can make the shortened summary longer than its own length.
  for (;;) {
    const candidate = opening + JSON.stringify({ ...result, summary: summary + SHORTENED }) + CLOSING;
    if (candidate.length <= MAX_AGENT_MESSAGE_CHARS || summary.length === 0) return candidate;
    summary = summary.slice(0, Math.max(0, summary.length - (candidate.length - MAX_AGENT_MESSAGE_CHARS)));
  }
}

/** Recognizes a delivered child result by its opening tag; the body may arrive cut. */
export function parseChildResultMessage(text: string): ChildResultReference | undefined {
  const match = OPENING.exec(text);
  const agentId = match?.[1];
  const status = match?.[2] as AgentResult["status"] | undefined;
  return agentId && status ? { agentId, status } : undefined;
}
