import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as pause } from "node:timers/promises";
import { promisify } from "node:util";
import { desktop, waitFor } from "./desktop.mjs";

const run = promisify(execFile);
const [bundle, evidence] = process.argv.slice(2).map(value => resolve(value));
const scratch = await mkdtemp("/tmp/p66queue.");
const home = join(scratch, "home"), binary = join(bundle, "pspore-desktop");
const entry = join(bundle, "resources/app.asar/dist/cli/main.js");
const endpointPath = join(home, "run/endpoint.json");
const model = "qa-066-live-queue";
const prompts = {
  A: "QA A - start the active turn",
  B: "QA B - keep the first queued follow-up",
  C: "QA C - send this queued request first",
  D: "QA D - cancel this queued request",
  R: "QA R - verify the same conversation after restart",
};
const replies = {
  A: "A active turn started. A ended its synthetic task.",
  C: "C priority message arrived before the retained follow-up.",
  B: "B retained follow-up finished once.",
  R: "Replay contains A, C and B in order with no cancelled prompt.",
};
const order = ["A", "C", "B", "R"];
const stages = [];
const modelLog = [];
const report = { version: "0.1.66", result: "fail", stage: "configuration", stages, modelLog,
  assetSha256: "9790f302293d2e5c0cc3773a507fe3d55ba1092e4e506f12be03848684d64e5a",
  environment: "Ubuntu 24.04 x64, public desktop GUI and ASAR CLI/TUI, regular systemd user service, Xvfb/Openbox",
  input: "X11 pointer and keyboard generate desktop and xterm input. CDP reads visible GUI state and selects hit targets." };
let app, terminal, terminalExited, terminalXid, fixtureError, endpoint, cleanup;
const terminalLog = join(evidence, "tui.raw");
const dimensionsFile = join(scratch, "terminal-size.txt");
let releaseA, releaseC;
const gateA = new Promise(resolve => { releaseA = resolve; });
const gateC = new Promise(resolve => { releaseC = resolve; });
const sha = value => createHash("sha256").update(value).digest("hex");
const text = value => typeof value === "string" ? value : (value ?? []).map(item => item.text ?? "").join("");
const known = value => Object.keys(prompts).find(key => prompts[key] === value) ?? "unknown";
const knownReply = value => Object.keys(replies).find(key => replies[key] === value) ?? "unknown";

const provider = createServer((request, response) => {
  void (async () => {
    if (request.method === "GET" && request.url === "/v1/models") {
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: [{ id: model }] }));
      return;
    }
    assert.equal(request.method, "POST");
    assert.equal(request.url, "/v1/chat/completions");
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks));
    assert.equal(payload.model, model);
    assert.equal(payload.stream, true);
    const users = payload.messages.filter(message => message.role === "user").map(message => known(text(message.content)));
    const answers = payload.messages.filter(message => message.role === "assistant").map(message => knownReply(text(message.content)));
    const phase = users.at(-1);
    const next = modelLog.length;
    modelLog.push({ sequence: next + 1, phase, users, answers, receivedAt: new Date().toISOString() });
    assert.ok(!JSON.stringify(payload.messages).includes(prompts.D), "Cancelled D appeared in model input");
    assert.equal(phase, order[next], "Unexpected model execution order or duplicate input");
    assert.deepEqual(users, order.slice(0, next + 1), "Expected user history and no duplicate prompts");
    assert.deepEqual(answers, order.slice(0, next), "Already completed replies visible in model context");
    response.writeHead(200, { "content-type": "text/event-stream" });
    const emit = (delta, reason = null) => response.write("data: " + JSON.stringify({
      id: "chatcmpl-qa-066-queue-" + next, object: "chat.completion.chunk", created: 1, model,
      choices: [{ index: 0, delta, finish_reason: reason }],
    }) + "\n\n");
    if (phase === "A" || phase === "C") {
      const boundary = replies[phase].indexOf(" ", 14);
      emit({ role: "assistant", content: replies[phase].slice(0, boundary) });
      await (phase === "A" ? gateA : gateC);
      emit({ content: replies[phase].slice(boundary) });
    } else {
      emit({ role: "assistant", content: replies[phase] });
    }
    emit({}, "stop");
    response.end("data: [DONE]\n\n");
    modelLog[next].settledAt = new Date().toISOString();
  })().catch(error => {
    fixtureError ??= error;
    if (!response.headersSent) response.writeHead(400);
    response.end();
  });
});

