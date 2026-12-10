import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { Type } from "typebox";

import { MemoryService } from "../../src/memory/memory-service.js";
import { createMemoryTools } from "../../src/memory/memory-tools.js";
import { createSessionCheckpointTool } from "../../src/memory/session-checkpoint-tool.js";
import { PiRuntimeAdapter } from "../../src/pi/pi-runtime-adapter.js";
import { SessionWorkingMemory } from "../../src/sessions/working-memory.js";
import { createPsporeModelRuntime } from "../../src/settings/managed-model-credentials.js";
import { articleApi, finishCompletion, textChunk } from "../fixtures/article-api.js";

const scenarios = [
  ["historical", "places previously saved facts before the retained request when resuming"],
  ["same-turn", "keeps memory saved during the active request after that request when resuming"],
  ["capacity", "keeps historical facts before the retained request after a bounded projection rebuild"],
] as const;
for (const [scenario, name] of scenarios) {
  await test(name, { timeout: 15_000 }, async () => {
    const api = await articleApi();
    const home = await mkdtemp(join(tmpdir(), "pspore-compaction-order-"));
    let runtime: PiRuntimeAdapter | undefined;
    const sessionId = "stencil-review";
    let created = false;
    let receiptCalls = 0;
    try {
      const paths = await api.configure(home);
      if (scenario === "capacity") {
        // Two substantive milestones exceed the projection's 5% token budget.
        const modelsFile = join(paths.agentDir, "models.json");
        const models = JSON.parse(await readFile(modelsFile, "utf8")) as {
          providers: Record<string, { models: { contextWindow?: number }[] }>;
        };
        const definition = models.providers["custom-openai"]?.models[0];
        assert.ok(definition);
        definition.contextWindow = 16_000;
        await writeFile(modelsFile, JSON.stringify(models));
      }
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
          ...(scenario === "capacity" ? [createSessionCheckpointTool(context.workingMemory, context.evidence)] : []),
          {
            name: "save_receipt", label: "Receipt", description: "Save the test fixture receipt.",
            parameters: Type.Object({}),
            execute: async () => {
              receiptCalls++;
              assert.equal(context.currentUserCommand(), "current");
              await writeFile(receiptFile, receipt, { flag: "wx" });
              return { content: [{ type: "text", text: receipt }], details: undefined };
            },
          },
        ],
      });
      const { sessionFile } = await runtime.create({ sessionId, workspaceId: "fixture", cwd: paths.workspace,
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
      if (scenario === "same-turn") {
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
      if (scenario === "same-turn") {
        assert.ok(saved > current);
        assert.ok(resumed.findIndex((message) => text(message).includes(preparatoryFact)) > current);
        assert.ok(resumed.findIndex((message) => message.tool_call_id === "preparatory-fact") > current);
      } else assert.ok(saved < current);
      assert.equal(resumed.filter((message) => text(message).includes(task)).length, 1);
      const toolResult = resumed.findIndex((message) => message.tool_call_id === "receipt" && text(message).includes(receipt));
      assert.ok(toolResult > current);
      assert.equal(resumed[toolResult - 1]?.tool_calls?.[0]?.id, "receipt");
      assert.equal(await readFile(receiptFile, "utf8"), receipt);
      if (scenario === "capacity") {
        assert.ok(sessionFile);
        const memory = await SessionWorkingMemory.forTranscript(sessionFile, paths.sessions);
        const stage = (label: string) => label + "\n" + "標本保存状態を確認した。".repeat(36);
        const firstStage = stage("First inspection");
        const latestStage = stage("Second inspection");
        const save = async (response: ServerResponse, call: string, milestone: string) => {
          const { revision } = await memory.readProgress();
          sendTool(response, call, "session_checkpoint", { action: "replace", revision, text: milestone }, 15);
          return api.next();
        };
        const wirePosition = (value: string) => messages().findIndex((message) => message.role === "user" && text(message).includes(value));
        const first = await save(continued, "first-stage", firstStage);
        assert.deepEqual(messages().slice(0, resumed.length), resumed);
        assert.ok(wirePosition(firstStage) > wirePosition(task));
        continued = await save(first, "latest-stage", latestStage);
        // The earlier progress projection was removed by the capacity rebuild.
        assert.equal(wirePosition(firstStage), -1);
        const active = wirePosition(task);
        const historical = wirePosition(priorFact);
        assert.ok(historical >= 0 && historical < active);
        assert.ok(wirePosition(latestStage) > active);
        const latestResult = messages().findIndex((message) => message.tool_call_id === "latest-stage");
        assert.ok(latestResult > active);
        assert.equal(messages()[latestResult - 1]?.tool_calls?.[0]?.id, "latest-stage");
        const retainedReceipt = messages().findIndex((message) => message.tool_call_id === "receipt" && text(message) === receipt);
        assert.ok(active < retainedReceipt && retainedReceipt < latestResult);
        assert.equal(messages()[retainedReceipt - 1]?.tool_calls?.[0]?.id, "receipt");

        const file = join(memory.directory, "progress.md");
        const original = await readFile(file, "utf8");
        assert.ok(original.includes(priorFact));
        const correction = "The rehearsal inventory concerns the replacement cabinets.";
        await writeFile(file, original.replace(priorFact, correction));
        sendTool(continued, "review-edited-stage", "session_checkpoint", { action: "read" }, 15);
        continued = await api.next();
        const afterEdit = wirePosition(task);
        assert.ok(afterEdit >= 0);
        assert.ok(messages().every((message) => !text(message).includes(priorFact)));
        assert.ok(wirePosition(correction) > afterEdit);
        assert.ok(wirePosition(latestStage) > afterEdit);
      } else {
        sendTool(continued, "current-fact", "memory_remember", { sessionFact: newFact }, 15);
        continued = await api.next();
        assert.deepEqual(messages().slice(0, resumed.length), resumed);
        assert.ok(messages().findIndex((message) => text(message).includes(newFact)) > current);
      }
      finish(continued, "Handoff ready.");
      await runtime.waitForIdle(sessionId);
      assert.equal(receiptCalls, 1);
      assert.deepEqual(api.errors, []);
    } finally {
      await api.close();
      if (created) await runtime?.dispose(sessionId);
      await rm(home, { recursive: true, force: true });
    }
  });
}
