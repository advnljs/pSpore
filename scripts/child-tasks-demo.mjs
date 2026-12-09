#!/usr/bin/env node
/**
 * End-to-end pictures of fork child tasks in the real desktop app: isolated
 * daemon, real renderer, and a scripted local model. The parent delegates a
 * check with agent_spawn, the child runs it on its own, and the result comes
 * back. Screenshots go to the directory given as the first argument.
 *
 * Linux only; needs `npm run build`, Electron and xvfb-run.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = resolve(process.argv[2] ?? join(root, "child-task-shots"));
const debugPort = 9338;
const FORK_DIRECTIVE = "You are a child task forked from the conversation above.";
const PROMPT = "把这台机器的磁盘情况整理一下；可清理空间的核对分给一个子任务去做。";
const OBJECTIVE = "核对 notes/磁盘占用.txt 里能安全清理的空间，按项目列出大小并给出合计。";

const { initializePsporeHome } = await import("../dist/storage/home.js");
const { LlmSettingsService } = await import("../dist/settings/llm-settings-service.js");

const home = await mkdtemp(join(tmpdir(), "pspore-child-demo-"));
let app;
let model;
let page;
try {
  await mkdir(output, { recursive: true });
  model = await scriptedModel();
  const { paths } = await initializePsporeHome(home);
  await new LlmSettingsService(home, paths).save({
    provider: "custom-openai", model: "demo", customModel: true, api: "openai-completions",
    baseUrl: `http://127.0.0.1:${model.port}/v1`, thinking: "off", permissionMode: "ask_risky",
    apiKey: "local-demo-placeholder", clearApiKey: false, clearCookie: false,
  });
  await mkdir(join(paths.workspace, "notes"), { recursive: true });
  await writeFile(join(paths.workspace, "notes", "磁盘占用.txt"), [
    "Windows 更新缓存  9.6 GB",
    "临时文件          5.1 GB",
    "浏览器缓存        3.3 GB",
    "回收站            0.4 GB",
    "",
  ].join("\n"));

  app = launchDesktop(home);
  page = await connectRenderer(debugPort, app);
  await waitForFile(join(home, "smoke", "desktop-security.json"), 180_000);
  await page.waitFor("document.documentElement.dataset.ready === 'true' && document.documentElement.dataset.connection === 'connected'", 30_000);
  await page.send("Emulation.setDeviceMetricsOverride", { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
  await page.evaluate(`(() => {
    document.querySelector('#session-search-close')?.click();
    document.querySelector('#article-close')?.click();
    document.activeElement?.blur();
  })()`);

  await page.evaluate(`(() => {
    const input = document.querySelector('#composer-input');
    input.value = ${JSON.stringify(PROMPT)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#composer-form').requestSubmit();
  })()`);
  // agent_spawn is a protected action: approve it once, as a person would.
  await page.waitFor("!document.querySelector('#approval-overlay').hidden && document.querySelector('#approval-actions .primary-button')", 60_000);
  await settle(page);
  await capture(page, "05-real-spawn-approval.png");
  await page.evaluate("document.querySelector('#approval-actions .primary-button').click()");

  // The parent finishes its own turn while the child works; the child's result then comes back.
  await page.waitFor("document.querySelector('#transcript')?.textContent.includes('可以安全清理约 18.4 GB')", 90_000);
  await page.waitFor("document.querySelector('#session-status')?.textContent.trim() === 'IDLE'", 30_000);
  await page.waitFor("document.querySelector('[data-virtual-key^=\"dispatch:\"] .child-dispatch-card')", 10_000);
  const userBubbles = await page.evaluate("[...document.querySelectorAll('#transcript .message.user')].map((node) => node.textContent)");
  assert.equal(userBubbles.filter((text) => text.includes("child-task-result") || text.includes("succeeded")).length, 0, "no delivered result shown as a user turn");
  assert.equal(userBubbles.length, 1, "the parent shows only the person's own request");
  assert.match(await page.evaluate("document.querySelector('[data-virtual-key^=\"dispatch:\"]').textContent"), /SUCCEEDED/);
  await page.evaluate("document.querySelector('#transcript').scrollTop = 0");
  await settle(page);
  await capture(page, "06-real-parent-with-dispatch-record.png");

  await page.evaluate("document.querySelector('[data-virtual-key^=\"dispatch:\"] .child-dispatch-card').click()");
  await page.waitFor("document.querySelector('[data-virtual-key^=\"brief:\"]')", 10_000);
  const brief = await page.evaluate("document.querySelector('[data-virtual-key^=\"brief:\"] .message-body').textContent.trim()");
  assert.equal(brief, OBJECTIVE);
  assert.ok(!(await page.evaluate("document.querySelector('#transcript').textContent.includes(" + JSON.stringify(PROMPT) + ")")),
    "the child shows only its own work, not the parent's history");
  assert.ok(await page.evaluate("document.querySelector('#send-button').disabled"), "the finished child is read-only");
  await page.evaluate("document.querySelector('#transcript').scrollTop = 0");
  await settle(page);
  await capture(page, "07-real-child-session.png");

  await page.evaluate("document.querySelector('[data-virtual-key^=\"brief:\"] .parent-brief-back').click()");
  await page.waitFor("document.querySelector('#transcript')?.textContent.includes('可以安全清理约 18.4 GB')", 10_000);
  await settle(page);
  await capture(page, "08-real-back-to-parent.png");
  if (model.errors.length) throw model.errors[0];
  process.stdout.write(`Child task screenshots written to ${output}\n`);
} finally {
  await page?.evaluate("window.close()").catch(() => undefined);
  page?.close();
  if (app && app.exitCode === null) {
    await Promise.race([once(app, "exit"), sleep(15_000)]);
    if (app.exitCode === null) app.kill("SIGTERM");
  }
  await model?.close();
  await rm(home, { recursive: true, force: true });
}

/** Answers by who is asking: the parent, its child, or the parent receiving the child's result. */
async function scriptedModel() {
  const errors = [];
  const server = createServer((request, response) => {
    void (async () => {
      let body = "";
      for await (const chunk of request) body += String(chunk);
      const messages = JSON.parse(body).messages ?? [];
      const whole = JSON.stringify(messages);
      const last = messages.at(-1);
      const lastText = JSON.stringify(last?.content ?? "");
      response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      if (whole.includes(FORK_DIRECTIVE)) {
        if (last?.role === "tool") {
          await stream(response, [
            "## 可安全清理的空间\n\n",
            "| 项目 | 大小 |\n| :--- | ---: |\n",
            "| Windows 更新缓存 | 9.6 GB |\n| 临时文件 | 5.1 GB |\n| 浏览器缓存 | 3.3 GB |\n| 回收站 | 0.4 GB |\n",
            "| **合计** | **18.4 GB** |\n\n",
            "四项都可以用系统自带的磁盘清理安全删除，不影响已安装的程序。",
          ]);
        } else {
          tool(response, "call-read-disk", "read", { path: "notes/磁盘占用.txt" });
        }
      } else if (last?.role === "user" && lastText.includes("child-task-result")) {
        await stream(response, [
          "子任务核对完了：这台机器**可以安全清理约 18.4 GB**，",
          "最大的一项是 Windows 更新缓存（9.6 GB），其次是临时文件（5.1 GB）和浏览器缓存（3.3 GB）。\n\n",
          "需要的话我可以把清理步骤整理成清单。",
        ]);
      } else if (last?.role === "tool") {
        await stream(response, ["已经把可清理空间的核对派给子任务了。它会带着这段对话的上下文单独去做，完成后结果会交回这里。"]);
      } else {
        tool(response, "call-spawn-disk", "agent_spawn", {
          objective: OBJECTIVE, cwd: ".", workspaceMode: "shared-read",
          budget: { maxTurns: 6, maxToolCalls: 6, maxInputTokens: 200_000, maxOutputTokens: 20_000, maxChildren: 0 },
        });
      }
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

function tool(response, id, name, args) {
  send(response, { tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
  finish(response, "tool_calls");
}

async function stream(response, pieces) {
  for (const piece of pieces) {
    send(response, { content: piece });
    await sleep(40);
  }
  finish(response, "stop");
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
