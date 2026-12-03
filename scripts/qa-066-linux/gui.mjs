import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, open, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { setTimeout as pause } from "node:timers/promises";

const run = promisify(execFile);
const [prefix, binary, artifacts] = process.argv.slice(2).map(value => resolve(value));
const scratch = await mkdtemp("/tmp/pspore-066-gui.");
const home = join(scratch, "home");
const profile = join(scratch, "profile");
const entry = join(prefix, "lib/node_modules/p-spore/dist/desktop/main.js");
const model = "qa-066-process-details";
const report = { result: "fail", stage: "preflight", version: "0.1.66", platform: "Ubuntu 24.04 x64", cases: [] };
const cases = [
  { prompt: "QA 066 rank the ten largest resident memory consumers", args: {}, answer: "QA_066_RANK_COMPLETE" },
  { prompt: "QA 066 identify protected executable paths while preserving available measurements",
    args: { requireImagePaths: true }, answer: "QA_066_DENIAL_PRESERVED_RESULTS" },
];
const env = { ...process.env, PI_OFFLINE: "1", GIO_USE_VFS: "local" };
delete env.ELECTRON_RUN_AS_NODE;
const clean = {};
const check = async (alias, args, input) => {
  const invocation = run(join(prefix, "bin", alias), ["--home", home, ...args], {
    env, cwd: scratch, timeout: 30_000, maxBuffer: 1048576,
  });
  invocation.child.stdin.end(input);
  return (await invocation).stdout.trim();
};
async function until(fn, label, timeout = 28_000) {
  const end = Date.now() + timeout;
  let error;
  while (Date.now() < end) {
    try { const result = await fn(); if (result) return result; } catch (caught) { error = caught; }
    await pause(70);
  }
  throw new Error("Timed out waiting for " + label, { cause: error });
}
function text(value) {
  return typeof value === "string" ? value : (value ?? []).map(part => part.text ?? "").join("");
}
let fixturePid;
let fixtureError;
const seen = new Set();
function verifyResult(body, expected, index) {
  assert.equal(body.scope, "standard");
  assert.equal(body.runtime, "node");
  assert.equal(body.processes.length, 10);
  assert.ok(body.processes.every((row, i, rows) =>
    (i === 0 || rows[i - 1].workingSetBytes >= row.workingSetBytes) &&
    Number.isSafeInteger(row.pid) && Number.isSafeInteger(row.workingSetBytes) && row.workingSetBytes >= 0 &&
    typeof row.name === "string" && (row.imagePath === null || row.imagePath.startsWith("/"))));
  assert.ok(body.processes.some(row => row.imagePath !== null));
  assert.ok(body.permissionDeniedPids.every(pid => body.processes.some(row => row.pid === pid && row.imagePath === null)));
  const fixture = body.processes.find(row => row.pid === fixturePid);
  assert.ok(fixture, "The known blocked process did not appear in the tool data");
  assert.equal(fixture.name, "pSpore QA rss");
  assert.ok(fixture.workingSetBytes >= 256 * 1024 * 1024);
  assert.equal(fixture.imagePath, null);
  assert.ok(body.permissionDeniedPids.includes(fixturePid));
  assert.equal(body.administratorRequest?.code, index === 0 ? undefined : "not-approved");
  report.cases[index] = {
    rows: body.processes.length, actualCrossUidFixture: true, fixtureRank: body.processes.indexOf(fixture) + 1,
    fixtureRssBytes: fixture.workingSetBytes, rankingIsDescending: true, permissionDeniedCount: body.permissionDeniedPids.length,
    availableExecutablePaths: body.processes.filter(row => row.imagePath !== null).length,
    scope: body.scope, runtime: body.runtime, partialReason: body.administratorRequest?.code ?? null,
    answer: expected.answer,
  };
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
    const tools = body.tools.map(tool => tool.function.name);
    assert.ok(tools.includes("process_details") && !tools.includes("process_details.admin"));
    const latest = body.messages.findLast(message => message.role === "user");
    const index = cases.findIndex(item => item.prompt === text(latest?.content));
    assert.ok(index >= 0);
    const expected = cases[index];
    const toolResult = body.messages.at(-1);
    const withResult = toolResult.role === "tool";
    const turn = index + (withResult ? ":result" : ":request");
    assert.ok(!seen.has(turn), "Each controlled model stage must run once");
    seen.add(turn);
    if (withResult) {
      assert.equal(toolResult.tool_call_id, "call_pspore_066_" + index);
      verifyResult(JSON.parse(text(toolResult.content)), expected, index);
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const emit = (delta, finish_reason) => res.write("data: " + JSON.stringify({
      id: "chatcmpl-qa-066-" + seen.size, object: "chat.completion.chunk", created: 1, model,
      choices: [{ index: 0, delta, finish_reason }],
    }) + "\n\n");
    if (withResult) {
      emit({ role: "assistant", content: expected.answer }, null);
      emit({}, "stop");
    } else {
      emit({ role: "assistant", tool_calls: [{ index: 0, id: "call_pspore_066_" + index, type: "function",
        function: { name: "process_details", arguments: JSON.stringify(expected.args) } }] }, null);
      emit({}, "tool_calls");
    }
    res.end("data: [DONE]\n\n");
  })().catch(error => {
    fixtureError = error;
    if (!res.headersSent) res.writeHead(400);
    res.end();
  });
});

