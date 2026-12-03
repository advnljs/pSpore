import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { setTimeout as pause } from "node:timers/promises";
import { once } from "node:events";
import { desktop, waitFor } from "./desktop.mjs";

const run = promisify(execFile);
const [bundle, evidence] = process.argv.slice(2).map(value => resolve(value));
const scratch = await mkdtemp("/tmp/p66lifecycle.");
const home = join(scratch, "home"), binary = join(bundle, "pspore-desktop");
const dist = join(bundle, "resources/app.asar/dist"), entry = join(dist, "cli/main.js");
const { ProtocolClient } = await import(pathToFileURL(join(dist, "protocol/client.js")));
const model = "qa-066-session-lifecycle";
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const report = {
  result: "fail", stage: "configuration", version: "0.1.66",
  assetSha256: "9790f302293d2e5c0cc3773a507fe3d55ba1092e4e506f12be03848684d64e5a",
  environment: "Ubuntu 24.04 x64, official desktop package, normal user systemd",
};
const endpointFile = join(home, "run/endpoint.json");
const pendingFile = join(home, "state/approvals/pending.json");
const auditFile = join(home, "state/audit/approvals.jsonl");
const markers = {
  A_BEGIN: "QA066_A_first_collect_then_request_protected_paths",
  A_PREFIX: "QA066_A_first_visible_working_set_sample",
  A_WAIT: "QA066_A_waiting_for_explicit_once_approval",
  B_FIRST: "QA066_B_finish_while_A_waits",
  B_REPLY: "QA066_B_completed_while_A_still_pending",
  B_NEXT: "QA066_B_new_request_after_A_stops",
  B_NEXT_REPLY: "QA066_B_resumed_normally",
  A_NEXT: "QA066_A_new_request_after_stop",
  A_NEXT_REPLY: "QA066_A_resumed_normally",
  A_RESTART: "QA066_A_check_history_after_restart",
  A_RESTART_REPLY: "QA066_A_retained_own_history",
  B_RESTART: "QA066_B_check_history_after_restart",
  B_RESTART_REPLY: "QA066_B_retained_own_history",
};
const alias = { a: "main", b: undefined };
const phases = [];
const passive = [];
let app, subject, subjectPid, observer, snapshot, initial, standard, fixtureError;
let stoppingA = false;
const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1", PI_OFFLINE: "1", GIO_USE_VFS: "local" };
const endpoint = async () => JSON.parse(await readFile(endpointFile, "utf8"));
const pending = async () => JSON.parse(await readFile(pendingFile, "utf8")).approvals;
function readable(value) {
  return typeof value === "string" ? value : (value ?? []).map(part => part.text ?? "").join("");
}
async function cli(args, input) {
  const invocation = run(binary, [entry, "--home", home, ...args], {
    env, cwd: scratch, timeout: 60_000, maxBuffer: 1048576,
  });
  invocation.child.stdin.end(input);
  return (await invocation).stdout.trim();
}
const sessions = async () => JSON.parse(await cli(["sessions"]));
const sessionState = async id => (await sessions()).find(row => row.id === id);
const status = async () => ({
  a: (await sessionState(alias.a))?.status, b: (await sessionState(alias.b))?.status,
  pending: (await pending()).length,
});
async function transcripts() {
  const catalog = JSON.parse(await readFile(join(home, "state", "session-catalog.json"), "utf8"));
  const pair = {};
  for (const [key, id] of Object.entries(alias)) {
    const row = catalog.sessions.find(item => item.id === id);
    if (!row) continue;
    const within = relative(home, row.sessionFile);
    assert.ok(within && !within.startsWith(".."));
    pair[key] = await readFile(row.sessionFile);
  }
  return pair;
}
function sameSample(json) {
  const value = JSON.parse(json);
  assert.equal(value.scope, "standard");
  assert.equal(value.runtime, "node");
  assert.equal(value.processes.length, 10);
  assert.ok(value.permissionDeniedPids.includes(subjectPid));
  const subject = value.processes.find(row => row.pid === subjectPid);
  assert.equal(subject?.name, "pSpore A sample");
  assert.equal(subject?.imagePath, null);
  assert.ok(subject.workingSetBytes >= 256 * 1024 * 1024);
  return { raw: json, sha256: sha(json), rows: value.processes.length, denied: value.permissionDeniedPids.length };
}
function add(step) {
  assert.ok(!phases.includes(step), "Model fixture stage repeated: " + step);
  phases.push(step);
}
function assertSeparated(container, key) {
  for (const [name, marker] of Object.entries(markers)) {
    if (!name.startsWith(key + "_")) assert.ok(!container.includes(marker), "Cross-session marker " + name);
  }
}

