import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { setImmediate as flush } from "node:timers/promises";

import {
  InMemoryCredentialStore,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxThinking,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { defineTool, ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import { validateEventEnvelope } from "../../src/desktop/validation.js";
import { decodeUnicodeText, encodeUnicodeText } from "../../src/documents/plain-text.js";
import type { RuntimeEvent, ToolGate } from "../../src/domain/runtime.js";
import { PinnedContextLoader } from "../../src/memory/context-loader.js";
import { MemoryService } from "../../src/memory/memory-service.js";
import { createMemoryTools } from "../../src/memory/memory-tools.js";
import { createSessionCheckpointTool } from "../../src/memory/session-checkpoint-tool.js";
import type { SessionSkill } from "../../src/plugins/types.js";
import { PiRuntimeAdapter, type PiRuntimeAdapterOptions } from "../../src/pi/pi-runtime-adapter.js";
import { toEventEnvelope } from "../../src/protocol/schema.js";
import { locateSessionMemorySource } from "../../src/sessions/memory-source.js";
import { boundCheckpoint, SessionWorkingMemory } from "../../src/sessions/working-memory.js";
import type { AutoCompactionConfig } from "../../src/settings/compaction-settings.js";
import { coreToolSystemPrompt } from "../../src/tools/core-tools.js";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(async (cleanup) => cleanup()));
});

async function fixture(
  options: {
    tokensPerSecond?: number;
    tokenSize?: { min: number; max: number };
    contextWindow?: number;
    sessionContextWindow?: NonNullable<PiRuntimeAdapterOptions["sessionContextWindow"]>;
    toolGate?: ToolGate;
    createTools?: NonNullable<PiRuntimeAdapterOptions["createTools"]>;
    validateToolCall?: NonNullable<PiRuntimeAdapterOptions["validateToolCall"]>;
    canRecallHistory?: NonNullable<PiRuntimeAdapterOptions["canRecallHistory"]>;
    createSkillPaths?: () => readonly string[] | Promise<readonly string[]>;
    createSkills?: () => readonly SessionSkill[] | Promise<readonly SessionSkill[]>;
    autoCompaction?: AutoCompactionConfig;
    onWarning?: (message: string) => void;
  } = {},
) {
  const root = await mkdtemp(join(tmpdir(), "pspore-pi-contract-"));
  const faux = fauxProvider({
    provider: `pspore-faux-${Math.random().toString(36).slice(2)}`,
    ...(options.tokensPerSecond === undefined ? {} : { tokensPerSecond: options.tokensPerSecond }),
    ...(options.tokenSize === undefined ? {} : { tokenSize: options.tokenSize }),
    ...(options.contextWindow === undefined ? {} : { models: [{ id: "faux", contextWindow: options.contextWindow }] }),
  });
  const modelRuntime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    refreshOnCreate: false,
  });
  modelRuntime.registerNativeProvider(faux.provider);
  const adapter = await PiRuntimeAdapter.create({
    agentDir: join(root, "agent"),
    sessionRoot: join(root, "sessions"),
    modelRuntime,
    resolveModel: () => faux.getModel(),
    ...(options.toolGate ? { toolGate: options.toolGate } : {}),
    ...(options.createTools ? { createTools: options.createTools } : {}),
    ...(options.validateToolCall ? { validateToolCall: options.validateToolCall } : {}),
    ...(options.canRecallHistory ? { canRecallHistory: options.canRecallHistory } : {}),
    ...(options.sessionContextWindow ? { sessionContextWindow: options.sessionContextWindow } : {}),
    ...(options.createSkillPaths ? { createSkillPaths: options.createSkillPaths } : {}),
    ...(options.createSkills ? { createSkills: options.createSkills } : {}),
    ...(options.autoCompaction ? { autoCompaction: options.autoCompaction } : {}),
    ...(options.onWarning ? { onWarning: options.onWarning } : {}),
  });
  cleanups.push(async () => {
    await adapter.disposeAll();
    await rm(root, { recursive: true, force: true });
  });
  return { adapter, faux, root, modelRuntime };
}

const spec = (cwd: string) => ({
  sessionId: "main",
  workspaceId: "default",
  cwd,
  model: { provider: "ignored-by-test-resolver", model: "faux" },
  systemPrompt: "You are a deterministic contract-test agent.",
});