async function command(program, args) { return (await run(program, args, { timeout: 7000 })).stdout.trim(); }
async function cli(args, input) {
  const invocation = run(binary, [entry, "--home", home, ...args], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", PI_OFFLINE: "1" }, cwd: scratch, timeout: 55_000,
  });
  invocation.child.stdin.end(input);
  return (await invocation).stdout.trim();
}
const focus = id => command("xdotool", ["windowactivate", "--sync", id]);
const photo = name => command("scrot", ["--overwrite", join(evidence, name + ".png")]);
const tuiOutput = () => readFile(terminalLog, "utf8");
async function seeTui(marker, after = 0) {
  return waitFor(async () => (await tuiOutput()).slice(after).includes(marker), "TUI shows " + marker);
}
async function tuiInput(value) {
  await focus(terminalXid);
  await command("xdotool", ["type", "--clearmodifiers", "--delay", "12", "--", value]);
  await command("xdotool", ["key", "--clearmodifiers", "Return"]);
}
const contains = value => app.query(`document.body.innerText.includes(${JSON.stringify(value)})`);
const view = () => app.query(`(() => {
  const queue = document.querySelector('#message-queue');
  const rows = [...queue.querySelectorAll('.queue-message')].map(row => {
    const r = row.getBoundingClientRect();
    return { text: row.querySelector('p').textContent, mode: row.dataset.queueMode, status: row.querySelector('span').textContent,
      buttons: [...row.querySelectorAll('button')].map(button => button.textContent.trim()), inView: r.height > 0 && r.top >= 0 && r.bottom <= innerHeight };
  });
  const selection = document.querySelector('.session-item.selected');
  return { hidden: queue.hidden, rows, selected: selection?.querySelector('strong').firstChild?.textContent, idle: selection?.classList.contains('idle') };
})()`);
async function expectQueue(label, slots) {
  const current = await waitFor(async () => {
    const candidate = await view();
    const entries = candidate.rows.map(row => `${row.mode}:${known(row.text)}`);
    return candidate.selected === "main" && entries.join() === slots.join() ? candidate : false;
  }, "main GUI exact queue " + label);
  assert.equal(current.hidden, slots.length === 0);
  assert.ok(current.rows.every(row => row.inView), "At least one expected queue item is outside the viewport");
  stages.push({ label, ...current });
  return current;
}
const waitIdle = () => waitFor(async () => (await view()).idle && (await view()).hidden, "main GUI idle with empty queue");
const agent = async () => JSON.parse(await readFile(endpointPath, "utf8"));
async function transcript() {
  const catalog = JSON.parse(await readFile(join(home, "state/session-catalog.json"), "utf8"));
  const record = catalog.sessions.find(row => row.id === "main");
  const within = relative(home, record.sessionFile);
  assert.ok(within && !within.startsWith(".."));
  return readFile(record.sessionFile);
}
function assertTranscript(bytes, phases) {
  assert.ok(!bytes.includes(prompts.D));
  const records = bytes.toString().trim().split("\n").map(line => JSON.parse(line));
  const messages = records.map(row => row.message).filter(Boolean);
  assert.deepEqual(messages.filter(message => message.role === "user").map(message => known(text(message.content))), phases);
  assert.deepEqual(messages.filter(message => message.role === "assistant").map(message => knownReply(text(message.content))), phases);
}

