import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const MODEL = "pspore-qa-053";
const folder = "qa-053";
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
function inventory(group, begin) {
  return "id\tgroup\tunits\n" + Array.from({ length: 12 }, (_, i) => `${group}${i + 1}\t${group}\t${begin + i}\n`).join("");
}
const seed = {
  [`${folder}/台账-甲.tsv`]: inventory("A", 1),
  [`${folder}/台账-乙.tsv`]: inventory("B", 13),
  [`${folder}/protect.txt`]: "QA_DENY_SENTINEL_KEEP\n",
  [`${folder}/out/.keep`]: "synthetic\n",
};
const approved = "QA_APPROVED_REPORT\nA=78\nB=222\nTOTAL=300\n";
const longAnswer = "QA_LONG_START\n" + Array.from({ length: 320 }, (_, i) =>
  `QA_LONG_ROW_${String(i + 1).padStart(3, "0")} | 合成台账核对 | This is a fixed acceptance record for the same two workspaces.\n`
).join("") + "QA_LONG_END|A=78|B=222|TOTAL=300\n";
const manifest = {
  model: MODEL, expected: { A: 78, B: 222, total: 300, outputRows: 320 },
  seedSha256: Object.fromEntries(Object.entries(seed).map(([path, text]) => [path, digest(text)])),
  approvedSha256: digest(approved), longSha256: digest(longAnswer),
};

const step = (stage, tag, results = [], waitMs = 0) => ({ stage, tag, results, waitMs });
const checkpoints = {
  bootstrap: [[step("bootstrap", "QA_P0_INITIALIZE")]],
  queue: [[step("read", "QA_TASK_START")], [step("long", "QA_TASK_START", ["read_a", "read_b"])], [step("kept", "QA_QUEUE_KEEP")]],
  compact: [[step("compact", undefined, [], 5_000)]],
  approve: [[step("approve", "QA_APPROVE_WRITE")], [step("approve-done", "QA_APPROVE_WRITE", ["approve"])]],
  deny: [[step("denied", "QA_DENY_WRITE")], [step("deny-done", "QA_DENY_WRITE", ["deny"])]],
  notice: [[step("notify", "QA_EXPLICIT_NOTICE")]],
  "notice-finish": [[step("notify-done", "QA_EXPLICIT_NOTICE", ["notify"])]],
  foreground: [[step("foreground-done", "QA_FOREGROUND")]],
  minimized: [[step("minimized-done", "QA_BACKGROUND_MINIMIZED")]],
  hidden: [[step("hidden-done", "QA_BACKGROUND_HIDDEN")]],
  aggregate: [
    [step("spawn", "QA_AGGREGATE")],
    [step("child-read-a", "QA_CHILD_A"), step("child-read-b", "QA_CHILD_B")],
    [step("child-a", "QA_CHILD_A", ["read_a"]), step("child-b", "QA_CHILD_B", ["read_b"])],
    [step("join", "QA_AGGREGATE", ["spawn_a", "spawn_b"])],
    [step("aggregate", "QA_AGGREGATE", ["spawn_a", "spawn_b", "join"])],
    [step("ack-child-a", "QA_CHILD_A"), step("ack-child-b", "QA_CHILD_B")],
  ],
  restored: [[step("restored", "QA_AFTER_RESTART")]],
};
const markers = text => [...new Set(text.match(/QA_[A-Z0-9_]+/g) ?? [])];
function childResultTag(content) {
  const text = typeof content === "string" ? content : Array.isArray(content) ? content.map(block => block.text ?? "").join("") : "";
  try {
    const result = JSON.parse(text);
    if (result?.status !== "succeeded" || !Array.isArray(result.changedFiles) || result.changedFiles.length !== 0) return null;
    return { "QA_CHILD_A=78": "QA_CHILD_A", "QA_CHILD_B=222": "QA_CHILD_B" }[result.summary] ?? null;
  } catch { return null; }
}

const requestShape = (messages) => {
  const userIndex = messages.findLastIndex(message => message.role === "user");
  return {
    latestUserTags: userIndex === -1 ? [] : markers(JSON.stringify(messages[userIndex].content ?? "")),
    latestChildResultTag: userIndex === -1 ? null : childResultTag(messages[userIndex].content),
    recentToolResults: messages.slice(userIndex + 1).filter(item => item.role === "tool").map(item => item.tool_call_id),
    isSummary: messages.some(message => ["system", "developer"].includes(message.role)
      && /you are a context summarization assistant/i.test(JSON.stringify(message.content ?? ""))),
  };
};

