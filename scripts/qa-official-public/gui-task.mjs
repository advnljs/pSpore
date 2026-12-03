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

export async function submitDesktopTask({ home, root, evidence, previousAnswer, prompt, answer }) {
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
      const result = await call("Runtime.evaluate", { expression, returnByValue: true });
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
      const dom = await evaluate(`(() => ({
        lang: document.documentElement.lang,
        documentHasFocus: document.hasFocus(),
        activeElement: document.activeElement?.id || document.activeElement?.tagName || null,
        languageButtonFocused: document.activeElement?.id === 'language-toggle'
      }))()`);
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
    await call("Input.insertText", { text: prompt });
    await waitFor(() => evaluate("document.getElementById('composer-input').value === " + JSON.stringify(prompt)), "the text sent to the focused composer");
    const localeDraft = [];
    const selected = await evaluate("document.querySelector('#session-list .selected small')?.textContent");
    assert.ok(selected);
    const [width,height] = (await exec("xdotool", ["getdisplaygeometry"])).stdout.trim().split(/\s+/).map(Number);
    const stateExpression = `(() => {
      const input = document.getElementById('composer-input');
      return { lang:document.documentElement.lang, ready:document.documentElement.dataset.ready,
        selected:document.querySelector('#session-list .selected small')?.textContent,
        text:input.value,start:input.selectionStart,end:input.selectionEnd,direction:input.selectionDirection,
        visibility:getComputedStyle(input).visibility,activeElement:document.activeElement?.id || document.activeElement?.tagName };
    })()`;
    for (let turn = 0; turn < 2; turn++) {
      // This click and selection are before this round's switch.
      await clickComposer();
      await exec("xdotool", ["key", "--clearmodifiers", "End", "shift+Left", "shift+Left", "shift+Left"]);
      const before = await evaluate(stateExpression);
      assert.equal(before.end - before.start, 3);
      const expectedLang = before.lang === "en" ? "zh-CN" : "en";
      const point = await evaluate("(() => { const r = document.getElementById('language-toggle').getBoundingClientRect(); return {x:r.x+r.width/2, y:r.y+r.height/2}; })()");
      for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
        await call("Input.dispatchMouseEvent", { type, ...point, button:type === "mouseMoved" ? "none" : "left", clickCount:1 });
      }
      const restored = await waitFor(async () => {
        const value = await evaluate(stateExpression);
        return value.lang === expectedLang && value.ready === "true" && value;
      }, "language reload with draft");
      assert.equal(restored.selected, selected);
      assert.equal(restored.text, before.text);
      assert.deepEqual([restored.start, restored.end, restored.direction], [before.start, before.end, before.direction]);
      await evaluate(`(() => {
        window.qaLanguageKeys = [];
        for (const type of ['keydown', 'input']) document.addEventListener(type, event => {
          window.qaLanguageKeys.push({type,key:event.key??null,data:event.data??null,
            target:event.target?.id||event.target?.tagName||null,trusted:event.isTrusted});
        }, true);
      })()`);
      await delay(700);
      const focusBeforeNativeKeys = await focusObservation();
      assert.equal(focusBeforeNativeKeys.wmActiveWindow, window);
      const marker = turn === 0 ? "qaf6z" : "qbx8v";
      const expected = before.text.slice(0, before.start) + marker + before.text.slice(before.end);
      // No interaction or focus change after the language switch before these native keys.
      await exec("xdotool", ["type", "--clearmodifiers", "--delay", "18", marker], {timeout:5000});
      const keyboard = await waitFor(() => evaluate(`window.qaLanguageKeys.filter(e=>e.trusted&&e.type==='keydown'&&e.key?.length===1).length>=${marker.length}&&window.qaLanguageKeys`), "trusted native keys after reload");
      const actual = await evaluate(stateExpression);
      localeDraft.push({before,restored,focusBeforeNativeKeys,marker,expected,actual,keyboard,
        focusAfterNativeKeys:await focusObservation(),insertedIntoDraft:actual.text===expected});
      await writeFile(join(evidence,"language-native-input.json"),
        JSON.stringify({contentViewport:initial.viewport,x11Screen:{width,height},localeDraft},null,2)+"\n");
    }
    const evidenceMode=process.env.PSPORE_QA_EXPECT_FOCUS ?? "lost";
    if(evidenceMode === "lost") assert.ok(localeDraft.every(stage => !stage.insertedIntoDraft && stage.actual.text === stage.before.text));
    else assert.ok(localeDraft.every(stage => stage.insertedIntoDraft));
    // Restore the existing worker's unrelated final send check only after saving both untouched trials.
    await clickComposer();
    await exec("xdotool", ["key", "--clearmodifiers", "ctrl+a"]);
    await call("Input.insertText", {text:prompt});
    const focus = { beforeComposerClick: await focusObservation() };
    const focusPath = join(evidence, "focus.json");
    await writeFile(focusPath, JSON.stringify(focus, null, 2));
    if (focus.beforeComposerClick.wmActiveWindow !== window) {
      await exec("xdotool", ["windowactivate", "--sync", window], { timeout: 5000 });
    }
    await clickComposer();
    focus.afterComposerClick = await focusObservation();
    await writeFile(focusPath, JSON.stringify(focus, null, 2));
    assert.equal(focus.afterComposerClick.wmActiveWindow, window, "The packaged app must be the active window before Enter");
    assert.equal(await evaluate("document.getElementById('composer-input').value"), prompt);
    await evaluate(`(() => {
      const input = document.getElementById('composer-input');
      input.addEventListener('keyup', event => {
        if (event.key === 'Enter' && event.isTrusted) input.dataset.qaActualEnter = 'true';
      }, { once: true });
    })()`);
    await exec("xdotool", ["key", "--clearmodifiers", "Return"], { timeout: 5000 });
    await waitFor(() => evaluate("document.getElementById('composer-input').dataset.qaActualEnter === 'true'"), "a native Enter delivered to the composer");
    await waitFor(() => evaluate("document.body.textContent.includes(" + JSON.stringify(answer) + ") && !document.getElementById('composer-input').value"), "the GUI-origin response");
    assert.equal(await evaluate("document.getElementById('agent-upgrade-banner').hidden"), true);
    assert.deepEqual(initial.viewport, { width: 1920, height: 1080 });
    await waitFor(() => evaluate("!document.getElementById('connection-banner').classList.contains('visible') && document.getElementById('connection-badge').dataset.reconnecting === 'false'"), "the connected desktop after the response");
    await delay(400);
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
