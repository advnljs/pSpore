#!/usr/bin/env node
/**
 * 0.1.78 in the real desktop app. A home holding many long conversations is
 * seeded through a scripted local model, its daemon stopped, and the desktop
 * opened on it so a fresh daemon restores every session from disk — the state
 * in which the newest conversations used to open blank. The demo checks the
 * handshake snapshot the daemon actually sends, compares it with the old
 * whole-value trimming, opens the newest sessions, and captures the controls
 * beside the title: new child agent and the context window slider.
 *
 * Linux only; needs `npm run build`, Electron and xvfb-run.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = resolve(process.argv[2] ?? join(root, "crowded-home-shots"));
const debugPort = 9339;
const cli = join(root, "dist/cli/main.js");
const SESSIONS = 64;
const TURNS = 3;
const REPLY_CHARS = 50_000;

const { initializePsporeHome } = await import("../dist/storage/home.js");
const { LlmSettingsService } = await import("../dist/settings/llm-settings-service.js");
const { ProtocolClient } = await import("../dist/protocol/client.js");
const { ACTIVE_TRANSCRIPTS_CAPABILITY } = await import("../dist/protocol/active-transcripts.js");
const { boundPublishedValue } = await import("../dist/protocol/limits.js");

const title = (index) => `长会话 ${String(index).padStart(2, "0")}`;
const home = await mkdtemp(join(tmpdir(), "pspore-078-demo-"));
let app;
let model;
let page;
let daemon;
try {
  await mkdir(output, { recursive: true });
  model = await scriptedModel();
  const { paths } = await initializePsporeHome(home);
  await new LlmSettingsService(home, paths).save({
    provider: "custom-openai", model: "demo", customModel: true, api: "openai-completions",
    baseUrl: `http://127.0.0.1:${model.port}/v1`, thinking: "off", permissionMode: "ask_risky",
    apiKey: "local-demo-placeholder", clearApiKey: false, clearCookie: false,
  });

  // 1. Seed: many sessions, each a few turns of long replies, through a real daemon.
  const seeded = Date.now();
  daemon = spawn(process.execPath, [cli, "--home", home, "daemon"], { cwd: root, stdio: ["ignore", "ignore", "inherit"] });
  await connectWhenReady(home, 60_000).then((client) => client.close());
  const ids = [];
  for (let index = 1; index <= SESSIONS; index += 1) {
    const created = await runCli(["session", "new", title(index)]);
    ids.push(created.split("\t")[0].trim());
  }
  // Different sessions run side by side; turns within one session stay in order.
  await pool(ids.map((id, position) => async () => {
    for (let turn = 1; turn <= TURNS; turn += 1) {
      await runCli(["prompt", "--session", id, `${title(position + 1)} 第 ${turn} 轮：整理第 ${turn} 部分的资料。`]);
    }
  }), 8);
  process.stdout.write(`seeded ${SESSIONS} sessions × ${TURNS} turns in ${Math.round((Date.now() - seeded) / 1000)} s\n`);
  daemon.kill("SIGTERM");
  await Promise.race([once(daemon, "exit"), sleep(20_000)]);
  assert.notEqual(daemon.exitCode ?? daemon.signalCode, null, "seeding daemon stopped");

  // 2. The desktop starts a fresh daemon, which restores every session from disk.
  app = launchDesktop(home);
  page = await connectRenderer(debugPort, app);
  await waitForFile(join(home, "smoke", "desktop-security.json"), 180_000);
  await page.waitFor("document.documentElement.dataset.ready === 'true' && document.documentElement.dataset.connection === 'connected'", 60_000);
  await page.send("Emulation.setDeviceMetricsOverride", { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
  await page.evaluate(`(() => {
    document.querySelector('#session-search-close')?.click();
    document.querySelector('#article-close')?.click();
    document.activeElement?.blur();
  })()`);

  // 3. What the daemon really sends a connecting client, and what the old trimming would have.
  const probe = await connectWhenReady(home, 30_000);
  const snapshot = probe.hello.snapshot;
  const seededViews = Object.values(snapshot.sessions).filter((view) => view.rootSession?.title?.startsWith("长会话"));
  assert.equal(seededViews.length, SESSIONS);
  for (const view of seededViews) {
    assert.equal(view.messageCount, TURNS * 2, `${view.rootSession.title} restored whole`);
    assert.equal(view.messageOffset + view.messages.length, view.messageCount, `${view.rootSession.title} says which part it holds`);
  }
  const emptyNow = seededViews.filter((view) => view.messages.length === 0).length;
  const tails = {};
  for (const [id, view] of Object.entries(snapshot.sessions)) {
    const page = await probe.command("session.transcript", { limit: 200 }, { sessionId: id });
    tails[id] = { ...view, messageOffset: page.from, messages: page.messages };
  }
  const old = boundPublishedValue({ ...snapshot, sessions: tails });
  const starvedBefore = Object.values(old.sessions)
    .filter((view) => view.rootSession?.title?.startsWith("长会话") && view.messages.length === 0 && view.messageOffset === 0);
  const helloChars = JSON.stringify(snapshot).length;
  process.stdout.write(`hello snapshot ${(helloChars / 1048576).toFixed(2)} MiB; sessions without messages now ${emptyNow}; `
    + `old trimming would send ${starvedBefore.length} of ${SESSIONS} empty at offset 0 (${starvedBefore.map((view) => view.rootSession.title).join(", ")})\n`);
  assert.ok(starvedBefore.length > 0, "the seeded home reproduces the blank sessions under the old trimming");
  assert.equal(emptyNow, 0, "no seeded session arrives without messages");
  await writeFile(join(output, "crowded-home-report.json"), JSON.stringify({
    sessions: SESSIONS, turns: TURNS, replyChars: REPLY_CHARS, helloMiB: helloChars / 1048576,
    emptyNow, starvedUnderOldTrimming: starvedBefore.map((view) => view.rootSession.title),
    heldPerSession: seededViews.map((view) => ({ title: view.rootSession.title, held: view.messages.length, offset: view.messageOffset })),
  }, null, 2));
  await probe.close();

  // 4. Open the newest conversations — the ones the old trimming emptied.
  const openSession = async (name) => {
    await page.evaluate(`[...document.querySelectorAll('.session-row')].find((row) => row.querySelector('.session-name')?.title === ${JSON.stringify(name)})?.querySelector('.session-item')?.click()`);
    await page.waitFor(`document.querySelector('#session-title')?.textContent === ${JSON.stringify(name)}`, 10_000);
  };
  for (const index of [SESSIONS, SESSIONS - 1, SESSIONS - 5]) {
    await openSession(title(index));
    assert.equal(await page.evaluate("document.querySelector('#transcript').textContent.includes('在这台机器上开始一件事')"), false, `${title(index)} is not shown as new`);
    await page.waitFor(`document.querySelector('#transcript').textContent.includes(${JSON.stringify(`${title(index)} 第 ${TURNS} 轮回复`)})`, 15_000);
  }
  await settle(page);
  await capture(page, "16-crowded-home-newest-session.png");
  // Scrolling back fetches the rest with the offsets the daemon reported.
  const first = `${title(SESSIONS - 5)} 第 1 轮回复`;
  const end = Date.now() + 30_000;
  while (!(await page.evaluate(`document.querySelector('#transcript').textContent.includes(${JSON.stringify(first)})`))) {
    if (Date.now() > end) throw new Error("older history did not load on scrolling back");
    await page.evaluate("(() => { const t = document.querySelector('#transcript'); t.scrollTop = 0; t.dispatchEvent(new Event('scroll')); })()");
    await sleep(300);
  }
  await page.evaluate(`(() => {
    const node = [...document.querySelectorAll('#transcript [data-virtual-key]')].find((item) => item.textContent.includes(${JSON.stringify(first)}));
    node?.scrollIntoView({ block: "start" });
  })()`);
  await settle(page);
  await capture(page, "17-crowded-home-history-scrolled-back.png");

  // 5. The controls beside the title: new child agent and the context window slider.
  await openSession(title(SESSIONS));
  await page.waitFor("!document.querySelector('#context-window-button').hidden && !document.querySelector('#session-spawn-button').hidden", 10_000);
  const line = await page.evaluate(`(() => {
    const box = (selector) => document.querySelector(selector).getBoundingClientRect();
    const titleBox = box('#session-title'), spawnBox = box('#session-spawn-button'), windowBox = box('#context-window-button');
    return { ordered: spawnBox.left >= titleBox.right && windowBox.left >= spawnBox.right,
      level: Math.abs((spawnBox.top + spawnBox.bottom) / 2 - (titleBox.top + titleBox.bottom) / 2) <= 6 };
  })()`);
  assert.deepEqual(line, { ordered: true, level: true });
  const modelWindow = await page.evaluate("Number(document.querySelector('#context-window-button').title.match(/([\\d,]+) tokens/)[1].replaceAll(',', ''))");
  process.stdout.write(`model window ${modelWindow}\n`);
  await page.evaluate("document.querySelector('#context-window-button').click()");
  await page.waitFor("!document.querySelector('#context-window-popover').hidden && document.activeElement?.id === 'context-window-slider'", 5_000);
  for (let step = 0; step < 2; step += 1) await key(page, "ArrowLeft", 37);
  await page.waitFor("document.querySelector('#context-window-button').classList.contains('capped')", 10_000);
  const cap = await page.evaluate("Number(document.querySelector('#context-window-button').title.match(/上限 ([\\d,]+) tokens/)[1].replaceAll(',', ''))");
  assert.ok(cap < modelWindow, `capped below the model window: ${cap}`);
  assert.match(await page.evaluate("document.querySelector('#usage-value').title"), new RegExp(`/ ${cap.toLocaleString("en-US")} tokens`));
  await settle(page);
  await capture(page, "18-title-window-slider.png");
  await key(page, "Escape", 27);
  await page.waitFor("document.querySelector('#context-window-popover').hidden", 5_000);
  await page.evaluate("document.querySelector('#session-spawn-button').click()");
  await page.waitFor("document.querySelector('#agent-compose-dialog').open", 5_000);
  assert.match(await page.evaluate("document.querySelector('#agent-compose-parent').textContent"), new RegExp(title(SESSIONS)));
  await page.evaluate(`(() => {
    const input = document.querySelector('#spawn-objective');
    input.value = '把第 2 部分的资料再核对一遍，列出有出入的地方。';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await settle(page);
  await capture(page, "19-title-new-child-agent.png");
  await page.evaluate("document.querySelector('#agent-compose-cancel').click()");
  if (model.errors.length) throw model.errors[0];
  process.stdout.write(`0.1.78 screenshots written to ${output}\n`);
} finally {
  await page?.evaluate("window.close()").catch(() => undefined);
  page?.close();
  if (app && app.exitCode === null) {
    await Promise.race([once(app, "exit"), sleep(15_000)]);
    if (app.exitCode === null) app.kill("SIGTERM");
  }
  if (daemon && daemon.exitCode === null && daemon.signalCode === null) daemon.kill("SIGKILL");
  await model?.close();
  await rm(home, { recursive: true, force: true });
}

/** Long Markdown replies that name the turn they answer. */
async function scriptedModel() {
  const errors = [];
  const server = createServer((request, response) => {
    void (async () => {
      let body = "";
      for await (const chunk of request) body += String(chunk);
      const messages = JSON.parse(body).messages ?? [];
      const last = messages.at(-1);
      const text = typeof last?.content === "string" ? last.content : JSON.stringify(last?.content ?? "");
      const match = /(长会话 \d+ 第 \d+ 轮)/.exec(text);
      const heading = match ? `## ${match[1]}回复\n\n` : "## 回复\n\n";
      const line = "- 资料条目：来源、日期、摘要与核对结论都已整理，详见下文对应段落。\n";
      const reply = heading + line.repeat(Math.ceil((REPLY_CHARS - heading.length) / line.length));
      response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      for (let offset = 0; offset < reply.length; offset += 10_000) send(response, { content: reply.slice(offset, offset + 10_000) });
      finish(response, "stop");
    })().catch((error) => {
      errors.push(error);
      response.destroy();
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    port: server.address().port,
    errors,
    close: () => new Promise((done) => {
      server.closeAllConnections();
      server.close(() => done());
    }),
  };
}

async function connectWhenReady(pspHome, timeout) {
  const end = Date.now() + timeout;
  for (;;) {
    try {
      const endpoint = JSON.parse(await readFile(join(pspHome, "run", "endpoint.json"), "utf8"));
      const client = new ProtocolClient({ socketPath: endpoint.socket, clientId: `demo-078-${Date.now()}`, capabilities: [ACTIVE_TRANSCRIPTS_CAPABILITY] });
      await client.connect();
      return client;
    } catch (error) {
      if (Date.now() > end) throw error;
      await sleep(250);
    }
  }
}

function runCli(args) {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [cli, "--home", home, ...args], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { if (stdout.length < 4_096) stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.once("error", fail);
    child.once("exit", (code) => code === 0 ? done(stdout) : fail(new Error(`pspore ${args.slice(0, 2).join(" ")} exited ${code}: ${stderr}`)));
  });
}

async function pool(tasks, width) {
  const queue = [...tasks];
  await Promise.all(Array.from({ length: width }, async () => {
    for (let task = queue.shift(); task; task = queue.shift()) await task();
  }));
}

async function key(target, name, code) {
  await target.send("Input.dispatchKeyEvent", { type: "keyDown", key: name, code: name, windowsVirtualKeyCode: code });
  await target.send("Input.dispatchKeyEvent", { type: "keyUp", key: name, code: name, windowsVirtualKeyCode: code });
}

function send(response, delta, finishReason = null) {
  response.write(`data: ${JSON.stringify({ id: "chatcmpl-demo", object: "chat.completion.chunk", created: 0, model: "demo",
    choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`);
}

function finish(response, reason) {
  send(response, {}, reason);
  response.write(`data: ${JSON.stringify({ id: "chatcmpl-demo", object: "chat.completion.chunk", created: 0, model: "demo",
    choices: [], usage: { prompt_tokens: 1_200, completion_tokens: 160, total_tokens: 1_360 } })}\n\n`);
  response.end("data: [DONE]\n\n");
}

async function waitForFile(path, timeout) {
  const end = Date.now() + timeout;
  for (;;) {
    if (app.exitCode !== null) throw new Error(`Desktop exited early with code ${app.exitCode}`);
    try {
      await access(path);
      return;
    } catch {
      if (Date.now() > end) throw new Error(`Timed out waiting for ${path}`);
      await sleep(250);
    }
  }
}

function launchDesktop(pspHome) {
  const electron = createRequire(import.meta.url)("electron");
  const flags = process.env.PSPORE_ELECTRON_NO_SANDBOX === "1" ? ["--no-sandbox", "--disable-dev-shm-usage"] : [];
  const child = spawn("xvfb-run", [
    "-a", "-s", "-screen 0 2048x1200x24", electron, ...flags, "--lang=zh-CN",
    `--remote-debugging-port=${debugPort}`,
    join(root, "dist/desktop/main.js"), "--home", pspHome, "--smoke-dir", join(pspHome, "smoke"),
  ], {
    cwd: root,
    env: { ...process.env, PSPORE_SMOKE_KEEP_OPEN: "1", LANG: "zh_CN.UTF-8" },
    stdio: ["ignore", "inherit", "inherit"],
  });
  child.once("error", (error) => process.stderr.write(`${error.message}\n`));
  return child;
}

async function connectRenderer(port, child) {
  const deadline = Date.now() + 90_000;
  let target;
  while (!target) {
    if (child.exitCode !== null) throw new Error(`Desktop exited early with code ${child.exitCode}`);
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      target = targets.find((entry) => entry.type === "page" && entry.url.endsWith("/renderer/index.html"));
    } catch {
      // Not listening yet.
    }
    if (!target) {
      if (Date.now() > deadline) throw new Error("Desktop renderer did not appear");
      await sleep(250);
    }
  }
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((done, fail) => {
    socket.addEventListener("open", done, { once: true });
    socket.addEventListener("error", fail, { once: true });
  });
  let sequence = 0;
  const pending = new Map();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    const waiter = message.id === undefined ? undefined : pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    if (message.error) waiter.reject(new Error(`${message.error.message} (${message.error.code})`));
    else waiter.resolve(message.result);
  });
  const sendCommand = (method, params = {}) => new Promise((done, fail) => {
    const id = ++sequence;
    pending.set(id, { resolve: done, reject: fail });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const result = await sendCommand("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(`Renderer error: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`);
    return result.result.value;
  };
  const waitFor = async (expression, timeout = 10_000) => {
    const end = Date.now() + timeout;
    while (!(await evaluate(`Boolean(${expression})`))) {
      if (Date.now() > end) throw new Error(`Timed out waiting for: ${expression}`);
      await sleep(100);
    }
  };
  return { send: sendCommand, evaluate, waitFor, close: () => socket.close() };
}

async function settle(target) {
  await target.evaluate("document.fonts.ready.then(() => true)");
  await sleep(1_200);
}

async function capture(target, name) {
  const { data } = await target.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  await writeFile(join(output, name), Buffer.from(data, "base64"));
  process.stdout.write(`captured ${name}\n`);
}

function sleep(ms) {
  return new Promise((done) => setTimeout(done, ms));
}