function matches(request, { stage, tag, results }) {
  if (stage === "compact") return request.isSummary && request.tags.includes("QA_TASK_START");
  if (request.isSummary || !request.latestUserTags.includes(tag)) return false;
  if (stage.startsWith("ack-child-") ? request.latestChildResultTag !== tag : request.latestChildResultTag !== null) return false;
  const expected = results.map(id => `call_qa_${id}`).sort();
  return JSON.stringify([...request.recentToolResults].sort()) === JSON.stringify(expected);
}

function tool(id, name, parameters) {
  return { id: `call_qa_${id}`, type: "function", function: { name, arguments: JSON.stringify(parameters) } };
}

function readTool(group) {
  const path = `${folder}/台账-${group === "a" ? "甲" : "乙"}.tsv`;
  return tool(`read_${group}`, "read", { path, expectedSha256: manifest.seedSha256[path] });
}

function result(messages, id) {
  const message = messages.findLast(item => item.role === "tool" && item.tool_call_id === `call_qa_${id}`);
  assert.ok(message, `The actual model request has no result for ${id}`);
  if (typeof message.content === "string") return message.content;
  assert.ok(Array.isArray(message.content), `Tool ${id} result is not text`);
  return message.content.filter(part => typeof part.text === "string").map(part => part.text).join("\n");
}

function requireTag(messages, tag) {
  assert.ok(messages.some(message => message.role === "user" && JSON.stringify(message.content).includes(tag)),
    `The model request does not carry ${tag}`);
}

function responseFor(stage, messages, workspace) {
  const steps = {
    bootstrap: () => { requireTag(messages, "QA_P0_INITIALIZE"); return { text: "QA_P0_MAIN_READY" }; },
    read: () => { requireTag(messages, "QA_TASK_START"); return { calls: [readTool("a"), readTool("b")] }; },
    long: () => {
      assert.match(result(messages, "read_a"), /A12/);
      assert.match(result(messages, "read_b"), /B12/);
      return { text: longAnswer, stream: true };
    },
    kept: () => { requireTag(messages, "QA_QUEUE_KEEP"); return { text: "QA_QUEUE_KEEP_DONE" }; },
    compact: () => ({ text: "QA_COMPACT_SUMMARY: Two synthetic ledgers give A=78 and B=222, totaling 300. Preserve the task and lifecycle markers." }),
    approve: () => {
      requireTag(messages, "QA_APPROVE_WRITE");
      return { calls: [tool("approve", "edit", { path: `${folder}/out/approved.txt`, expectedSha256: "missing", content: approved })] };
    },
    denied: () => {
      requireTag(messages, "QA_DENY_WRITE");
      const path = `${folder}/protect.txt`;
      return { calls: [tool("deny", "edit", { path, expectedSha256: manifest.seedSha256[path], content: "QA_MUST_NOT_WRITE\n" })] };
    },
    "approve-done": () => { assert.match(result(messages, "approve"), /Updated .*approved\.txt/); return { text: "QA_APPROVE_DONE" }; },
    "deny-done": () => { assert.match(result(messages, "deny"), /denied|refused|拒绝/i); return { text: "QA_DENY_DONE" }; },
    "foreground-done": () => { requireTag(messages, "QA_FOREGROUND"); return { text: "QA_FOREGROUND_DONE" }; },
    "minimized-done": () => { requireTag(messages, "QA_BACKGROUND_MINIMIZED"); return { text: "QA_BACKGROUND_MINIMIZED_DONE" }; },
    "hidden-done": () => { requireTag(messages, "QA_BACKGROUND_HIDDEN"); return { text: "QA_BACKGROUND_HIDDEN_DONE" }; },
    notify: () => {
      requireTag(messages, "QA_EXPLICIT_NOTICE");
      return { calls: [tool("notify", "notify", { title: "QA_EXPLICIT_ALERT", body: "Synthetic notification for the other conversation.", level: "info" })] };
    },
    "notify-done": () => { assert.match(result(messages, "notify"), /Notification delivered/); return { text: "QA_NOTICE_ACK" }; },
    spawn: () => {
      requireTag(messages, "QA_AGGREGATE");
      const budget = { maxTurns: 8, maxToolCalls: 8, maxInputTokens: 20_000, maxOutputTokens: 3_000, maxChildren: 0 };
      return { calls: ["A", "B"].map(group => tool(`spawn_${group.toLowerCase()}`, "agent_spawn", {
        objective: `QA_CHILD_${group}: read the matching synthetic inventory and report its total.`,
        cwd: workspace, workspaceMode: "shared-read", budget,
      })) };
    },
    "child-read-a": () => { requireTag(messages, "QA_CHILD_A"); return { calls: [readTool("a")] }; },
    "child-read-b": () => { requireTag(messages, "QA_CHILD_B"); return { calls: [readTool("b")] }; },
    "child-a": () => { assert.match(result(messages, "read_a"), /A12/); return { text: "QA_CHILD_A=78" }; },
    "child-b": () => { assert.match(result(messages, "read_b"), /B12/); return { text: "QA_CHILD_B=222" }; },
    join: () => {
      const children = ["a", "b"].map(group => JSON.parse(result(messages, `spawn_${group}`)));
      assert.equal(new Set(children.map(child => child.id)).size, 2);
      assert.ok(children.every(child => child.id && child.workspaceMode === "shared-read"));
      return { calls: [tool("join", "agent_join", { agentIds: children.map(child => child.id), timeoutMs: 120_000 })] };
    },
    aggregate: () => {
      const children = JSON.parse(result(messages, "join"));
      assert.equal(children.length, 2);
      assert.ok(children.every(child => child.status === "succeeded" && child.result?.changedFiles.length === 0));
      const summaries = children.map(child => child.result.summary).join("\n");
      assert.match(summaries, /QA_CHILD_A=78/);
      assert.match(summaries, /QA_CHILD_B=222/);
      return { text: "QA_AGGREGATE_DONE|A=78|B=222|TOTAL=300" };
    },
    "ack-child-a": () => ({ text: "QA_CHILD_DELIVERY_A_ACK" }),
    "ack-child-b": () => ({ text: "QA_CHILD_DELIVERY_B_ACK" }),
    restored: () => { requireTag(messages, "QA_AFTER_RESTART"); return { text: "QA_AFTER_RESTART_DONE" }; },
  };
  assert.ok(Object.hasOwn(steps, stage), `Unknown release stage ${stage}`);
  return steps[stage]();
}

