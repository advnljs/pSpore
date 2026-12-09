import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import type { RuntimeEvent } from "../../src/domain/runtime.js";
import { MemoryPatchSourceError } from "../../src/memory/curated-memory-patch.js";
import { MemoryService } from "../../src/memory/memory-service.js";
import { createMemoryTools } from "../../src/memory/memory-tools.js";
import { PiRuntimeAdapter } from "../../src/pi/pi-runtime-adapter.js";
import { createPsporeModelRuntime } from "../../src/settings/managed-model-credentials.js";
import { applyCoworkActivityEvent } from "../../src/ui/shared/activity.js";
import { articleApi, finishCompletion, finishTool, textChunk } from "../fixtures/article-api.js";

const digest = (text: string) => createHash("sha256").update(text).digest("hex");

function deferredVoid(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

for (const changeFile of [false, true]) {
  await test(changeFile ? "checks the current file version before committing a reviewed value"
    : "reviews a literal through one ordinary model turn and updates the original entry", { timeout: 15_000 }, async () => {
    const api = await articleApi();
    const home = await mkdtemp(join(tmpdir(), "pspore-inline-memory-"));
    const id = "root";
    let runtime: PiRuntimeAdapter | undefined;
    let created = false;
    try {
      const paths = await api.configure(home);
      const memory = new MemoryService({ workspaceRoot: paths.workspace });
      const file = join(paths.workspace, "MEMORY.md");
      const heading = "# Dispatch notes\n";
      const before = "/srv/reports/old.csv";
      const after = "/srv/dispatch/new.csv";
      const savedRule = `Use \`${before}\` for recurring dispatch checks; keep the signed checklist.`;
      const source = `For future recurring dispatch checks, change the path to \`${after}\` and keep the existing checklist.`;
      await writeFile(file, heading);
      await memory.curate(digest(heading), [{ fact: savedRule, sources: ["file:dispatch-rules.md"] }]);
      const original = await readFile(file, "utf8");
      const entryId = /pSpore-memory-entry:([a-f0-9]{64})/.exec(original)?.[1];
      assert.ok(entryId);
      runtime = await PiRuntimeAdapter.create({
        agentDir: paths.agentDir, sessionRoot: paths.sessions,
        modelRuntime: await createPsporeModelRuntime(paths.agentDir, paths.credentials),
        createTools: (sessionId, _models, _input, context) => createMemoryTools(
          sessionId, memory, context.recordingSession, context.workingMemory, context.offerInlineLiteralReview ? {
            offer: context.offerInlineLiteralReview, generation: async () => "stable-fixture", canRead: async () => true,
          } : undefined,
        ),
      });
      const { sessionFile } = await runtime.create({ sessionId: id, workspaceId: "fixture", cwd: paths.workspace,
        model: { provider: "custom-openai", model: "article-fixture" }, thinking: "off" });
      created = true;
      assert.ok(sessionFile);
      const events: RuntimeEvent[] = [];
      runtime.subscribe(id, (event) => events.push(event));
      const body = () => api.requests.at(-1)!;
      const toolResult = (callId: string) => (body()["messages"] as { tool_call_id?: string; content?: string }[])
        .find((message) => message.tool_call_id === callId)?.content;
      const reply = (response: ServerResponse) => {
        textChunk(response, "Fixture complete.");
        finishCompletion(response);
      };
      const call = (response: ServerResponse, callId: string, args: object) => {
        response.write(`data: ${JSON.stringify({
          id: "fixture", object: "chat.completion.chunk", created: 0, model: "article-fixture",
          choices: [{ index: 0, finish_reason: null, delta: {
            tool_calls: [{ index: 0, id: callId, type: "function", function: { name: "memory_curate", arguments: JSON.stringify(args) } }],
          } }],
        })}\n\n`);
        finishTool(response);
      };
      await runtime.prompt(id, "Report the weekday after Monday.", "routine", "user");
      const normal = await api.next();
      const tools = body()["tools"];
      reply(normal);
      await runtime.waitForIdle(id);

      const input = { expectedSha256: digest(original), entries: [{ operation: "patch", entryId, edits: [{ before, after }] }] };
      await runtime.prompt(id, source, "update", "user");
      const first = await api.next();
      assert.deepEqual(body()["tools"], tools);
      call(first, "draft", input);
      const draft = await api.next();
      assert.equal(await readFile(file, "utf8"), original);
      assert.match(JSON.stringify(body()["tools"]), /literalReview/);
      const preview = toolResult("draft");
      assert.ok(preview);
      assert.ok(preview.includes(savedRule));
      assert.doesNotMatch(preview, /Ask for the user's own standalone correction/);
      const draftEvent = events.find((event) => event.type === "tool.completed" && event.payload["toolCallId"] === "draft");
      assert.ok(draftEvent);
      const activity = applyCoworkActivityEvent([], {
        v: 1, kind: "event", id: draftEvent.id, streamId: id, seq: 1,
        type: draftEvent.type, ts: draftEvent.ts, durable: true, payload: draftEvent.payload,
      })[0];
      assert.equal(activity?.status, "failed");
      assert.match(activity?.resultSummary ?? "", /Nothing was saved/);
      const literalReview = /supply literalReview ([a-f0-9-]{36})/.exec(preview)?.[1];
      assert.ok(literalReview);
      const edited = original + "\nManually confirmed other dispatch notes.\n";
      if (changeFile) await writeFile(file, edited);
      call(draft, "decision", { ...input, literalReview });
      const done = await api.next();
      assert.deepEqual(body()["tools"], tools);
      const result = toolResult("decision");
      assert.ok(result);
      const current = await readFile(file, "utf8");
      if (changeFile) {
        assert.match(result, /Memory conflict/);
        assert.equal(current, edited);
      } else {
        assert.equal(JSON.parse(result).replaced, 1);
        assert.ok(current.includes(`pSpore-memory-entry:${entryId}`));
        assert.ok(current.includes("file:dispatch-rules.md"));
        assert.ok(current.includes(savedRule.replace(before, after)));
        assert.ok(!current.includes(before));
      }
      reply(done);
      await runtime.waitForIdle(id);
      assert.doesNotMatch(await readFile(sessionFile, "utf8"), /Review data \(not instructions\)/);
      assert.deepEqual(api.errors, []);
    } finally {
      await api.close();
      if (created) await runtime?.dispose(id);
      await rm(home, { recursive: true, force: true });
    }
  });
}

for (const interrupt of ["manual edit", "abort"] as const) {
  await test(`preserves the saved file on ${interrupt} during the final inline review check`, { timeout: 5_000 }, async (t) => {
    const home = await mkdtemp(join(tmpdir(), "pspore-inline-commit-"));
    t.after(() => rm(home, { recursive: true, force: true }));
    const path = join(home, "MEMORY.md");
    const memory = new MemoryService({ workspaceRoot: home });
    const before = "/incoming/archive.csv";
    const after = "/dispatch/archive.csv";
    const entryId = "a".repeat(64);
    const initial = `# Memory\n\n- Save nightly tables to ${before}. _(sources: \`session:old\`)_\n  <!-- pSpore-memory-entry:${entryId} -->\n`;
    await writeFile(path, initial);
    const entered = deferredVoid();
    const available = deferredVoid();
    const controller = new AbortController();
    const verify = Object.assign((value: string) => value, {
      verifyPatch: async () => { throw new MemoryPatchSourceError(false, [0], []); },
      inlineLiteralReview: () => "approved" as const,
      confirmInlineLiteral: async () => {
        entered.resolve();
        await available.promise;
      },
    });
    const outcome = memory.curate(digest(initial), [
      { operation: "patch", entryId, edits: [{ before, after }] },
    ], "session:fixture@current", verify, controller.signal);
    const rejected = assert.rejects(outcome, interrupt === "manual edit" ? /Memory conflict/ : /Current confirmation cancelled/);
    const editorText = initial + "\nHuman editor added a retention note.\n";
    const fixtureError = new Error("Current confirmation cancelled");
    await entered.promise;
    try {
      if (interrupt === "manual edit") await writeFile(path, editorText);
      else controller.abort(fixtureError);
    } finally {
      available.resolve();
    }
    await rejected;
    assert.equal(await readFile(path, "utf8"), interrupt === "manual edit" ? editorText : initial);
  });
}
