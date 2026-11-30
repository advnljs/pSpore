import assert from "node:assert/strict";
import type { ServerResponse } from "node:http";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";

import { PsporeDaemon } from "../../src/daemon/daemon.js";
import type { ApprovalRequest } from "../../src/policy/approval-service.js";
import { ProtocolClient } from "../../src/protocol/client.js";
import type { EventEnvelope } from "../../src/protocol/schema.js";
import { articleApi, finishCompletion, finishTool, textChunk, waitFor } from "../fixtures/article-api.js";

test("the production agent reports the scope after approving an external path and still searches indexed paths", { timeout: 90_000 }, async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pspore-search-approval-")));
  const api = await articleApi();
  let daemon: PsporeDaemon | undefined;
  let client: ProtocolClient | undefined;
  try {
    const home = join(root, "home");
    const paths = await api.configure(home);
    const desktop = join(root, "Desktop 中文");
    const indexed = join(paths.workspace, "indexed");
    await mkdir(desktop);
    await mkdir(indexed);
    const selected = join(desktop, "样例.txt");
    await writeFile(selected, "fixture-coordinate UNINDEXED-CONTENT\n");
    await writeFile(join(indexed, "note.txt"), "fixture-coordinate INDEXED-CONTENT\n");
    daemon = await PsporeDaemon.start({ home });
    client = new ProtocolClient({ socketPath: paths.socket, clientId: "search-approval-fixture" });
    await client.connect();
    const protocol = client;
    const events: EventEnvelope[] = [];
    protocol.subscribe((event) => events.push(event));
    const next = () => Promise.race([
      api.next(),
      delay(15_000, undefined, { ref: false }).then(() => { throw new Error("Expected an OpenAI-compatible request"); }),
    ]);
    const requested = () => events.flatMap((event) => event.type === "approval.requested"
      ? [(event.payload as { request: ApprovalRequest }).request] : [])[0];
    const submitSearch = async (path: string) => {
      events.length = 0;
      await protocol.command("session.prompt", { text: "Search the selected local text.", mode: "prompt" }, { sessionId: "main" });
      const response = await next();
      searchToolCall(response, `external-search-${api.requests.length}`, path);
    };
    const finishSearch = async () => {
      const continuation = await next();
      const messages = api.requests.at(-1)?.["messages"] as Array<{ role: string; content: unknown }>;
      const toolResult = messages.filter((message) => message.role === "tool").at(-1);
      assert.ok(toolResult);
      textChunk(continuation, "Search finished.");
      finishCompletion(continuation);
      await waitFor(() => events.some((event) => event.type === "run.settled"), "search run settled");
      return JSON.stringify(toolResult.content);
    };
    const approveSearch = async (path: string, approved: boolean) => {
      await submitSearch(path);
      await waitFor(() => requested() !== undefined, "pending search approval");
      const request = requested();
      assert.ok(request);
      assert.equal(request.capability, "fs.read");
      assert.equal(request.canonicalTarget, path);
      assert.match(request.riskReasons.join(" "), /outside the configured workspace/);
      assert.deepEqual(await protocol.command("approval.resolve", { approvalId: request.id, approved, scope: "once" }), { status: "resolved" });
      return finishSearch();
    };

    const denied = await approveSearch(selected, false);
    assert.match(denied, /Approval denied/);
    assert.doesNotMatch(denied, /UNINDEXED-CONTENT|INDEXED-CONTENT/);
    const allowed = await approveSearch(desktop, true);
    assert.match(allowed, /outside the indexed.*Use read.*document/);
    assert.doesNotMatch(allowed, /UNINDEXED-CONTENT|INDEXED-CONTENT/);
    await assert.rejects(readFile(join(paths.cache, "index.json")), { code: "ENOENT" });

    await submitSearch(indexed);
    const found = await finishSearch();
    assert.match(found, /fixture-coordinate INDEXED-CONTENT/);
    assert.doesNotMatch(found, /UNINDEXED-CONTENT/);
    assert.equal(requested(), undefined);
    assert.deepEqual(api.errors, []);
  } finally {
    await client?.close();
    await daemon?.stop();
    await api.close();
    await rm(root, { recursive: true, force: true });
  }
});

function searchToolCall(response: ServerResponse, id: string, path: string): void {
  const chunk = {
    id: "chatcmpl-search-approval-fixture", object: "chat.completion.chunk", created: 0, model: "article-fixture",
    choices: [{ index: 0, delta: { tool_calls: [{
      index: 0, id, type: "function",
      function: { name: "search", arguments: JSON.stringify({ query: "fixture-coordinate", path, mode: "exact" }) },
    }] }, finish_reason: null }],
  };
  response.write(`data: ${JSON.stringify(chunk)}\n\n`);
  finishTool(response);
}
