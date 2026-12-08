import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rename, rm, symlink, unlink, writeFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import type { AgentDeletion, AgentRecord } from "../../src/agents/types.js";
import { PsporeDaemon } from "../../src/daemon/daemon.js";
import { validateEventEnvelope } from "../../src/desktop/validation.js";
import type { KernelState } from "../../src/kernel/state.js";
import { ProtocolClient } from "../../src/protocol/client.js";
import type { EventEnvelope } from "../../src/protocol/schema.js";
import { articleApi, finishCompletion, finishTool, textChunk, waitFor } from "../fixtures/article-api.js";

test("deletes one completed Pi child across clients, retaining parent and sibling transcripts", { timeout: 35_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "pspore-agent-delete-"));
  const api = await articleApi();
  let daemon: PsporeDaemon | undefined;
  let client: ProtocolClient | undefined;
  let observer: ProtocolClient | undefined;
  try {
    const paths = await api.configure(home);
    await writeFile(join(paths.workspace, "child-input.txt"), "Synthetic input for the sibling.");
    const running = daemon = await PsporeDaemon.start({ home });
    const control = client = new ProtocolClient({ socketPath: paths.socket, clientId: "delete-controller" });
    const peer = observer = new ProtocolClient({ socketPath: paths.socket, clientId: "delete-observer" });
    await Promise.all([control.connect(), peer.connect()]);
    const deletedEvents: EventEnvelope[] = [];
    peer.subscribe((event) => {
      const payload = event.payload;
      if (event.type === "session.closed" && payload && typeof payload === "object" && "deletedAgentId" in payload) {
        deletedEvents.push(validateEventEnvelope(event));
      }
    });

    const snapshot = () => running.kernel.snapshot();
    const status = (connected: ProtocolClient) => connected.command<KernelState>("status.get", {});
    const spawn = (objective: string) => control.command<AgentRecord>("agent.spawn", {
      parentId: "main", objective, workspaceMode: "shared-read",
      budget: { maxTurns: 4, maxToolCalls: 6, maxInputTokens: 10_000, maxOutputTokens: 2_000, maxChildren: 0 },
    });
    await control.command("session.prompt", { text: "Coordinate two independent synthetic tasks." }, { sessionId: "main" });
    reply(await api.next(), "Ready to coordinate the tasks.");
    await waitFor(() => snapshot().sessions["main"]?.messages.at(-1)?.text === "Ready to coordinate the tasks.", "initial parent turn");

    const first = await spawn("Prepare the target task's synthetic report.");
    const firstResponse = await api.next();
    const second = await spawn("Read child-input.txt for the independent task.");
    readFileCall(await api.next());
    const secondContinuation = await api.next();
    const secondFile = snapshot().sessions[second.sessionId]?.sessionFile;
    assert.ok(secondFile);
    await access(secondFile);
    assert.equal(snapshot().agents[second.id]?.status, "running");

    await assert.rejects(control.command("agent.delete", { agentId: "main" }), { code: "agent_not_found" });
    await assert.rejects(control.command("agent.delete", { agentId: first.id }), { code: "agent_active" });
    assert.equal((await status(peer)).agents[first.id]?.status, "running");

    const firstFile = snapshot().sessions[first.sessionId]?.sessionFile;
    const mainFile = snapshot().sessions["main"]?.sessionFile;
    assert.ok(firstFile && mainFile);
    reply(firstResponse, "Target child returned its synthetic report.");
    const parentContinuation = await api.next();
    assert.match(JSON.stringify(api.requests.at(-1)?.["messages"]), /Target child returned its synthetic report/);
    reply(parentContinuation, "The target report is included in the parent result.");
    await waitFor(() => snapshot().agents[first.id]?.status === "succeeded" && !snapshot().sessions[first.sessionId] &&
      snapshot().sessions["main"]?.messages.at(-1)?.text === "The target report is included in the parent result.", "child retired and its result delivered");

    for (const connected of [control, peer]) {
      const state = await status(connected);
      assert.equal(state.agents[first.id]?.result?.summary, "Target child returned its synthetic report.");
      assert.equal(state.agents[second.id]?.status, "running");
    }
    const parentBytes = await readFile(mainFile);
    const siblingBytes = await readFile(secondFile);

    if (process.platform !== "win32") {
      const moved = firstFile + ".moved";
      await rename(firstFile, moved);
      await symlink(mainFile, firstFile);
      try {
        await assert.rejects(control.command("agent.delete", { agentId: first.id }), /transcript no longer matches/);
        assert.ok((await status(peer)).agents[first.id]);
        assert.deepEqual(await readFile(mainFile), parentBytes);
      } finally {
        await unlink(firstFile);
        await rename(moved, firstFile);
      }
    }

    const deletion = await control.command<AgentDeletion>("agent.delete", { agentId: first.id });
    assert.deepEqual(deletion, { deleted: true, agentId: first.id, sessionId: first.sessionId });
    await waitFor(() => deletedEvents.length === 1, "peer deletion event");
    assert.equal(deletedEvents[0]?.durable, true);
    assert.partialDeepStrictEqual(deletedEvents[0]?.payload, { deletedAgentId: first.id, sessionId: first.sessionId });
    for (const connected of [control, peer]) {
      const state = await status(connected);
      assert.equal(state.agents[first.id], undefined);
      assert.equal(state.agents[second.id]?.status, "running");
      assert.ok(state.sessions["main"]?.messages.some((message) => message.text.includes("Target child returned its synthetic report.")));
    }
    await assert.rejects(access(firstFile), { code: "ENOENT" });
    assert.deepEqual(await readFile(mainFile), parentBytes);
    assert.deepEqual(await readFile(secondFile), siblingBytes);

    reply(secondContinuation, "The sibling finished its independent work.");
    const siblingReport = await api.next();
    assert.match(JSON.stringify(api.requests.at(-1)?.["messages"]), /sibling finished its independent work/);
    reply(siblingReport, "Both tasks have been handled.");
    await waitFor(() => snapshot().agents[second.id]?.status === "succeeded" && !snapshot().sessions[second.sessionId] &&
      snapshot().sessions["main"]?.messages.at(-1)?.text === "Both tasks have been handled.", "sibling result delivered");
    await control.close();
    client = undefined;
    await peer.close();
    observer = undefined;
    await running.stop();

    daemon = await PsporeDaemon.start({ home });
    const restarted = client = new ProtocolClient({ socketPath: daemon.paths.socket, clientId: "after-child-delete" });
    await restarted.connect();
    assert.equal((await status(restarted)).agents[first.id], undefined);
    assert.ok((await status(restarted)).sessions["main"]?.messages.some((message) => message.text === "Both tasks have been handled."));
    await assert.rejects(access(firstFile), { code: "ENOENT" });
    await access(secondFile);
    await access(mainFile);
    assert.deepEqual(api.errors, []);
  } finally {
    await Promise.allSettled([client?.close(), observer?.close()]);
    await api.close();
    await daemon?.stop();
    await rm(home, { recursive: true, force: true });
  }
});

function reply(response: ServerResponse, text: string): void {
  textChunk(response, text);
  finishCompletion(response);
}

function readFileCall(response: ServerResponse): void {
  response.write(`data: ${JSON.stringify({
    id: "chatcmpl-child-file", object: "chat.completion.chunk", created: 0, model: "article-fixture",
    choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "read-child-input", type: "function",
      function: { name: "read", arguments: JSON.stringify({ path: "child-input.txt" }) },
    }] }, finish_reason: null }],
  })}\n\n`);
  finishTool(response);
}
