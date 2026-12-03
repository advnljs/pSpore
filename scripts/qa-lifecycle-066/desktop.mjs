import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { open, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { setTimeout as pause } from "node:timers/promises";
const run = promisify(execFile);

export async function waitFor(fn, label, timeout = 28_000) {
  const deadline = Date.now() + timeout;
  let cause;
  while (Date.now() < deadline) {
    try { const value = await fn(); if (value) return value; }
    catch (error) { cause = error; }
    await pause(70);
  }
  throw new Error("Timed out waiting for " + label, { cause });
}

export async function desktop(binary, home, scratch, evidence, { maximize = false, nativeInput = false } = {}) {
  const profile = join(scratch, "profile");
  const env = { ...process.env, PI_OFFLINE: "1", GIO_USE_VFS: "local" };
  delete env.ELECTRON_RUN_AS_NODE;
  const log = await open(join(scratch, "desktop-private.log"), "w", 0o600);
  const app = spawn(binary, ["--no-sandbox", "--disable-dev-shm-usage", "--force-device-scale-factor=1",
    "--remote-debugging-port=0", "--user-data-dir=" + profile, "--home", home], {
    env, cwd: scratch, stdio: ["ignore", log.fd, log.fd],
  });
  await log.close();
  const exited = once(app, "exit");
  let ws, sequence = 0;
  const pending = new Map();
  const events = new EventEmitter();
  async function close() {
    ws?.close();
    for (const { timer, reject } of pending.values()) { clearTimeout(timer); reject(Error("CDP closed")); }
    if (app.exitCode === null && app.signalCode === null) {
      app.kill("SIGTERM");
      if (!await Promise.race([exited.then(() => true), pause(4000, false)])) {
        app.kill("SIGKILL");
        await exited;
      }
    }
  }
  try {
    const target = await waitFor(async () => {
      const [port] = (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n");
      assert.match(port, /^[1-9]\d{3,4}$/);
      const reply = await fetch("http://127.0.0.1:" + port + "/json/list", { signal: AbortSignal.timeout(1500) });
      return (await reply.json()).find(row => row.type === "page" && row.url.endsWith("/renderer/index.html"));
    }, "desktop target");
    const url = new URL(target.webSocketDebuggerUrl);
    assert.equal(url.hostname, "127.0.0.1");
    ws = new WebSocket(url);
    await Promise.race([once(ws, "open"), pause(5000).then(() => { throw Error("Desktop instrumentation connection timed out"); })]);
    ws.addEventListener("message", ({ data }) => {
      const frame = JSON.parse(data);
      if (frame.method) events.emit(frame.method, frame.params);
      const item = pending.get(frame.id);
      if (!item) return;
      pending.delete(frame.id);
      clearTimeout(item.timer);
      if (frame.error) item.reject(Error(frame.error.message));
      else item.resolve(frame.result);
    });
    const call = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => { pending.delete(id); reject(Error("CDP timeout " + method)); }, 4500);
      pending.set(id, { timer, resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
    const query = async expression => {
      const result = await call("Runtime.evaluate", { expression, returnByValue: true });
      assert.equal(result.exceptionDetails, undefined, expression);
      return result.result.value;
    };
    const ready = () => waitFor(() => query("document.documentElement.dataset.ready === 'true' && document.getElementById('connection-badge').classList.contains('connected') && !document.getElementById('connection-banner').classList.contains('visible')"), "connected desktop");
    await ready();
    const window = await waitFor(async () => (await run("xdotool", ["search", "--onlyvisible", "--pid", String(app.pid)],
      { timeout: 1800 })).stdout.trim().split("\n")[0], "X11 desktop window");
    await run("xdotool", ["windowactivate", "--sync", window], { timeout: 7500 });
    const maximizeAction = maximize ? "add" : "remove";
    await run("wmctrl", ["-ir", "0x" + Number(window).toString(16), "-b", maximizeAction + ",maximized_vert,maximized_horz"]);
    if (!maximize) await run("xdotool", ["windowsize", "--sync", window, "1920", "1080"], { timeout: 7000 });
    await call("Page.bringToFront");
    await waitFor(() => query(maximize
      ? "screen.width === 1920 && screen.height === 1080 && innerWidth >= 1900 && innerHeight >= 1030"
      : "innerWidth === 1920 && innerHeight === 1080"), "desktop baseline size");
    const click = async selector => {
      const point = await waitFor(() => query(`(() => {
        const e = document.querySelector(${JSON.stringify(selector)});
        const b = e?.getBoundingClientRect();
        if (!b?.width || !b.height || e.disabled) return null;
        const x = b.x+b.width/2, y = b.y+b.height/2;
        return e.contains(document.elementFromPoint(x,y)) ? {x,y} : null;
      })()`), "click target " + selector);
      if (nativeInput) {
        const geometry = (await run("xwininfo", ["-id", "0x" + Number(window).toString(16)])).stdout;
        const left = Number(/Absolute upper-left X:\s*(-?\d+)/.exec(geometry)?.[1]);
        const top = Number(/Absolute upper-left Y:\s*(-?\d+)/.exec(geometry)?.[1]);
        assert.ok(Number.isInteger(left) && Number.isInteger(top));
        await run("xdotool", ["mousemove", String(Math.round(left + point.x)), String(Math.round(top + point.y)), "click", "1"]);
        return;
      }
      for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
        await call("Input.dispatchMouseEvent", { type, ...point, button: type === "mouseMoved" ? "none" : "left", clickCount: 1 });
      }
    };
    return {
      query, ready, close, click, call, events, window, pid: app.pid, debuggingPort: url.port,
      async send(prompt) {
        await click("#composer-input");
        assert.equal(await query("document.activeElement.id"), "composer-input");
        if (nativeInput) await run("xdotool", ["type", "--clearmodifiers", "--delay", "12", "--", prompt]);
        else await call("Input.insertText", { text: prompt });
        assert.equal(await query("document.getElementById('composer-input').value"), prompt);
        await click("#send-button");
      },
      async screenshot(name) {
        const image = await call("Page.captureScreenshot", { format: "png", fromSurface: true });
        await writeFile(join(evidence, name), Buffer.from(image.data, "base64"));
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
