import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { promisify } from "node:util";
import { desktop, waitFor } from "./desktop.mjs";

const run = promisify(execFile);
const [bundle, evidence] = process.argv.slice(2).map(value => resolve(value));
const scratch = await mkdtemp("/tmp/p66notify.");
const home = join(scratch, "home"), binary = join(bundle, "pspore-desktop");
const entry = join(bundle, "resources/app.asar/dist/cli/main.js");
const endpointPath = join(home, "run/endpoint.json");
const model = "qa-066-desktop-notifications";
const title = "QA 066 independent review is complete";
const body = "The synthetic worksheet has been reviewed. " + "Every sample row was checked against the local template. ".repeat(14) + "End of synthetic notification.";
const toolId = "call_qa_066_desktop_notify";
const turns = {
  "QA066 initialize main": "QA synthetic workspace is initialized.",
  "QA066 active main": "QA same-session report finished without interrupting the reader.",
  "QA066 side result": "QA other-session report is ready. Three synthetic totals agree.",
  "QA066 use notify": "QA explicit notice run settled successfully.",
  "QA066 minimized result": "QA minimized workspace report is ready. Click to open the side conversation.",
  "QA066 same minimized result": "QA the selected synthetic conversation completed while minimized.",
};
const modelPhases = [];
const report = { result: "fail", version: "0.1.66", stage: "configuration", cases: {}, modelPhases,
  assetSha256: "9790f302293d2e5c0cc3773a507fe3d55ba1092e4e506f12be03848684d64e5a",
  environment: "Ubuntu 24.04 x64, official desktop package, regular systemd user service, Xvfb and Openbox",
  input: "Official CLI submits all turns. Openbox minimizes the workspace. xdotool sends native X11 pointer events. After setup, CDP only reads state." };
let app, witness, side, modelError, endpoint, stopRequested = false;
let releaseToolReply;
const letToolReplyFinish = new Promise(resolve => { releaseToolReply = resolve; });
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
    const input = JSON.parse(Buffer.concat(chunks));
    assert.equal(input.model, model);
    assert.equal(input.stream, true);
    const userText = input.messages.findLast(item => item.role === "user")?.content;
    const user = typeof userText === "string" ? userText : userText?.map(item => item.text).join("");
    const last = input.messages.at(-1);
    assert.ok(Object.hasOwn(turns, user), "Unexpected synthetic prompt");
    const phase = user === "QA066 use notify" && last.role === "tool" ? "notify receipt" : user;
    assert.ok(!modelPhases.includes(phase), "Synthetic turn ran more than once: " + phase);
    modelPhases.push(phase);
    response.writeHead(200, { "content-type": "text/event-stream" });
    const emit = (delta, reason = null) => response.write("data: " + JSON.stringify({
      id: "chatcmpl-qa-066-notify-" + modelPhases.length, object: "chat.completion.chunk", created: 1, model,
      choices: [{ index: 0, delta, finish_reason: reason }],
    }) + "\n\n");
    if (phase === "QA066 use notify") {
      assert.ok(input.tools.some(item => item.function.name === "notify"));
      emit({ role: "assistant", tool_calls: [{ index: 0, id: toolId, type: "function",
        function: { name: "notify", arguments: JSON.stringify({ title, body, level: "success" }) } }] });
      emit({}, "tool_calls");
    } else {
      if (phase === "notify receipt") {
        assert.equal(last.tool_call_id, toolId);
        assert.match(JSON.stringify(last.content), /Notification delivered \([a-f0-9-]+\)/);
        await letToolReplyFinish;
      }
      emit({ role: "assistant", content: turns[user] });
      emit({}, "stop");
    }
    response.end("data: [DONE]\n\n");
  })().catch(error => {
    modelError ??= error;
    if (!response.headersSent) response.writeHead(400);
    response.end();
  });
});

async function command(program, args) { return (await run(program, args, { timeout: 5000 })).stdout.trim(); }
async function cli(args, input) {
  const invocation = run(binary, [entry, "--home", home, ...args], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", PI_OFFLINE: "1" }, cwd: scratch, timeout: 45_000,
  });
  invocation.child.stdin.end(input);
  return (await invocation).stdout.trim();
}
const submit = async (session, user) => assert.equal(await cli(["prompt", "--session", session, user]), turns[user]);
const selected = () => app.query("document.querySelector('.session-item.selected strong')?.firstChild?.textContent ?? ''");
const contains = text => app.query(`document.body.innerText.includes(${JSON.stringify(text)})`);
const hexWindow = id => "0x" + Number(id).toString(16);
const focused = () => command("xdotool", ["getactivewindow"]);
const photo = name => command("scrot", ["--overwrite", join(evidence, name + ".png")]);
async function visiblePopup() {
  try { return (await command("xdotool", ["search", "--onlyvisible", "--name", "^pSpore · Notification$"])).split("\n")[0]; }
  catch (error) { if (error.code === 1) return ""; throw error; }
}
const workspaceState = async () => ({ focused: await focused(), selected: await selected(),
  minimized: (await command("xprop", ["-id", hexWindow(app.window), "_NET_WM_STATE"])).includes("_NET_WM_STATE_HIDDEN") });