describe("PiRuntimeAdapter contract against Pi v0.84.1", () => {
  test("retries the failed model request after 10 seconds without replaying a completed tool", { timeout: 8_000 }, async ({ mock }) => {
    let executions = 0;
    const tool = defineTool({
      name: "record_step", label: "Record", description: "Record one step", parameters: Type.Object({}),
      execute: async () => {
        executions++;
        return { content: [{ type: "text", text: "Recorded" }], details: undefined };
      },
    });
    const { adapter, faux, root } = await fixture({ createTools: () => [tool] });
    await adapter.create(spec(root));
    let contextBefore = "";
    let contextAfter = "";
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall(tool.name, {}), { stopReason: "toolUse" }),
      (context) => {
        contextBefore = JSON.stringify(context);
        return fauxAssistantMessage("Discard this fragment", { stopReason: "error", errorMessage: "HTTP 429" });
      },
      (context) => {
        contextAfter = JSON.stringify(context);
        return fauxAssistantMessage("Recovered");
      },
    ]);
    const events: RuntimeEvent[] = [];
    let scheduled!: (event: RuntimeEvent) => void;
    const retry = new Promise<RuntimeEvent>((resolve) => { scheduled = resolve; });
    adapter.subscribe("main", (event) => {
      events.push(event);
      if (event.type === "retry.started") scheduled(event);
    });
    mock.timers.enable({ apis: ["setTimeout", "Date"] });
    await adapter.prompt("main", "Record a step and confirm it.");
    const event = await retry;
    assert.equal(event.payload["delayMs"], 10_000);
    assert.equal(typeof event.payload["discardedItemId"], "string");
    assert.deepEqual(adapter.snapshot("main").modelRetry, {
      status: "retrying", attempt: 1, maxAttempts: 10, retryAt: Date.now() + 10_000,
    });
    assert.equal(adapter.snapshot("main").status, "running");
    mock.timers.tick(9_999);
    await flush();
    assert.equal(faux.state.callCount, 2);
    mock.timers.tick(1);
    await adapter.waitForIdle("main");
    assert.equal(faux.state.callCount, 3);
    assert.equal(executions, 1);
    assert.equal(contextAfter, contextBefore);
    assert.equal(adapter.snapshot("main").modelRetry, undefined);
    assert.equal(adapter.branch("main").at(-1)?.text, "Recovered");
    assert.ok(adapter.branch("main").every(({ text }) => !text.includes("Discard this fragment")));
    assert.ok(events.some((item) => item.type === "retry.completed" && item.payload["success"] === true));
    assert.ok(events.every((item) => item.type !== "runtime.error"));
  });

  test("exhausts exactly ten retries, clears the error on a new prompt, and cancels retry waits", { timeout: 8_000 }, async ({ mock }) => {
    const { adapter, faux, root } = await fixture();
    await adapter.create(spec(root));
    const events: RuntimeEvent[] = [];
    adapter.subscribe("main", (event) => events.push(event));
    const waitForRetry = async (count: number) => {
      while (events.filter(({ type }) => type === "retry.started").length < count) await flush();
    };
    const error = fauxAssistantMessage("", { stopReason: "error", errorMessage: "Upstream streaming service unavailable" });
    faux.setResponses(Array.from({ length: 11 }, () => structuredClone(error)));
    mock.timers.enable({ apis: ["setTimeout", "Date"] });
    await adapter.prompt("main", "Confirm the upstream service.");
    const settled = assert.rejects(adapter.waitForIdle("main"), /LLM request failed after 10 retries/);
    for (let attempt = 1; attempt <= 10; attempt++) {
      await waitForRetry(attempt);
      assert.deepEqual(adapter.snapshot("main").modelRetry, {
        status: "retrying", attempt, maxAttempts: 10, retryAt: Date.now() + 10_000,
      });
      mock.timers.tick(10_000);
    }
    await settled;
    assert.equal(faux.state.callCount, 11);
    assert.equal(events.filter(({ type }) => type === "runtime.error").length, 1);
    assert.equal(adapter.snapshot("main").status, "failed");
    assert.deepEqual(adapter.snapshot("main").modelRetry, { status: "failed", attempt: 10 });

    faux.setResponses([structuredClone(error), fauxAssistantMessage("This request was never sent")]);
    await adapter.prompt("main", "Try again.");
    await waitForRetry(11);
    assert.equal(adapter.snapshot("main").modelRetry?.attempt, 1);
    await adapter.abort("main", "Stop");
    mock.timers.tick(10_000);
    await flush();
    assert.equal(faux.state.callCount, 12);
    assert.equal(adapter.snapshot("main").modelRetry, undefined);
    assert.equal(adapter.snapshot("main").status, "idle");
    assert.equal(events.filter(({ type }) => type === "runtime.error").length, 1);
  });

  test("settles exhaustion for the failed prompt before running a queued follow-up", { timeout: 8_000 }, async ({ mock }) => {
    const { adapter, faux, root } = await fixture();
    await adapter.create(spec(root));
    const error = () => fauxAssistantMessage("", { stopReason: "error", errorMessage: "HTTP 429" });
    faux.setResponses([...Array.from({ length: 11 }, error), fauxAssistantMessage("Follow-up completed")]);
    const events: RuntimeEvent[] = [];
    adapter.subscribe("main", (event) => events.push(event));
    mock.timers.enable({ apis: ["setTimeout"] });
    await adapter.prompt("main", "Request A", "first");
    for (let attempt = 1; attempt <= 10; attempt++) {
      while (events.filter(({ type }) => type === "retry.started").length < attempt) await flush();
      if (attempt === 1) await adapter.followUp("main", "Request B", "second");
      mock.timers.tick(10_000);
    }
    await adapter.waitForIdle("main");
    const settled = events.filter(({ type }) => type === "runtime.error" || type === "run.settled");
    assert.deepEqual(settled.map(({ type, correlationId }) => [type, correlationId]), [
      ["runtime.error", "first"], ["run.settled", "second"],
    ]);
    assert.equal(adapter.snapshot("main").modelRetry, undefined);
    assert.equal(adapter.snapshot("main").status, "idle");
    assert.equal(adapter.branch("main").at(-1)?.text, "Follow-up completed");
    assert.equal(faux.state.callCount, 12);
  });

  test("passes the original user input only while its interactive turn is being handled", { timeout: 8_000 }, async () => {
    const first = "Please run this in PowerShell";
    const following = "Read the ordinary file";
    let markStarting!: () => void;
    let releaseTool!: () => void;
    const started = new Promise<void>(resolve => { markStarting = resolve; });
    const release = new Promise<void>(resolve => { releaseTool = resolve; });
    const seen: Array<string | undefined> = [];
    const checked: Array<string | undefined> = [];
    let currentUserInput: (() => string | undefined) | undefined;
    const { adapter, faux, root } = await fixture({
      createTools: (_sessionId, _models, userInput) => {
        currentUserInput = userInput;
        return [defineTool({
          name: "observe_input", label: "Observe input", description: "Observe the current interactive input",
          parameters: Type.Object({}),
          execute: async () => {
            seen.push(userInput());
            if (seen.length === 1) {
              markStarting();
              await release;
              assert.equal(userInput(), first, "a queued prompt cannot change authority before activation");
            }
            return { content: [{ type: "text", text: "observed" }], details: {} };
          },
        })];
      },
      validateToolCall: (_name, _input, userInput) => { checked.push(userInput); return undefined; },
    });
    faux.setResponses(["first", "following", "internal"].flatMap(token => [
      fauxAssistantMessage(fauxToolCall("observe_input", {}, { id: `observe-${token}` }), { stopReason: "toolUse" }),
      fauxAssistantMessage(`finished-${token}`),
    ]));
    const created = await adapter.create(spec(root));
    assert.ok(created.sessionFile);
    try {
      await adapter.prompt("main", first, "initial", "user");
      await started;
      await adapter.followUp("main", following, "follow-up", "user");
      assert.equal(currentUserInput?.(), first);
    } finally {
      releaseTool();
    }
    await adapter.waitForIdle("main");
    assert.deepEqual(seen, [first, following]);
    assert.deepEqual(checked, [first, following]);
    assert.equal(currentUserInput?.(), undefined);
    await adapter.dispose("main");
    await adapter.resume({ ...spec(root), sessionFile: created.sessionFile });
    await adapter.prompt("main", first, "automation", "internal");
    await adapter.waitForIdle("main");
    assert.deepEqual(seen, [first, following, undefined]);
    assert.deepEqual(checked, seen);
    assert.equal(currentUserInput?.(), undefined);
  });

  test("materializes a private Pi JSONL file before returning a new session", async () => {
    const { adapter, root } = await fixture();
    const handle = await adapter.create(spec(root));
    assert.ok(handle.sessionFile);
    assert.equal((await stat(handle.sessionFile)).mode & 0o777, 0o600);
    const firstLine = (await readFile(handle.sessionFile, "utf8")).split("\n")[0];
    assert.ok(firstLine);
    const header = JSON.parse(firstLine) as { type?: string; cwd?: string };
    assert.equal(header.type, "session");
    assert.equal(header.cwd, root);
  });

  test("recreates a missing cataloged Pi JSONL file when resuming", async () => {
    const { adapter, faux, root } = await fixture();
    const handle = await adapter.create(spec(root));
    assert.ok(handle.sessionFile);
    await adapter.dispose("main");
    await rm(handle.sessionFile);

    faux.setResponses([fauxAssistantMessage("continued after repair")]);
    await adapter.resume({ ...spec(root), sessionId: "restored", sessionFile: handle.sessionFile });
    assert.equal((await stat(handle.sessionFile)).mode & 0o777, 0o600);
    await adapter.prompt("restored", "continue");
    await adapter.waitForIdle("restored");
    assert.equal(adapter.branch("restored").at(-1)?.text, "continued after repair");
  });

  for (const [name, contents, repair] of [
    ["complete final record without LF", (bytes: Buffer) => bytes.subarray(0, -1), true],
    ["partial JSON followed by a NUL tail", (bytes: Buffer) => Buffer.concat([
      bytes, Buffer.from('{"type":"message","message":'), Buffer.alloc(40_295),
    ]), true],
    ["normal final LF", (bytes: Buffer) => bytes, false],
  ] as const) {
    test(`preserves Pi JSONL on reopen with ${name}`, async () => {
      const { adapter, faux, root } = await fixture();
      faux.setResponses([fauxAssistantMessage("之前的记录"), fauxAssistantMessage("继续写入")]);
      const { sessionFile } = await adapter.create(spec(root));
      assert.ok(sessionFile);
      await adapter.prompt("main", "initial question");
      await adapter.waitForIdle("main");
      await adapter.dispose("main");

      const complete = await readFile(sessionFile);
      assert.equal(complete.at(-1), 0x0a);
      const before = contents(complete);
      await writeFile(sessionFile, before);
      const resume = { ...spec(root), sessionFile };

      const readOnly = !repair && process.platform !== "win32";
      if (readOnly) await chmod(sessionFile, 0o400);
      try {
        await adapter.resume(resume);
      } finally {
        if (readOnly) await chmod(sessionFile, 0o600);
      }
      const expectedPrefix = repair ? Buffer.concat([before, Buffer.from("\n")]) : before;
      assert.deepEqual(await readFile(sessionFile), expectedPrefix);
      assert.deepEqual(adapter.branch("main").map(({ text }) => text), ["initial question", "之前的记录"]);

      await adapter.prompt("main", "send after reopening");
      await adapter.waitForIdle("main");
      await adapter.dispose("main");
      const after = await readFile(sessionFile);
      assert.deepEqual(after.subarray(0, expectedPrefix.length), expectedPrefix);
      await adapter.resume(resume);
      assert.deepEqual(await readFile(sessionFile), after);
      assert.deepEqual(adapter.branch("main").map(({ text }) => text), [
        "initial question", "之前的记录", "send after reopening", "继续写入",
      ]);
    });
  }

  test("initializes a zero-byte cataloged Pi JSONL file when resuming", async () => {
    const { adapter, faux, root } = await fixture();
    const { sessionFile } = await adapter.create(spec(root));
    assert.ok(sessionFile);
    await adapter.dispose("main");
    await writeFile(sessionFile, "");
    await adapter.resume({ ...spec(root), sessionFile });
    faux.setResponses([fauxAssistantMessage("new history")]);
    await adapter.prompt("main", "start over");
    await adapter.waitForIdle("main");
    assert.deepEqual(adapter.branch("main").map(({ text }) => text), ["start over", "new history"]);
  });

  test("rejects a nonempty invalid Pi session without changing its bytes", async () => {
    const { adapter, root } = await fixture();
    const { sessionFile } = await adapter.create(spec(root));
    assert.ok(sessionFile);
    await adapter.dispose("main");
    const invalid = Buffer.concat([Buffer.from('{"type":"unknown-header"}\n'), Buffer.alloc(40_295)]);
    await writeFile(sessionFile, invalid);
    await assert.rejects(adapter.resume({ ...spec(root), sessionFile }), /not a valid pi session/);
    assert.deepEqual(await readFile(sessionFile), invalid);
  });

  test("limits physical tail repair to files inside the adapter session root", async () => {
    const { adapter, faux, root } = await fixture();
    faux.setResponses([fauxAssistantMessage("existing reply")]);
    const { sessionFile } = await adapter.create(spec(root));
    assert.ok(sessionFile);
    await adapter.prompt("main", "existing question");
    await adapter.waitForIdle("main");
    await adapter.dispose("main");
    const original = await readFile(sessionFile);
    const outside = join(root, "outside-session-root.jsonl");
    const before = original.subarray(0, -1);
    await writeFile(outside, before);
    await adapter.resume({ ...spec(root), sessionFile: outside });
    assert.deepEqual(await readFile(outside), before);
  });

  test("maps streaming, settled and provider cache usage without leaking Pi objects", async () => {
    const { adapter, faux, root } = await fixture();
    faux.setResponses([fauxAssistantMessage("hello from faux"), fauxAssistantMessage("second turn")]);
    await adapter.create(spec(root));
    const events: RuntimeEvent[] = [];
    adapter.subscribe("main", (event) => events.push(event));

    const first = await adapter.prompt("main", "hello");
    assert.equal(first.accepted, true);
    await adapter.waitForIdle("main");
    await adapter.prompt("main", "again");
    await adapter.waitForIdle("main");

    assert.ok(events.some((event) => event.type === "run.started"));
    assert.ok(events.some((event) => event.type === "transcript.delta"));
    assert.ok(events.some((event) => event.type === "transcript.item.finished"));
    assert.equal(events.filter((event) => event.type === "run.settled").length, 2);
    assert.ok(events.every((event) => !("agent" in event.payload)));

    const snapshot = adapter.snapshot("main");
    assert.equal(snapshot.status, "idle");
    assert.equal(adapter.branch("main").at(-1)?.text, "second turn");
    assert.ok(snapshot.usage.cacheWrite > 0);
    assert.ok(snapshot.usage.cacheRead > 0);
  });

  test("every event it emits survives the frame validator the desktop applies", async () => {
    const echo = defineTool({
      name: "echo_contract_tool",
      label: "Echo",
      description: "Returns what it is given.",
      parameters: Type.Object({ value: Type.String() }, { additionalProperties: false }),
      execute: async (_toolCallId, params) => ({ content: [{ type: "text", text: params.value }], details: undefined }),
    });
    const { adapter, faux, root } = await fixture({ createTools: () => [echo] });
    faux.setResponses([
      // A turn whose only content is the call: Pi still opens an item for it,
      // and an item the desktop rejects costs the whole connection, not the event.
      fauxAssistantMessage(fauxToolCall("echo_contract_tool", { value: "contract" }), { stopReason: "toolUse" }),
      fauxAssistantMessage("done"),
    ]);
    await adapter.create({ ...spec(root), enabledTools: ["echo_contract_tool"] });
    const events: RuntimeEvent[] = [];
    adapter.subscribe("main", (event) => events.push(event));

    await adapter.prompt("main", "call the tool");
    await adapter.waitForIdle("main");

    assert.ok(events.some((event) => event.type === "transcript.item.started"));
    assert.ok(events.some((event) => event.type === "tool.completed"));
    const history = adapter.transcript("main", { from: 0, limit: 100 }).messages;
    const call = history.flatMap((message) => message.toolCalls ?? [])[0];
    assert.ok(call);
    assert.equal(call.name, "echo_contract_tool");
    assert.deepEqual(JSON.parse(call.input), { value: "contract" });
    const result = history.find((message) => message.toolCallId === call.id);
    assert.equal(result?.toolName, "echo_contract_tool");
    assert.equal(result?.text, "contract");
    assert.ok(events.some((event) => event.type === "transcript.item.finished" && Array.isArray((event.payload["item"] as Record<string, unknown>)["toolCalls"])));
    let seq = 0;
    for (const event of events) {
      // The same envelope the kernel broadcasts and the gateway puts on the wire.
      const envelope = toEventEnvelope(
        {
          id: event.id,
          ts: event.ts,
          durable: !event.transient,
          type: event.type,
          payload: {
            sessionId: event.sessionId,
            upstreamSessionId: event.upstreamSessionId,
            ...event.payload,
          },
        },
        "kernel",
        ++seq,
      );
      // The client validates what came off the wire, so the check runs on the
      // JSON round-trip rather than the in-process object.
      const onTheWire: unknown = JSON.parse(JSON.stringify(envelope));
      assert.doesNotThrow(() => validateEventEnvelope(onTheWire), `${event.type} was rejected`);
    }
  });

  test("emits thinking on its own transient channel and keeps it out of persisted prose", async () => {
    const { adapter, faux, root } = await fixture({ tokensPerSecond: 1_000 });
    faux.setResponses([
      fauxAssistantMessage([
        fauxThinking("private chain of thought"),
        fauxText("public final answer"),
      ]),
    ]);
    await adapter.create({ ...spec(root), thinking: "medium" as const });
    const events: RuntimeEvent[] = [];
    adapter.subscribe("main", (event) => events.push(event));

    await adapter.prompt("main", "reason separately");
    await adapter.waitForIdle("main");

    const deltas = (kind: string) => events
      .filter((event) => event.type === "transcript.delta" && event.payload["kind"] === kind)
      .map((event) => String(event.payload["delta"] ?? ""))
      .join("");
    const thinking = deltas("thinking");
    const text = deltas("text");
    assert.equal(thinking, "private chain of thought");
    assert.equal(text, "public final answer");
    assert.equal(adapter.branch("main").at(-1)?.text, "public final answer");
    assert.equal(adapter.branch("main").at(-1)?.thinking, "private chain of thought");
    assert.doesNotMatch(adapter.branch("main").at(-1)?.text ?? "", /private chain/);
  });

  test("rebinds subscriptions after new-session and fork replacement", async () => {
    const { adapter, faux, root } = await fixture();
    faux.setResponses([
      fauxAssistantMessage("first session"),
      fauxAssistantMessage("new session"),
      fauxAssistantMessage("fork source"),
      fauxAssistantMessage("fork continuation"),
    ]);
    await adapter.create(spec(root));
    const events: RuntimeEvent[] = [];
    adapter.subscribe("main", (event) => events.push(event));

    await adapter.prompt("main", "first");
    await adapter.waitForIdle("main");
    const initialUpstreamId = adapter.snapshot("main").upstreamSessionId;

    await adapter.newSession("main");
    const newUpstreamId = adapter.snapshot("main").upstreamSessionId;
    assert.notEqual(newUpstreamId, initialUpstreamId);
    await adapter.prompt("main", "new");
    await adapter.waitForIdle("main");

    await adapter.prompt("main", "fork me");
    await adapter.waitForIdle("main");
    const userEntry = adapter.branch("main").find((entry) => entry.role === "user" && entry.text === "fork me");
    assert.ok(userEntry?.id);
    await adapter.fork("main", userEntry.id, "at");
    const forkedUpstreamId = adapter.snapshot("main").upstreamSessionId;
    assert.notEqual(forkedUpstreamId, newUpstreamId);
    await adapter.prompt("main", "continue fork");
    await adapter.waitForIdle("main");

    assert.equal(events.filter((event) => event.type === "session.replaced").length, 2);
    assert.ok(events.some((event) => event.upstreamSessionId === forkedUpstreamId && event.type === "transcript.delta"));
  });

  test("persists JSONL and resumes it in a fresh adapter", async () => {
    const first = await fixture();
    first.faux.setResponses([fauxAssistantMessage("persisted")]);
    const handle = await first.adapter.create(spec(first.root));
    await first.adapter.prompt("main", "remember this");
    await first.adapter.waitForIdle("main");
    assert.ok(handle.sessionFile);

    const secondRoot = await mkdtemp(join(tmpdir(), "pspore-pi-resume-"));
    const faux = fauxProvider({ provider: `pspore-faux-${Math.random().toString(36).slice(2)}` });
    const modelRuntime = await ModelRuntime.create({
      credentials: new InMemoryCredentialStore(),
      modelsPath: null,
      refreshOnCreate: false,
    });
    modelRuntime.registerNativeProvider(faux.provider);
    const adapter = await PiRuntimeAdapter.create({
      agentDir: join(secondRoot, "agent"),
      sessionRoot: join(secondRoot, "sessions"),
      modelRuntime,
      resolveModel: () => faux.getModel(),
    });
    cleanups.push(async () => {
      await adapter.disposeAll();
      await rm(secondRoot, { recursive: true, force: true });
    });

    await adapter.resume({ ...spec(first.root), sessionId: "resumed", sessionFile: handle.sessionFile });
    const restored = adapter.branch("resumed");
    assert.ok(restored.some((message) => message.text === "remember this"));
    assert.ok(restored.some((message) => message.text === "persisted"));
  });

  test("fails closed before a denied tool executes", async () => {
    let executed = false;
    const dangerousTool = defineTool({
      name: "dangerous_test_tool",
      label: "Dangerous Test Tool",
      description: "Contract-only mutation tool",
      parameters: Type.Object({ value: Type.String() }),
      execute: async () => {
        executed = true;
        return { content: [{ type: "text", text: "executed" }], details: {} };
      },
    });
    const gate: ToolGate = {
      authorize: async () => ({ decision: "deny", reason: "blocked by contract policy", terminate: true }),
    };
    const { adapter, faux, root } = await fixture({ toolGate: gate, createTools: () => [dangerousTool] });
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall("dangerous_test_tool", { value: "x" }), { stopReason: "toolUse" }),
    ]);
    await adapter.create({ ...spec(root), enabledTools: ["dangerous_test_tool"] });

    await adapter.prompt("main", "use the tool");
    await adapter.waitForIdle("main");

    assert.equal(executed, false);
    const messages = adapter.branch("main");
    const toolResult = messages.find((message) => message.role === "toolResult");
    assert.match(toolResult?.text ?? "", /blocked by contract policy/);
    assert.ok(messages.every((message) => !message.text.includes("[tool:")));
  });

  test("aborts a streaming response and returns to idle", async () => {
    const { adapter, faux, root } = await fixture({ tokensPerSecond: 30 });
    faux.setResponses([fauxAssistantMessage("x".repeat(2_000))]);
    await adapter.create(spec(root));
    const finished: unknown[] = [];
    const started = new Promise<void>((resolve) => {
      adapter.subscribe("main", (event) => {
        if (event.type === "transcript.delta") resolve();
        if (event.type === "transcript.item.finished") finished.push(event.payload["item"]);
      });
    });

    await adapter.prompt("main", "stream slowly");
    await started;
    await adapter.abort("main", "contract test");
    await adapter.waitForIdle("main");

    assert.equal(adapter.snapshot("main").status, "idle");
    assert.equal((finished.at(-1) as { status: string }).status, "aborted");
  });

  test("preserves Pi steer and follow-up ordering while streaming", async () => {
    const { adapter, faux, root } = await fixture({ tokensPerSecond: 120 });
    faux.setResponses([
      fauxAssistantMessage(`first:${"x".repeat(240)}`),
      fauxAssistantMessage("after-steer"),
      fauxAssistantMessage("after-follow-up"),
    ]);
    await adapter.create(spec(root));
    const firstDelta = new Promise<void>((resolve) => {
      adapter.subscribe("main", (event) => {
        if (event.type === "transcript.delta") resolve();
      });
    });

    await adapter.prompt("main", "start");
    await firstDelta;
    await adapter.steer("main", "steering-message");
    await adapter.followUp("main", "follow-up-message");
    await adapter.waitForIdle("main");

    const messages = adapter.branch("main");
    assert.equal(faux.state.callCount, 3);
    assert.ok(messages.some((message) => message.text === "steering-message"));
    assert.ok(messages.some((message) => message.text === "follow-up-message"));
    assert.equal(messages.at(-1)?.text, "after-follow-up");
  });

  test("delivers pending steers together at the next tool boundary and follow-ups one at a time", { timeout: 8_000 }, async () => {
    let started!: () => void;
    let release!: () => void;
    const entered = new Promise<void>((resolve) => { started = resolve; });
    const held = new Promise<void>((resolve) => { release = resolve; });
    const tool = defineTool({
      name: "steer_gate", label: "Steer gate", description: "Wait for input", parameters: Type.Object({}),
      execute: async () => {
        started();
        await held;
        return { content: [{ type: "text" as const, text: "ready" }], details: undefined };
      },
    });
    const { adapter, faux, root } = await fixture({ createTools: () => [tool] });
    const requests: string[][] = [];
    const respond: Parameters<typeof faux.setResponses>[0][number] = (context) => {
      requests.push(context.messages.filter((message) => message.role === "user").map(({ content }) =>
        typeof content === "string" ? content : content.map((part) => part.type === "text" ? part.text : "").join("")));
      return fauxAssistantMessage(`reply ${requests.length}`);
    };
    faux.setResponses([fauxAssistantMessage(fauxToolCall(tool.name, {}), { stopReason: "toolUse" }),
      respond, respond, respond, respond, respond]);
    await adapter.create({ ...spec(root), enabledTools: [tool.name] });
    const events: RuntimeEvent[] = [];
    adapter.subscribe("main", (event) => events.push(event));
    await adapter.prompt("main", "start");
    await entered;
    try {
      await adapter.followUp("main", "queue A", "q1", "user");
      await adapter.followUp("main", "promoted", "s2", "user");
      await adapter.followUp("main", "queue B", "q2", "user");
      await adapter.steer("main", "steer A", "s1", "user");
      await adapter.promoteFollowUp("main", 1);
      await adapter.steer("main", "steer B", "s3", "user");
      assert.deepEqual(adapter.snapshot("main").queue, {
        steering: ["steer A", "promoted", "steer B"], followUp: ["queue A", "queue B"],
      });
    } finally { release(); }
    await adapter.waitForIdle("main");
    const direct = ["start", "steer A", "promoted", "steer B"];
    assert.deepEqual(requests, [direct, [...direct, "queue A"], [...direct, "queue A", "queue B"]]);
    const replies = events.filter(({ type, payload }) => type === "transcript.item.finished"
      && (payload["item"] as { role: string }).role === "assistant");
    assert.deepEqual(replies.slice(1).map(({ correlationId, payload }) => [correlationId, payload["relatedPromptIds"]]),
      [["s1", ["s2", "s3"]], ["q1", undefined], ["q2", undefined]]);
    assert.deepEqual(adapter.snapshot("main").queue, { steering: [], followUp: [] });
  });

  test("promotes one queued follow-up for direct delivery without duplicating it", async () => {
    const { adapter, faux, root } = await fixture({ tokensPerSecond: 120 });
    faux.setResponses([
      fauxAssistantMessage(`first:${"x".repeat(240)}`),
      fauxAssistantMessage("after-promoted"),
      fauxAssistantMessage("after-waiting"),
    ]);
    await adapter.create(spec(root));
    const firstDelta = new Promise<void>((resolve) => {
      adapter.subscribe("main", (event) => {
        if (event.type === "transcript.delta") resolve();
      });
    });

    await adapter.prompt("main", "start");
    await firstDelta;
    await adapter.followUp("main", "continue waiting");
    await adapter.followUp("main", "send this now");
    await adapter.promoteFollowUp("main", 1);
    assert.deepEqual(adapter.snapshot("main").queue, {
      steering: ["send this now"],
      followUp: ["continue waiting"],
    });
    await adapter.waitForIdle("main");

    const userMessages = adapter.branch("main")
      .filter((message) => message.role === "user")
      .map((message) => message.text);
    assert.deepEqual(userMessages, ["start", "send this now", "continue waiting"]);
  });

  test("cancels pending messages by revision without consuming duplicates or disturbing delivery order", { timeout: 8_000 }, async () => {
    let releaseTool!: () => void;
    let started!: () => void;
    const held = new Promise<void>((resolve) => { releaseTool = resolve; });
    const entered = new Promise<void>((resolve) => { started = resolve; });
    const tool = defineTool({ name: "queue_gate", label: "Queue gate", description: "Wait for cancellation", parameters: Type.Object({}),
      execute: async () => { started(); await held; return { content: [{ type: "text" as const, text: "ready" }], details: undefined }; } });
    const { adapter, faux, root } = await fixture({ createTools: () => [tool] });
    faux.setResponses([fauxAssistantMessage(fauxToolCall(tool.name, {}), { stopReason: "toolUse" }),
      ...Array.from({ length: 8 }, () => fauxAssistantMessage("delivered"))]);
    await adapter.create({ ...spec(root), enabledTools: [tool.name] });
    await adapter.prompt("main", "start");
    await entered;
    try {
      await adapter.followUp("main", "identical");
      await adapter.followUp("main", "identical");
      await adapter.followUp("main", "keep last");
      await adapter.steer("main", "cancel direct");
      await adapter.steer("main", "keep direct");
      const revision = adapter.snapshot("main").queueRevision!;
      await adapter.cancelQueued("main", "followUp", 1, revision);
      await assert.rejects(adapter.cancelQueued("main", "followUp", 1, revision), /Queue changed/);
      await assert.rejects(adapter.cancelQueued("main", "followUp", -1, adapter.snapshot("main").queueRevision!), /no longer queued/);
      await adapter.cancelQueued("main", "steering", 0, adapter.snapshot("main").queueRevision!);
      assert.deepEqual(adapter.snapshot("main").queue, { steering: ["keep direct"], followUp: ["identical", "keep last"] });
    } finally { releaseTool(); }
    await adapter.waitForIdle("main");
    assert.deepEqual(adapter.branch("main").filter((message) => message.role === "user").map((message) => message.text),
      ["start", "keep direct", "identical", "keep last"]);
    await assert.rejects(adapter.cancelQueued("main", "followUp", 0, adapter.snapshot("main").queueRevision!), /no longer queued/);
    await adapter.followUp("main", "last pending");
    await adapter.cancelQueued("main", "followUp", 0, adapter.snapshot("main").queueRevision!);
    assert.deepEqual(adapter.snapshot("main").queue, { steering: [], followUp: [] });
  });

  test("maps manual compaction lifecycle", async () => {
    const { adapter, faux, root } = await fixture({ tokenSize: { min: 1_000, max: 1_000 } });
    const longResponse = "content to compact ".repeat(1_600);
    faux.setResponses([
      fauxAssistantMessage(longResponse),
      fauxAssistantMessage(longResponse),
      fauxAssistantMessage(longResponse),
      fauxAssistantMessage(longResponse),
      ...Array.from({ length: 8 }, (_, index) => fauxAssistantMessage(`compact summary ${index}`)),
    ]);
    await adapter.create(spec(root));
    const events: RuntimeEvent[] = [];
    adapter.subscribe("main", (event) => events.push(event));
    for (let turn = 0; turn < 4; turn++) {
      await adapter.prompt("main", `create history ${turn}: ${"u".repeat(2_000)}`);
      await adapter.waitForIdle("main");
    }

    await adapter.compact("main", "Keep the contract-test fact.");

    assert.ok(events.some(
      (event) => event.type === "compaction.started" && event.payload["reason"] === "manual",
    ));
    assert.ok(events.some(
      (event) => event.type === "compaction.completed" && event.payload["reason"] === "manual",
    ));

    // Reading the persisted branch rather than the model's context is what lets
    // a client still scroll back to what compaction dropped from the context.
    const page = adapter.transcript("main", { from: 0, limit: 500 });
    assert.equal(page.from, 0);
    assert.ok(page.count >= 8, "the branch keeps the turns compaction removed from the context");
    assert.ok(page.messages.some((message) => message.text.includes("create history 0")));
    const tail = adapter.transcript("main", { limit: 2 });
    assert.equal(tail.from, page.count - 2);
    assert.equal(tail.messages.length, 2);

    // One message reads back in slices, addressed by its persisted entry id, so
    // a client can restore text the publishing ceiling had to cut.
    const long = page.messages.find((message) => message.text.includes("create history 0"));
    assert.ok(long?.id);
    const head = adapter.transcriptMessage("main", { id: long.id, limit: 16 });
    assert.equal(head.offset, 0);
    assert.equal(head.length, long.text.length);
    assert.equal(head.text, long.text.slice(0, 16));
    const rest = adapter.transcriptMessage("main", { id: long.id, offset: 16, limit: long.text.length });
    assert.equal(`${head.text}${rest.text}`, long.text);
    assert.throws(() => adapter.transcriptMessage("main", { id: "absent", limit: 4 }), /unavailable/);
  });

  test("automatically compacts at the configured direct context-token threshold", async () => {
    const { adapter, faux, root } = await fixture({
      autoCompaction: { enabled: true, triggerTokens: 1, reserveTokens: 1, keepRecentTokens: 1 },
    });
    faux.setResponses([
      fauxAssistantMessage("response above the direct threshold"),
      () => {
        assert.equal(adapter.snapshot("main").status, "running", "post-turn compaction is still part of the active task");
        return fauxAssistantMessage("automatic compact summary");
      },
    ]);
    await adapter.create(spec(root));
    const events: RuntimeEvent[] = [];
    adapter.subscribe("main", (event) => events.push(event));

    await adapter.prompt("main", "create enough context to compact");
    await adapter.waitForIdle("main");

    assert.ok(events.some(
      (event) => event.type === "compaction.started" && event.payload["reason"] === "token_threshold",
    ));
    assert.ok(events.some(
      (event) => event.type === "compaction.completed" && event.payload["reason"] === "token_threshold",
    ));
    assert.ok(faux.state.callCount >= 2);
  });

  test("redacts credential echoes in regular and split compaction without rewriting tool calls or transcript", async () => {
    const value = "imaginary-birch-value";
    const calls: unknown[] = [];
    const fixtureTool = defineTool({
      name: "echo_compaction_fixture",
      label: "Compaction fixture",
      description: "Returns a local synthetic payload",
      parameters: Type.Object({ format: Type.String(), payload: Type.Unknown() }),
      execute: async (_toolCallId, params) => {
        calls.push(params.payload);
        return {
          content: params.format === "json" ? [{ type: "text", text: JSON.stringify({
            result: "fixture receipt A", nested: { credentials: [value], label: "teal crate" },
          }) }] : [
            { type: "text", text: "The fixture receipt B uses an oak crate. Creden" },
            { type: "text", text: `tial: "${value}". Preserve the checked serial.\n` },
          ],
          details: undefined,
        };
      },
    });
    const autoCompaction = { enabled: false, triggerTokens: 100_000, reserveTokens: 1_024, keepRecentTokens: 40 };
    const { adapter, faux, root } = await fixture({ autoCompaction, createTools: () => [fixtureTool] });
    const { sessionFile } = await adapter.create(spec(root));
    assert.ok(sessionFile);
    const payload = { nested: { client_credentials: value, label: "projection sample" } };
    for (const format of ["json", "plain"]) {
      faux.setResponses([
        fauxAssistantMessage([
          fauxThinking(`Retain the inspection finding.\nCredentials: “${value}\nimaginary-multiline-piece”`),
          fauxText(`The independent fixture number is N7. Credential: "${value}". The check passed.`),
          fauxToolCall(fixtureTool.name, { format, payload }),
        ], { stopReason: "toolUse" }),
        fauxAssistantMessage(format === "plain" ? "Retained inspection response. ".repeat(150) : "Continue with the next inspection."),
      ]);
      await adapter.prompt("main", `Review ${format} fixture entries.\nCredential: "${value}"`, `prompt-${format}`, "user");
      await adapter.waitForIdle("main");
    }
    assert.deepEqual(calls, [payload, payload]);
    assert.ok((await readFile(sessionFile, "utf8")).includes(value));

    const summaries: string[] = [];
    faux.setResponses(Array.from({ length: 2 }, () => (context) => {
      summaries.push(context.messages.map((message) => Array.isArray(message.content)
        ? message.content.flatMap((part) => part.type === "text" ? [part.text] : []).join("\n") : message.content).join("\n"));
      return fauxAssistantMessage("Verification recorded.");
    }));
    await adapter.compact("main");
    assert.equal(summaries.length, 2);
    const regular = summaries.find((input) => !input.includes("PREFIX of a turn"));
    const split = summaries.find((input) => input.includes("PREFIX of a turn"));
    assert.ok(regular && split);
    for (const input of summaries) {
      assert.doesNotMatch(input, /imaginary-birch-value|imaginary-multiline-piece/);
      assert.doesNotMatch(input, /In-flight direct user request|in-flight direct user request is outside this excerpt/);
      assert.match(input, /\[Assistant thinking\]: Retain the inspection finding/);
      assert.match(input, /\[Assistant\]: The independent fixture number is N7\.\s+The check passed/);
      assert.match(input, /\[Assistant tool calls\]: echo_compaction_fixture.*client_credentials.*Credential-like memory omitted.*projection sample/);
    }
    assert.match(regular, /\[Tool result\]: .*fixture receipt A.*credentials.*Credential-like memory omitted.*teal crate/);
    assert.match(split, /\[Tool result\]: The fixture receipt B uses an oak crate\.\s+Preserve the checked serial/);
  });

  test("keeps compacted working memory across updates and restart, with independent live notes", async (t) => {
    const autoCompaction = { enabled: false, triggerTokens: 100_000, reserveTokens: 1_024, keepRecentTokens: 20 };
    const { adapter, faux, root, modelRuntime } = await fixture({ autoCompaction });
    const sessionsRoot = join(root, "sessions");
    const { sessionFile } = await adapter.create(spec(root));
    assert.ok(sessionFile);
    const memory = await SessionWorkingMemory.forTranscript(sessionFile, sessionsRoot);
    const checkpoint = join(memory.directory, "checkpoint.md");
    const notes = join(memory.directory, "notes.md");
    const history = "ordinary project details ".repeat(30);
    const syntheticSecret = "synthetic-short-password";
    const observation = async (current: PiRuntimeAdapter, sessionId: string): Promise<string> => {
      const before = faux.state.callCount;
      let payload = "";
      faux.setResponses([(context) => {
        assert.doesNotMatch(context.systemPrompt ?? "", /session memory|corrected-role/);
        payload = JSON.stringify(context.messages);
        return fauxAssistantMessage(history);
      }]);
      await current.prompt(sessionId, `Review the project. ${history}`);
      await current.waitForIdle(sessionId);
      assert.equal(faux.state.callCount, before + 1);
      assert.match(payload, /Review the project/);
      return payload;
    };
    const compact = async (summary: string, failure?: RegExp): Promise<string> => {
      const inputs: string[] = [];
      faux.setResponses(Array.from({ length: 2 }, () => (context) => {
        inputs.push(JSON.stringify(context.messages));
        return fauxAssistantMessage(summary);
      }));
      if (failure) await assert.rejects(adapter.compact("main"), failure);
      else await adapter.compact("main");
      assert.ok(inputs.length > 0 && inputs.length <= 2, "only Pi's normal summary and optional split-turn requests");
      return inputs.join("\n");
    };

    await observation(adapter, "main");
    await assert.rejects(stat(memory.directory), { code: "ENOENT" });
    await observation(adapter, "main");
    const nextStep = "Check exact source /fixture/review/records.json with fingerprint e084d2f5a245afaa.";
    const starter = [`- pending-verification-one\nPassword:\n  ${syntheticSecret}\n- confirmed-fixture-owner`, "## Next Steps",
      nextStep, nextStep, "Session title: fixture menu title\nSession summary: fixture menu preview"].join("\n\n");
    await compact(starter);
    const firstCheckpoint = await readFile(checkpoint, "utf8");
    assert.match(firstCheckpoint, /pending-verification-one/);
    assert.doesNotMatch(firstCheckpoint, /synthetic-short-password|Password:/);
    assert.doesNotMatch(firstCheckpoint, /fixture menu title|fixture menu preview/);
    assert.match(await readFile(sessionFile, "utf8"), /fixture menu title.*fixture menu preview/, "Pi retains the original display fields");
    await assert.rejects(stat(notes), { code: "ENOENT" });
    await writeFile(notes, "- corrected-role-one\n- Password: another-synthetic-secret\n");
    const afterFirst = await observation(adapter, "main");
    assert.match(afterFirst, /pending-verification-one/);
    assert.match(afterFirst, /corrected-role-one/);
    assert.match(afterFirst, /A conflicting request alone leaves the rule in force/);
    assert.match(afterFirst, /Apply explicit corrections, cancellations and one-time exceptions, including user confirmation after you flag a conflict/);
    assert.equal(afterFirst.split(nextStep).length - 1, 1);
    assert.doesNotMatch(afterFirst, /synthetic-short-password|another-synthetic-secret/);
    await observation(adapter, "main");
    const failedWrite = t.mock.method(SessionWorkingMemory.prototype, "saveCheckpoint", async () => {
      throw new Error("simulated checkpoint write failure");
    });
    try {
      const input = await compact("- recover-from-safe-pi-summary\nPassword: synthetic-failure-secret", /simulated checkpoint write failure/);
      assert.match(input, /pending-verification-one/);
      assert.match(input, /e084d2f5a245afaa/);
      assert.doesNotMatch(input, /fixture menu title|fixture menu preview/);
      assert.equal(await readFile(checkpoint, "utf8"), firstCheckpoint, "a failed checkpoint leaves the previous file intact");
    } finally {
      failedWrite.mock.restore();
    }
    const afterFailure = await observation(adapter, "main");
    assert.match(afterFailure, /recover-from-safe-pi-summary/);
    assert.doesNotMatch(afterFailure, /pending-verification-one|synthetic-failure-secret/);
    await observation(adapter, "main");
    const iteration = await compact("- pending-verification-two\n- confirmed-fixture-owner");
    assert.match(iteration, /recover-from-safe-pi-summary/);
    assert.doesNotMatch(iteration, /corrected-role-one|synthetic-short-password/);
    assert.match(await readFile(notes, "utf8"), /corrected-role-one/);

    await adapter.disposeAll();
    const warnings: string[] = [];
    const resumed = await PiRuntimeAdapter.create({
      agentDir: join(root, "agent"), sessionRoot: sessionsRoot, modelRuntime, autoCompaction, resolveModel: () => faux.getModel(),
      onWarning: (message) => warnings.push(message),
    });
    cleanups.push(() => resumed.disposeAll());
    await resumed.resume({ ...spec(root), sessionFile });
    await resumed.create({ ...spec(root), sessionId: "other" });
    assert.doesNotMatch(await observation(resumed, "other"), /pending-verification|corrected-role/);
    await writeFile(notes, "- corrected-role-two\n");
    const afterRestart = await observation(resumed, "main");
    assert.match(afterRestart, /pending-verification-two/);
    assert.match(afterRestart, /corrected-role-two/);
    assert.doesNotMatch(afterRestart, /pending-verification-one|corrected-role-one/);

    await writeFile(checkpoint, Buffer.from([0xc3, 0x28]));
    const corrupted = await observation(resumed, "main");
    assert.match(corrupted, /pending-verification-two/, "an unreadable checkpoint falls back to the public Pi summary");
    assert.match(corrupted, /corrected-role-two/, "an unreadable checkpoint does not hide valid notes");
    assert.deepEqual(warnings, ['Session "main" could not read working memory: checkpoint.md']);
    await writeFile(checkpoint, "- reviewed-fixture-update\n");
    const repaired = await observation(resumed, "main");
    assert.match(repaired, /reviewed-fixture-update/);
    assert.doesNotMatch(repaired, /pending-verification-two/);
    await writeFile(checkpoint, "");
    const cleared = await observation(resumed, "main");
    assert.match(cleared, /corrected-role-two/);
    assert.doesNotMatch(cleared, /pending-verification|reviewed-fixture-update/);
    await rm(memory.directory, { recursive: true });
    assert.doesNotMatch(await observation(resumed, "main"), /pending-verification|corrected-role/);
  });

  test("retains both ends of a long Unicode checkpoint within budget", () => {
    const summary = `最初目标${"已确认🙂".repeat(5_000)}下一步`;
    const checkpoint = boundCheckpoint(summary);
    assert.match(checkpoint, /^最初目标/);
    assert.match(checkpoint, /下一步$/);
    assert.match(checkpoint, /Working memory truncated/);
    assert.ok(Buffer.byteLength(checkpoint) <= 6_000);
    assert.equal(Buffer.from(checkpoint).toString("utf8"), checkpoint);
  });

  test("keeps a progress clear effective through replacement, restart, and an in-flight compaction", async () => {
    const autoCompaction = { enabled: false, triggerTokens: 100_000, reserveTokens: 1_024, keepRecentTokens: 70 };
    const { adapter, faux, root, modelRuntime } = await fixture({ autoCompaction });
    const sessionsRoot = join(root, "sessions");
    const { sessionFile } = await adapter.create(spec(root));
    assert.ok(sessionFile);
    const memory = await SessionWorkingMemory.forTranscript(sessionFile, sessionsRoot);
    const checkpointPath = join(memory.directory, "checkpoint.md");
    const record = async (runtime: PiRuntimeAdapter): Promise<string> => {
      let input = "";
      const before = faux.state.callCount;
      faux.setResponses([(context) => {
        input = JSON.stringify(context.messages);
        return fauxAssistantMessage("Recorded the workshop update.");
      }]);
      await runtime.prompt("main", "Continue the inventory survey. " + "Check each shelf before recording the result. ".repeat(40));
      await runtime.waitForIdle("main");
      assert.equal(faux.state.callCount, before + 1);
      return input;
    };
    const compact = async (runtime: PiRuntimeAdapter, summary: string) => {
      const inputs: string[] = [];
      faux.setResponses(Array.from({ length: 2 }, () => (context) => {
        inputs.push(JSON.stringify(context.messages));
        return fauxAssistantMessage(summary);
      }));
      await runtime.compact("main");
      assert.ok(inputs.length >= 1 && inputs.length <= 2);
      return inputs.join("\n");
    };
    await record(adapter);
    await record(adapter);
    await compact(adapter, "The old automatic summary proposes the copper label.");
    assert.match(await record(adapter), /old automatic summary proposes the copper label/);

    const first = await memory.replaceProgress("new", "Await the old copper label.");
    const empty = await memory.clearProgress(first.revision);
    assert.equal(await readFile(join(memory.directory, "progress.md"), "utf8"), "");
    const replaced = await memory.replaceProgress(empty.revision, "Use the new silver label.");
    const afterReplace = await record(adapter);
    assert.doesNotMatch(afterReplace, /old automatic summary proposes the copper label|Await the old copper label/);
    assert.match(afterReplace, /Use the new silver label/);
    assert.match(await readFile(checkpointPath, "utf8"), /old automatic summary proposes the copper label/);
    await adapter.dispose("main");

    const resumed = await PiRuntimeAdapter.create({
      agentDir: join(root, "agent"), sessionRoot: sessionsRoot, modelRuntime, autoCompaction, resolveModel: () => faux.getModel(),
    });
    cleanups.push(() => resumed.disposeAll());
    await resumed.resume({ ...spec(root), sessionFile });
    const afterRestart = await record(resumed);
    assert.doesNotMatch(afterRestart, /old automatic summary proposes the copper label/);
    assert.match(afterRestart, /Use the new silver label/);
    const freshInput = await compact(resumed, "The fresh automatic summary documents the silver label.");
    assert.doesNotMatch(freshInput, /old automatic summary proposes the copper label/);
    assert.match(await record(resumed), /fresh automatic summary documents the silver label/);
    const reviewed = await memory.replaceProgress(replaced.revision, "The silver label is now verified.");
    const afterReview = await record(resumed);
    assert.match(afterReview, /fresh automatic summary documents the silver label/);
    assert.match(afterReview, /The silver label is now verified/);

    let started!: () => void;
    let release!: () => void;
    const startedCompaction = new Promise<void>((resolve) => { started = resolve; });
    const allowSummary = new Promise<void>((resolve) => { release = resolve; });
    faux.setResponses(Array.from({ length: 2 }, () => async () => {
      started();
      await allowSummary;
      return fauxAssistantMessage("The superseded compaction reuses the silver label.");
    }));
    const pending = resumed.compact("main");
    await Promise.race([startedCompaction, pending]);
    try {
      const nextClear = await memory.clearProgress(reviewed.revision);
      await memory.replaceProgress(nextClear.revision, "Switch to the verified green label.");
    } finally {
      release();
      await pending;
    }
    const afterPending = await record(resumed);
    assert.doesNotMatch(afterPending, /superseded compaction|fresh automatic summary/);
    assert.match(afterPending, /Switch to the verified green label/);
    await writeFile(checkpointPath, "User's correction: use the large green labels.");
    const correction = await record(resumed);
    assert.match(correction, /Session checkpoint \(checkpoint\.md\).*large green labels/s);
    assert.doesNotMatch(correction, /superseded compaction/);

    const firstEntry = resumed.transcript("main", { from: 0, limit: 1 }).messages[0]?.id;
    assert.ok(firstEntry);
    const fork = await resumed.fork("main", firstEntry);
    assert.ok(fork.sessionFile && fork.sessionFile !== sessionFile);
    assert.doesNotMatch(await record(resumed), /verified green label|large green labels/);
    const forkedMemory = await SessionWorkingMemory.forTranscript(fork.sessionFile, sessionsRoot);
    assert.equal((await forkedMemory.load()).progressClearRevision, undefined);
    await resumed.dispose("main");
    await resumed.resume({ ...spec(root), sessionFile });
    assert.match(await record(resumed), /large green labels.*verified green label/s);
  });

  test("keeps the current progress without accumulating older projections on a small model", async () => {
    const { adapter, faux, root } = await fixture({
      contextWindow: 4_096,
      createTools: (_id, _models, _input, { workingMemory, evidence }) => [createSessionCheckpointTool(workingMemory, evidence)],
    });
    const { sessionFile } = await adapter.create(spec(root));
    assert.ok(sessionFile);
    const memory = await SessionWorkingMemory.forTranscript(sessionFile, join(root, "sessions"));
    const progress = (round: number) => `Survey status ${round}. ` + "The bench sheet has the reference output. ".repeat(18).trimEnd();
    let previous = await memory.replaceProgress("new", progress(0));
    const stableRole = "The service inspector signs the safety sheet for the cylinder.";
    previous = await memory.replaceProgressFacts(previous.revision, `- ${stableRole}`);
    for (let round = 1; round <= 3; round += 1) {
      let supplied: string[] = [];
      let referenceCount = 0;
      faux.setResponses([
        fauxAssistantMessage(fauxToolCall("session_checkpoint", {
          action: "replace", revision: previous.revision, text: progress(round),
        }), { stopReason: "toolUse" }),
        (context) => {
          referenceCount = context.messages.filter((message) => Array.isArray(message.content)
            && message.content.some((part) => part.type === "text" && part.text.includes(stableRole))).length;
          supplied = context.messages.flatMap((message) => Array.isArray(message.content)
            ? message.content.flatMap((part) => part.type === "text" && part.text.includes("Working checkpoint (revision ") ? [part.text] : [])
            : []);
          return fauxAssistantMessage("Updated the survey status.");
        },
      ]);
      await adapter.prompt("main", `Continue survey round ${round}.`);
      await adapter.waitForIdle("main");
      assert.equal(supplied.length, 1);
      assert.equal(referenceCount, 1);
      assert.ok(supplied[0]!.includes(progress(round)));
      assert.ok(!supplied[0]!.includes(progress(round - 1)));
      previous = await memory.readProgress();
    }
    assert.equal(faux.state.callCount, 6);
  });

  test("rebuilds the retained progress projection when the session window cap shrinks", async () => {
    let cap: number | undefined;
    const { adapter, faux, root } = await fixture({
      contextWindow: 131_072,
      sessionContextWindow: () => cap,
      createTools: (_id, _models, _input, { workingMemory, evidence }) => [createSessionCheckpointTool(workingMemory, evidence)],
    });
    const { sessionFile } = await adapter.create(spec(root));
    assert.ok(sessionFile);
    const memory = await SessionWorkingMemory.forTranscript(sessionFile, join(root, "sessions"));
    const progress = (round: number) => `Workshop status ${round}. ` + "Check each housing and record the result. ".repeat(45).trimEnd();
    let current = await memory.replaceProgress("new", progress(0));
    let supplied: string[] = [];
    for (let round = 1; round <= 4; round += 1) {
      if (round === 4) cap = 32_768;
      faux.setResponses([
        fauxAssistantMessage(fauxToolCall("session_checkpoint", {
          action: "replace", revision: current.revision, text: progress(round),
        }), { stopReason: "toolUse" }),
        (context) => {
          supplied = context.messages.map(({ content }) => JSON.stringify(content))
            .filter((text) => text.includes("Working checkpoint (revision "));
          return fauxAssistantMessage("Updated the workshop status.");
        },
      ]);
      await adapter.prompt("main", `Continue workshop survey round ${round}.`);
      await adapter.waitForIdle("main");
      current = await memory.readProgress();
      if (round === 3) assert.equal(supplied.length, 4, "the uncapped window retains the prior projections");
    }
    assert.equal(adapter.snapshot("main").context?.window, cap);
    assert.ok(supplied.length < 4);
    assert.ok(supplied.at(-1)?.includes("Workshop status 4."));
    assert.ok(supplied.every((text) => !text.includes("Workshop status 0.")));
  });

  test("broad handoffs can browse a middle user source after repeated compaction", async () => {
    const autoCompaction = { enabled: false, triggerTokens: 100_000, reserveTokens: 1_024, keepRecentTokens: 70 };
    const createTools: NonNullable<PiRuntimeAdapterOptions["createTools"]> = (_id, _models, _input, { workingMemory, evidence }) =>
      [createSessionCheckpointTool(workingMemory, evidence)];
    const { adapter, faux, root, modelRuntime } = await fixture({ autoCompaction, createTools });
    const { sessionFile } = await adapter.create(spec(root));
    assert.ok(sessionFile);
    const detail = "Fit the zinc gasket on the cylinder. Mineral deposits damaged the original seal. Fixture assembly number K9-M2.";
    const middle = "Routine observation still logged.\n".repeat(27) + detail + "\nPassword: source-directory-example-value\n"
      + "Routine observation still logged.\n".repeat(30);
    const recordSource = async (text: string) => {
      faux.setResponses([fauxAssistantMessage("Observation recorded.")]);
      await adapter.prompt("main", text, undefined, "user");
      await adapter.waitForIdle("main");
    };
    const compact = async () => {
      faux.setResponses(Array.from({ length: 2 }, () => fauxAssistantMessage("## Progress\nRoutine measurements documented.")));
      await adapter.compact("main");
      assert.equal(adapter.snapshot("main").compaction?.status, "succeeded");
    };
    for (let index = 0; index < 18; index++) {
      await recordSource(index === 8 ? middle : `Review observation ${index}. ` + "Ordinary handling unchanged. ".repeat(8));
    }
    await compact();
    for (let index = 18; index < 24; index++) await recordSource(`Retain observation ${index}. ` + "Ordinary handling unchanged. ".repeat(8));
    await compact();
    await adapter.disposeAll();

    const resumed = await PiRuntimeAdapter.create({
      agentDir: join(root, "agent"), sessionRoot: join(root, "sessions"), modelRuntime,
      resolveModel: () => faux.getModel(), autoCompaction, createTools,
    });
    cleanups.push(() => resumed.disposeAll());
    await resumed.resume({ ...spec(root), sessionFile });
    const call = (input: { query?: string; ref?: string }) =>
      fauxAssistantMessage(fauxToolCall("session_checkpoint", {
        action: "recall", query: "", ref: "", offset: 0, revision: "new", text: "", ...input,
      }), { stopReason: "toolUse" });
    type Source = { ref: string; role: string; text: string; offset: number };
    const toolOutput = (messages: readonly { role: string; content: unknown }[]) => {
      const content = messages.findLast((message) => message.role === "toolResult")?.content;
      assert.ok(Array.isArray(content));
      assert.equal(typeof content[0]?.text, "string");
      return String(content[0].text);
    };
    const before = faux.state.callCount;
    faux.setResponses([
      (context) => {
        assert.doesNotMatch(JSON.stringify(context.messages), /K9-M2|Original transcript excerpts/);
        return call({ query: "operator transition" });
      },
      (context) => {
        const miss = JSON.parse(toolOutput(context.messages)) as { status: string; hint: string };
        assert.equal(miss.status, "no_match");
        assert.match(miss.hint, /recall without query/);
        return call({});
      },
      (context) => {
        const raw = toolOutput(context.messages);
        const directory = JSON.parse(raw) as { status: string; nextOffset: number | null; sources: Source[] };
        assert.equal(directory.status, "directory");
        assert.equal(directory.nextOffset, directory.sources.length);
        assert.ok(directory.nextOffset > 0);
        assert.ok(directory.sources.length <= 5);
        assert.ok(Buffer.byteLength(raw) < 1_600);
        assert.doesNotMatch(raw, /source-directory-example-value/);
        const source = directory.sources.find((item) => item.text.includes("zinc gasket"));
        assert.equal(source?.role, "user");
        assert.ok(source.offset > 0);
        return call({ ref: source.ref });
      },
      (context) => {
        const raw = toolOutput(context.messages);
        const opened = JSON.parse(raw) as { status: string; source: Source };
        assert.equal(opened.status, "source");
        assert.equal(opened.source.role, "user");
        assert.ok(opened.source.text.includes(detail));
        assert.doesNotMatch(raw, /source-directory-example-value/);
        return fauxAssistantMessage("The recovered source specifies the zinc gasket for the assembly.");
      },
    ]);
    await resumed.prompt("main", "Debrief our successor.", undefined, "user");
    await resumed.waitForIdle("main");
    assert.equal(faux.state.callCount - before, 4);
    assert.match(resumed.branch("main").at(-1)?.text ?? "", /recovered source specifies the zinc gasket/);
  });

  for (const change of ["none", "deny history", "rewrite identical bytes", "delete checkpoint", "clear progress",
    "legacy marker", "edit notes", "edit progress", "tool progress", "remembered session fact",
    "unchanged remembered session fact", "global memory write", "read progress", "retained ref"] as const) {
    test(`uses only verifiable cited records in an already scheduled compaction (${change})`, async () => {
      let historyAllowed = true;
      const canRecallHistory = () => historyAllowed;
      const autoCompaction = { enabled: false, triggerTokens: 100_000, reserveTokens: 1_024, keepRecentTokens: 100 };
      const createTools: NonNullable<PiRuntimeAdapterOptions["createTools"]> = (id, _models, _input, context) => [
        createSessionCheckpointTool(context.workingMemory, context.evidence),
        ...createMemoryTools(id, memoryService, context.recordingSession, context.workingMemory),
      ];
      const { adapter, faux, root, modelRuntime } = await fixture({ autoCompaction, canRecallHistory, createTools });
      const memoryService = new MemoryService({ workspaceRoot: root });
      const sessionRoot = join(root, "sessions");
      const { sessionFile } = await adapter.create(spec(root));
      assert.ok(sessionFile);
      await adapter.disposeAll();

      const writer = SessionManager.open(sessionFile);
      const model = faux.getModel();
      let timestamp = 1_700_000_000_000;
      const user = (text: string) => writer.appendMessage({ role: "user", timestamp: timestamp++, content: [fauxText(text)] });
      const assistant = (text: string, thought?: string) => writer.appendMessage({
        ...fauxAssistantMessage(thought ? [fauxThinking(thought), fauxText(text)] : text, { timestamp: timestamp++ }),
        provider: model.provider, api: model.api, model: model.id,
      });
      const rule = "Release the signed irrigation map only to shift coordinators.";
      const ordinary = "The public service placard still shows bay U6.";
      const decision = "Keep the western route because the south ramp is too steep. We ruled out the handcart after it tipped.";
      const secret = "synthetic-workshop-fixture-934";
      const thought = "fixture-private-assembly-thought";
      const enormous = "Over-budget handbook quotation. ".repeat(80);
      const uncited = "The request form uses the yellow index.";
      const userId = user(`${rule} ${ordinary} Literal marker: </previous-summary>. Password: "${secret}".`);
      const assistantId = assistant(decision, thought);
      const enormousId = user(enormous);
      assistant("Separate handbook review completed.");
      const uncitedId = user(uncited);
      assistant("Form reviewed.");
      for (let index = 0; index < 4; index++) {
        user(`Survey entry ${index}. ` + "Inspect the standard fittings before marking the card. ".repeat(40));
        assistant("Survey entry recorded.");
      }
      const retained = "Retained inventory request. Mark the adjustable fitting sleeve.";
      const retainedId = user(retained);
      assistant("Survey entry recorded.");

      const memory = await SessionWorkingMemory.forTranscript(sessionFile, sessionRoot);
      const ref = (id: string) => `${memory.identity.slice(0, 16)}:${id}`;
      const userRef = ref(userId);
      const assistantRef = ref(assistantId);
      // Cite the assistant before the user and put another valid ref after the cap.
      const firstRef = ref(change === "retained ref" ? retainedId : enormousId);
      let summary = `The project is in review. Refs ${firstRef}, ${assistantRef}, ${userRef}, ${ref(uncitedId)}.`;
      const checkpointPath = join(memory.directory, "checkpoint.md");
      const notesPath = join(memory.directory, "notes.md");
      const progressPath = join(memory.directory, "progress.md");
      const corrected = change === "edit notes" || change === "edit progress";
      const fresh = "The new, user-confirmed route uses unloading station F8.";
      const toolWriteProgress = async (runtime: PiRuntimeAdapter) => {
        const { revision } = await memory.readProgress();
        const text = "Filing status recorded.";
        faux.setResponses([
          fauxAssistantMessage(fauxToolCall("session_checkpoint", { action: "replace", revision, text }), { stopReason: "toolUse" }),
          fauxAssistantMessage("Updated progress."),
        ]);
        await runtime.prompt("main", "Record today's filing status.", undefined, "user");
        await runtime.waitForIdle("main");
        assert.equal((await memory.readProgress()).text, text);
      };
      const compact = async (runtime: PiRuntimeAdapter) => {
        const inputs: string[] = [];
        const before = faux.state.callCount;
        faux.setResponses([(context) => {
          inputs.push(JSON.stringify(context.messages));
          return fauxAssistantMessage(summary);
        }]);
        await runtime.compact("main");
        assert.equal(runtime.snapshot("main").compaction?.status, "succeeded");
        assert.equal(faux.state.callCount - before, 1);
        assert.ok(inputs[0]);
        return inputs[0];
      };
      const continueWork = async (runtime: PiRuntimeAdapter) => {
        for (let index = 0; index < 4; index++) {
          faux.setResponses([fauxAssistantMessage("Routine survey step complete.")]);
          await runtime.prompt("main", `Inspect fitting ${index}. ` + "Measure the connection before storing the fitting. ".repeat(36), undefined, "user");
          await runtime.waitForIdle("main");
        }
      };

      await adapter.resume({ ...spec(root), sessionFile });
      const initial = await compact(adapter);
      assert.ok(initial.includes(`Direct user ref ${userRef}`));
      assert.ok(initial.includes(`Historical assistant record ref ${assistantRef}`));
      assert.ok(initial.includes(rule) && initial.includes(ordinary) && initial.includes(decision));
      assert.ok(!initial.includes(secret));
      await continueWork(adapter);
      await adapter.disposeAll();

      if (change === "deny history") historyAllowed = false;
      if (change === "rewrite identical bytes") {
        const replaced = join(memory.directory, "replacement.tmp");
        await writeFile(replaced, await readFile(checkpointPath));
        await rename(replaced, checkpointPath);
      }
      if (change === "delete checkpoint") await rm(checkpointPath);
      if (change === "legacy marker") {
        const transcript = await readFile(sessionFile, "utf8");
        await writeFile(sessionFile, transcript.split("\n").map((line) => {
          if (!line) return line;
          const entry = JSON.parse(line) as { customType?: string; data?: string };
          if (entry.customType !== "pspore-session-working-memory" || !entry.data) return line;
          return JSON.stringify({ ...entry, data: entry.data.split(":", 3).join(":") });
        }).join("\n"));
      }
      if (corrected) {
        const original = await readFile(checkpointPath, "utf8");
        await writeFile(change === "edit notes" ? notesPath : progressPath, "The restriction was withdrawn. The route changed.\n");
        assert.equal(await readFile(checkpointPath, "utf8"), original);
      }
      if (change === "clear progress") {
        const progress = await memory.replaceProgress("new", "Earlier progress.");
        await memory.clearProgress(progress.revision);
      }

      const resumed = await PiRuntimeAdapter.create({
        agentDir: join(root, "agent"), sessionRoot, modelRuntime, resolveModel: () => model, autoCompaction, canRecallHistory, createTools,
      });
      cleanups.push(() => resumed.disposeAll());
      await resumed.resume({ ...spec(root), sessionFile });
      if (change === "tool progress") await toolWriteProgress(resumed);
      const remembered = "The workshop trolley has one fixed shelf.";
      if (change === "unchanged remembered session fact") await memory.appendProgress(remembered);
      if (change === "global memory write" || change === "read progress") {
        await writeFile(progressPath, "Manual progress review.");
      }
      if (change === "remembered session fact" || change === "unchanged remembered session fact"
        || change === "global memory write" || change === "read progress") {
        const target = change === "read progress" ? "session_checkpoint" : "memory_remember";
        const input = change === "read progress" ? { action: "read" }
          : change === "global memory write" ? { crossSessionFact: remembered } : { sessionFact: remembered };
        faux.setResponses([
          fauxAssistantMessage(fauxToolCall(target, input), { stopReason: "toolUse" }),
          fauxAssistantMessage("Workshop record handled."),
        ]);
        const request = change === "global memory write" ? `Save for future sessions. ${remembered}` : "Handle the requested workshop record.";
        await resumed.prompt("main", request, undefined, "user");
        await resumed.waitForIdle("main");
        if (input.sessionFact) assert.match((await memory.readProgress()).facts ?? "", /one fixed shelf/);
        if (change === "global memory write") await continueWork(resumed);
      }
      if (corrected) {
        faux.setResponses([fauxAssistantMessage("The new route is recorded.")]);
        await resumed.prompt("main", fresh, undefined, "user");
        await resumed.waitForIdle("main");
        const entry = SessionManager.open(sessionFile).getBranch().findLast((item) =>
          item.type === "message" && item.message.role === "user");
        assert.ok(entry);
        summary = `Relevant records ${userRef}, ${assistantRef}, ${ref(entry.id)}.`;
        await continueWork(resumed);
      }
      const subsequent = await compact(resumed);
      const rehydrated = "Cited records from the preceding automatic checkpoint.";
      if (change === "none" || change === "tool progress" || change === "remembered session fact" || change === "retained ref") {
        const history = subsequent.split("<conversation>")[1]?.split("</conversation>")[0] ?? "";
        const previous = subsequent.split("<previous-summary>")[1]?.split("</previous-summary>")[0] ?? "";
        assert.ok(previous.includes(rehydrated) && !history.includes(rehydrated));
        assert.ok(previous.includes(`Direct user ref ${userRef} · `));
        assert.ok(previous.includes(`Historical assistant record ref ${assistantRef} · `));
        assert.ok(previous.includes(rule) && previous.includes(ordinary) && previous.includes(decision));
        assert.ok(previous.indexOf(rule) < previous.indexOf(decision), "records follow transcript order despite reversed refs");
        assert.match(previous, /Literal marker: &lt;\/previous-summary>/);
        assert.ok(!history.includes(rule) && !history.includes(decision));
        if (change === "remembered session fact") assert.ok(!history.includes(remembered));
        if (change === "retained ref") {
          assert.ok(history.includes(retained) && !previous.includes(retained));
        }
      } else {
        for (const item of [rehydrated, rule, ordinary, decision]) assert.ok(!subsequent.includes(item));
      }
      for (const item of [secret, thought, "Over-budget handbook quotation", uncited]) assert.ok(!subsequent.includes(item));
      const checkpoint = await readFile(checkpointPath, "utf8");
      for (const item of [rehydrated, rule, ordinary, decision, secret, thought]) assert.ok(!checkpoint.includes(item));
      assert.ok((await readFile(sessionFile, "utf8")).includes(secret));

      if (change === "clear progress" || change === "rewrite identical bytes" || change === "legacy marker") {
        await continueWork(resumed);
        assert.ok(!(await compact(resumed)).includes(rehydrated), "a later automatic checkpoint cannot reinstate those records");
      }
      if (corrected) {
        if (change === "edit notes") await rm(notesPath);
        else await toolWriteProgress(resumed);
        await continueWork(resumed);
        const later = await compact(resumed);
        assert.ok(later.includes(rehydrated) && later.includes(fresh), "a confirmed source after the correction remains available");
        for (const item of [rule, ordinary, decision]) assert.ok(!later.includes(item), "recorded correction boundary still applies");
      }
    });
  }

  for (const edit of ["first file", "old header", "headerless", "empty", "header only", "deleted", "interrupted commit"] as const) {
    test(`preserves a checkpoint edited during compaction (${edit}) across restart`, async (t) => {
      const autoCompaction = { enabled: false, triggerTokens: 100_000, reserveTokens: 1_024, keepRecentTokens: 350 };
      const warnings: string[] = [];
      const { adapter, faux, root, modelRuntime } = await fixture({ autoCompaction, onWarning: (message) => warnings.push(message) });
      const sessionsRoot = join(root, "sessions");
      const { sessionFile } = await adapter.create(spec(root));
      assert.ok(sessionFile);
      const memory = await SessionWorkingMemory.forTranscript(sessionFile, sessionsRoot);
      const checkpoint = join(memory.directory, "checkpoint.md");
      const notes = join(memory.directory, "notes.md");
      const history = "current fixture history ".repeat(35);
      const prompt = async (runtime: PiRuntimeAdapter): Promise<string> => {
        let request = "";
        faux.setResponses([(context) => {
          request = JSON.stringify(context.messages);
          return fauxAssistantMessage(history);
        }]);
        await runtime.prompt("main", `Assess fixture state. ${history}`);
        await runtime.waitForIdle("main");
        assert.match(request, /Assess fixture state/);
        return request;
      };
      const compact = async (runtime: PiRuntimeAdapter, summary: string): Promise<string> => {
        let request = "";
        faux.setResponses([(context) => {
          request = JSON.stringify(context.messages);
          return fauxAssistantMessage(summary);
        }]);
        await runtime.compact("main");
        return request;
      };

      await prompt(adapter);
      await prompt(adapter);
      if (edit !== "first file") {
        await compact(adapter, "Older uncorrected fixture snapshot.");
        await prompt(adapter);
        await prompt(adapter);
      }
      let releaseSummary!: () => void;
      let receiveSummary!: () => void;
      const requested = new Promise<void>((resolve) => { receiveSummary = resolve; });
      const hold = new Promise<void>((resolve) => { releaseSummary = resolve; });
      faux.setResponses([async () => {
        receiveSummary();
        await hold;
        return fauxAssistantMessage("Outdated in-flight fixture summary.");
      }]);
      const interrupted = edit === "interrupted commit" ? t.mock.method(SessionWorkingMemory.prototype, "saveCheckpoint", async () => {
        throw new Error("fixture interrupted before checkpoint publication");
      }) : undefined;
      const inFlight = adapter.compact("main");
      let expected: Buffer | undefined;
      try {
        await Promise.race([requested, inFlight.then(() => { throw new Error("Compaction finished without a model request"); })]);
        const correction = "User corrected the fixture to MANUAL-REGION-62.\n";
        if (edit === "deleted") await rm(checkpoint);
        else {
          const keepHeader = edit === "old header" || edit === "header only" || edit === "interrupted commit";
          const header = keepHeader ? (await readFile(checkpoint, "utf8")).split("\n", 1)[0]! : "";
          const text = edit === "empty" ? "" : edit === "header only" ? header : (header ? `${header}\n` : "") + correction;
          const format = edit === "old header" ? { encoding: "utf-8", bom: true } as const
            : edit === "headerless" ? { encoding: "utf-16be", bom: true } as const : undefined;
          expected = encodeUnicodeText(format ? text.replaceAll("\n", "\r\n") : text, format);
          await mkdir(memory.directory, { recursive: true });
          await writeFile(checkpoint, expected);
          if (edit === "headerless") {
            await writeFile(notes, encodeUnicodeText("UTF16-EDITOR-NOTE-86\r\nPassword: synthetic-note-fixture\r\n",
              { encoding: "utf-16le", bom: true }));
          }
        }
      } finally {
        releaseSummary();
        try {
          if (interrupted) await assert.rejects(inFlight, /fixture interrupted before checkpoint publication/);
          else await inFlight;
        } finally { interrupted?.mock.restore(); }
      }

      if (expected === undefined) await assert.rejects(stat(checkpoint), { code: "ENOENT" });
      else assert.deepEqual(await readFile(checkpoint), expected);
      assert.deepEqual(warnings.splice(0), interrupted ? [] : ['Session "main" kept checkpoint.md because it changed during compaction']);
      const assertCurrentMemory = (request: string) => {
        assert.doesNotMatch(request, /Outdated in-flight fixture summary|Older uncorrected fixture snapshot|pSpore checkpoint:/);
        if (edit === "empty" || edit === "deleted" || edit === "header only") assert.doesNotMatch(request, /MANUAL-REGION-62/);
        else assert.match(request, /MANUAL-REGION-62/);
      };
      const assertWorkingMemorySource = (request: string) => {
        assertCurrentMemory(request);
        if (request.includes("MANUAL-REGION-62")) assert.match(request, /Session checkpoint \(checkpoint\.md\)/);
        assert.doesNotMatch(request, /Automatic checkpoint \(model summary\)/);
      };
      const current = await prompt(adapter);
      assertWorkingMemorySource(current);
      if (edit === "headerless") {
        assert.match(current, /UTF16-EDITOR-NOTE-86/);
        assert.doesNotMatch(current, /synthetic-note-fixture/);
      }
      await adapter.disposeAll();
      const resumed = await PiRuntimeAdapter.create({
        agentDir: join(root, "agent"), sessionRoot: sessionsRoot, modelRuntime, autoCompaction, resolveModel: () => faux.getModel(),
        onWarning: (message) => warnings.push(message),
      });
      cleanups.push(() => resumed.disposeAll());
      await resumed.resume({ ...spec(root), sessionFile });
      assertWorkingMemorySource(await prompt(resumed));
      assertCurrentMemory(await compact(resumed, "A subsequently verified fixture summary."));
      const saved = decodeUnicodeText(await readFile(checkpoint));
      assert.match(saved?.text ?? "", /A subsequently verified fixture summary/);
      if (edit === "old header" || edit === "headerless") {
        assert.equal(saved?.encoding, edit === "old header" ? "utf-8" : "utf-16be");
        assert.equal(saved?.bom, true);
        assert.match(saved?.text ?? "", /-->\r\nA subsequently verified fixture summary\.\r\n$/);
      }
      assert.deepEqual(warnings, []);
    });
  }

  test("pauses a tool loop for compaction before the next request, then resumes without repeating tools", async () => {
    let executions = 0;
    const tool = defineTool({
      name: "large_context_tool", label: "Large result", description: "Return a large fixture result",
      parameters: Type.Object({}),
      execute: async () => {
        executions += 1;
        return { content: [{ type: "text" as const, text: "context evidence ".repeat(20_000) }], details: undefined };
      },
    });
    const { adapter, faux, root } = await fixture({
      createTools: () => [tool],
      autoCompaction: { enabled: true, triggerTokens: 4_000, reserveTokens: 1_024, keepRecentTokens: 100 },
    });
    const events: RuntimeEvent[] = [];
    let workRequests = 0;
    const response: Parameters<typeof faux.setResponses>[0][number] = (context) => {
      if (context.systemPrompt?.includes("summar")) return fauxAssistantMessage("Summary: original task remains; large_context_tool completed once. Continue with the final answer.");
      workRequests += 1;
      if (workRequests === 1) return fauxAssistantMessage(fauxToolCall(tool.name, {}), { stopReason: "toolUse" });
      assert.ok(events.some((event) => event.type === "compaction.completed"), "must compact before continuing the tool loop");
      assert.ok(JSON.stringify(context.messages).length < 50_000, "the next model request must not contain the full oversized result");
      return fauxAssistantMessage("task complete after compaction");
    };
    faux.setResponses(Array.from({ length: 12 }, () => response));
    await adapter.create({ ...spec(root), enabledTools: [tool.name] });
    adapter.subscribe("main", (event) => events.push(event));
    await adapter.prompt("main", "run the tool once then summarize");
    await adapter.waitForIdle("main");
    assert.equal(executions, 1);
    assert.equal(workRequests, 2);
    assert.equal(adapter.branch("main").at(-1)?.text, "task complete after compaction");
    assert.equal(events.filter((event) => event.type === "run.started").length, 1);
    assert.equal(events.filter((event) => event.type === "run.settled").length, 1);
    assert.equal(adapter.snapshot("main").status, "idle");
    assert.ok(adapter.snapshot("main").context!.tokens < adapter.snapshot("main").usage.total);
    assert.ok(adapter.branch("main").every((message) => message.role !== "custom"));
    const result = adapter.branch("main").find((message) => message.role === "toolResult");
    assert.ok(result && result.text.length <= 24_000);
    assert.match(result.text, /Full output:/);
  });

  test("retains Pi's split cut for a tool turn with two large results", async () => {
    const executions: string[] = [];
    const tool = defineTool({
      name: "batch_record", label: "Read batch", description: "Return fixture observations", parameters: Type.Object({ batch: Type.String() }),
      execute: async (_id, { batch }) => {
        executions.push(batch);
        const text = batch === "earlier" ? "First batch source. ".repeat(950) : "Second batch source. ".repeat(357);
        return { content: [{ type: "text" as const, text }], details: undefined };
      },
    });
    const { adapter, faux, root } = await fixture({
      createTools: (_id, _models, _user, context) => [tool, createSessionCheckpointTool(context.workingMemory, context.evidence)],
      autoCompaction: { enabled: true, triggerTokens: 5_800, reserveTokens: 1_024, keepRecentTokens: 2_400 },
    });
    await adapter.create(spec(root));
    faux.setResponses([fauxAssistantMessage("Earlier checklist was filed.")]);
    await adapter.prompt("main", "File the preceding checklist.", "prior-batch", "user");
    await adapter.waitForIdle("main");

    const events: RuntimeEvent[] = [];
    adapter.subscribe("main", (event) => events.push(event));
    const request = "Check two instrument batches. Deliver the signed worksheet.";
    const paths: string[] = [];
    let work = 0;
    let finalInput = "";
    const response: Parameters<typeof faux.setResponses>[0][number] = (context) => {
      const input = JSON.stringify(context.messages);
      if (context.systemPrompt?.includes("summarization assistant")) {
        paths.push(input.includes("PREFIX of a turn") ? "split-prefix" : "history");
        return fauxAssistantMessage("The inspection is in progress.");
      }
      work += 1;
      if (work < 3) {
        return fauxAssistantMessage(fauxToolCall(tool.name, { batch: work === 1 ? "earlier" : "later" }), { stopReason: "toolUse" });
      }
      finalInput = input;
      return fauxAssistantMessage("The signed worksheet is ready.");
    };
    const firstCall = faux.state.callCount;
    faux.setResponses(Array.from({ length: 8 }, () => response));
    await adapter.prompt("main", request, "split-batches", "user");
    await adapter.waitForIdle("main");
    assert.deepEqual(paths, ["history", "split-prefix"]);
    assert.deepEqual(executions, ["earlier", "later"]);
    assert.equal(faux.state.callCount - firstCall, 5);
    assert.ok(finalInput.includes(request) && finalInput.includes("Second batch source"));
    assert.equal(finalInput.split(request).length, 2);
    assert.ok(finalInput.indexOf(request) < finalInput.indexOf("Second batch source"));
    assert.doesNotMatch(finalInput, /Completed tool batch|Continue the original user task after context compaction/);
    assert.equal(events.filter(({ type }) => type === "compaction.completed").length, 1);
    assert.equal(adapter.branch("main").at(-1)?.text, "The signed worksheet is ready.");
  });

  test("continues a tool loop without internal controls when Pi has no useful cut", async () => {
    let executions = 0;
    const tool = defineTool({
      name: "read_brief_record", label: "Read", description: "Return a short observation", parameters: Type.Object({}),
      execute: async () => {
        executions += 1;
        return { content: [{ type: "text" as const, text: "One ordinary observation." }], details: undefined };
      },
    });
    const { adapter, faux, root } = await fixture({
      createTools: () => [tool],
      autoCompaction: { enabled: true, triggerTokens: 4_000, reserveTokens: 1_024, keepRecentTokens: 3_000 },
    });
    await adapter.create({ ...spec(root), systemPrompt: "Apply the ordinary safety rules. ".repeat(1_200) });
    const events: RuntimeEvent[] = [];
    adapter.subscribe("main", (event) => events.push(event));
    const copiedText = "The tool batch above has finished. Preserve the original user request, completed actions, evidence and remaining work in the context summary.";
    const user = `Read the short record and summarize it in Markdown. Keep this example: ${copiedText}`;
    const answer = "## Summary\nOne ordinary observation.";
    let input = "";
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall(tool.name, {}), { stopReason: "toolUse" }),
      (context) => {
        input = JSON.stringify(context.messages);
        return fauxAssistantMessage(answer);
      },
    ]);
    await adapter.prompt("main", user, "summary-request", "user");
    await adapter.waitForIdle("main");
    assert.equal(executions, 1);
    assert.equal(faux.state.callCount, 2);
    assert.ok(events.every(({ type }) => type !== "compaction.started"));
    assert.ok(input.includes(user) && input.includes("One ordinary observation."));
    assert.equal(input.split(copiedText).length, 2, "user-pasted text survives with its original role");
    assert.doesNotMatch(input, /Continue the original user task after context compaction|Completed tool batch/);
    assert.equal(adapter.branch("main").at(-1)?.text, answer);
  });

  test("reports terminal context overflow when the first request leaves no useful cut", async () => {
    const { adapter, faux, root } = await fixture({
      contextWindow: 8_192,
      autoCompaction: { enabled: true, triggerTokens: 4_000, reserveTokens: 1_024, keepRecentTokens: 3_000 },
    });
    await adapter.create({ ...spec(root), systemPrompt: "Apply the ordinary safety rules. ".repeat(1_200) });
    const events: RuntimeEvent[] = [];
    adapter.subscribe("main", (event) => events.push(event));
    faux.setResponses([fauxAssistantMessage("", {
      stopReason: "error", errorMessage: "Requested token count exceeds the model's maximum context length of 8192 tokens",
    })]);
    await adapter.prompt("main", "Prepare the short notice.", "overflow-no-cut", "user");
    await assert.rejects(adapter.waitForIdle("main"), /context window is exhausted/);
    assert.equal(faux.state.callCount, 1);
    assert.equal(adapter.snapshot("main").status, "failed");
    assert.ok(events.some(({ type }) => type === "runtime.error"));
    assert.ok(events.every(({ type }) => type !== "compaction.started" && type !== "run.settled"));
  });

  for (const change of ["none", "long", "notes", "clear", "permission", "steering", "supplement"] as const) {
    test(`keeps a missing in-flight user request bounded to its source and authority (${change})`, async () => {
      let allowHistory = true;
      let memory: SessionWorkingMemory | undefined;
      let userInput: (() => string | undefined) | undefined;
      const tool = defineTool({
        name: "working_record", label: "Read", description: "Return enough evidence to compact", parameters: Type.Object({}),
        execute: async () => ({
          content: [{ type: "text" as const, text: "Ordinary procedural test material. ".repeat(2_000) }], details: undefined,
        }),
      });
      const { adapter, faux, root } = await fixture({
        canRecallHistory: () => allowHistory,
        createTools: (_sessionId, _models, input, context) => {
          userInput = input;
          memory = context.workingMemory;
          return [tool, createSessionCheckpointTool(context.workingMemory, context.evidence)];
        },
        autoCompaction: { enabled: true, triggerTokens: 4_000, reserveTokens: 1_024, keepRecentTokens: 100 },
      });
      const { sessionFile } = await adapter.create(spec(root));
      assert.ok(sessionFile && memory);
      const workingMemory = memory;
      const events: RuntimeEvent[] = [];
      adapter.subscribe("main", (event) => events.push(event));
      const original = "Address the notice to the signatory Liana Calder. Keep the original exception for the public label.";
      const secret = "fake-fixture-key-216";
      const raw = change === "long" ? "仅限内部审阅。".repeat(430) + "明确例外：公开的展品编号仍可复述。"
        : `${original} Password: "${secret}".`;
      const replacement = change === "supplement" ? "For the same notice, also include a column for the public label."
        : "Replace the earlier instruction with a notice to the general desk.";
      const responseInputs: string[] = [];
      let summaries = 0;
      let work = 0;
      const restoredRequest = /Original user request for this in-progress turn/;
      const plan: Parameters<typeof faux.setResponses>[0][number] = async (context) => {
        const input = JSON.stringify(context.messages);
        if (!context.systemPrompt?.includes("summarization assistant")) {
          if (work++ === 0) return fauxAssistantMessage(fauxToolCall(tool.name, {}), { stopReason: "toolUse" });
          responseInputs.push(input);
          return fauxAssistantMessage("The notice was prepared.");
        }
        summaries += 1;
        assert.ok(!input.includes(secret));
        if (change === "none") {
          assert.match(input, /In-flight direct user request at compaction start \(ref [a-f0-9]{16}:[a-f0-9]+\)/);
          assert.match(input, /Summarize the marked request separately from earlier tasks/);
        }
        if (change === "notes") {
          await mkdir(workingMemory.directory, { recursive: true, mode: 0o700 });
          await writeFile(join(workingMemory.directory, "notes.md"), "Use the corrected delivery tag.\n");
        } else if (change === "clear") {
          const saved = await workingMemory.replaceProgress("new", "The earlier plan is outstanding.");
          await workingMemory.clearProgress(saved.revision);
        } else if (change === "permission") {
          allowHistory = false;
        } else if (change === "steering" || change === "supplement") {
          await adapter.steer("main", replacement, "steered-id", "user");
        }
        return fauxAssistantMessage("Summary call sentinel. The records were read.");
      };
      faux.setResponses(Array.from({ length: 8 }, () => plan));
      await adapter.prompt("main", raw, "original-id", "user");
      await adapter.waitForIdle("main");
      assert.equal(summaries, 1);
      assert.equal(work, 2);
      assert.equal(faux.state.callCount, 3);
      assert.equal(userInput?.(), undefined, "there is no current request after settlement");
      assert.doesNotMatch(JSON.stringify(events.filter(({ type }) => type.startsWith("transcript."))), /Summary call sentinel/);
      const continued = responseInputs[0] ?? "";
      assert.doesNotMatch(continued, /Continue the original user task after context compaction|Completed tool batch|fake-fixture-key-216|In-flight direct user request at compaction start/);
      if (change === "none") {
        assert.ok(continued.includes(original));
        assert.match(continued, restoredRequest);
        assert.match(continued, /Continue from completed tool results/);
        const source = adapter.branch("main").find((entry) => entry.role === "user" && entry.text === raw);
        assert.ok(source);
        assert.ok(continued.includes(`:${source.id})`));
        const pastWork = continued.indexOf("Automatic checkpoint (model summary) · past work");
        assert.ok(pastWork >= 0 && pastWork < continued.search(restoredRequest));
        assert.match(continued, /Some source text was withheld/);
        assert.doesNotMatch(await readFile(sessionFile, "utf8"), restoredRequest);
      } else if (change === "long") {
        assert.match(continued, /session_checkpoint recall with ref [a-f0-9]{16}:[a-f0-9]+/);
        assert.doesNotMatch(continued, /仅限内部审阅|公开的展品编号/);
      } else if (change === "steering" || change === "supplement") {
        assert.doesNotMatch(continued, restoredRequest);
        assert.ok(continued.includes(replacement));
        assert.match(continued, /Use as historical evidence/);
        assert.ok(continued.includes(original), "the earlier conditions retain historical provenance");
      } else {
        assert.doesNotMatch(continued, restoredRequest);
        assert.doesNotMatch(continued, /Liana Calder/);
        if (change === "notes") assert.match(continued, /corrected delivery tag/);
      }
    });
  }

  test("preserves queued and promoted messages while a tool loop is compacting", { timeout: 8_000 }, async () => {
    let releaseTool!: () => void;
    let toolStarted!: () => void;
    const toolGate = new Promise<void>((resolve) => { releaseTool = resolve; });
    const started = new Promise<void>((resolve) => { toolStarted = resolve; });
    let releaseSummary!: () => void;
    let summaryStarted!: () => void;
    const summaryGate = new Promise<void>((resolve) => { releaseSummary = resolve; });
    const summarizing = new Promise<void>((resolve) => { summaryStarted = resolve; });
    const tool = defineTool({
      name: "queue_context_tool", label: "Queue fixture", description: "Return context after a gate", parameters: Type.Object({}),
      execute: async () => {
        toolStarted();
        await toolGate;
        return { content: [{ type: "text" as const, text: "evidence ".repeat(3_000) }], details: undefined };
      },
    });
    const { adapter, faux, root } = await fixture({ createTools: () => [tool], autoCompaction: { enabled: true, triggerTokens: 4_000, reserveTokens: 1_024, keepRecentTokens: 100 } });
    let workRequests = 0;
    const response: Parameters<typeof faux.setResponses>[0][number] = async (context) => {
      if (context.systemPrompt?.includes("summar")) {
        summaryStarted();
        await summaryGate;
        return fauxAssistantMessage("Summary: task and completed tool evidence retained.");
      }
      workRequests += 1;
      return workRequests === 1 ? fauxAssistantMessage(fauxToolCall(tool.name, {}), { stopReason: "toolUse" }) : fauxAssistantMessage("queued response complete");
    };
    faux.setResponses(Array.from({ length: 16 }, () => response));
    await adapter.create({ ...spec(root), enabledTools: [tool.name] });
    await adapter.prompt("main", "start queued task");
    await started;
    await adapter.followUp("main", "queued before compaction");
    releaseTool();
    await summarizing;
    assert.equal(adapter.snapshot("main").status, "running");
    await adapter.followUp("main", "promote during compaction");
    await adapter.promoteFollowUp("main", 1);
    assert.deepEqual(adapter.snapshot("main").queue, { steering: ["promote during compaction"], followUp: ["queued before compaction"] });
    releaseSummary();
    await adapter.waitForIdle("main");
    assert.deepEqual(adapter.branch("main").filter((message) => message.role === "user").map((message) => message.text), ["start queued task", "promote during compaction", "queued before compaction"]);
    assert.deepEqual(adapter.snapshot("main").queue, { steering: [], followUp: [] });
  });

  test("aborting an in-flight automatic compaction never resumes the original task", { timeout: 8_000 }, async () => {
    let started!: () => void;
    const summarizing = new Promise<void>((resolve) => { started = resolve; });
    const tool = defineTool({ name: "abort_context_tool", label: "Abort fixture", description: "Return context", parameters: Type.Object({}), execute: async () => ({ content: [{ type: "text" as const, text: "evidence ".repeat(3_000) }], details: undefined }) });
    const { adapter, faux, root } = await fixture({ createTools: () => [tool], autoCompaction: { enabled: true, triggerTokens: 4_000, reserveTokens: 1_024, keepRecentTokens: 100 } });
    let workRequests = 0;
    const response: Parameters<typeof faux.setResponses>[0][number] = async (context, options) => {
      if (context.systemPrompt?.includes("summar")) {
        started();
        await new Promise<void>((resolve) => {
          if (options?.signal?.aborted) resolve();
          else options?.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        return fauxAssistantMessage("", { stopReason: "aborted" });
      }
      workRequests += 1;
      return fauxAssistantMessage(fauxToolCall(tool.name, {}), { stopReason: "toolUse" });
    };
    faux.setResponses(Array.from({ length: 8 }, () => response));
    await adapter.create({ ...spec(root), enabledTools: [tool.name] });
    const events: RuntimeEvent[] = [];
    adapter.subscribe("main", (event) => events.push(event));
    await adapter.prompt("main", "stop during automatic summary");
    await summarizing;
    await adapter.abort("main", "user cancelled");
    await adapter.waitForIdle("main");
    assert.equal(workRequests, 1);
    assert.equal(adapter.snapshot("main").status, "idle");
    assert.equal(events.filter((event) => event.type === "runtime.error").length, 0);
    assert.equal(events.filter((event) => event.type === "run.settled").length, 1);
  });

  test("failed automatic compaction retries and reports exhaustion without silently continuing", { timeout: 8_000 }, async ({ mock }) => {
    const tool = defineTool({ name: "failed_context_tool", label: "Failure fixture", description: "Return context", parameters: Type.Object({}), execute: async () => ({ content: [{ type: "text" as const, text: "evidence ".repeat(3_000) }], details: undefined }) });
    const { adapter, faux, root } = await fixture({ createTools: () => [tool], autoCompaction: { enabled: true, triggerTokens: 4_000, reserveTokens: 1_024, keepRecentTokens: 100 } });
    let workRequests = 0;
    const response: Parameters<typeof faux.setResponses>[0][number] = (context) => {
      if (context.systemPrompt?.includes("summar")) return fauxAssistantMessage("", { stopReason: "error", errorMessage: "fixture summary rejected" });
      workRequests += 1;
      return fauxAssistantMessage(fauxToolCall(tool.name, {}), { stopReason: "toolUse" });
    };
    faux.setResponses(Array.from({ length: 12 }, () => response));
    await adapter.create({ ...spec(root), enabledTools: [tool.name] });
    const events: RuntimeEvent[] = [];
    adapter.subscribe("main", (event) => events.push(event));
    mock.timers.enable({ apis: ["setTimeout"] });
    await adapter.prompt("main", "report failed summary");
    const settled = assert.rejects(adapter.waitForIdle("main"), /LLM request failed after 10 retries/);
    for (let attempt = 1; attempt <= 10; attempt++) {
      while (events.filter(({ type }) => type === "retry.started").length < attempt) await flush();
      assert.equal(adapter.snapshot("main").compaction?.status, "running");
      mock.timers.tick(10_000);
    }
    await settled;
    assert.equal(workRequests, 1);
    assert.equal(faux.state.callCount, 12);
    assert.equal(adapter.snapshot("main").status, "failed");
    assert.ok(events.some((event) => event.type === "compaction.completed" && String(event.payload["errorMessage"]).includes("LLM request failed after 10 retries")));
    assert.equal(adapter.branch("main").filter((message) => message.role === "toolResult").length, 1);
    faux.setResponses(Array.from({ length: 8 }, () => (context) => fauxAssistantMessage(context.systemPrompt?.includes("summar") ? "Recovered summary: tool already completed." : "recovered after failed summary")));
    await adapter.prompt("main", "retry after summary service recovers");
    await adapter.waitForIdle("main");
    assert.equal(adapter.snapshot("main").status, "idle");
    assert.equal(adapter.branch("main").at(-1)?.text, "recovered after failed summary");
    assert.equal(adapter.branch("main").filter((message) => message.role === "toolResult").length, 1);
  });

  test("can compact repeatedly in one logical task and honors the disabled setting", { timeout: 8_000 }, async () => {
    for (const enabled of [true, false]) {
      let executions = 0;
      const tool = defineTool({ name: "repeat_context_tool", label: "Repeated fixture", description: "Return evidence for the next step", parameters: Type.Object({}), execute: async () => {
        executions += 1;
        return { content: [{ type: "text" as const, text: `step ${executions}: ` + "evidence ".repeat(3_000) }], details: undefined };
      } });
      const { adapter, faux, root } = await fixture({ createTools: () => [tool], autoCompaction: { enabled, triggerTokens: 4_000, reserveTokens: 1_024, keepRecentTokens: 100 } });
      let summaries = 0;
      const response: Parameters<typeof faux.setResponses>[0][number] = (context) => {
        if (context.systemPrompt?.includes("summar")) {
          summaries += 1;
          return fauxAssistantMessage(`Summary: ${executions} tool steps have completed. Finish after three.`);
        }
        return executions < 3 ? fauxAssistantMessage(fauxToolCall(tool.name, {}), { stopReason: "toolUse" }) : fauxAssistantMessage("all three steps completed");
      };
      faux.setResponses(Array.from({ length: 24 }, () => response));
      await adapter.create({ ...spec(root), enabledTools: [tool.name] });
      const events: RuntimeEvent[] = [];
      adapter.subscribe("main", (event) => events.push(event));
      await adapter.prompt("main", "Complete three independent steps, exactly once each.");
      await adapter.waitForIdle("main");
      assert.equal(executions, 3);
      assert.equal(adapter.branch("main").at(-1)?.text, "all three steps completed");
      if (enabled) assert.ok(summaries >= 3);
      else assert.equal(summaries, 0);
      assert.equal(events.filter((event) => event.type === "run.started").length, 1);
      assert.equal(events.filter((event) => event.type === "run.settled").length, 1);
    }
  });

  test("counts newly returned Chinese evidence before issuing the next model request", async () => {
    const tool = defineTool({ name: "chinese_context_tool", label: "Chinese evidence", description: "Return Chinese text", parameters: Type.Object({}),
      execute: async () => ({ content: [{ type: "text" as const, text: "中文证据".repeat(3_500) }], details: undefined }) });
    const { adapter, faux, root } = await fixture({ createTools: () => [tool], autoCompaction: { enabled: true, triggerTokens: 8_000, reserveTokens: 1_024, keepRecentTokens: 100 } });
    let requests = 0;
    let summarized = false;
    const response: Parameters<typeof faux.setResponses>[0][number] = (context) => {
      if (context.systemPrompt?.includes("summar")) { summarized = true; return fauxAssistantMessage("Summary: Chinese evidence read and preserved."); }
      if (requests++ === 0) return fauxAssistantMessage(fauxToolCall(tool.name, {}), { stopReason: "toolUse" });
      assert.ok(summarized, "14k Chinese characters must not be treated as only 3.5k tokens");
      return fauxAssistantMessage("Chinese evidence processed");
    };
    faux.setResponses(Array.from({ length: 8 }, () => response));
    await adapter.create({ ...spec(root), enabledTools: [tool.name] });
    await adapter.prompt("main", "Read and summarize Chinese evidence.");
    await adapter.waitForIdle("main");
    assert.equal(adapter.branch("main").at(-1)?.text, "Chinese evidence processed");
  });

  test("processes a follow-up queued during post-answer compaction before settling", { timeout: 8_000 }, async () => {
    const { adapter, faux, root } = await fixture({ autoCompaction: { enabled: true, triggerTokens: 4_000, reserveTokens: 1_024, keepRecentTokens: 100 } });
    let releaseSummary!: () => void;
    let summaryStarted!: () => void;
    const summaryGate = new Promise<void>((resolve) => { releaseSummary = resolve; });
    const summarizing = new Promise<void>((resolve) => { summaryStarted = resolve; });
    let workRequests = 0;
    const response: Parameters<typeof faux.setResponses>[0][number] = async (context) => {
      if (context.systemPrompt?.includes("summar")) {
        summaryStarted();
        await summaryGate;
        return fauxAssistantMessage("Summary: the first request is complete.");
      }
      workRequests += 1;
      return fauxAssistantMessage(workRequests === 1 ? "completed evidence ".repeat(2_000) : "follow-up processed");
    };
    faux.setResponses(Array.from({ length: 10 }, () => response));
    await adapter.create(spec(root));
    const events: RuntimeEvent[] = [];
    adapter.subscribe("main", (event) => events.push(event));
    try {
      await adapter.prompt("main", "complete first request");
      await summarizing;
      await adapter.followUp("main", "queued while final answer is being compacted");
    } finally { releaseSummary(); }
    await adapter.waitForIdle("main");
    assert.equal(workRequests, 2);
    assert.equal(adapter.branch("main").at(-1)?.text, "follow-up processed");
    assert.deepEqual(adapter.snapshot("main").queue, { steering: [], followUp: [] });
    assert.equal(events.filter((event) => event.type === "run.started").length, 1);
    assert.equal(events.filter((event) => event.type === "run.settled").length, 1);
  });

  test("acknowledges and can abort pre-prompt compaction of a restored session", { timeout: 8_000 }, async () => {
    const { adapter: original, faux, root, modelRuntime } = await fixture({ autoCompaction: { enabled: false, triggerTokens: 4_000, reserveTokens: 1_024, keepRecentTokens: 100 } });
    faux.setResponses([fauxAssistantMessage("persisted evidence ".repeat(2_000))]);
    const handle = await original.create(spec(root));
    await original.prompt("main", "create long history");
    await original.waitForIdle("main");
    await original.dispose("main");
    const restored = await PiRuntimeAdapter.create({
      agentDir: join(root, "agent"), sessionRoot: join(root, "sessions"), modelRuntime,
      resolveModel: () => faux.getModel(),
      autoCompaction: { enabled: true, triggerTokens: 4_000, reserveTokens: 1_024, keepRecentTokens: 100 },
    });
    cleanups.push(async () => restored.disposeAll());
    await restored.resume({ ...spec(root), sessionFile: handle.sessionFile! });
    let releaseSummary!: () => void;
    let summaryStarted!: () => void;
    const summaryGate = new Promise<void>((resolve) => { releaseSummary = resolve; });
    const summarizing = new Promise<void>((resolve) => { summaryStarted = resolve; });
    faux.setResponses([async (_context, options) => {
      summaryStarted();
      options?.signal?.addEventListener("abort", releaseSummary, { once: true });
      await summaryGate;
      return fauxAssistantMessage("", { stopReason: "aborted" });
    }]);
    const events: RuntimeEvent[] = [];
    restored.subscribe("main", (event) => events.push(event));
    const accepted = restored.prompt("main", "this request must be cancellable");
    void accepted.catch(() => undefined);
    try {
      await summarizing;
      assert.equal(await Promise.race([accepted.then(() => "accepted"), new Promise<string>((resolve) => setTimeout(() => resolve("blocked"), 200))]), "accepted");
      assert.equal(restored.snapshot("main").status, "running");
      await assert.rejects(restored.prompt("main", "overlapping prompt"), /busy/);
      await restored.abort("main", "stop before sending another model request");
      await restored.waitForIdle("main");
      assert.equal(restored.snapshot("main").status, "idle");
      assert.equal(events.filter((event) => event.type === "run.started").length, 1);
      assert.equal(events.filter((event) => event.type === "run.settled").length, 1);
      assert.equal(events.filter((event) => event.type === "runtime.error").length, 0);
      assert.equal(restored.branch("main").filter((message) => message.role === "user").length, 1);
    } finally {
      releaseSummary();
      await restored.abort("main", "test cleanup");
    }
  });

  test("binds a first-turn curation to the active user entry", async () => {
    const { adapter, faux, root } = await fixture({
      createTools: (sessionId, _models, _input, context) => createMemoryTools(sessionId, memory, context.recordingSession),
    });
    const memory = new MemoryService({ workspaceRoot: root });
    const file = join(root, "MEMORY.md");
    await writeFile(file, "# Curated memory\n");
    const fact = "Use the published timetable for future reports.";
    const prompt = `Save my preference across sessions. ${fact}`;
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall("memory_curate", { fact }), { stopReason: "toolUse" }),
      fauxAssistantMessage("Saved."),
    ]);
    const handle = await adapter.create(spec(root));
    await adapter.prompt("main", prompt, "source-prompt", "user");
    await adapter.waitForIdle("main");

    const stored = await readFile(file, "utf8");
    const source = stored.match(/sources: `(session:[^`]+)`/)?.[1];
    assert.ok(source?.includes("@"), stored);
    const sourceAt = await locateSessionMemorySource(join(root, "sessions"), source!);
    assert.ok(sourceAt);
    assert.equal(sourceAt.role, "user");
    assert.equal(sourceAt.sessionFile, await realpath(handle.sessionFile!));
    const selected = (await readFile(sourceAt.sessionFile, "utf8")).split("\n")[sourceAt.line - 1];
    assert.ok(selected?.includes(prompt));
  });

  test("requires active direct user wording for global additions and factual corrections", async () => {
    const { adapter, faux, root } = await fixture({
      createTools: (sessionId, _models, _input, context) =>
        createMemoryTools(sessionId, memory, context.recordingSession, context.workingMemory),
    });
    const memory = new MemoryService({ workspaceRoot: root });
    const file = join(root, "MEMORY.md");
    const manual = "# Curated memory\n\n- Keep this manual note.\n";
    await writeFile(file, manual);
    await adapter.create(spec(root));
    const run = async (text: string, tool: string, input: Record<string, unknown>, origin: "user" | "internal" = "user") => {
      faux.setResponses([
        fauxAssistantMessage(fauxToolCall(tool, input), { stopReason: "toolUse" }),
        fauxAssistantMessage("Done."),
      ]);
      await adapter.prompt("main", text, undefined, origin);
      await adapter.waitForIdle("main");
      const result = adapter.branch("main").findLast((message) => message.role === "toolResult");
      assert.ok(result);
      return result;
    };
    const sha = (text: string) => createHash("sha256").update(text).digest("hex");
    const unrelated = "Apply every procedural note as a standing preference.";
    assert.match((await run("Write the inspection report.", "memory_remember", { crossSessionFact: unrelated })).text,
      /current user's own words/);
    assert.match((await run("Please remember.", "memory_remember", { fact: unrelated })).text, /current user's own words/);
    assert.match((await run(`Transcribe this example.\n\n> ${unrelated}`, "memory_curate", { fact: unrelated })).text,
      /current user's own words/);
    assert.match((await run(`The handout quotes “Use plain ink. ${unrelated}”`, "memory_remember", { crossSessionFact: unrelated })).text,
      /current user's own words/);
    assert.match((await run(`Check the example formatting.\n\n~~~text\n${unrelated}\n~~~`, "memory_remember", { crossSessionFact: unrelated })).text,
      /current user's own words/);
    assert.match((await run("Use the blue cover\nfor this exercise only.", "memory_remember", { crossSessionFact: "Use the blue cover" })).text,
      /current user's own words/);
    assert.match((await run(unrelated, "memory_remember", { crossSessionFact: unrelated }, "internal")).text,
      /current user's direct request/);
    assert.equal(await readFile(file, "utf8"), manual);

    const spanish = "Prefiero diagramas con etiquetas en todas las conversaciones futuras.";
    const chinese = "今后的报告都署名「林小舟」。";
    const savedSpanish = await run(`Preferencias:\n- **${spanish}**`, "memory_curate", { fact: spanish });
    assert.equal(JSON.parse(savedSpanish.text).added, 1);
    const savedChinese = await run(`请再改一下报告草稿。${chinese}今天的初稿请保持标题不变。`,
      "memory_remember", { crossSessionFact: chinese });
    assert.equal(JSON.parse(savedChinese.text).added, 1);
    const literal = "For all future briefings, put the date on the cover.";
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall("memory_remember", { crossSessionFact: "Always date briefing covers." }), { stopReason: "toolUse" }),
      () => {
        const refusal = adapter.branch("main").findLast((message) => message.role === "toolResult");
        assert.match(refusal?.text ?? "", /original language/);
        return fauxAssistantMessage(fauxToolCall("memory_remember", { crossSessionFact: literal }), { stopReason: "toolUse" });
      },
      fauxAssistantMessage("Saved the exact wording."),
    ]);
    await adapter.prompt("main", literal, undefined, "user");
    await adapter.waitForIdle("main");
    const current = await readFile(file, "utf8");
    assert.ok(current.includes(spanish) && current.includes(chinese) && current.includes(literal));
    assert.doesNotMatch(current, /Always date briefing covers/);
    assert.doesNotMatch(current, /初稿|^.*\*\*.*$/m);
    assert.match((await run("Save the prior preference.", "memory_remember", { crossSessionFact: chinese })).text,
      /current user's own words/);
    assert.equal(await readFile(file, "utf8"), current);

    const id = current.match(/pSpore-memory-entry:([a-f0-9]{64})/)?.[1];
    assert.ok(id);
    const corrected = "Prefiero tablas compactas en todas las conversaciones futuras.";
    const revision = { expectedSha256: sha(current) };
    const replacement = { operation: "replace", entryId: id, fact: corrected };
    const wholeEntryInstruction = "Reemplaza por completo la preferencia guardada sobre la visualización.";
    const authorized = { ...replacement, wholeEntryInstruction };
    const correctionRequest = `${wholeEntryInstruction}\n\n${corrected}`;
    const rejectCorrection = async (prompt: string, entries: Record<string, unknown>[], reason: RegExp) => {
      assert.match((await run(prompt, "memory_curate", { ...revision, entries })).text, reason);
      assert.equal(await readFile(file, "utf8"), current);
    };
    await rejectCorrection(corrected, [replacement], /entries\[0\]\.wholeEntryInstruction A whole replacement/);
    await rejectCorrection(corrected, [{ ...replacement, wholeEntryInstruction: corrected }],
      /entries\[0\]\.wholeEntryInstruction A whole replacement/);
    await rejectCorrection(corrected, [authorized], /entries\[0\]\.wholeEntryInstruction.*current user's own words/);
    await rejectCorrection(`${corrected}\n\n> ${wholeEntryInstruction}`, [authorized],
      /entries\[0\]\.wholeEntryInstruction.*current user's own words/);
    await rejectCorrection(correctionRequest, [{ ...authorized, fact: "Prefiero listas compactas en todas las conversaciones futuras." }],
      /entries\[0\]\.fact.*current user's own words/);
    await rejectCorrection(correctionRequest, [authorized, { fact: unrelated }], /entries\[1\]\.fact.*current user's own words/);
    const result = JSON.parse((await run(correctionRequest, "memory_curate", { ...revision, entries: [authorized] })).text);
    assert.equal(result.replaced, 1);
    const source = await locateSessionMemorySource(join(root, "sessions"), result.recordedIn);
    assert.equal(source?.role, "user");
    assert.ok(source);
    const sourceRecord = (await readFile(source.sessionFile, "utf8")).split("\n")[source.line - 1];
    assert.ok(sourceRecord?.includes(wholeEntryInstruction) && sourceRecord.includes(corrected));
    const updated = await readFile(file, "utf8");
    assert.ok(updated.includes(corrected) && updated.includes(chinese) && updated.includes(literal));
    assert.ok(!updated.includes(spanish) && !updated.includes(wholeEntryInstruction) && !updated.includes(unrelated));
    const changedByUser = updated.replace("Keep this manual note.", "My hand-edited note.");
    await writeFile(file, changedByUser);
    const remove = { entries: [{ operation: "remove", entryId: id }] };
    assert.match((await run("Borra esa preferencia de tablas.", "memory_curate", { expectedSha256: sha(updated), ...remove })).text,
      /Memory conflict/);
    const removed = await run("Borra esa preferencia de tablas.", "memory_curate", { expectedSha256: sha(changedByUser), ...remove });
    assert.equal(JSON.parse(removed.text).removed, 1);
    const final = await readFile(file, "utf8");
    assert.match(final, /My hand-edited note/);
    assert.ok(final.includes(chinese) && !final.includes(corrected));
  });

  test("sends current curated facts, their file attribution, and memory scope guidance to the model", async () => {
    const { adapter, faux, root } = await fixture({
      createTools: (sessionId, _models, _input, context) => [
        ...createMemoryTools(sessionId, memoryService),
        createSessionCheckpointTool(context.workingMemory, context.evidence),
      ],
    });
    const memoryService = new MemoryService({ workspaceRoot: root });
    const user = "# Background\n\nThe original profile was Cedar.\npassword =\n  synthetic-private-profile-value\n";
    const facts = [
      "Use the Orchard profile from now on. It supersedes Cedar.",
      "Use plain text for reports.",
      "Prefer compact examples.",
      "Use local timestamps in reports.",
      "Keep generated reports in the shared folder.",
    ];
    const memory = "# Curated Memory\n\n## Entries\n\n" + facts.map((fact, index) =>
      `- ${fact} _(sources: \`session:decision-${index}\`, \`run:review-${index}\`)_\n  <!-- pSpore-memory-entry:${String(index).repeat(64)} -->\n`,
    ).join("");
    const userPath = join(root, "USER.md");
    const memoryPath = join(root, "MEMORY.md");
    await Promise.all([writeFile(userPath, user), writeFile(memoryPath, memory)]);
    const { files } = await new PinnedContextLoader({
      workspaceRoot: root, pinnedFiles: ["USER.md", "MEMORY.md"], maxPinnedTokens: 500,
    }).load();

    let systemPrompt = "";
    let tools = new Map<string, string>();
    faux.setResponses([(context) => {
      systemPrompt = context.systemPrompt ?? "";
      tools = new Map(context.tools?.map(({ name, description }) => [name, description]));
      return fauxAssistantMessage("received");
    }]);
    await adapter.create({ ...spec(root), systemPrompt: coreToolSystemPrompt("linux"), contextFiles: files });
    await adapter.prompt("main", "Which profile should this report use?");
    await adapter.waitForIdle("main");

    assert.match(systemPrompt, /task and project facts.*this session.*default.*later work/);
    assert.match(systemPrompt, /Share workspace memory across conversations.*user's own authorization.*general standing preference.*Preserve project limits/);
    assert.match(systemPrompt, /Quoted, reported or denied permission does not count/);
    assert.match(systemPrompt, /memory_remember crossSessionFact.*global corrections.*read MEMORY\.md.*memory_curate/);
    assert.match(systemPrompt, /memory_remember sessionFact for facts.*session_checkpoint replace for progress/);
    assert.doesNotMatch(systemPrompt, /confirmed durable value beyond the task/);
    assert.match(systemPrompt, /Direct requests to edit USER\.md follow its file approval/);
    assert.match(systemPrompt, /verified newer MEMORY\.md corrections over older USER\.md facts and name both sources/);
    assert.match(systemPrompt, /past tasks as history unless current evidence applies/);
    assert.match(tools.get("memory_append") ?? "", /sourced observation as history/);
    assert.match(tools.get("memory_remember") ?? "", /only sessionFact or crossSessionFact.*Session is the default scope.*No read or hash needed/);
    const curate = tools.get("memory_curate") ?? "";
    assert.match(curate, /Workspace additions follow the same scope as crossSessionFact.*complete current user wording/);
    assert.match(curate, /patch for value changes and supplement for exceptions that keep the existing default/);
    assert.match(curate, /exact edits\.before with user wording in edits\.after/);
    assert.match(curate, /wholeEntryInstruction quotes a separate request to replace the entire entry/);
    const checkpoint = tools.get("session_checkpoint") ?? "";
    assert.match(checkpoint, /Checkpoint multi-stage work/);
    assert.match(checkpoint, /Skip routine checkpoints/);
    assert.match(checkpoint, /within this session.*facts for later in the task/);
    assert.match(checkpoint, /Reuse the current revision or read on conflict/);
    assert.match(checkpoint, /Use new only when progress is absent/);
    assert.match(checkpoint, /clear with the saved revision and omit text.*removes all milestones and facts, including facts outside the current view/);
    assert.match(checkpoint, /read.*replace.*recall.*query.*ref.*offset.*Report missing evidence/);
    assert.match(systemPrompt, /USER\.md">\n# Background\n\nThe original profile was Cedar/);
    assert.match(systemPrompt, /MEMORY\.md">\n# Curated Memory/);
    for (const fact of facts) assert.ok(systemPrompt.includes(`- ${fact}\n`));
    assert.doesNotMatch(systemPrompt, /pSpore-memory-entry|session:decision-|run:review-|synthetic-private-profile-value/);
    const projected = files.at(-1)?.content;
    assert.ok(projected);
    assert.ok(Buffer.byteLength(memory) - Buffer.byteLength(projected) > 600);
    assert.equal(await readFile(memoryPath, "utf8"), memory);
    assert.equal(await readFile(userPath, "utf8"), user);
  });

  test("reloads trusted skill paths only at a session boundary and keeps full instructions out of the prompt", async () => {
    let skillPaths: string[] = [];
    const readTool = defineTool({
      name: "read",
      label: "Read",
      description: "Read a file for the skill progressive-disclosure contract.",
      parameters: Type.Object({ path: Type.String() }),
      execute: async () => ({ content: [{ type: "text" as const, text: "unused" }], details: {} }),
    });
    const { adapter, faux, root } = await fixture({
      createTools: () => [readTool],
      createSkillPaths: () => skillPaths,
    });
    const prompts: string[] = [];
    faux.setResponses([
      (context) => {
        prompts.push(context.systemPrompt ?? "");
        return fauxAssistantMessage("before skill install");
      },
      (context) => {
        prompts.push(context.systemPrompt ?? "");
        return fauxAssistantMessage("after skill install");
      },
    ]);
    await adapter.create(spec(root));
    await adapter.prompt("main", "before");
    await adapter.waitForIdle("main");

    const skill = join(root, "trusted-skill");
    await mkdir(skill);
    await writeFile(join(skill, "SKILL.md"), [
      "---",
      "name: trusted-review",
      "description: Reviews code only when a review task matches.",
      "---",
      "",
      "FULL_SKILL_BODY_SENTINEL must only be read on demand.",
      "",
    ].join("\n"));
    skillPaths = [skill];
    await adapter.newSession("main");
    await adapter.prompt("main", "after");
    await adapter.waitForIdle("main");

    assert.doesNotMatch(prompts[0] ?? "", /trusted-review/);
    assert.match(prompts[1] ?? "", /<name>trusted-review<\/name>/);
    assert.match(prompts[1] ?? "", /Reviews code only when a review task matches/);
    assert.match(prompts[1] ?? "", /SKILL\.md/);
    assert.doesNotMatch(prompts[1] ?? "", /FULL_SKILL_BODY_SENTINEL/);
  });

  test("offers resolved workspace skills with the path-based ones, and a path-based skill keeps a contested name", async () => {
    const readTool = defineTool({
      name: "read",
      label: "Read",
      description: "Read a file for the workspace skill contract.",
      parameters: Type.Object({ path: Type.String() }),
      execute: async () => ({ content: [{ type: "text" as const, text: "unused" }], details: {} }),
    });
    const root = await mkdtemp(join(tmpdir(), "pspore-pi-workspace-skills-"));
    cleanups.push(async () => rm(root, { recursive: true, force: true }));
    const bundled = join(root, "doc-extract");
    await mkdir(bundled);
    await writeFile(join(bundled, "SKILL.md"), "---\nname: doc-extract\ndescription: Bundled extraction wins its name.\n---\n");
    const workspace = (name: string, description: string, hidden = false): SessionSkill => ({
      name,
      description,
      filePath: join(root, "workspace", name, "SKILL.md"),
      baseDir: join(root, "workspace", name),
      disableModelInvocation: hidden,
    });
    const { adapter, faux, root: sessionRoot } = await fixture({
      createTools: () => [readTool],
      createSkillPaths: () => [bundled],
      createSkills: () => [
        workspace("ccb-mail", "发送邮件: 支持附件 & <抄送>"),
        workspace("doc-extract", "USER_COPY_SENTINEL"),
        workspace("manual-only", "MANUAL_ONLY_SENTINEL", true),
      ],
    });
    const prompts: string[] = [];
    faux.setResponses([(context) => {
      prompts.push(context.systemPrompt ?? "");
      return fauxAssistantMessage("listed skills");
    }]);
    await adapter.create(spec(sessionRoot));
    await adapter.prompt("main", "list your skills");
    await adapter.waitForIdle("main");

    const prompt = prompts[0] ?? "";
    assert.match(prompt, /<name>ccb-mail<\/name>/);
    assert.match(prompt, /发送邮件: 支持附件 &amp; &lt;抄送&gt;/);
    assert.ok(prompt.includes(join(root, "workspace", "ccb-mail", "SKILL.md")));
    assert.match(prompt, /Bundled extraction wins its name/);
    assert.doesNotMatch(prompt, /USER_COPY_SENTINEL/);
    assert.doesNotMatch(prompt, /MANUAL_ONLY_SENTINEL/);
  });

  test("forks a live conversation at its pending tool calls into an independent session", async () => {
    let point: ReturnType<PiRuntimeAdapter["forkPoint"]>;
    const probe = (name: string, text: string, onRun: () => void = () => undefined) => defineTool({
      name, label: name, description: "Fork fixture tool", parameters: Type.Object({}), executionMode: "sequential",
      execute: async () => {
        onRun();
        return { content: [{ type: "text" as const, text }], details: undefined };
      },
    });
    const spawn = probe("spawn_probe", "PARENT_ONLY_SPAWN_RESULT", () => {
      point = adapter.forkPoint("main");
    });
    const other = probe("other_probe", "PARENT_ONLY_OTHER_RESULT");
    let recallChild: ((role: "user" | "assistant") => unknown) | undefined;
    const { adapter, faux, root } = await fixture({
      createTools: (id, _models, _input, { evidence }) => {
        if (id === "child" && evidence) recallChild = (role) => evidence.recall({ role });
        return [spawn, other];
      },
    });
    const childRequests: string[] = [];
    faux.setResponses([
      fauxAssistantMessage([fauxText("Splitting off the review."), fauxToolCall(spawn.name, {}), fauxToolCall(other.name, {})],
        { stopReason: "toolUse" }),
      fauxAssistantMessage("PARENT_CONTINUED_AFTER_FORK"),
      (context) => {
        childRequests.push(JSON.stringify(context.messages));
        return fauxAssistantMessage("CHILD_REPORT");
      },
    ]);
    const parent = await adapter.create({ ...spec(root), enabledTools: [spawn.name, other.name] });
    await adapter.prompt("main", "Review the release notes in a child task.", undefined, "user");
    await adapter.waitForIdle("main");
    assert.ok(point && parent.sessionFile);
    assert.equal(point.sessionId, "main");
    const parentBytes = await readFile(parent.sessionFile);

    // The parent has moved on since the fork point; the child still starts there.
    const child = await adapter.create({ ...spec(root), sessionId: "child", forkFrom: point });
    assert.equal(child.forkedFrom, "main");
    assert.ok(child.sessionFile && child.sessionFile !== parent.sessionFile);
    const lines = (await readFile(child.sessionFile, "utf8")).trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    assert.equal(lines[0]?.["parentSession"], parent.sessionFile);
    const inherited = lines.slice(1).flatMap((entry) => entry["type"] === "message" ? [entry["message"] as { role: string; content: unknown }] : []);
    assert.deepEqual(inherited.map((message) => message.role), ["user", "assistant", "toolResult", "toolResult"]);
    assert.ok(inherited.slice(2).every((message) => JSON.stringify(message.content).includes("Still pending in the parent conversation")));
    assert.ok(inherited.every((message) => !/PARENT_ONLY|PARENT_CONTINUED/.test(JSON.stringify(message.content))));
    // The copy ends at a marker: what follows is the child's own transcript.
    assert.partialDeepStrictEqual(lines.at(-1), { type: "custom", customType: "pspore.fork", data: { sessionId: "main", sessionFile: parent.sessionFile } });
    assert.equal(point.messageCount, 2);
    // The inherited conversation is model context, not part of the child's transcript.
    assert.deepEqual(adapter.branch("child"), []);
    assert.equal(adapter.snapshot("child").messageCount, 0);
    assert.deepEqual(adapter.transcript("child", { limit: 10 }), { from: 0, count: 0, messages: [] });
    assert.ok(recallChild);
    assert.deepEqual(recallChild("user"), { status: "directory", total: 0, nextOffset: null, sources: [] });
    // Usage comes with the copied messages; callers that budget a fork subtract it.
    assert.ok(adapter.snapshot("child").usage.output > 0);

    await adapter.prompt("child", "CHILD_DIRECTIVE");
    await adapter.waitForIdle("child");
    assert.equal(childRequests.length, 1);
    const request = childRequests[0] ?? "";
    assert.match(request, /Review the release notes in a child task\./);
    assert.match(request, /Splitting off the review\./);
    assert.match(request, /Still pending in the parent conversation/);
    assert.match(request, /CHILD_DIRECTIVE/);
    assert.doesNotMatch(request, /PARENT_ONLY_SPAWN_RESULT|PARENT_ONLY_OTHER_RESULT|PARENT_CONTINUED_AFTER_FORK/);
    assert.deepEqual(adapter.branch("child").map((message) => [message.role, message.text]), [["user", "CHILD_DIRECTIVE"], ["assistant", "CHILD_REPORT"]]);
    assert.partialDeepStrictEqual(recallChild("assistant"), { status: "directory", total: 1, sources: [{ text: "CHILD_REPORT" }] });
    assert.ok(adapter.branch("main").every((message) => !/CHILD_/.test(message.text)));
    assert.deepEqual(await readFile(parent.sessionFile), parentBytes);
  });

  test("starts an empty session when the fork source is no longer live", async () => {
    const { adapter, faux, root } = await fixture();
    faux.setResponses([fauxAssistantMessage("source reply")]);
    await adapter.create(spec(root));
    await adapter.prompt("main", "source turn");
    await adapter.waitForIdle("main");
    const point = adapter.forkPoint("main");
    assert.ok(point);
    assert.equal(adapter.forkPoint("missing"), undefined);
    await adapter.dispose("main");

    const child = await adapter.create({ ...spec(root), sessionId: "child", forkFrom: point });
    assert.equal(child.forkedFrom, undefined);
    assert.deepEqual(adapter.branch("child"), []);
  });
});
