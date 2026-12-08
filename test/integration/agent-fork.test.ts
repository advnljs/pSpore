import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import type { AgentRecord } from "../../src/agents/types.js";
import { PsporeDaemon } from "../../src/daemon/daemon.js";
import type { KernelState } from "../../src/kernel/state.js";
import { ProtocolClient } from "../../src/protocol/client.js";
import { articleApi, finishCompletion, finishTool, textChunk, toolChunk, waitFor } from "../fixtures/article-api.js";

const FORK_DIRECTIVE = "You are a child task forked from the conversation above.";
const PENDING_RESULT = "Still pending in the parent conversation when this child task was forked from it.";

type Api = Awaited<ReturnType<typeof articleApi>>;

/** Pairs each paused response with the request that opened it; the fixture serves both in arrival order. */
function exchanges(api: Api) {
  let served = 0;
  return async () => {
    const response = await api.next();
    return { response, request: JSON.stringify(api.requests[served++]?.["messages"]) };
  };
}

async function withDaemon(
  name: string,
  run: (context: { api: Api; daemon: PsporeDaemon; client: ProtocolClient; workspace: string }) => Promise<void>,
): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), `pspore-agent-fork-${name}-`));
  const api = await articleApi();
  let daemon: PsporeDaemon | undefined;
  let client: ProtocolClient | undefined;
  try {
    const paths = await api.configure(home);
    daemon = await PsporeDaemon.start({ home });
    client = new ProtocolClient({ socketPath: paths.socket, clientId: `agent-fork-${name}` });
    await client.connect();
    await run({ api, daemon, client, workspace: paths.workspace });
    assert.deepEqual(api.errors, []);
  } finally {
    await client?.close().catch(() => undefined);
    await api.close();
    await daemon?.stop();
    await rm(home, { recursive: true, force: true });
  }
}

test("a child task a person starts forks the conversation, stays readable on its own, and leaves the parent alone", { timeout: 30_000 }, async () => {
  await withDaemon("command", async ({ api, daemon, client }) => {
    const next = exchanges(api);
    const snapshot = () => daemon.kernel.snapshot();
    await client.command("session.prompt", { text: "Draft the release plan with codename AURORA." }, { sessionId: "main" });
    reply((await next()).response, "Plan drafted: AURORA ships Friday.");
    await waitFor(() => snapshot().sessions["main"]?.status === "idle" &&
      snapshot().sessions["main"]?.messages.at(-1)?.text === "Plan drafted: AURORA ships Friday.", "parent turn");

    // The parent already reported 34 output tokens; a fork that counted them would exceed this budget.
    const child = await client.command<AgentRecord>("agent.spawn", {
      parentId: "main", objective: "List the risks in the AURORA plan.", workspaceMode: "shared-read",
      budget: { maxTurns: 4, maxToolCalls: 6, maxInputTokens: 10_000, maxOutputTokens: 40, maxChildren: 0 },
    });
    const forked = await next();
    assert.match(forked.request, /Draft the release plan with codename AURORA\./);
    assert.match(forked.request, /Plan drafted: AURORA ships Friday\./);
    assert.ok(forked.request.includes(FORK_DIRECTIVE));
    assert.match(forked.request, /List the risks in the AURORA plan\./);
    const childFile = snapshot().sessions[child.sessionId]?.sessionFile;
    const parentFile = snapshot().sessions["main"]?.sessionFile;
    assert.ok(childFile && parentFile && childFile !== parentFile);
    assert.equal(child.origin, "user");
    assert.equal(child.parentMessageCount, 2);
    reply(forked.response, "AURORA risk: the Friday date has no buffer.");

    // The finished task keeps a read-only view of its own work; the inherited plan is context, not transcript.
    await waitFor(() => snapshot().agents[child.id]?.status === "succeeded" && snapshot().sessions[child.sessionId]?.retired === true,
      "child finished and kept readable");
    const state = await client.command<KernelState>("status.get", {});
    const view = state.sessions[child.sessionId];
    assert.equal(view?.status, "idle");
    assert.equal(view?.messageOffset, 0);
    assert.deepEqual(view?.messages.map((message) => message.role), ["user", "assistant"]);
    assert.match(view?.messages[0]?.text ?? "", /Your objective:\nList the risks in the AURORA plan\./);
    assert.equal(view?.messages[1]?.text, "AURORA risk: the Friday date has no buffer.");
    assert.ok(view?.messages.every((message) => !message.text.includes("Plan drafted")));
    const finished = state.agents[child.id];
    assert.equal(finished?.result?.summary, "AURORA risk: the Friday date has no buffer.");
    assert.equal(finished?.result?.usage.output, 34);
    // A person reads their own task; nothing wakes the parent with its result.
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(api.requests.length, 2);
    assert.equal(snapshot().sessions["main"]?.messages.at(-1)?.text, "Plan drafted: AURORA ships Friday.");
    assert.ok(snapshot().sessions["main"]?.messages.every((message) => !message.text.includes("AURORA risk")));
    const [header] = (await readFile(childFile, "utf8")).split("\n");
    assert.equal(JSON.parse(header ?? "{}").parentSession, parentFile);
    assert.doesNotMatch(await readFile(parentFile, "utf8"), /You are a child task forked/);
  });
});

