import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { Type } from "typebox";

import { MemoryService } from "../../src/memory/memory-service.js";
import { createMemoryTools } from "../../src/memory/memory-tools.js";
import { PiRuntimeAdapter } from "../../src/pi/pi-runtime-adapter.js";
import { createPsporeModelRuntime } from "../../src/settings/managed-model-credentials.js";
import { articleApi, finishCompletion, textChunk } from "../fixtures/article-api.js";

for (const writeBeforeCompaction of [false, true]) {
  await test(writeBeforeCompaction
    ? "keeps memory saved during the active request after that request when resuming"
    : "places previously saved facts before the retained request when resuming", { timeout: 15_000 }, async () => {
    const api = await articleApi();
    const home = await mkdtemp(join(tmpdir(), "pspore-compaction-order-"));
    let runtime: PiRuntimeAdapter | undefined;
    const sessionId = "stencil-review";
    let created = false;
    try {
      const paths = await api.configure(home);
      const workspaceMemory = new MemoryService({ workspaceRoot: paths.workspace });
      const receipt = "The repair count was saved by the receipt tool.";
      const receiptFile = join(paths.workspace, "receipt.txt");
      const task = "Make the handoff note for the newly counted stencils.";
      const priorFact = "Rehearsal scope is an inventory of the sample drawers only.";
      const newFact = "Six blue stencils were checked for the handoff.";
      const preparatoryFact = "The handoff form uses the repair team's new header.";
      runtime = await PiRuntimeAdapter.create({
        agentDir: paths.agentDir, sessionRoot: paths.sessions, canRecallHistory: () => true,
        modelRuntime: await createPsporeModelRuntime(paths.agentDir, paths.credentials),
        autoCompaction: { enabled: true, triggerTokens: 4_000, reserveTokens: 1_024, keepRecentTokens: 420 },
        createTools: (id, _models, _user, context) => [
          ...createMemoryTools(id, workspaceMemory, context.recordingSession, context.workingMemory),
          {
            name: "save_receipt", label: "Receipt", description: "Save the test fixture receipt.",
            parameters: Type.Object({}),
            execute: async () => {
              assert.equal(context.currentUserCommand(), "current");
              await writeFile(receiptFile, receipt, { flag: "wx" });
              return { content: [{ type: "text", text: receipt }], details: undefined };
            },
          },
        ],
      });
      await runtime.create({ sessionId, workspaceId: "fixture", cwd: paths.workspace,
        model: { provider: "custom-openai", model: "article-fixture" }, thinking: "off" });
      created = true;
      const finish = (response: ServerResponse, message: string) => {
        textChunk(response, message);
        finishCompletion(response);
      };
      const sendTool = (response: ServerResponse, id: string, name: string, args: object, promptTokens: number) => {
        const chunk = (choices: readonly object[], usage?: object) => response.write(`data: ${JSON.stringify({
          id: "fixture", object: "chat.completion.chunk", created: 0, model: "article-fixture", choices, usage,
        })}\n\n`);
        chunk([{ index: 0, finish_reason: null, delta: {
          tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) } }],
        } }]);
        chunk([{ index: 0, finish_reason: "tool_calls", delta: {} }]);
        chunk([], { prompt_tokens: promptTokens, completion_tokens: 20, total_tokens: promptTokens + 20 });
        response.end("data: [DONE]\n\n");
      };
      type WireMessage = {
        role: string;
        content?: string | { text?: string }[];
        tool_call_id?: string;
        tool_calls?: { id: string }[];
      };
      const messages = () => api.requests.at(-1)?.["messages"] as WireMessage[];
      const text = (message: WireMessage) => typeof message.content === "string" ? message.content
        : message.content?.map((part) => part.text).join("\n") ?? "";
      await runtime.prompt(sessionId, "Inventory the sample drawers for rehearsal.", "earlier", "user");
      sendTool(await api.next(), "old-fact", "memory_remember", { sessionFact: priorFact }, 15);
      finish(await api.next(), "The rehearsal inventory and calibration were checked. ".repeat(52));
      await runtime.waitForIdle(sessionId);
      await runtime.prompt(sessionId, task, "current", "user");
      let ready = await api.next();
      if (writeBeforeCompaction) {
        sendTool(ready, "preparatory-fact", "memory_remember", { sessionFact: preparatoryFact }, 15);
        ready = await api.next();
      }
      sendTool(ready, "receipt", "save_receipt", {}, 6_000);
      let continued = await api.next();
      let summaries = 0;
      while (messages().some((message) => message.role === "system" && text(message).includes("summarization assistant"))) {
        assert.ok(summaries++ < 3);
        finish(continued, "Completed the rehearsal inventory.");
        continued = await api.next();
      }
      assert.ok(summaries > 0);
      const resumed = messages();
      const current = resumed.findIndex((message) => text(message) === task);
      const saved = resumed.findIndex((message) => text(message).includes(priorFact));
      assert.ok(current >= 0 && saved >= 0);
      if (writeBeforeCompaction) {
        assert.ok(saved > current);
        assert.ok(resumed.findIndex((message) => text(message).includes(preparatoryFact)) > current);
        assert.ok(resumed.findIndex((message) => message.tool_call_id === "preparatory-fact") > current);
      } else assert.ok(saved < current);
      assert.equal(resumed.filter((message) => text(message).includes(task)).length, 1);
      const toolResult = resumed.findIndex((message) => message.tool_call_id === "receipt" && text(message).includes(receipt));
      assert.ok(toolResult > current);
      assert.equal(resumed[toolResult - 1]?.tool_calls?.[0]?.id, "receipt");
      assert.equal(await readFile(receiptFile, "utf8"), receipt);
      sendTool(continued, "current-fact", "memory_remember", { sessionFact: newFact }, 15);
      const response = await api.next();
      assert.deepEqual(messages().slice(0, resumed.length), resumed);
      assert.ok(messages().findIndex((message) => text(message).includes(newFact)) > current);
      finish(response, "Handoff ready.");
      await runtime.waitForIdle(sessionId);
      assert.deepEqual(api.errors, []);
    } finally {
      await api.close();
      if (created) await runtime?.dispose(sessionId);
      await rm(home, { recursive: true, force: true });
    }
  });
}
