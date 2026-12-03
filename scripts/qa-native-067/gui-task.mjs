import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { open, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";

const exec = promisify(execFile);

async function waitFor(check, description) {
  const deadline = Date.now() + 25_000;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const result = await check();
      if (result) return result;
    } catch (error) {
      lastError = error;
    }
    await delay(60);
  }
  throw Error("Timed out waiting for " + description, { cause: lastError });
}

export async function submitDesktopTask({ home, root, evidence, previousAnswer, draft, replacement, prompt, answer }) {
  const profile = join(root, "gui-profile");
  const env = { ...process.env, PI_OFFLINE: "1", GIO_USE_VFS: "local" };
  delete env.ELECTRON_RUN_AS_NODE;
  const log = await open(join(evidence, "desktop.log"), "a", 0o600);
  const app = spawn(process.execPath, [
    "--no-sandbox", "--disable-dev-shm-usage", "--force-device-scale-factor=1",
    "--remote-debugging-port=0", "--lang=zh-CN", "--home", home, "--user-data-dir=" + profile,
  ], { env, stdio: ["ignore", log.fd, log.fd] });
  const exited = once(app, "exit");
  void exited.catch(() => {});
  await log.close();
  let ws;
  let nextId = 0;
  const calls = new Map();
  try {
    const target = await waitFor(async () => {
      if (app.exitCode !== null) throw Error("Packaged desktop exited " + app.exitCode);
      const [port] = (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n");
      assert.match(port, /^[1-9]\d{3,4}$/);
      const response = await fetch("http://127.0.0.1:" + port + "/json/list", { signal: AbortSignal.timeout(1000) });
      assert.equal(response.ok, true);
      return (await response.json()).find(({ type, url }) => type === "page" && url.endsWith("/renderer/index.html"));
    }, "the packaged workspace page");

    const wsUrl = new URL(target.webSocketDebuggerUrl);
    assert.equal(wsUrl.hostname, "127.0.0.1");
    ws = new WebSocket(wsUrl);
    await Promise.race([once(ws, "open"), delay(3500).then(() => { throw Error("Desktop debugging connection timed out"); })]);
    ws.addEventListener("message", ({ data }) => {
      const frame = JSON.parse(data);
      const pending = calls.get(frame.id);
      if (!pending) return;
      calls.delete(frame.id);
      clearTimeout(pending.timer);
      if (frame.error) pending.reject(Error(JSON.stringify(frame.error)));
      else pending.resolve(frame.result);
    });

    const call = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => {
        calls.delete(id);
        reject(Error("Desktop debugging call timed out: " + method));
      }, 4500);
      calls.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async (expression) => {
      const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw Error("Desktop evaluation failed: " + JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };

    await waitFor(() => evaluate("document.getElementById('connection-badge')?.classList.contains('connected') && !document.getElementById('send-button')?.disabled && document.body.textContent.includes(" + JSON.stringify(previousAnswer) + ")"), "restored history in the real workspace");
    const window = await waitFor(async () => {
      const { stdout } = await exec("xdotool", ["search", "--onlyvisible", "--pid", String(app.pid)], { timeout: 2000 });
      return stdout.trim().split("\n")[0];
    }, "the X11 application window");
    await exec("xdotool", ["windowactivate", "--sync", window], { timeout: 5000 });
    await exec("wmctrl", ["-ir", "0x" + Number(window).toString(16), "-b", "remove,maximized_vert,maximized_horz"], { timeout: 5000 });
    await exec("xdotool", ["windowsize", "--sync", window, "1920", "1080"], { timeout: 5000 });
    await call("Page.bringToFront");
    await waitFor(() => evaluate("innerWidth === 1920 && innerHeight === 1080"), "the 1920×1080 content area");
    const initial = await evaluate("({viewport:{width:innerWidth,height:innerHeight},upgradeHidden:document.getElementById('agent-upgrade-banner').hidden,instance:document.getElementById('daemon-instance').textContent,ready:document.documentElement.dataset.ready})");
    assert.equal(initial.upgradeHidden, true);
    assert.equal(initial.ready, "true");
    await waitFor(() => evaluate("!document.getElementById('connection-banner').classList.contains('visible')"), "the startup banner to settle");
    async function clickComposer() {
      const editor = await waitFor(() => evaluate(`(() => {
        const input = document.getElementById('composer-input');
        const box = input.getBoundingClientRect();
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        return !input.disabled && document.elementFromPoint(x, y) === input ? { x, y } : false;
      })()`), "the visible and clickable composer");
      for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
        await call("Input.dispatchMouseEvent", { type, ...editor, button: type === "mouseMoved" ? "none" : "left", clickCount: 1 });
      }
      await waitFor(() => evaluate("document.activeElement?.id === 'composer-input' && document.hasFocus()"), "the focused composer after a click");
    }

    async function focusObservation() {
      const dom = await evaluate(`(() => {
        const input = document.getElementById('composer-input');
        return {
        lang: document.documentElement.lang,
        documentHasFocus: document.hasFocus(),
        activeElement: document.activeElement?.id || document.activeElement?.tagName || null,
        selection: [input.selectionStart, input.selectionEnd, input.selectionDirection],
        selectedText: input.value.slice(input.selectionStart, input.selectionEnd)
        };
      })()`);
      const x11 = {};
      for (const [field, args] of [
        ["wmActiveWindow", ["getactivewindow"]],
        ["focusedWindow", ["getwindowfocus"]],
        ["rawXInputFocus", ["getwindowfocus", "-f"]],
      ]) {
        try {
          x11[field] = (await exec("xdotool", args, { timeout: 2000 })).stdout.trim() || null;
        } catch (error) {
          x11[field] = null;
          x11[field + "Error"] = String(error.code ?? error.message);
        }
      }
      return { ...dom, appWindow: window, ...x11 };
    }

    await clickComposer();
    await call("Input.insertText", { text: draft });
    await waitFor(() => evaluate("document.getElementById('composer-input').value === " + JSON.stringify(draft)), "the text sent to the focused composer");
    const start = draft.indexOf("OLD");
    assert.ok(start > 0);
    const end = start + "OLD".length;
    const expectedSelection = [start, end, "backward"];
    const key = (...args) => exec("xdotool", ["key", "--clearmodifiers", ...args], { timeout: 5000 });
    await key("ctrl+Home", ...Array(end).fill("Right"), ...Array(end - start).fill("shift+Left"));
    const focus = { original: await focusObservation(), afterLanguage: [] };
    assert.deepEqual(focus.original.selection, expectedSelection);
    assert.equal(focus.original.selectedText, "OLD");
    const focusPath = join(evidence, "focus.json");
    await writeFile(focusPath, JSON.stringify(focus, null, 2));
    const settledFrame = () => evaluate("document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))");
    const localeDraft = [];
    const selected = await evaluate("document.querySelector('#session-list .selected small')?.textContent");
    assert.ok(selected);
    for (let turn = 0; turn < 2; turn++) {
      const previous = await evaluate("document.documentElement.lang");
      const expected = previous === "en" ? "zh-CN" : "en";
      const point = await evaluate("(() => { const r = document.getElementById('language-toggle').getBoundingClientRect(); return {x:r.x+r.width/2, y:r.y+r.height/2}; })()");
      for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
        await call("Input.dispatchMouseEvent", { type, ...point, button:type === "mouseMoved" ? "none" : "left", clickCount:1 });
      }
      const state = await waitFor(async () => {
        const value = await evaluate("({lang:document.documentElement.lang,ready:document.documentElement.dataset.ready,selected:document.querySelector('#session-list .selected small')?.textContent,text:document.getElementById('composer-input')?.value})");
        return value.lang === expected && value.ready === "true" && value;
      }, "the selected language in the packaged application");
      assert.equal(state.selected, selected);
      assert.equal(state.text, draft);
      localeDraft.push({lang:state.lang,selected:state.selected,text:state.text});
      await settledFrame();
      const observation = await focusObservation();
      focus.afterLanguage.push(observation);
      await writeFile(focusPath, JSON.stringify(focus, null, 2));
      assert.equal(observation.documentHasFocus, true);
      assert.equal(observation.wmActiveWindow, window);
      assert.equal(observation.activeElement, "composer-input");
      assert.deepEqual(observation.selection, expectedSelection);
      assert.equal(observation.selectedText, "OLD");
    }
    const restoredScreenshot = await call("Page.captureScreenshot", { format: "png", fromSurface: true });
    await writeFile(join(evidence, "desktop-restored-selection.png"), Buffer.from(restoredScreenshot.data, "base64"));
    await exec("xdotool", ["type", "--clearmodifiers", "--delay", "0", replacement], { timeout: 5000 });
    await waitFor(() => evaluate("document.getElementById('composer-input').value === " + JSON.stringify(prompt)), "typing to replace the original selection without a composer click");
    focus.afterTyping = await focusObservation();
    await writeFile(focusPath, JSON.stringify(focus, null, 2));
    assert.equal(focus.afterTyping.activeElement, "composer-input");
    assert.deepEqual(focus.afterTyping.selection.slice(0, 2), [start + replacement.length, start + replacement.length]);
    await evaluate(`(() => {
      const input = document.getElementById('composer-input');
      input.addEventListener('keyup', event => {
        if (event.key === 'Enter' && event.isTrusted) input.dataset.qaActualEnter = 'true';
      }, { once: true });
    })()`);
    await key("Return");
    await waitFor(() => evaluate("document.getElementById('composer-input').dataset.qaActualEnter === 'true'"), "a native Enter delivered to the composer");
    await waitFor(() => evaluate("document.body.textContent.includes(" + JSON.stringify(answer) + ") && !document.getElementById('composer-input').value"), "the GUI-origin response");
    assert.equal(await evaluate("document.getElementById('agent-upgrade-banner').hidden"), true);
    assert.deepEqual(initial.viewport, { width: 1920, height: 1080 });
    await waitFor(() => evaluate("!document.getElementById('connection-banner').classList.contains('visible') && document.getElementById('connection-badge').dataset.reconnecting === 'false'"), "the connected desktop after the response");
    await settledFrame();
    const image = await call("Page.captureScreenshot", { format: "png", fromSurface: true });
    await writeFile(join(evidence, "desktop-after-prompt.png"), Buffer.from(image.data, "base64"));
    return { ...initial, prompt, answer, localeDraft, focus, source: "packaged Electron desktop composer" };
  } finally {
    ws?.close();
    for (const { reject, timer } of calls.values()) {
      clearTimeout(timer);
      reject(Error("Desktop QA transport closed"));
    }
    if (app.exitCode === null) {
      app.kill("SIGTERM");
      const done = await Promise.race([exited.then(() => true), delay(4000).then(() => false)]);
      if (!done) {
        app.kill("SIGKILL");
        await exited;
      }
    }
  }
}
