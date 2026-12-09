import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * Child task sessions in the real renderer at 1920×1080: a parent shows each
 * task as one record that opens it, a task opens with its parent's brief and
 * stays readable after it ends, and switching between long conversations
 * always paints the one selected. Set PSPORE_DESKTOP_SHOTS to a directory to
 * keep a screenshot of each step.
 */
const here = fileURLToPath(import.meta.url);
const root = fileURLToPath(new URL("../../", import.meta.url));
const require = createRequire(import.meta.url);

if (process.versions.electron) {
  const { app, BrowserWindow, ipcMain } = require("electron");
  const [contents, scratch] = process.argv.slice(-2);
  app.setPath("userData", join(scratch, "profile"));
  void app.whenReady().then(() => exerciseRenderer(BrowserWindow, ipcMain, contents, scratch))
    .then(() => app.exit(0), (error) => {
      console.error(error);
      app.exit(1);
    });
} else {
  const scratch = await mkdtemp(join(tmpdir(), "pspore-desktop-children-"));
  try {
    const contents = process.argv[2] === "--compiled-dir" ? resolve(process.argv[3]) : await compileForFixture(scratch);
    await mkdir(join(scratch, "profile"));
    await writeFile(join(scratch, "fixture-preload.cjs"), `
      const { contextBridge, ipcRenderer } = require('electron');
      contextBridge.exposeInMainWorld('pspore', {
        bootstrap: () => ipcRenderer.invoke('fixture:bootstrap'),
        dispatch: command => ipcRenderer.invoke('fixture:dispatch', command),
        reportSelectedSession: id => ipcRenderer.invoke('fixture:selection', id),
        subscribe(listener) {
          const handle = (_, frame) => listener(frame);
          ipcRenderer.on('fixture:frame', handle);
          return () => ipcRenderer.removeListener('fixture:frame', handle);
        }
      });
    `);
    const flags = process.env.PSPORE_ELECTRON_NO_SANDBOX === "1" ? ["--no-sandbox", "--disable-dev-shm-usage"] : [];
    await run(require("electron"), [...flags, "--lang=zh-CN", here, contents, scratch]);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

async function compileForFixture(scratch) {
  const contents = join(scratch, "app");
  await run(process.execPath, [
    join(root, "node_modules/typescript/bin/tsc"), "-p", join(root, "tsconfig.build.json"), "--outDir", contents,
  ]);
  await writeFile(join(contents, "package.json"), '{"type":"module"}');
  for (const [source, target] of [
    ["src/desktop/renderer/index.html", "desktop/renderer/index.html"],
    ["src/desktop/renderer/styles.css", "desktop/renderer/styles.css"],
    ["src/desktop/assets/pspore.svg", "desktop/assets/pspore.svg"],
    ["src/desktop/assets/fonts/twemoji.woff2", "desktop/assets/fonts/twemoji.woff2"],
    ["node_modules/gsap/dist/gsap.min.js", "desktop/renderer/vendor/gsap.min.js"],
  ]) {
    const output = join(contents, target);
    await mkdir(dirname(output), { recursive: true });
    await copyFile(join(root, source), output);
  }
  return contents;
}

/** A long working conversation: questions, tool runs and Markdown answers. */
function conversation(topic, turns) {
  const messages = [];
  for (let turn = 0; turn < turns; turn += 1) {
    messages.push({ role: "user", text: `${topic} 第 ${turn + 1} 轮：检查相关模块并给出结论。` });
    const call = `call-${topic}-${turn}`;
    messages.push({ role: "assistant", text: "", toolCalls: [{ id: call, name: "shell", input: JSON.stringify({ command: `npm test -- ${topic}-${turn}` }) }] });
    messages.push({ role: "toolResult", text: `PASS ${topic}-${turn}`, toolCallId: call, toolName: "shell" });
    messages.push({ role: "assistant", text: `## ${topic} 第 ${turn + 1} 轮结论\n\n${"检查通过，相关输出已记录。".repeat(turn % 3 + 1)}\n\n- 构建：通过\n- 测试：通过` });
  }
  return messages;
}

async function exerciseRenderer(BrowserWindow, ipcMain, contents, scratch) {
  const { createDesktopSmokeState } = await import(pathToFileURL(join(contents, "desktop/smoke-fixture.js")));
  const kernel = createDesktopSmokeState(null, false);
  const sampleAgent = Object.values(kernel.agents)[0];
  const { rootSession: sampleRoot, ...sampleSession } = kernel.sessions.main;
  const view = (sessionId, messages, extra = {}) => ({
    ...sampleSession, sessionId, upstreamSessionId: `fixture:${sessionId}`, status: "idle",
    messages, messageOffset: 0, messageCount: messages.length, queue: { steering: [], followUp: [] }, ...extra,
  });
  const rootView = (sessionId, title, messages, createdAt) => view(sessionId, messages, {
    rootSession: { ...sampleRoot, title, titleSource: "user", createdAt, updatedAt: createdAt },
  });

  const alpha = conversation("alpha", 40);
  // An agent-started task whose result came back, from a task no longer on record.
  alpha.splice(60, 0, { role: "user", text: '<child-task-result id="task-gone" status="succeeded">\n{"status":"succeeded","summary":"old"}\n</child-task-result>' },
    { role: "assistant", text: "旧子任务的结果已经整合。" });
  const parentId = "session-alpha";
  const task = (id, objective, status, origin, parentMessageCount) => ({
    ...sampleAgent, id, sessionId: `agent:${id}`, objective, parentId, rootId: parentId, status, origin, parentMessageCount,
    createdAt: "2026-08-10T08:20:00.000Z", ...(status === "succeeded" ? { result: { ...sampleAgent.result, status, summary: "完成" } } : {}),
  });
  const mine = task("task-mine", "整理这台机器的 CPU、内存和磁盘信息", "succeeded", "user", alpha.length);
  const delegated = task("task-delegated", "复核 alpha 模块的发布清单", "running", "agent", 40);
  const brief = (objective) => ({ role: "user", text: `You are a child task forked from the conversation above...\n\nYour objective:\n${objective}\n\nWork on this objective directly.` });
  kernel.sessions = {
    [parentId]: rootView(parentId, "Alpha 长会话", alpha, "2026-08-10T08:00:00.000Z"),
    "session-beta": rootView("session-beta", "Beta 会话", conversation("beta", 12), "2026-08-10T07:00:00.000Z"),
    "session-gamma": rootView("session-gamma", "Gamma 短会话", [{ role: "user", text: "你好" }, { role: "assistant", text: "你好，有什么可以帮你？" }], "2026-08-10T06:00:00.000Z"),
    [mine.sessionId]: view(mine.sessionId, [brief(mine.objective), { role: "assistant", text: "## 本机配置\n\n- CPU：8 核\n- 内存：16 GB\n- 磁盘：剩余 44 GB" }], { retired: true }),
    [delegated.sessionId]: view(delegated.sessionId, [brief(delegated.objective)], { status: "running" }),
  };
  kernel.agents = { [mine.id]: mine, [delegated.id]: delegated };
  kernel.runs = {};

  const reports = [];
  const shots = process.env.PSPORE_DESKTOP_SHOTS;
  const win = new BrowserWindow({ width: 1920, height: 1080, useContentSize: true, show: true, webPreferences: {
    preload: join(scratch, "fixture-preload.cjs"), contextIsolation: true, sandbox: true,
  } });
  ipcMain.handle("fixture:bootstrap", () => ({
    version: 1, connection: { phase: "connected", attempt: 0, instanceId: kernel.daemon.instanceId },
    snapshot: kernel, cursors: { fixture: 0 }, versions: { pspore: "fixture", pi: "fixture", electron: process.versions.electron },
  }));
  ipcMain.handle("fixture:selection", (_, id) => { reports.push(id); });
  const dispatched = [];
  ipcMain.handle("fixture:dispatch", (_, command) => { dispatched.push(command); return []; });
  await win.loadFile(join(contents, "desktop/renderer/index.html"));
  win.focus();
  const evaluate = (js) => win.webContents.executeJavaScript(js);
  const get = (selector) => `document.querySelector(${JSON.stringify(selector)})`;
  const row = (title) => `.session-row:has(.session-name[title="${title}"]) .session-item`;
  const exists = (selector) => evaluate(`Boolean(${get(selector)})`);
  const text = (selector) => evaluate(`${get(selector)}?.textContent ?? ""`);
  const shoot = async (name) => {
    if (!shots) return;
    await new Promise((done) => setTimeout(done, 700));
    await writeFile(join(shots, `${name}.png`), (await win.webContents.capturePage()).toPNG());
  };
  const click = async (selector) => {
    let point;
    await waitFor(async () => {
      point = await evaluate(`new Promise((resolve) => {
        const target = ${get(selector)};
        if (!target) return resolve(null);
        target.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
        const measure = () => {
          if (!target.isConnected || target.matches(":disabled")) return null;
          const { left, top, width, height } = target.getBoundingClientRect();
          if (!width || !height) return null;
          const x = Math.round(left + width / 2);
          const y = Math.round(top + height / 2);
          return target.contains(document.elementFromPoint(x, y)) ? { left, top, width, height, x, y } : null;
        };
        requestAnimationFrame(() => {
          const first = measure();
          if (!first) return resolve(null);
          requestAnimationFrame(() => {
            const next = measure();
            resolve(next && ["left", "top", "width", "height"].every((key) => next[key] === first[key]) ? { x: next.x, y: next.y } : null);
          });
        });
      })`);
      return point !== null;
    }, `stable mouse target ${selector}`);
    win.webContents.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...point });
    win.webContents.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...point });
  };
  /** Rendered rows that a reader can actually see inside the transcript viewport. */
  const painted = () => evaluate(`(() => {
    const transcript = document.querySelector("#transcript");
    const box = transcript.getBoundingClientRect();
    return [...transcript.querySelectorAll("[data-virtual-key]")].filter((node) => {
      const rect = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      return rect.height > 0 && rect.bottom > box.top + 8 && rect.top < box.bottom - 8
        && style.visibility !== "hidden" && Number(style.opacity) > 0.95;
    }).map((node) => node.dataset.virtualKey);
  })()`);
  const showsTail = async (sessionId, label, within = 8_000) => {
    const last = kernel.sessions[sessionId].messages.length - 1;
    await waitFor(async () => {
      const keys = await painted();
      return keys.length > 0 && keys.some((key) => key === `message:${last}` || key.startsWith("dispatch:"));
    }, `${label} painted at its newest message`, within);
  };

  await waitFor(() => evaluate('document.documentElement.dataset.ready === "true"'), "renderer ready");
  assert.deepEqual(await evaluate("[innerWidth, innerHeight]"), [1920, 1080]);

  // Switching between long and short conversations paints the one selected at
  // once: nothing waits on an entrance animation to become visible.
  for (const [title, sessionId] of [
    ["Alpha 长会话", parentId], ["Beta 会话", "session-beta"], ["Gamma 短会话", "session-gamma"],
    ["Alpha 长会话", parentId], ["Gamma 短会话", "session-gamma"], ["Beta 会话", "session-beta"], ["Alpha 长会话", parentId],
  ]) {
    await click(row(title));
    await waitFor(() => reports.at(-1) === sessionId, `${title} selected`);
    await showsTail(sessionId, title, 900);
  }
  // Rapid switches, faster than the entrance animation, settle on the last one painted.
  for (const title of ["Beta 会话", "Gamma 短会话", "Alpha 长会话", "Beta 会话"]) await click(row(title));
  await waitFor(() => reports.at(-1) === "session-beta", "rapid switch settled");
  await showsTail("session-beta", "Beta after rapid switching");
  await click(row("Alpha 长会话"));
  await showsTail(parentId, "Alpha");

  // A slow machine: every frame takes longer than GSAP's 500 ms lag threshold.
  // The selected conversation must still be readable right away.
  await evaluate(`(() => {
    window.__slowFrames = true;
    const block = () => {
      if (!window.__slowFrames) return;
      const end = performance.now() + 650;
      while (performance.now() < end) {}
      requestAnimationFrame(block);
    };
    requestAnimationFrame(block);
  })()`);
  await evaluate(`[...document.querySelectorAll(".session-row")].find((node) => node.querySelector('.session-name[title="Beta 会话"]')).querySelector(".session-item").click()`);
  await showsTail("session-beta", "Beta on a slow machine", 2_500);
  await evaluate("window.__slowFrames = false");
  await click(row("Alpha 长会话"));
  await showsTail(parentId, "Alpha after the slow frames");

  // The parent shows each task as one record, never its delivery as a user turn.
  assert.equal(await evaluate(`[...document.querySelectorAll("#transcript .message.user")].some((node) => node.textContent.includes("child-task-result"))`), false);
  await waitFor(() => exists(`[data-virtual-key="dispatch:${mine.id}"] .child-dispatch-card`), "user task record at the tail");
  assert.match(await text(`[data-virtual-key="dispatch:${mine.id}"]`), /整理这台机器的 CPU、内存和磁盘信息/);
  assert.match(await text(`[data-virtual-key="dispatch:${mine.id}"] .status-chip`), /SUCCEEDED/);
  await shoot("01-parent-dispatch-record");

  await click(`[data-virtual-key="dispatch:${mine.id}"] .child-dispatch-card`);
  await waitFor(() => reports.at(-1) === mine.sessionId, "record opens the task session");
  await waitFor(() => exists(`[data-virtual-key="brief:${mine.id}"]`), "task opens with its parent's brief");
  assert.match(await text(`[data-virtual-key="brief:${mine.id}"] .message-meta`), /父 Agent 派发/);
  assert.equal((await text(`[data-virtual-key="brief:${mine.id}"] .message-body`)).trim(), mine.objective);
  assert.equal(await text("#session-status"), "SUCCEEDED");
  assert.ok(await exists("#send-button:disabled"), "an ended task is read-only");
  assert.match(await evaluate(`${get("#composer-input")}.placeholder`), /子任务已结束/);
  assert.ok(await exists(`${row(mine.id)}.selected:not(:disabled)`), "the ended task's row stays selectable");
  await shoot("02-ended-child-session");

  await click(`[data-virtual-key="brief:${mine.id}"] .parent-brief-back`);
  await waitFor(() => reports.at(-1) === parentId, "brief leads back to the parent");
  await showsTail(parentId, "Alpha after returning");

  // An agent-started task sits after the turn that dispatched it and opens while still running.
  await evaluate(`(() => { const node = ${get(`[data-virtual-key="dispatch:${delegated.id}"]`)}; return Boolean(node); })()`);
  await click(row(delegated.id));
  await waitFor(() => reports.at(-1) === delegated.sessionId, "running task opens from the list");
  await waitFor(() => exists(`[data-virtual-key="brief:${delegated.id}"]`), "running task brief");
  assert.equal(await text("#session-status"), "RUNNING");
  assert.ok(await exists("#send-button:not(:disabled)"), "a running task still takes input");
  await shoot("03-running-child-session");

  await click(row("Alpha 长会话"));
  await waitFor(() => reports.at(-1) === parentId, "back to parent");
  const delegatedRecord = `[data-virtual-key="dispatch:${delegated.id}"]`;
  const goneRecord = '[data-virtual-key="dispatch:task-gone"]';
  await evaluate(`(() => {
    const transcript = document.querySelector("#transcript");
    transcript.scrollTop = transcript.scrollHeight * 0.33;
    transcript.dispatchEvent(new Event("scroll"));
  })()`);
  await waitFor(async () => {
    const found = await exists(delegatedRecord);
    if (!found) await evaluate(`(() => { const t = document.querySelector("#transcript"); t.scrollTop = Math.max(0, t.scrollTop - 600); t.dispatchEvent(new Event("scroll")); })()`);
    return found;
  }, "delegated task record in history");
  await evaluate(`${get(delegatedRecord)}.scrollIntoView({ block: "center" })`);
  assert.match(await text(`${delegatedRecord} .status-chip`), /RUNNING/);
  await shoot("04-parent-delegated-record");
  await waitFor(async () => {
    const found = await exists(goneRecord);
    if (!found) await evaluate(`(() => { const t = document.querySelector("#transcript"); t.scrollTop = t.scrollTop + 500; t.dispatchEvent(new Event("scroll")); })()`);
    return found;
  }, "record for a delivered result whose task is gone");
  assert.ok(await exists(`${goneRecord} .child-dispatch-card:disabled`));
  assert.match(await text(goneRecord), /任务记录已不在/);

  // A task dispatched mid-run sits right after the running step group. A reader
  // who scrolled back keeps their place while the group keeps growing.
  const live = task("task-live", "并行核对 beta 模块的发布清单", "running", "agent", 0);
  const running = kernel.sessions[parentId].messages;
  running.push({ role: "user", text: "继续检查，并把 beta 的核对分给子任务。" },
    { role: "assistant", text: "", toolCalls: [{ id: "spawn-live", name: "agent_spawn", input: JSON.stringify({ objective: live.objective }) }] },
    { role: "toolResult", text: '{"id":"task-live"}', toolCallId: "spawn-live", toolName: "agent_spawn" });
  live.parentMessageCount = running.length;
  let step = 0;
  const addSteps = (count) => {
    for (let index = 0; index < count; index += 1) {
      step += 1;
      const id = `live-${step}`;
      running.push({ role: "assistant", text: "", toolCalls: [{ id, name: "list", input: JSON.stringify({ path: `/project/live-${step}` }) }] },
        { role: "toolResult", text: "样例目录", toolCallId: id, toolName: "list" });
    }
  };
  addSteps(24);
  kernel.agents[live.id] = live;
  kernel.sessions[live.sessionId] = view(live.sessionId, [brief(live.objective)], { status: "running" });
  const publish = (status) => {
    const session = kernel.sessions[parentId];
    kernel.sessions[parentId] = { ...session, messages: [...running], messageCount: running.length, status };
    win.webContents.send("fixture:frame", { version: 1, kind: "snapshot", snapshot: kernel, cursors: { fixture: 0 } });
  };
  publish("running");
  const liveRecord = `[data-virtual-key="dispatch:${live.id}"]`;
  const group = ".process-message[data-active=true]";
  // The reader left the parent mid-history above; return to the newest work first.
  const toTail = `(() => { const t = document.querySelector('#transcript'); t.scrollTop = t.scrollHeight; t.dispatchEvent(new Event('scroll')); })()`;
  await waitFor(async () => {
    await evaluate(toTail);
    return evaluate(`document.querySelectorAll('${group} .tool-call').length === 25`);
  }, "running group with the spawn and 24 steps", 15_000);
  await evaluate(`document.querySelector('#composer-input').focus({ preventScroll: true })`);
  await waitFor(() => evaluate(`(() => {
    const record = ${get(liveRecord)};
    const groupNode = document.querySelector('${group}');
    return Boolean(record && groupNode && groupNode.nextElementSibling === record);
  })()`), "record right after the running group");
  await shoot("05-parent-running-with-record");
  const box = await evaluate(`(() => { const b = document.querySelector('#transcript').getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`);
  win.webContents.debugger.attach("1.3");
  try {
    await win.webContents.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseWheel", ...box, deltaX: 0, deltaY: -350 });
  } finally {
    win.webContents.debugger.detach();
  }
  // A wheel scrolls smoothly over several frames; mark the place once it rests.
  await waitFor(() => evaluate(`new Promise((resolve) => {
    const transcript = document.querySelector('#transcript');
    let last = transcript.scrollTop;
    let still = 0;
    const started = performance.now();
    const tick = () => {
      if (transcript.scrollTop === last) still += 1;
      else { last = transcript.scrollTop; still = 0; }
      if (still >= 8) resolve(true);
      else if (performance.now() - started > 2000) resolve(false);
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  })`), "wheel scroll at rest");
  await waitFor(() => evaluate(`(() => {
    const t = document.querySelector('#transcript');
    const bounds = t.getBoundingClientRect();
    const anchor = [...document.querySelectorAll('${group} .tool-call')].find((card) => {
      const b = card.getBoundingClientRect();
      return b.top >= bounds.top + 80 && b.bottom <= bounds.bottom - 20;
    });
    if (!anchor || t.scrollHeight - t.clientHeight - t.scrollTop < 200) return false;
    document.querySelectorAll('[data-live-anchor]').forEach((node) => node.removeAttribute('data-live-anchor'));
    anchor.dataset.liveAnchor = String(anchor.getBoundingClientRect().top);
    t.dataset.liveTop = String(t.scrollTop);
    return true;
  })()`), "reader scrolled back into the running group");
  const kept = `(() => {
    const t = document.querySelector('#transcript');
    const anchor = t.querySelector('[data-live-anchor]');
    return Boolean(anchor?.closest('.process-details')?.open)
      && Math.abs(anchor.getBoundingClientRect().top - Number(anchor.dataset.liveAnchor)) <= 2
      && Math.abs(t.scrollTop - Number(t.dataset.liveTop)) <= 2;
  })()`;
  for (let round = 0; round < 6; round += 1) {
    addSteps(2);
    publish("running");
    const count = 25 + step - 24;
    await waitFor(() => evaluate(`document.querySelectorAll('${group} .tool-call').length === ${count}`), `round ${round + 1} steps rendered`);
    // Hold the check across several frames, not just one lucky sample.
    for (let sample = 0; sample < 8; sample += 1) {
      await new Promise((done) => setTimeout(done, 60));
      assert.ok(await evaluate(kept), `reading position kept in round ${round + 1}, sample ${sample + 1}`);
    }
  }
  running.push({ role: "assistant", text: "beta 已派给子任务，alpha 检查完成。" });
  publish("idle");
  await waitFor(() => evaluate(`document.querySelector('#session-status')?.textContent === 'IDLE'`), "run settled");
  await evaluate(toTail);
  // The record stays where the task was dispatched, between its step group and the final answer.
  await waitFor(async () => {
    await evaluate(toTail);
    return evaluate(`(() => {
      const record = ${get(liveRecord)};
      return Boolean(record?.previousElementSibling?.classList.contains('process-message')
        && record.nextElementSibling?.textContent.includes('alpha 检查完成'));
    })()`);
  }, "record kept between the steps and the final answer");

  // Emoji come from the bundled colour font where the host has none, and the
  // interface marks are drawn as SVG rather than font glyphs.
  const emoji = "✅ alpha 通过 · 🔍 beta 核对中 · 📁 3 个目录 · ⚠️ 1 项待确认 · 👩‍💻 子任务 · 🇨🇳 · 🎉";
  running.push({ role: "user", text: "用 emoji 总结一下" }, { role: "assistant", text: emoji });
  publish("idle");
  const emojiKey = `message:${running.length - 1}`;
  await waitFor(async () => {
    await evaluate(toTail);
    return evaluate(`(${get(`[data-virtual-key="${emojiKey}"] .message-body`)})?.textContent.includes("🎉") === true`);
  }, "emoji message painted");
  await evaluate("document.fonts.ready.then(() => true)");
  const rowBox = await evaluate(`(() => { const b = document.querySelector('${row("Alpha 长会话")}').getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`);
  win.webContents.debugger.attach("1.3");
  let fonts;
  try {
    await win.webContents.debugger.sendCommand("DOM.enable");
    await win.webContents.debugger.sendCommand("CSS.enable");
    const { root: documentNode } = await win.webContents.debugger.sendCommand("DOM.getDocument", { depth: 0 });
    const { nodeId } = await win.webContents.debugger.sendCommand("DOM.querySelector", {
      nodeId: documentNode.nodeId, selector: `[data-virtual-key="${emojiKey}"] .message-body p`,
    });
    ({ fonts } = await win.webContents.debugger.sendCommand("CSS.getPlatformFontsForNode", { nodeId }));
    await win.webContents.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", ...rowBox });
  } finally {
    win.webContents.debugger.detach();
  }
  process.stdout.write(`Emoji message fonts: ${JSON.stringify(fonts)}\n`);
  if (process.env.PSPORE_EXPECT_BUNDLED_EMOJI === "1") {
    const bundled = fonts.find((font) => font.isCustomFont);
    assert.ok(bundled && bundled.glyphCount >= 7, `emoji drawn with the bundled font: ${JSON.stringify(fonts)}`);
  }
  assert.equal(await evaluate(`(() => {
    const actions = document.querySelector('${row("Alpha 长会话")}').closest('.session-row').querySelectorAll('.session-action .ui-icon');
    return actions.length;
  })()`), 4, "new child agent, rename, pin and delete are SVG marks");
  assert.equal(await evaluate(`document.querySelector('#send-button kbd .ui-icon') !== null`), true);
  await waitFor(() => evaluate(`getComputedStyle(document.querySelector('${row("Alpha 长会话")}').closest('.session-row').querySelector('.session-rename')).opacity === "1"`), "row actions shown on hover");
  await shoot("06-emoji-and-icons");

  // A child agent is started from the session row it belongs to; there is no
  // sidebar-wide button that guesses the parent.
  assert.equal(await exists("#agent-compose-toggle"), false, "no global new child agent button");
  const alphaRow = `.session-row:has(.session-name[title="Alpha 长会话"])`;
  await click(`${alphaRow} .session-spawn`);
  await waitFor(() => evaluate(`document.querySelector('#agent-compose-dialog').open`), "new child agent dialog");
  assert.match(await text("#agent-compose-parent"), /Alpha 长会话/);
  await evaluate(`(() => { const input = document.querySelector('#spawn-objective'); input.value = '核对 beta 模块的依赖许可证'; input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await shoot("07-row-new-child-agent");
  await click("#agent-compose-submit");
  await waitFor(() => dispatched.some((command) => command.action === "agent.spawn"), "child agent dispatched");
  assert.deepEqual(dispatched.find((command) => command.action === "agent.spawn"),
    { action: "agent.spawn", objective: "核对 beta 模块的依赖许可证", parentId });
  await waitFor(() => evaluate(`!document.querySelector('#agent-compose-dialog').open`), "dialog closed after start");

  // Each session can cap its context window below the model's.
  kernel.sessions[parentId] = { ...kernel.sessions[parentId], context: { tokens: 46_000, window: 128_000, estimated: true, triggerTokens: 100_000 } };
  publish("idle");
  await click(row("Alpha 长会话"));
  await waitFor(() => evaluate(`!document.querySelector('#context-window-button').hidden`), "context window chip");
  assert.equal((await text("#context-window-button")).trim(), "窗口 128k");
  await click("#context-window-button");
  await waitFor(() => evaluate(`document.querySelector('#context-window-dialog').open`), "context window dialog");
  assert.match(await text("#context-window-hint"), /128,000/);
  await evaluate(`(() => { const input = document.querySelector('#context-window-input'); input.value = '200000'; })()`);
  await click("#context-window-save");
  await waitFor(async () => (await text("#context-window-error")).includes("128,000"), "a cap above the model window is refused");
  assert.equal(dispatched.some((command) => command.action === "session.context-window"), false);
  await evaluate(`(() => { const input = document.querySelector('#context-window-input'); input.value = '40000'; })()`);
  await shoot("08-context-window-dialog");
  await click("#context-window-save");
  await waitFor(() => dispatched.some((command) => command.action === "session.context-window"), "cap dispatched");
  assert.deepEqual(dispatched.find((command) => command.action === "session.context-window"),
    { action: "session.context-window", sessionId: parentId, tokens: 40_000 });
  const alphaSession = kernel.sessions[parentId];
  kernel.sessions[parentId] = { ...alphaSession, rootSession: { ...alphaSession.rootSession, contextWindow: 40_000 },
    context: { tokens: 46_000, window: 40_000, modelWindow: 128_000, estimated: true, triggerTokens: 23_616 } };
  publish("idle");
  await waitFor(async () => (await text("#context-window-button")).trim() === "窗口 40k", "capped chip");
  assert.equal(await evaluate(`document.querySelector('#context-window-button').classList.contains('capped')`), true);
  assert.match(await evaluate(`document.querySelector('#context-window-button').title`), /40,000.*128,000/);
  await shoot("09-context-window-capped");
  process.stdout.write("Desktop child sessions passed at 1920×1080: switching paints each conversation; task records open read-only and running tasks; briefs lead back to the parent; a record after a running group keeps the reader's place; emoji and interface marks render; child agents start from their session row; a session caps its context window.\n");
}

async function waitFor(check, label, within = 8_000) {
  const deadline = Date.now() + within;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out: ${label}`);
}

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, stdio: "inherit" });
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`${command} timed out after 60 seconds`));
    }, 60_000);
    child.once("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once("exit", (code, signal) => {
      clearTimeout(timeout);
      if (code === 0) resolve();
      else reject(new Error(`${command} exited with ${code ?? signal}`));
    });
  });
}