function json(response, value, status = 200) {
  response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value) + "\n");
}

async function requestJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    assert.ok(size <= 4 * 1024 * 1024, "Fixture request exceeded 4 MiB");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function streamResponse(response, requestId, reply) {
  response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  const chunk = (choices, usage) => response.write(`data: ${JSON.stringify({
    id: `chatcmpl-qa-${requestId}`, object: "chat.completion.chunk", created: 0, model: MODEL, choices, ...(usage && { usage }),
  })}\n\n`);
  const emit = (delta, finish_reason = null) => chunk([{ index: 0, delta, finish_reason }]);
  if (reply.calls) emit({ tool_calls: reply.calls.map((call, index) => ({ index, ...call })) });
  else if (reply.stream) {
    for (let offset = 0; offset < reply.text.length; offset += 512) {
      if (response.destroyed) return;
      emit({ content: reply.text.slice(offset, offset + 512) });
      await delay(140);
    }
  } else emit({ content: reply.text });
  emit({}, reply.calls ? "tool_calls" : "stop");
  chunk([], { prompt_tokens: 1_000, completion_tokens: reply.stream ? 8_000 : 100, total_tokens: reply.stream ? 9_000 : 1_100 });
  response.end("data: [DONE]\n\n");
}

async function serve(workspace, output) {
  const evidence = join(output, "model.jsonl");
  await mkdir(output, { recursive: true });
  await writeFile(evidence, "", { flag: "wx" });
  const pending = new Map();
  let sequence = 0;
  const log = (kind, data) => appendFileSync(evidence, JSON.stringify({ seq: ++sequence, utc: new Date().toISOString(), kind, ...data }) + "\n");
  const server = createServer(async (request, response) => {
    try {
      if (request.method === "GET" && request.url === "/v1/models") {
        return json(response, { object: "list", data: [{ object: "model", id: MODEL }] });
      }
      if (request.method === "GET" && request.url === "/pending") {
        return json(response, [...pending.values()].map(item => item.summary));
      }
      if (request.method === "POST" && request.url === "/v1/chat/completions") {
        const modelRequest = await requestJson(request);
        assert.equal(modelRequest.model, MODEL);
        assert.ok(Array.isArray(modelRequest.messages));
        const id = randomUUID().slice(0, 8);
        const tags = markers(JSON.stringify(modelRequest.messages));
        const toolResults = modelRequest.messages.filter(item => item.role === "tool").map(item => item.tool_call_id);
        const summary = { id, tags, toolResults, ...requestShape(modelRequest.messages), messageCount: modelRequest.messages.length };
        pending.set(id, { summary, messages: modelRequest.messages, response });
        log("request", summary);
        response.once("close", () => {
          pending.delete(id);
          log(response.writableEnded ? "completed" : "connection-closed", { id });
        });
        return;
      }
      if (request.method === "POST" && request.url === "/release") {
        const { id, stage } = await requestJson(request);
        const item = pending.get(id);
        assert.ok(item, "Unknown or already released request ID");
        const selector = Object.values(checkpoints).flat(2).find(candidate => candidate.stage === stage);
        assert.ok(selector && matches(item.summary, selector), `Request ${id} does not match the selector for ${stage}`);
        const reply = responseFor(stage, item.messages, workspace);
        pending.delete(id);
        log("released", { id, stage, responseSha256: digest(JSON.stringify(reply)) });
        json(response, { id, stage });
        await streamResponse(item.response, id, reply);
        return;
      }
      json(response, { error: "unknown fixture endpoint" }, 404);
    } catch (error) {
      // Model requests and tool results stay in memory. The log holds only safe selectors.
      log("fixture-error", { route: request.url, name: error.name });
      if (!response.headersSent) json(response, { error: error.message }, 400);
    }
  });
  await new Promise((accept, reject) => server.listen(0, "127.0.0.1", accept).on("error", reject));
  const { port } = server.address();
  await writeFile(join(output, "ready.json"), JSON.stringify({ port, model: MODEL, bind: "127.0.0.1" }) + "\n", { flag: "wx" });
  console.log(`Loopback fixture http://127.0.0.1:${port}/v1`);
}

