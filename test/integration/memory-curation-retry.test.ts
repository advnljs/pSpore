import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { PsporeDaemon } from "../../src/daemon/daemon.js";
import { MemoryService } from "../../src/memory/memory-service.js";
import { ProtocolClient } from "../../src/protocol/client.js";
import { articleApi, finishCompletion, finishTool, textChunk, waitFor } from "../fixtures/article-api.js";

test("pauses repeated failed curation for one Pi generation and preserves other work", { timeout: 18_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "pspore-curate-retry-"));
  const api = await articleApi();
  let daemon: PsporeDaemon | undefined;
  let client: ProtocolClient | undefined;
  try {
    const paths = await api.configure(home);
    const memoryPath = join(paths.workspace, "MEMORY.md");
    const register = join(paths.workspace, "dispatch.txt");
    await writeFile(register, "The dispatch log lists four crates.");
    const memory = new MemoryService({ workspaceRoot: paths.workspace });
    await memory.rememberFact("I use pine holders.", "fixture-session");
    await memory.rememberFact("I use brown cases.", "fixture-session");
    const original = await readFile(memoryPath);
    const [entryId, casesId] = [...original.toString().matchAll(/pSpore-memory-entry:([a-f0-9]{64})/g)].map((match) => match[1]);
    assert.ok(entryId && casesId);
    const revision = createHash("sha256").update(original).digest("hex");
    const running = await PsporeDaemon.start({ home });
    daemon = running;
    const protocol = new ProtocolClient({ socketPath: paths.socket, clientId: "curation-retry" });
    client = protocol;
    await protocol.connect();

    const toolNames = () => (api.requests.at(-1)?.["tools"] as { function: { name: string } }[])
      .map(({ function: { name } }) => name);
    const result = (id: string) => JSON.stringify((api.requests.at(-1)?.["messages"] as Record<string, unknown>[] | undefined)
      ?.find((message) => message["tool_call_id"] === id));
    const curation = (id: string, batch: boolean, valid = false, reverse = false) => {
      const entries = [{ operation: "patch", entryId, edits: [{ before: "pine holders", after: "cork holders" }] }];
      if (batch) entries.push({ operation: "patch", entryId: casesId, edits: [{ before: "brown cases", after: "green cases" }] });
      return { id, name: "memory_curate", input: {
        expectedSha256: valid ? revision : "malformed-revision", entries: reverse ? entries.reverse() : entries,
      } };
    };
    const send = (response: ServerResponse, calls: { id: string; name: string; input: object }[]) => {
      const toolCalls = calls.map(({ id, name, input }, index) => ({ index, id, type: "function",
        function: { name, arguments: JSON.stringify(input) } }));
      response.write(`data: ${JSON.stringify({ id: "chatcmpl-curation-retry", object: "chat.completion.chunk",
        model: "article-fixture", choices: [{ index: 0, delta: { tool_calls: toolCalls }, finish_reason: null }] })}\n\n`);
      finishTool(response);
    };

    for (const [steer, batch] of [[false, false], [true, false], [false, true], [true, true]] as const) {
      await writeFile(memoryPath, original);
      const { sessionId } = await protocol.command<{ sessionId: string }>("session.create", { title: "Dispatch fixture" });
      await protocol.command("session.prompt", { text: "I use cork holders. I use green cases. Please update those notes and check the dispatch log." }, { sessionId });
      let response = await api.next();
      const allTools = toolNames();
      for (let index = 0; index < 3; index++) {
        assert.deepEqual(toolNames(), allTools);
        if (steer && index === 2) {
          await protocol.command("session.prompt", { mode: "steer", text: "I use cork holders. I use green cases. Apply the queued correction." }, { sessionId });
        }
        send(response, [curation(`failed-${index}`, batch, false, index === 1)]);
        response = await api.next();
      }
      if (steer) {
        assert.deepEqual(toolNames(), allTools);
        assert.match(JSON.stringify(api.requests.at(-1)), /Apply the queued correction/);
        assert.doesNotMatch(JSON.stringify(api.requests.at(-1)), /No global memory change succeeded/);
      } else {
        assert.deepEqual(toolNames(), allTools.filter((name) => name !== "memory_curate"));
        assert.match(result("failed-2"), /No global memory change succeeded/);
        send(response, [curation("unavailable", batch, true), { id: "dispatch-read", name: "read", input: { path: register } }]);
        response = await api.next();
        assert.match(result("unavailable"), /Tool memory_curate not found/);
        assert.match(result("dispatch-read"), /four crates/);
        assert.deepEqual(await readFile(memoryPath), original);
        assert.deepEqual(toolNames(), allTools);
      }
      send(response, [curation("verified-correction", batch, true)]);
      response = await api.next();
      const updated = await readFile(memoryPath, "utf8");
      assert.match(updated, /I use cork holders/);
      assert.ok(updated.includes(batch ? "I use green cases." : "I use brown cases."));
      textChunk(response, "The verified correction is saved.");
      finishCompletion(response);
      await waitFor(() => running.kernel.snapshot().sessions[sessionId]?.status === "idle", "fixture settled");
      const transcript = await protocol.command("session.transcript", {}, { sessionId });
      assert.doesNotMatch(JSON.stringify(transcript), /No global memory change succeeded/);
    }
    const patch = (id: string, after: string) => ({ id, name: "memory_curate", input: {
      expectedSha256: revision,
      entries: [{ operation: "patch", entryId, edits: [{ before: "pine holders", after }] }],
    } });
    for (const refining of [true, false]) {
      await writeFile(memoryPath, original);
      const { sessionId } = await protocol.command<{ sessionId: string }>("session.create", { title: "Exact holder correction" });
      await protocol.command("session.prompt", { text: "I use cork holders. Correct the saved holder material." }, { sessionId });
      let response = await api.next();
      const available = toolNames();
      const rejected = refining
        ? ["foam holders", "woven cork holders", "new cork holders", "cork holder", "cork containers", "cork-backed holders"]
        : ["foam holders", "foam holders", "foam holders", "foam holders"];
      const notice = /The same proposed memory edit was rejected again/;
      for (const [index, after] of rejected.entries()) {
        send(response, [patch(`repair-${index}`, after)]);
        response = await api.next();
        assert.deepEqual(toolNames(), available, "rejected patch remains correctable in the next generation");
        const refusal = result(`repair-${index}`);
        assert.match(refusal, /entries\[0\]\.edits\[0\]\.after Patch after value unverified\./);
        assert.match(refusal, after === "cork holder"
          ? /The literal cuts a word or token boundary\./
          : /No exact match in the current direct user message\./);
        assert.equal(notice.test(JSON.stringify(api.requests.at(-1))), !refining && index === 2);
        assert.deepEqual(await readFile(memoryPath), original);
      }
      send(response, [patch("correct-wording", "cork holders")]);
      response = await api.next();
      assert.doesNotMatch(JSON.stringify(api.requests.at(-1)), notice);
      assert.match(await readFile(memoryPath, "utf8"), /I use cork holders/);
      textChunk(response, "The verified correction is saved.");
      finishCompletion(response);
      await waitFor(() => running.kernel.snapshot().sessions[sessionId]?.status === "idle", "fixture settled");
      const transcript = await protocol.command("session.transcript", {}, { sessionId });
      assert.doesNotMatch(JSON.stringify(transcript), notice);
    }
    assert.deepEqual(api.errors, []);
  } finally {
    await client?.close();
    await api.close();
    await daemon?.stop();
    await rm(home, { recursive: true, force: true });
  }
});