async function observe(seconds, validate) {
  const start = Date.now();
  let samples = 0;
  while (Date.now() < start + seconds * 1000) {
    await validate();
    samples++;
    await pause(80);
  }
  return { samples, observedMs: Date.now() - start };
}

async function popupCard() {
  const { debuggingPort: port } = app;
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1800) })).json();
  const page = targets.find(row => row.type === "page" && row.url.endsWith("/notification/index.html"));
  if (!page) return null;
  const url = new URL(page.webSocketDebuggerUrl);
  assert.equal(url.hostname, "127.0.0.1");
  const socket = new WebSocket(url);
  try {
    await Promise.race([once(socket, "open"), pause(1500).then(() => { throw Error("Popup reader did not connect"); })]);
    const result = once(socket, "message");
    socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { returnByValue: true, expression: `(() => {
      const e = id => document.getElementById(id);
      const b = e('body'), r = e('open').getBoundingClientRect();
      return { title: e('title').textContent, body: b.textContent, count: e('count').textContent, session: e('session').textContent,
        clamp: getComputedStyle(b).webkitLineClamp, scrollHeight: b.scrollHeight, shownHeight: b.clientHeight,
        button: { x: r.x + r.width / 2, y: r.y + r.height / 2 } };
    })()` } }));
    const [message] = await Promise.race([result, pause(2000).then(() => { throw Error("Popup read timed out"); })]);
    const reply = JSON.parse(message.data);
    assert.equal(reply.result.exceptionDetails, undefined);
    return reply.result.result.value;
  } finally { socket.close(); }
}
async function waitCard(expected) {
  return waitFor(async () => {
    const id = await visiblePopup();
    if (!id) return false;
    const data = await popupCard();
    return data && expected(data) ? { id, ...data } : false;
  }, "visible notification with expected text");
}
async function clickAt(point) {
  assert.ok(point.x >= 0 && point.x < 1920 && point.y >= 0 && point.y < 1080);
  await command("xdotool", ["mousemove", String(point.x), String(point.y)]);
  const pointer = await command("xdotool", ["getmouselocation", "--shell"]);
  assert.equal(Number(/^X=(\d+)$/m.exec(pointer)?.[1]), point.x);
  assert.equal(Number(/^Y=(\d+)$/m.exec(pointer)?.[1]), point.y);
  await command("xdotool", ["click", "1"]);
}
async function clickCard(card, session, expected) {
  const geometry = await command("xwininfo", ["-id", hexWindow(card.id)]);
  const x = Number(/Absolute upper-left X:\s*(-?\d+)/.exec(geometry)?.[1]);
  const y = Number(/Absolute upper-left Y:\s*(-?\d+)/.exec(geometry)?.[1]);
  assert.ok(Number.isInteger(x) && Number.isInteger(y) && card.button.x > 0 && card.button.y > 0);
  const point = { x: Math.round(x + card.button.x), y: Math.round(y + card.button.y) };
  await clickAt(point);
  const opened = await waitFor(async () => {
    const state = await workspaceState();
    return !state.minimized && state.focused === app.window && state.selected === session && !await visiblePopup()
      && await contains(expected) ? { ...state, actualClick: point } : false;
  }, "click restores correct conversation with actual reply");
  // The restored transcript enters with a fade after the DOM already contains the reply.
  await pause(800);
  assert.deepEqual(await workspaceState(), { focused: app.window, selected: session, minimized: false });
  assert.ok(await contains(expected));
  return opened;
}