async function fixtureRequest(port, command, body) {
  const response = await fetch(`http://127.0.0.1:${port}/${command}`, body ? {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(5_000),
  } : { signal: AbortSignal.timeout(5_000) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? `Fixture HTTP ${response.status}`);
  return data;
}

async function autoRelease(port, checkpoint, timeoutSeconds) {
  if (!Object.hasOwn(checkpoints, checkpoint)) throw new Error(`Choose one of: ${Object.keys(checkpoints).join(", ")}`);
  assert.ok(Number.isInteger(timeoutSeconds) && timeoutSeconds >= 1 && timeoutSeconds <= 300, "Timeout seconds must be between 1 and 300");
  const log = (kind, fields) => console.log(JSON.stringify({ utc: new Date().toISOString(), checkpoint, kind, ...fields }));
  const deadline = performance.now() + timeoutSeconds * 1_000;
  let pending = [];
  log("armed", { timeoutSeconds });
  for (const phase of checkpoints[checkpoint]) {
    const remaining = new Set(phase);
    while (remaining.size > 0) {
      if (performance.now() >= deadline) {
        log("timeout", { awaiting: [...remaining].map(item => item.stage), pending });
        process.exitCode = 1;
        return;
      }
      pending = await fixtureRequest(port, "pending");
      for (const selector of remaining) {
        const eligible = pending.filter(request => matches(request, selector));
        assert.ok(eligible.length < 2, `More than one request matches ${selector.stage}: ${eligible.map(request => request.id).join(", ")}`);
        if (eligible.length === 0) continue;
        const { id } = eligible[0];
        if (selector.waitMs) {
          if (performance.now() + selector.waitMs >= deadline) throw new Error(`Not enough time left to observe ${selector.stage}`);
          log("observe", { id, stage: selector.stage, waitMs: selector.waitMs });
          await delay(selector.waitMs);
        }
        log("released", await fixtureRequest(port, "release", { id, stage: selector.stage }));
        remaining.delete(selector);
      }
      if (remaining.size) await delay(250);
    }
  }
  log("complete", {});
}

const [command, a, b, c] = process.argv.slice(2);
if (command === "expect" && !a) {
  console.log(JSON.stringify(manifest, null, 2));
} else if (command === "seed" && a) {
  for (const [path, data] of Object.entries(seed)) {
    const destination = join(resolve(a), path);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, data, { flag: "wx" });
  }
  console.log(JSON.stringify(manifest, null, 2));
} else if (command === "serve" && a && b) {
  for (const [path, expected] of Object.entries(manifest.seedSha256)) {
    assert.equal(digest(await readFile(join(resolve(a), path))), expected, path);
  }
  await serve(resolve(a), resolve(b));
} else if (["pending", "release", "auto"].includes(command) && /^\d{1,5}$/.test(a ?? "") && Number(a) > 0 && Number(a) <= 65_535) {
  if (command === "auto") await autoRelease(a, b, c === undefined ? 90 : Number(c));
  else {
    const isRelease = command === "release";
    assert.ok(!isRelease || (b && c), "release requires both request ID and stage");
    console.log(JSON.stringify(await fixtureRequest(a, command, isRelease ? { id: b, stage: c } : undefined), null, 2));
  }
} else {
  throw new Error("Usage: loopback.mjs expect | seed WORKSPACE | serve WORKSPACE EVIDENCE_DIR | pending PORT | release PORT REQUEST_ID STAGE | auto PORT CHECKPOINT [TIMEOUT_SECONDS]");
}