const provider = createServer((req, res) => {
  void (async () => {
    if (req.method === "GET" && req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: [{ id: model }] }));
      return;
    }
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/v1/chat/completions");
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    assert.equal(body.model, model);
    assert.equal(body.stream, true);
    const all = JSON.stringify(body.messages);
    const user = readable(body.messages.findLast(message => message.role === "user")?.content);
    const latest = body.messages.at(-1);
    const latestTool = latest.role === "tool" ? latest.tool_call_id : undefined;
    res.writeHead(200, { "content-type": "text/event-stream" });
    const emit = (delta, finish_reason) => res.write("data: " + JSON.stringify({
      id: "chatcmpl-lifecycle-" + phases.length, object: "chat.completion.chunk", created: 1, model,
      choices: [{ index: 0, delta, finish_reason }],
    }) + "\n\n");
    const text = value => {
      emit({ role: "assistant", content: value }, null);
      emit({}, "stop");
    };
    const tool = (id, args, prefix) => {
      emit({ role: "assistant", content: prefix }, null);
      emit({ tool_calls: [{ index: 0, id, type: "function",
        function: { name: "process_details", arguments: JSON.stringify(args) } }] }, null);
      emit({}, "tool_calls");
    };
    if (user === markers.A_BEGIN && !latestTool) {
      add("A initial standard request");
      assertSeparated(all, "A");
      assert.ok(body.tools.some(item => item.function.name === "process_details"));
      tool("call_A_standard_066", {}, markers.A_PREFIX);
    } else if (user === markers.A_BEGIN && latestTool === "call_A_standard_066") {
      add("A standard sample delivered");
      assertSeparated(all, "A");
      standard = sameSample(readable(latest.content));
      tool("call_A_protected_066", { requireImagePaths: true }, markers.A_WAIT);
    } else if (user === markers.A_BEGIN && stoppingA) {
      add("A dispatched a model continuation after Stop");
      // The ordinary test records the real race if it occurs. This reply has
      // no further tool calls or effects.
      text("QA066_A_unexpected_follow_on");
    } else if (user === markers.B_FIRST) {
      add("B ordinary turn during pending A");
      assertSeparated(all, "B");
      text(markers.B_REPLY);
    } else if (user === markers.A_NEXT) {
      add("A next turn after Stop");
      assertSeparated(all, "A");
      assert.ok(all.includes(markers.A_BEGIN), "A lost the original user message at the model boundary");
      text(markers.A_NEXT_REPLY);
    } else if (user === markers.B_NEXT) {
      add("B next turn after A stops");
      assertSeparated(all, "B");
      assert.ok(all.includes(markers.B_FIRST) && all.includes(markers.B_REPLY), "B history incomplete after A stops");
      text(markers.B_NEXT_REPLY);
    } else if (user === markers.A_RESTART) {
      add("A history after restart");
      assertSeparated(all, "A");
      assert.ok(all.includes(markers.A_BEGIN) && all.includes(markers.A_NEXT_REPLY), "A history incomplete after restart");
      text(markers.A_RESTART_REPLY);
    } else if (user === markers.B_RESTART) {
      add("B history after restart");
      assertSeparated(all, "B");
      assert.ok(all.includes(markers.B_FIRST) && all.includes(markers.B_REPLY) && all.includes(markers.B_NEXT_REPLY), "B history incomplete after restart");
      text(markers.B_RESTART_REPLY);
    } else {
      throw new Error("Unexpected controlled model request");
    }
    res.end("data: [DONE]\n\n");
  })().catch(error => {
    fixtureError ??= error;
    if (!res.headersSent) res.writeHead(400);
    res.end();
  });
});
const save = () => writeFile(join(evidence, "report.json"), JSON.stringify({ ...report, modelPhases: phases }, null, 2) + "\n");
try {
  assert.match(await cli(["version"]), /^pSpore 0\.1\.66\b/);
  assert.ok(process.getuid() > 0);
  await new Promise((yes, no) => provider.listen(0, "127.0.0.1", yes).once("error", no));
  await cli(["init"]);
  await cli(["config", "set", "custom-openai", model, "http://127.0.0.1:" + provider.address().port + "/v1", "chat", "off"]);
  await cli(["config", "key"], "qa-066-lifecycle-loopback\n");
  const fixture = 'import ctypes,os,time\nassert ctypes.CDLL(None).prctl(15,b"pSpore A sample",0,0,0)==0\ndata=bytearray(b"x")*(256*1024*1024)\nprint(os.getpid(),flush=True)\ntime.sleep(200)';
  subject = spawn("/usr/bin/sudo", ["-n", "-u", "nobody", "--", "/usr/bin/python3", "-c", fixture],
    { stdio: ["ignore", "pipe", "ignore"], cwd: "/" });
  const [bytes] = await Promise.race([once(subject.stdout, "data"), pause(12_000).then(() => { throw Error("Synthetic process did not start"); })]);
  subjectPid = Number(String(bytes).trim());
  assert.ok(Number.isSafeInteger(subjectPid) && subjectPid > 1);
  const uid = /^Uid:\s+(\d+)/m.exec(await readFile("/proc/" + subjectPid + "/status", "utf8"))?.[1];
  assert.notEqual(Number(uid), process.getuid());

  report.stage = "official-desktop-and-user-service";
  await cli(["service", "start"]);
  assert.match(await cli(["service", "status"]), /^Active: yes$/m);
  initial = await endpoint();
  assert.equal(initial.state, "ready");
  observer = new ProtocolClient({ socketPath: initial.socket, clientId: "qa-066-read-only-observer", connectTimeoutMs: 7000 });
  observer.subscribe(event => {
    if (!snapshot || event.seq <= snapshot.latestSeq || event.streamId !== snapshot.streamId) return;
    if (event.type === "run.settled" || event.type === "runtime.error") {
      passive.push({ type: event.type, session: event.payload.sessionId === alias.a ? "A" : "B",
        abortedPrompts: (event.payload.abortedPromptIds ?? []).length, sequence: event.seq });
    }
  });
  snapshot = await observer.connect();
  assert.equal(snapshot.instanceId, initial.instanceId);
  app = await desktop(binary, home, scratch, evidence);
  report.viewport = "1920x1080";

  report.stage = "A-pending-after-standard-sample";
  await app.send(markers.A_BEGIN);
  const approval = await waitFor(async () => {
    const entries = await pending();
    if (entries.length !== 1 || !standard) return false;
    return entries[0];
  }, "a real once-only approval for A");
  assert.equal(approval.sessionId, alias.a);
  assert.equal(approval.capability, "privilege.escalate");
  assert.deepEqual(approval.allowedScopes, ["once"]);
  assert.ok(approval.riskReasons.some(reason => reason.includes(String(subjectPid))));
  await waitFor(() => app.query("!document.getElementById('approval-overlay').hidden && document.getElementById('approval-capability').textContent === 'privilege.escalate' && document.querySelectorAll('#approval-actions button').length === 2"), "A matching desktop approval");
  assert.equal((await sessionState(alias.a)).status, "running");
  report.standardSample = { sha256: standard.sha256, rows: standard.rows, deniedPids: standard.denied, actualCrossUidFixture: true };
  await app.screenshot("a-before-stop.png");

  report.stage = "B-continues-while-A-pending";
  // Create B only after the GUI has sent A. The desktop initially selects
  // the first available root; creating B earlier would send A's text to B.
  alias.b = (await cli(["session", "new", "Lifecycle B"])).split("\t")[0];
  assert.match(alias.b, /^session-[a-f0-9-]+$/);
  assert.equal(await cli(["prompt", "--session", alias.b, markers.B_FIRST]), markers.B_REPLY);
  assert.equal((await endpoint()).instanceId, initial.instanceId);
  assert.equal((await sessionState(alias.b)).status, "idle");
  assert.equal((await sessionState(alias.a)).status, "running");
  assert.deepEqual((await pending()).map(request => request.id), [approval.id]);
  assert.equal(await app.query("!document.getElementById('approval-overlay').hidden"), true);
  const beforeStop = await transcripts();
  report.sideWhilePending = { completed: true, sameAgent: true, approvalStillPending: true };

  report.stage = "TUI-stop-A-and-clear-approval";
  stoppingA = true;
  const tui = await run("python3", [fileURLToPath(new URL("tui-stop.py", import.meta.url)), binary, entry, home, join(scratch, "tui-private.log")],
    { env, cwd: scratch, timeout: 55_000 });
  assert.match(tui.stdout, /Selected main and received Abort requested from the official TUI/);
  const settled = await waitFor(async () => {
    const state = await status();
    return state.a === "idle" && state.b === "idle" && state.pending === 0 && state;
  }, "A stops and its approval disappears");
  await waitFor(() => app.query("document.getElementById('approval-overlay').hidden"), "desktop approval closes after TUI Stop");
  await app.screenshot("a-after-stop.png");
  const audit = (await readFile(auditFile, "utf8")).trim().split("\n").map(line => JSON.parse(line));
  assert.equal(audit.length, 1);
  assert.equal(audit[0].approvalId, approval.id);
  assert.equal(audit[0].sessionId, alias.a);
  assert.equal(audit[0].capability, "privilege.escalate");
  assert.deepEqual(audit[0].resolution, { approved: false, scope: "once", actor: "session-abort" });
  const stopped = await transcripts();
  const standardReturn = stopped.a.toString().trim().split("\n").map(line => JSON.parse(line)).filter(row =>
    row.message?.role === "toolResult" && row.message?.toolCallId === "call_A_standard_066");
  assert.equal(standardReturn.length, 1);
  assert.equal(sha(readable(standardReturn[0].message.content)), standard.sha256);
  assert.ok(stopped.a.includes(markers.A_BEGIN) && stopped.a.includes(markers.A_PREFIX));
  assert.ok(stopped.b.equals(beforeStop.b), "Stopping A modified B's transcript");
  assertSeparated(stopped.a, "A");
  assertSeparated(stopped.b, "B");
  const event = await waitFor(() => passive.find(row => row.session === "A" && row.type === "run.settled" && row.abortedPrompts > 0),
    "correlated A stop settlement event");
  report.stop = { client: "official TUI /abort", settlement: event, approvalCleared: true, approvalActor: "session-abort",
    originalSampleByteIdentical: true, originalUserAndAssistantMarkers: true, sideHistoryByteIdentical: true, states: settled };
  assert.ok(!phases.includes("A dispatched a model continuation after Stop"), "A unexpectedly sent another model request after Stop");

  report.stage = "next-A-turn-and-restart";
  assert.equal(await cli(["prompt", "--session", alias.a, markers.A_NEXT]), markers.A_NEXT_REPLY);
  assert.equal(await cli(["prompt", "--session", alias.b, markers.B_NEXT]), markers.B_NEXT_REPLY);
  assert.equal((await endpoint()).instanceId, initial.instanceId);
  report.sameAgentContinuedAfterStop = { A: true, B: true };
  const beforeRestart = await transcripts();
  await observer.close();
  observer = undefined;
  assert.match(await cli(["service", "restart"]), /^Active: yes$/m);
  const restarted = await endpoint();
  assert.equal(restarted.state, "ready");
  assert.notEqual(restarted.instanceId, initial.instanceId);
  assert.notEqual(restarted.pid, initial.pid);
  const afterRestart = await transcripts();
  for (const id of ["a", "b"]) assert.ok(beforeRestart[id].equals(afterRestart[id]), id + " persisted bytes changed at restart");
  assert.equal((await pending()).length, 0);
  await app.ready();
  assert.equal(await cli(["prompt", "--session", alias.a, markers.A_RESTART]), markers.A_RESTART_REPLY);
  assert.equal(await cli(["prompt", "--session", alias.b, markers.B_RESTART]), markers.B_RESTART_REPLY);
  const final = await transcripts();
  for (const [id, key] of [["a", "A"], ["b", "B"]]) {
    assert.ok(final[id].subarray(0, beforeRestart[id].length).equals(beforeRestart[id]));
    assertSeparated(final[id], key);
  }
  assert.ok(final.a.includes(markers.A_RESTART_REPLY) && final.b.includes(markers.B_RESTART_REPLY));
  assert.equal((await pending()).length, 0);
  report.restart = { newPid: true, newInstance: true, oldBytesExactBeforeAnyNewTurn: true, originalBytesStillExactPrefixes: true,
    continuedA: true, continuedB: true, noCrossSessionMarkers: true,
    preRestartSha256: { A: sha(beforeRestart.a), B: sha(beforeRestart.b) },
    finalSha256: { A: sha(final.a), B: sha(final.b) } };
  if (fixtureError) throw fixtureError;
  report.stage = "complete";
  report.result = "pass";
} catch (error) {
  report.failure = { type: error.name, sourceLine: /worker\.mjs:(\d+):\d+/.exec(error.stack ?? "")?.[1] ?? null,
    ...(error.message.startsWith("Timed out waiting for ") ? { evidence: error.message } : {}) };
  try { report.lastObservedStates = await status(); } catch { /* original failure is authoritative */ }
  if (passive.length) report.lastEvents = passive.slice(-6);
  await writeFile(join(scratch, "verification-private.log"), String(fixtureError?.stack ?? error.stack));
  console.error("Lifecycle verification failed at " + report.stage + " (" + error.name + ")");
  process.exitCode = 1;
} finally {
  await observer?.close();
  await app?.close();
  report.cleanup = {};
  try {
    await cli(["service", "uninstall"]);
    assert.match(await cli(["service", "status"]), /^Installed: no$/m);
    await assert.rejects(readFile(endpointFile), { code: "ENOENT" });
    report.cleanup.service = true;
  } catch { report.result = "fail"; process.exitCode = 1; }
  if (subjectPid) {
    try {
      await run("/usr/bin/sudo", ["-n", "-u", "nobody", "--", "/bin/kill", "-TERM", String(subjectPid)]);
      await waitFor(() => readFile("/proc/" + subjectPid + "/stat").then(() => false, error => error.code === "ENOENT"), "fixture exit", 7000);
      report.cleanup.fixture = true;
    } catch { report.result = "fail"; process.exitCode = 1; }
  }
  subject?.stdout.destroy();
  provider.close();
  await save();
}