let app, ws, subject;
const pending = new Map();
let rpcId = 0;
const evidence = () => writeFile(join(artifacts, "gui-summary.json"), JSON.stringify(report, null, 2) + "\n");
try {
  const a = await check("p-spore", ["version"]);
  const b = await check("pspore", ["--version"]);
  assert.equal(a, b);
  assert.match(a, /^pSpore 0\.1\.66 \(/);
  assert.ok(process.getuid() > 0);
  await new Promise((yes, no) => provider.listen(0, "127.0.0.1", yes).once("error", no));
  await check("pspore", ["init"]);
  await check("p-spore", ["config", "set", "custom-openai", model, "http://127.0.0.1:" + provider.address().port + "/v1", "chat", "off"]);
  await check("pspore", ["config", "key"], "qa-066-loopback-placeholder\n");
  await check("pspore", ["config", "permissions", "ask_risky"]);
  report.permissionMode = "ask_risky";
  const fixtureSource = 'import ctypes,os,time\nassert ctypes.CDLL(None).prctl(15,b"pSpore QA rss",0,0,0)==0\ndata=bytearray(b"x")*(256*1024*1024)\nprint(os.getpid(),flush=True)\ntime.sleep(190)';
  subject = spawn("/usr/bin/sudo", ["-n", "-u", "nobody", "--", "/usr/bin/python3", "-c", fixtureSource],
    { cwd: "/", stdio: ["ignore", "pipe", "ignore"] });
  const [pidBytes] = await Promise.race([once(subject.stdout, "data"), pause(12_000).then(() => { throw Error("Fixture did not start"); })]);
  fixturePid = Number(String(pidBytes).trim());
  assert.ok(Number.isSafeInteger(fixturePid) && fixturePid > 1);
  const subjectStatus = await readFile("/proc/" + fixturePid + "/status", "utf8");
  assert.notEqual(Number(/^Uid:\s+(\d+)/m.exec(subjectStatus)?.[1]), process.getuid());

  report.stage = "desktop-startup";
  const log = await open(join(scratch, "desktop-private.log"), "w", 0o600);
  app = spawn(binary, ["--no-sandbox", "--disable-dev-shm-usage", "--force-device-scale-factor=1",
    "--remote-debugging-port=0", "--user-data-dir=" + profile, entry, "--home", home], {
    env, cwd: scratch, stdio: ["ignore", log.fd, log.fd],
  });
  await log.close();
  const target = await until(async () => {
    const [port] = (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n");
    assert.match(port, /^[1-9]\d{3,4}$/);
    const value = await fetch("http://127.0.0.1:" + port + "/json/list", { signal: AbortSignal.timeout(1000) });
    return (await value.json()).find(row => row.type === "page" && row.url.endsWith("/renderer/index.html"));
  }, "candidate workspace");
  const url = new URL(target.webSocketDebuggerUrl);
  assert.equal(url.hostname, "127.0.0.1");
  ws = new WebSocket(url);
  await Promise.race([once(ws, "open"), pause(4000).then(() => { throw Error("QA transport did not connect"); })]);
  ws.addEventListener("message", ({ data }) => {
    const frame = JSON.parse(data);
    const item = pending.get(frame.id);
    if (!item) return;
    pending.delete(frame.id);
    clearTimeout(item.timer);
    if (frame.error) item.fail(Error(frame.error.message));
    else item.pass(frame.result);
  });
  const call = (method, params = {}) => new Promise((pass, fail) => {
    const id = ++rpcId;
    const timer = setTimeout(() => { pending.delete(id); fail(Error("CDP timeout " + method)); }, 4500);
    pending.set(id, { timer, pass, fail });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const query = async expression => {
    const frame = await call("Runtime.evaluate", { expression, returnByValue: true });
    assert.equal(frame.exceptionDetails, undefined, expression);
    return frame.result.value;
  };
  report.stage = "desktop-connection";
  await until(() => query("document.documentElement.dataset.ready === 'true' && document.getElementById('connection-badge').classList.contains('connected') && !document.getElementById('connection-banner').classList.contains('visible')"), "authenticated workspace before selecting the outer window", 45000);
  report.stage = "desktop-window";
  const window = await until(async () => (await run("xdotool", ["search", "--onlyvisible", "--pid", String(app.pid)],
    { timeout: 1700 })).stdout.trim().split("\n")[0], "window owner");
  await run("xdotool", ["windowactivate", "--sync", window], { timeout: 7000 });
  await run("wmctrl", ["-ir", "0x" + Number(window).toString(16), "-b", "remove,maximized_vert,maximized_horz"]);
  await run("xdotool", ["windowsize", "--sync", window, "1920", "1080"], { timeout: 7000 });
  await call("Page.bringToFront");
  await until(() => query("innerWidth === 1920 && innerHeight === 1080 && document.getElementById('connection-badge').classList.contains('connected') && !document.getElementById('connection-banner').classList.contains('visible')"), "ready 1920x1080 workspace", 45000);
  report.stage = "desktop-service";
  report.viewport = { width: 1920, height: 1080 };
  const endpoint = JSON.parse(await readFile(join(home, "run", "endpoint.json"), "utf8"));
  assert.equal(endpoint.state, "ready");
  const procStatus = await readFile("/proc/" + endpoint.pid + "/status", "utf8");
  assert.equal(Number(/^Uid:\s+(\d+)/m.exec(procStatus)?.[1]), process.getuid());
  report.regularDaemon = true;
  const status = await check("pspore", ["service", "status"]);
  assert.match(status, /^Active: yes$/m);
  assert.match(status, /^Unit: .*\/pspore-.*\.service$/m);

  const click = async selector => {
    const point = await until(() => query(`(() => {
      const e = document.querySelector(${JSON.stringify(selector)});
      if (!e) return null;
      const b = e.getBoundingClientRect(), x = b.x+b.width/2, y = b.y+b.height/2;
      return b.width && b.height && e.contains(document.elementFromPoint(x,y)) && !e.disabled ? {x,y} : null;
    })()`), "click target " + selector);
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
      await call("Input.dispatchMouseEvent", { type, ...point, button: type === "mouseMoved" ? "none" : "left", clickCount: 1 });
    }
  };
  const screenshot = async name => {
    const image = await call("Page.captureScreenshot", { format: "png", fromSurface: true });
    await writeFile(join(artifacts, name), Buffer.from(image.data, "base64"));
  };
  for (let index = 0; index < cases.length; index++) {
    const current = cases[index];
    report.stage = index === 0 ? "gui-standard-ranking" : "gui-application-denial";
    await click("#composer-input");
    assert.equal(await query("document.activeElement.id"), "composer-input");
    await call("Input.insertText", { text: current.prompt });
    assert.equal(await query("document.getElementById('composer-input').value"), current.prompt);
    await click("#send-button");
    if (index === 1) {
      await until(() => query("!document.getElementById('approval-overlay').hidden && document.getElementById('approval-capability').textContent === 'privilege.escalate' && document.querySelectorAll('#approval-actions button').length === 2"), "one-time application approval");
      assert.equal(seen.has("1:result"), false);
      await screenshot("approval-before-denial.png");
      await click("#approval-actions .danger-ghost-button");
    }
    await until(async () => {
      if (fixtureError) throw fixtureError;
      return query("document.getElementById('approval-overlay').hidden && document.body.textContent.includes(" + JSON.stringify(current.answer) + ")");
    }, "displayed model reply");
    assert.equal(report.cases[index].partialReason, index === 0 ? null : "not-approved");
    await screenshot(index === 0 ? "ranking.png" : "denial-partial-result.png");
    if (index === 0) {
      let audit = "";
      try { audit = await readFile(join(home, "state", "audit", "approvals.jsonl"), "utf8"); }
      catch (error) { if (error.code !== "ENOENT") throw error; }
      assert.equal(audit.trim(), "");
      report.standardApprovalCount = 0;
    }
  }
  report.stage = "desktop-audit";
  assert.deepEqual([...seen], ["0:request", "0:result", "1:request", "1:result"]);
  const audit = (await readFile(join(home, "state", "audit", "approvals.jsonl"), "utf8")).trim().split("\n").map(JSON.parse);
  assert.equal(audit.length, 1);
  assert.equal(audit[0].capability, "privilege.escalate");
  assert.equal(audit[0].resolution.approved, false);
  assert.equal(audit[0].resolution.scope, "once");
  assert.match(audit[0].resolution.actor, new RegExp("^electron-" + app.pid + "-[a-f0-9-]{36}$"));
  assert.equal(JSON.parse(await readFile(join(home, "run", "endpoint.json"), "utf8")).instanceId, endpoint.instanceId);
  report.denial = { offered: ["once"], reviewed: true, actor: "current Electron process", sameAgent: true };
  report.modelRequests = seen.size;
  report.stage = "complete";
  report.result = "pass";
} catch (error) {
  await writeFile(join(scratch, "driver-private.log"), String(fixtureError?.stack ?? error.stack));
  const errorMessage = error.message?.split("\n")[0] ?? "";
  report.failure = {
    type: error.name,
    ...(typeof error.code === "number" ? { code: error.code } : {}),
    ...(error.signal ? { signal: error.signal } : {}),
    ...(/^(?:Command failed: (?:xdotool|wmctrl) |Timed out waiting for |CDP timeout |QA transport )/u.test(errorMessage)
      ? { evidence: errorMessage } : {}),
  };
  console.error("Desktop QA failed at " + report.stage + " (" + error.name + ")");
  process.exitCode = 1;
} finally {
  ws?.close();
  for (const { timer, fail } of pending.values()) { clearTimeout(timer); fail(Error("QA browser closed")); }
  if (app?.exitCode === null && app.signalCode === null) {
    const exited = once(app, "exit");
    app.kill("SIGTERM");
    if (!await Promise.race([exited.then(() => true), pause(4500, false)])) app.kill("SIGKILL");
  }
  try {
    await check("pspore", ["service", "uninstall"]);
    assert.match(await check("pspore", ["service", "status"]), /^Installed: no$/m);
    await assert.rejects(readFile(join(home, "run", "endpoint.json")), { code: "ENOENT" });
    clean.isolatedService = true;
  } catch { process.exitCode = 1; report.result = "fail"; }
  if (fixturePid) {
    try {
      await run("/usr/bin/sudo", ["-n", "-u", "nobody", "--", "/bin/kill", "-TERM", String(fixturePid)]);
      await until(async () => readFile("/proc/" + fixturePid + "/stat").then(() => false, error => error.code === "ENOENT"), "fixture process exit", 6000);
      clean.fixture = true;
    } catch { process.exitCode = 1; report.result = "fail"; }
  }
  subject?.stdout.destroy();
  provider.close();
  report.modelStages = [...seen];
  report.cleanup = clean;
  await evidence();
}