try {
  report.cliVersion = await cli(["version"]);
  assert.match(report.cliVersion, /^pSpore 0\.1\.66\b/);
  assert.ok(process.getuid() > 0);
  await new Promise((yes, no) => provider.listen(0, "127.0.0.1", yes).once("error", no));
  await cli(["init"]);
  await cli(["config", "set", "custom-openai", model, "http://127.0.0.1:" + provider.address().port + "/v1", "chat", "off"]);
  await cli(["config", "key"], "local-synthetic-notify-only\n");
  await cli(["config", "permissions", "allow_all"]);
  report.testHomePermissionMode = "allow_all (isolated test profile, no system authorization)";
  await cli(["service", "start"]);
  assert.match(await cli(["service", "status"]), /^Active: yes$/m);
  endpoint = JSON.parse(await readFile(endpointPath, "utf8"));
  assert.equal(endpoint.state, "ready");
  await submit("main", "QA066 initialize main");
  app = await desktop(binary, home, scratch, evidence, { maximize: true });
  report.dimensions = await app.query("({ desktop: [screen.width, screen.height], browserContent: [innerWidth, innerHeight] })");
  assert.deepEqual(report.dimensions.desktop, [1920, 1080]);
  report.windows = { workspaceXid: app.window, officialDesktopPid: app.pid };

  report.stage = "same-session-silent";
  const starting = await workspaceState();
  assert.deepEqual(starting, { focused: app.window, selected: "main", minimized: false });
  const same = submit("main", "QA066 active main");
  same.catch(() => {});
  const silence = await observe(1.4, async () => {
    assert.equal(await visiblePopup(), "");
    assert.equal(await focused(), app.window);
  });
  await same;
  await waitFor(() => contains(turns["QA066 active main"]), "same-session reply in workspace");
  const afterSame = await observe(1.1, async () => assert.equal(await visiblePopup(), ""));
  report.cases.sameSession = { before: starting, after: await workspaceState(), silence, afterSettlement: afterSame };
  await photo("01-same-session-remains-silent");
  const [sideId] = (await cli(["session", "new", "Synthetic notice side"]).then(value => value.split(/\s+/)));
  assert.match(sideId, /^session-[a-f0-9-]+$/);
  side = sideId;
  const shortSide = `session…${side.slice(-5)}`;

  report.stage = "foreground-other-session-ordinary-reply";
  const beforeOrdinary = await workspaceState();
  assert.deepEqual(beforeOrdinary, starting);
  await submit(side, "QA066 side result");
  const ordinary = await waitCard(card => card.body === turns["QA066 side result"]);
  const duringOrdinary = await workspaceState();
  assert.deepEqual(duringOrdinary, beforeOrdinary);
  assert.match(ordinary.session, /Synthetic notice side/);
  await photo("02-other-session-ordinary-card");
  const openedOrdinary = await clickCard(ordinary, shortSide, turns["QA066 side result"]);
  await photo("03-ordinary-card-opened-side");
  report.cases.foregroundOtherSession = { before: beforeOrdinary, during: duringOrdinary,
    popup: ordinary, opened: openedOrdinary };

  report.stage = "explicit-body-three-line-clamp-and-no-ordinary-duplicate";
  const beforeExplicit = await workspaceState();
  const explicit = submit("main", "QA066 use notify");
  explicit.catch(() => {});
  const notice = await waitCard(card => card.title === title);
  await waitFor(() => modelPhases.includes("notify receipt"), "real model receipt for notify tool");
  const duringExplicit = await workspaceState();
  assert.deepEqual(duringExplicit, beforeExplicit);
  assert.ok(notice.body.endsWith("…") && body.startsWith(notice.body.slice(0, -1)));
  assert.equal(notice.clamp, "3");
  assert.ok(notice.scrollHeight > notice.shownHeight);
  assert.equal(notice.count, "");
  await photo("04-explicit-long-notice-three-lines");
  releaseToolReply();
  await explicit;
  const deduplication = await observe(1.35, async () => {
    assert.equal(await visiblePopup(), notice.id);
    const current = await popupCard();
    assert.equal(current.title, notice.title);
    assert.equal(current.count, notice.count);
    assert.deepEqual(await workspaceState(), beforeExplicit);
  });
  const openedExplicit = await clickCard(notice, "main", turns["QA066 use notify"]);
  report.cases.explicit = { before: beforeExplicit, during: duringExplicit, popup: notice,
    originalBodyLength: body.length, previewLength: notice.body.length, actualToolReceipt: true, deduplication, opened: openedExplicit };
  await photo("05-explicit-notice-opened-main");

  report.stage = "native-minimization-and-restore";
  await command("xdotool", ["windowminimize", app.window]);
  witness = spawn("xmessage", ["-title", "QA focus witness", "-geometry", "+160+160", "Synthetic window for checking focus"], { stdio: "ignore" });
  const witnessId = await waitFor(async () => (await command("xdotool", ["search", "--onlyvisible", "--name", "^QA focus witness$"])).split("\n")[0], "focus witness");
  await command("xdotool", ["windowactivate", "--sync", witnessId]);
  const beforeMin = await workspaceState();
  assert.deepEqual(beforeMin, { focused: witnessId, selected: "main", minimized: true });
  await submit(side, "QA066 minimized result");
  const minimized = await waitCard(card => card.body === turns["QA066 minimized result"]);
  const duringMin = await workspaceState();
  assert.deepEqual(duringMin, beforeMin);
  report.cases.minimized = { entry: "Openbox minimize via xdotool", before: beforeMin, during: duringMin, popup: minimized };
  await photo("06-notice-while-minimized-retains-external-focus");
  report.stage = "native-click-restores-minimized-workspace";
  report.cases.minimized.opened = await clickCard(minimized, shortSide, turns["QA066 minimized result"]);
  await photo("07-card-restored-workspace-and-side-conversation");

  report.stage = "same-session-minimized-via-native-titlebar";
  const beforeTitlebar = await workspaceState();
  assert.deepEqual(beforeTitlebar, { focused: app.window, selected: shortSide, minimized: false });
  const titlebar = await command("xprop", ["-id", hexWindow(app.window), "_NET_FRAME_EXTENTS"]);
  assert.match(titlebar, / = 0, 0, 19, 0$/);
  // Openbox's hosted 1920x1080 maximized titlebar has Minimize as its leftmost window button.
  const titlebarClick = { x: 1878, y: 9 };
  await clickAt(titlebarClick);
  await waitFor(async () => (await workspaceState()).minimized, "native titlebar minimizes workspace");
  await command("xdotool", ["windowactivate", "--sync", witnessId]);
  const beforeSameMin = await workspaceState();
  assert.deepEqual(beforeSameMin, { focused: witnessId, selected: shortSide, minimized: true });
  await submit(side, "QA066 same minimized result");
  const sameMinimized = await waitCard(card => card.body === turns["QA066 same minimized result"]);
  const duringSameMin = await workspaceState();
  assert.deepEqual(duringSameMin, beforeSameMin);
  assert.equal(sameMinimized.session, ordinary.session);
  report.cases.minimizedSameSession = { beforeTitlebar, titlebarClick, beforeReply: beforeSameMin, during: duringSameMin,
    replySession: shortSide, popup: sameMinimized };
  await photo("08-reply-from-selected-session-while-minimized");
  report.cases.minimizedSameSession.opened = await clickCard(sameMinimized, shortSide, turns["QA066 same minimized result"]);
  await photo("09-selected-session-restored-by-actual-card-click");

  assert.equal(JSON.parse(await readFile(endpointPath, "utf8")).instanceId, endpoint.instanceId);
  report.sameAgentThroughout = true;
  assert.deepEqual(modelPhases, ["QA066 initialize main", "QA066 active main", "QA066 side result", "QA066 use notify",
    "notify receipt", "QA066 minimized result", "QA066 same minimized result"]);
  if (modelError) throw modelError;
  report.stage = "complete";
  report.result = "pass";
} catch (error) {
  report.failure = { kind: error.name, line: /notifications\.mjs:(\d+):\d+/.exec(error.stack)?.[1] ?? null,
    message: error.name === "AssertionError" || error.message.startsWith("Timed out waiting for ") ? error.message : "Operation failed",
    nativeExit: error.cmd && /^(xdotool|xwininfo|xprop|scrot)\b/.test(error.cmd) ? { command: error.cmd, code: error.code, killed: error.killed } : undefined };
  if (modelError) report.modelFailure = { name: modelError.name, message: modelError.message };
  await photo("verification-stopped").catch(() => {});
  console.error(`Notification verification stopped at ${report.stage}: ${report.failure.message}`);
  process.exitCode = 1;
} finally {
  releaseToolReply();
  await app?.close();
  witness?.kill();
  try {
    if (endpoint) {
      await cli(["service", "uninstall"]);
      assert.match(await cli(["service", "status"]), /^Installed: no$/m);
      await assert.rejects(readFile(endpointPath), { code: "ENOENT" });
      stopRequested = true;
    }
    await rm(scratch, { recursive: true, force: true });
    report.cleanup = { serviceUninstalled: stopRequested, isolatedHomeRemoved: true };
  } catch {
    report.result = "fail";
    report.cleanup = { serviceUninstalled: stopRequested, isolatedHomeRemoved: false };
    process.exitCode = 1;
  }
  provider.closeAllConnections();
  provider.close();
  await writeFile(join(evidence, "report.json"), JSON.stringify(report, null, 2) + "\n");
}