test("agent_spawn forks the parent mid-turn and the child sees a placeholder for the pending call", { timeout: 30_000 }, async () => {
  await withDaemon("tool", async ({ api, daemon, client }) => {
    const next = exchanges(api);
    const snapshot = () => daemon.kernel.snapshot();
    await client.command("session.prompt", { text: "Split the AURORA review into a child task." }, { sessionId: "main" });
    const call = (await next()).response;
    toolChunk(call, "call_spawn", JSON.stringify({
      objective: "Review AURORA for blockers.", cwd: ".", workspaceMode: "shared-read",
      budget: { maxTurns: 4, maxToolCalls: 6, maxInputTokens: 10_000, maxOutputTokens: 2_000, maxChildren: 0 },
    }), true, "agent_spawn");
    finishTool(call);
    await waitFor(() => Object.values(snapshot().approvals).some((approval) => approval.capability === "agent.spawn"), "spawn approval");
    const approval = Object.values(snapshot().approvals).find((pending) => pending.capability === "agent.spawn");
    assert.ok(approval);
    await client.command("approval.resolve", { approvalId: approval.id, approved: true, scope: "once" });

    // The child's first request and the parent's continuation race; tell them apart by content.
    const pair = [await next(), await next()];
    const forked = pair.find((exchange) => exchange.request.includes(FORK_DIRECTIVE));
    const parent = pair.find((exchange) => exchange !== forked);
    assert.ok(forked && parent);
    assert.match(forked.request, /Split the AURORA review into a child task\./);
    assert.match(forked.request, /"name":"agent_spawn"/);
    assert.ok(forked.request.includes(PENDING_RESULT));
    assert.match(forked.request, /Review AURORA for blockers\./);
    assert.ok(!parent.request.includes(FORK_DIRECTIVE));
    assert.ok(!parent.request.includes(PENDING_RESULT));
    const childId = Object.values(snapshot().agents).find((agent) => agent.objective === "Review AURORA for blockers.")?.id;
    assert.ok(childId);

    reply(parent.response, "The review is running in a child task.");
    reply(forked.response, "AURORA review: no blockers.");
    assert.equal(snapshot().agents[childId]?.origin, "agent");
    const delivered = await next();
    assert.match(delivered.request, /AURORA review: no blockers\./);
    assert.ok(delivered.request.includes(`<child-task-result id=\\"${childId}\\" status=\\"succeeded\\">`));
    reply(delivered.response, "The child found no blockers.");
    await waitFor(() => snapshot().agents[childId]?.status === "succeeded" &&
      snapshot().sessions["main"]?.messages.at(-1)?.text === "The child found no blockers.", "fork result delivered");
    assert.equal(snapshot().agents[childId]?.result?.summary, "AURORA review: no blockers.");
  });
});

function reply(response: ServerResponse, text: string): void {
  textChunk(response, text);
  finishCompletion(response);
}