try {
  report.cliVersion = await cli(["version"]);
  assert.match(report.cliVersion, /^pSpore 0\.1\.66\b/);
  assert.ok(process.getuid() > 0);
  await new Promise((yes, no) => provider.listen(0, "127.0.0.1", yes).once("error", no));
  await cli(["init"]);
  await cli(["config", "set", "custom-openai", model, "http://127.0.0.1:" + provider.address().port + "/v1", "chat", "off"]);
  await cli(["config", "key"], "local-synthetic-queue-only\n");
  await cli(["service", "start"]);
  assert.match(await cli(["service", "status"]), /^Active: yes$/m);
  endpoint = await agent();
  assert.equal(endpoint.state, "ready");
  app = await desktop(binary, home, scratch, evidence, { maximize: true, nativeInput: true });
  report.dimensions = await app.query("({ desktop: [screen.width, screen.height], browserContent: [innerWidth, innerHeight] })");
  assert.deepEqual(report.dimensions.desktop, [1920, 1080]);

  report.stage = "A-active-and-native-terminal";
  await app.send(prompts.A);
  await waitFor(() => modelLog.length === 1, "A enters model");
  assert.equal(modelLog[0].phase, "A");
  assert.ok(!modelLog[0].settledAt);
  terminal = spawn("xterm", ["-u8", "-fa", "Noto Sans Mono CJK SC", "-fs", "10", "-geometry", "160x45+40+50", "-title", "QA queue TUI",
    "-e", "bash", fileURLToPath(new URL("./queue-tui.sh", import.meta.url)), binary, entry, home, dimensionsFile, terminalLog], { stdio: "ignore" });
  terminalExited = once(terminal, "exit");
  terminalXid = await waitFor(async () => (await command("xdotool", ["search", "--onlyvisible", "--name", "^QA queue TUI$"])).split("\n")[0], "visible terminal");
  await seeTui("Connected");
  const [rows, columns] = (await readFile(dimensionsFile, "utf8")).trim().split(/\s+/).map(Number);
  assert.deepEqual([columns, rows], [160, 45]);
  report.dimensions.terminal = [columns, rows];
  await tuiInput("/select main");
  await seeTui("Selected session main");

  report.stage = "B-C-D-queued-in-GUI-and-TUI";
  await focus(app.window);
  await app.send(prompts.B);
  await expectQueue("B queued", ["follow-up:B"]);
  await app.send(prompts.C);
  await expectQueue("B and C queued", ["follow-up:B", "follow-up:C"]);
  await tuiInput(prompts.D);
  const three = await expectQueue("B C D in original order", ["follow-up:B", "follow-up:C", "follow-up:D"]);
  assert.equal(three.idle, false);
  assert.deepEqual(modelLog.map(item => item.phase), ["A"]);
  for (const marker of [prompts.B, prompts.C, prompts.D, "/send-now 3"]) await seeTui(marker);
  await photo("01-terminal-shows-three-queued-messages");
  await focus(app.window);
  await photo("02-desktop-shows-three-queued-messages");

  report.stage = "GUI-promotes-C-and-TUI-cancels-D";
  await app.click('#message-queue .queue-message[data-queue-mode="follow-up"]:nth-child(2) .queue-actions button:first-child');
  await expectQueue("GUI promotes C ahead of B and D", ["direct:C", "follow-up:B", "follow-up:D"]);
  await photo("03-desktop-promoted-C-ahead-of-other-messages");
  const terminalBeforeCancel = await tuiOutput();
  const updatedRows = terminalBeforeCancel.lastIndexOf("QUEUED MESSAGES");
  const tuiTail = terminalBeforeCancel.slice(updatedRows);
  assert.match(tuiTail, /QA B - keep the first queued follow-up/);
  assert.match(tuiTail, /QA D - cancel this queued request/);
  assert.ok(tuiTail.indexOf(prompts.B) < tuiTail.indexOf(prompts.D));
  await tuiInput("/cancel-queued 2");
  await seeTui("Queued message cancelled", terminalBeforeCancel.length);
  await expectQueue("TUI cancelled D; only C direct and B waiting", ["direct:C", "follow-up:B"]);
  await photo("04-terminal-confirms-cancelled-D");
  await focus(app.window);
  await photo("05-desktop-C-direct-and-only-B-waiting");
  assert.deepEqual(modelLog.map(item => item.phase), ["A"]);
  assert.ok(!modelLog[0].settledAt);

  report.stage = "ordered-model-delivery-and-empty-queue";
  releaseA();
  await waitFor(() => modelLog.length >= 2, "first queued message reaches model");
  if (fixtureError) throw fixtureError;
  assert.equal(modelLog[1].phase, "C");
  assert.equal(modelLog.length, 2);
  assert.ok(!modelLog[1].settledAt);
  await expectQueue("C dispatched; B still waiting", ["follow-up:B"]);
  await photo("06-C-is-running-while-B-remains-queued");
  releaseC();
  await waitFor(() => modelLog[2]?.settledAt, "B reply settled at provider");
  await waitIdle();
  if (fixtureError) throw fixtureError;
  assert.deepEqual(modelLog.map(item => item.phase), ["A", "C", "B"]);
  for (const reply of [replies.A, replies.C, replies.B]) await waitFor(() => contains(reply), "visible reply " + reply);
  await expectQueue("all retained requests complete", []);
  await pause(700);
  await photo("07-desktop-displays-A-C-B-and-no-queue");
  assert.equal((await agent()).instanceId, endpoint.instanceId);

  report.stage = "restart-retains-order-and-no-pending-entries";
  const before = await transcript();
  assertTranscript(before, ["A", "C", "B"]);
  assert.match(await cli(["service", "restart"]), /^Active: yes$/m);
  await app.ready();
  const restarted = await agent();
  assert.equal(restarted.state, "ready");
  assert.notEqual(restarted.instanceId, endpoint.instanceId);
  assert.notEqual(restarted.pid, endpoint.pid);
  const restartedBytes = await transcript();
  assert.ok(before.equals(restartedBytes));
  await waitIdle();
  await expectQueue("same main session reconnected empty after restart", []);
  await seeTui(replies.B);
  assert.equal(modelLog.length, 3);
  await focus(app.window);
  await app.send(prompts.R);
  await waitFor(() => contains(replies.R), "restart reply in the same desktop conversation");
  await waitIdle();
  await expectQueue("same conversation answers after restart", []);
  const appended = await transcript();
  assert.ok(appended.subarray(0, before.length).equals(before));
  assertTranscript(appended, order);
  assert.deepEqual(modelLog.map(item => item.phase), order);
  if (fixtureError) throw fixtureError;
  report.restart = { agentPidChanged: true, agentInstanceChanged: true, preRestartSha256: sha(before), postRestartSha256: sha(restartedBytes),
    prefixMatchesAfterNextTurn: true, modelRecoveredUserOrder: modelLog.at(-1).users, cancelledReachedModel: false, emptyQueue: true };
  await pause(700);
  await photo("08-desktop-verified-history-after-agent-restart");
  report.stage = "complete";
  report.result = "pass";
} catch (error) {
  report.failure = { kind: error.name, line: /queue\.mjs:(\d+):\d+/.exec(error.stack)?.[1] ?? null,
    message: error.name === "AssertionError" || error.message.startsWith("Timed out waiting for ") ? error.message : "Operation failed" };
  if (fixtureError) report.modelFailure = { name: fixtureError.name, message: fixtureError.message };
  if (app) try { report.lastGui = await view(); } catch { /* retain original failure */ }
  await photo("verification-stopped").catch(() => {});
  console.error(`Queue verification stopped at ${report.stage}: ${report.failure.message}`);
  process.exitCode = 1;
} finally {
  releaseA();
  releaseC();
  cleanup = {};
  if (terminal && terminal.exitCode === null) {
    try {
      if (terminalXid) await tuiInput("/quit");
      const exited = await Promise.race([terminalExited.then(() => true), pause(3500, false)]);
      cleanup.tuiQuit = exited;
      if (!exited) terminal.kill();
    } catch { terminal.kill(); cleanup.tuiQuit = false; }
  }
  await app?.close();
  try {
    if (endpoint) {
      await cli(["service", "uninstall"]);
      assert.match(await cli(["service", "status"]), /^Installed: no$/m);
      await assert.rejects(readFile(endpointPath), { code: "ENOENT" });
      cleanup.serviceUninstalled = true;
    }
    await rm(scratch, { recursive: true, force: true });
    cleanup.isolatedHomeRemoved = true;
  } catch {
    report.result = "fail";
    process.exitCode = 1;
  }
  if (report.result === "pass" && !cleanup.tuiQuit) { report.result = "fail"; process.exitCode = 1; }
  provider.closeAllConnections();
  provider.close();
  await writeFile(join(evidence, "model-log.ndjson"), modelLog.map(item => JSON.stringify(item)).join("\n") + "\n");
  await writeFile(join(evidence, "report.json"), JSON.stringify({ ...report, cleanup }, null, 2) + "\n");
}
