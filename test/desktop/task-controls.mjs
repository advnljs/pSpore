import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = fileURLToPath(import.meta.url);
const root = fileURLToPath(new URL("../../", import.meta.url));
const require = createRequire(import.meta.url);

if (process.versions.electron) {
  const { app, BrowserWindow, ipcMain } = require("electron");
  const [contents, scratch] = process.argv.slice(-2);
  app.setPath("userData", join(scratch, "profile"));
  // Electron must finish evaluating its main module before emitting ready.
  void app.whenReady().then(() => exerciseRenderer(BrowserWindow, ipcMain, contents, scratch))
    .then(() => app.exit(0), (error) => {
      console.error(error);
      app.exit(1);
    });
} else {
  const scratch = await mkdtemp(join(tmpdir(), "pspore-desktop-tasks-"));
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
    ["node_modules/gsap/dist/gsap.min.js", "desktop/renderer/vendor/gsap.min.js"],
  ]) {
    const output = join(contents, target);
    await mkdir(dirname(output), { recursive: true });
    await copyFile(join(root, source), output);
  }
  return contents;
}

async function exerciseRenderer(BrowserWindow, ipcMain, contents, scratch) {
  const { createDesktopSmokeState } = await import(pathToFileURL(join(contents, "desktop/smoke-fixture.js")));
  const kernel = createDesktopSmokeState(null, false);
  const sampleAgent = Object.values(kernel.agents)[0];
  const sampleRun = Object.values(kernel.runs)[0];
  const parentId = "session-later";
  const children = ["child-selected", "child-unselected", "child-running"].map((id) => ({
    ...sampleAgent, id, sessionId: `agent:${id}`,
    objective: id === "child-selected" ? "Long objective for the selected task. ".repeat(100) : `Fixture ${id}`,
    parentId, rootId: parentId, status: id === "child-running" ? "running" : "succeeded",
  }));
  const sessionFor = (id, status = "idle", rootSession) => {
    const { rootSession: _previous, ...sample } = kernel.sessions.main;
    return { ...sample, sessionId: id, upstreamSessionId: `fixture:${id}`, status, messages: [], messageOffset: 0,
      messageCount: 0, ...(rootSession ? { rootSession } : {}) };
  };
  const scheduled = { ...sampleRun, id: "fixture-run", status: "running" };
  kernel.sessions = {
    main: sessionFor("main", "idle", kernel.sessions.main.rootSession),
    [parentId]: sessionFor(parentId, "running", { ...kernel.sessions[parentId].rootSession, titleSource: "user", title: "Parent fixture" }),
    ...Object.fromEntries(children.map(({ sessionId }) => [sessionId, sessionFor(sessionId, "running")])),
    [`run:${scheduled.id}`]: sessionFor(`run:${scheduled.id}`, "running"),
  };
  kernel.agents = Object.fromEntries(children.map((agent) => [agent.id, agent]));
  kernel.runs = { [scheduled.id]: scheduled, queued: { ...scheduled, id: "queued", status: "queued" } };
  const reports = [];
  const deletes = [];
  let seq = 0;
  const win = new BrowserWindow({ width: 1920, height: 1080, useContentSize: true, show: true, webPreferences: {
    preload: join(scratch, "fixture-preload.cjs"), contextIsolation: true, sandbox: true,
  } });
  win.webContents.on("did-fail-load", (_, code, description) => console.error("Fixture renderer failed to load", code, description));
  const send = (type, payload) => {
    const revision = ++kernel.revision;
    win.webContents.send("fixture:frame", { version: 1, kind: "event", event: {
      v: 1, kind: "event", id: `fixture-${seq + 1}`, streamId: "fixture", seq: ++seq, ts: "2026-08-10T08:30:00.000Z", durable: true,
      type, payload: { ...payload, revision },
    } });
  };
  ipcMain.handle("fixture:bootstrap", () => ({
    version: 1, connection: { phase: "connected", attempt: 0, instanceId: kernel.daemon.instanceId },
    snapshot: kernel, cursors: { fixture: seq }, versions: { pspore: "fixture", pi: "fixture", electron: process.versions.electron },
  }));
  ipcMain.handle("fixture:selection", (_, id) => { reports.push(id); });
  ipcMain.handle("fixture:dispatch", (_, command) => {
    if (command.action !== "agent.delete") return [];
    const agent = kernel.agents[command.agentId];
    assert.equal(agent.status, "succeeded");
    deletes.push(agent.id);
    delete kernel.agents[agent.id];
    delete kernel.sessions[agent.sessionId];
    send("session.closed", { deletedAgentId: agent.id, sessionId: agent.sessionId });
    return { agentId: agent.id, sessionId: agent.sessionId, deleted: true };
  });
  await win.loadFile(join(contents, "desktop/renderer/index.html"));
  win.focus();
  win.webContents.focus();
  const evaluate = (js) => win.webContents.executeJavaScript(js);
  const get = (selector) => `document.querySelector(${JSON.stringify(selector)})`;
  const row = (id) => `.session-row:has(.session-name[title="${id}"])`;
  const exists = (selector) => evaluate(`Boolean(${get(selector)})`);
  const attributes = (selector, name) => evaluate(`${get(selector)}?.getAttribute(${JSON.stringify(name)})`);
  const key = (keyCode) => {
    win.webContents.sendInputEvent({ type: "keyDown", keyCode });
    if (keyCode === "Enter") win.webContents.sendInputEvent({ type: "char", keyCode: "\r" });
    win.webContents.sendInputEvent({ type: "keyUp", keyCode });
  };
  const focus = (selector) => evaluate(`${get(selector)}.focus()`);
  const focused = (selector) => evaluate(`document.activeElement?.matches(${JSON.stringify(selector)})`);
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
          const hit = document.elementFromPoint(x, y);
          return target.contains(hit) ? { left, top, width, height, x, y } : null;
        };
        // A visible target can still be moving during the window intro or dialog animation.
        requestAnimationFrame(() => {
          const first = measure();
          if (!first) return resolve(null);
          requestAnimationFrame(() => {
            const next = measure();
            const stable = next && ["left", "top", "width", "height"].every((key) => next[key] === first[key]);
            resolve(stable ? { x: next.x, y: next.y } : null);
          });
        });
      })`);
      return point !== null;
    }, `stable mouse target ${selector}`);
    win.webContents.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...point });
    win.webContents.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...point });
  };
  const countIs = (n, runs) => waitFor(() => evaluate(
    `${get("#rail-active-work")}?.textContent === "${n}" && ${get("#rail-runs")}?.textContent === "${runs}"`), `counts ${n} and ${runs}`);
  const openMenu = async (id) => {
    const trigger = `${row(id)} .agent-options-trigger`;
    await focus(trigger);
    key("Enter");
    await waitFor(() => focused(`${row(id)} [role=menuitem]`), `focus in ${id} menu`);
    assert.equal(await attributes(trigger, "aria-expanded"), "true");
    const [anchor, menu] = await evaluate(`[${get(trigger)}.getBoundingClientRect().toJSON(),
      ${get(`${row(id)} [role=menu]`)}.getBoundingClientRect().toJSON()]`);
    assert.ok(Math.abs(menu.top - anchor.bottom) < 28 || Math.abs(menu.bottom - anchor.top) < 28, "menu stays by its task row");
  };
  const openConfirm = async () => {
    key("Enter");
    await waitFor(() => exists("#agent-delete-dialog[open]"), "modal confirmation");
    assert.ok(await focused("#agent-delete-cancel"));
  };

  await waitFor(() => evaluate('document.documentElement.dataset.ready === "true"'), "renderer ready");
  assert.deepEqual(await evaluate("[innerWidth, innerHeight]"), [1920, 1080]);
  await countIs(3, "2/2");
  const runningChild = row("child-running");
  assert.equal(await exists(`${runningChild} .agent-options-trigger`), false);
  await click(`${runningChild} .session-item`);
  await waitFor(() => reports.at(-1) === children[2].sessionId, "running child selection reported");
  await waitFor(() => evaluate(`${get("#session-status")}.textContent === "RUNNING"`), "running child header");
  assert.ok(await exists(`${runningChild} .session-item.running`));
  assert.ok(await exists("#run-activity:not([hidden])"));
  assert.ok(await exists("#abort-button:not(:disabled)"));
  send("run.settled", { session: sessionFor(parentId, "idle", kernel.sessions[parentId].rootSession) });
  await countIs(2, "2/2");
  send("agent.updated", { agent: { ...children[2], status: "succeeded" } });
  await countIs(1, "2/2");
  // Deliberately leave the still-running backing view untouched until the close frame.
  assert.equal(reports.at(-1), children[2].sessionId);
  assert.equal(await evaluate(`${get("#session-status")}.textContent`), "SUCCEEDED");
  assert.ok(await exists(`${runningChild} .session-item.succeeded:not(:disabled)`));
  assert.ok(await exists(`${runningChild} .agent-options-trigger`));
  assert.ok(await exists("#run-activity[hidden]"));
  assert.ok(await exists("#abort-button:disabled"));
  send("session.closed", { sessionId: children[2].sessionId });
  await waitFor(() => exists(`${runningChild} .session-item.succeeded:disabled`), "normal close keeps the terminal child task row");
  send("automation.run", { run: { ...scheduled, status: "succeeded" } });
  await countIs(0, "1/2");

  const [selected, sibling, remaining] = children;
  await click(`${row(selected.id)} .session-item`);
  await waitFor(() => reports.at(-1) === selected.sessionId, "child selection reported");
  assert.equal(await evaluate(`${get("#session-status")}.textContent`), "SUCCEEDED");
  await openMenu(selected.id);
  key("Escape");
  await waitFor(async () => (await attributes(`${row(selected.id)} .agent-options-trigger`, "aria-expanded")) === "false", "menu dismissed");
  await openMenu(selected.id);
  await openConfirm();
  assert.ok(await evaluate(`(() => {
    const objective = ${get("#agent-delete-description")};
    const confirm = ${get("#agent-delete-confirm")};
    return objective.scrollHeight > objective.clientHeight && confirm.getBoundingClientRect().bottom <= innerHeight;
  })()`), "a long objective scrolls inside the dialog and leaves confirmation visible");
  key("Escape");
  await waitFor(async () => !await exists("#agent-delete-dialog[open]"), "modal cancelled");
  assert.deepEqual(deletes, []);
  assert.equal(reports.at(-1), selected.sessionId);

  await openMenu(sibling.id);
  await openConfirm();
  await click("#agent-delete-confirm");
  await waitFor(async () => !await exists(row(sibling.id)), "unselected child removed");
  assert.ok(await exists(row(selected.id)) && await exists(row(remaining.id)) && await exists(row("Parent fixture")));
  assert.equal(reports.at(-1), selected.sessionId);
  await openMenu(selected.id);
  await openConfirm();
  await click("#agent-delete-confirm");
  await waitFor(async () => !await exists(row(selected.id)) && reports.at(-1) === parentId, "selected child's parent restored");
  assert.deepEqual(deletes, [sibling.id, selected.id]);
  assert.ok(await exists(row(remaining.id)) && await exists(`${row("Parent fixture")} .session-item.selected`));
  await countIs(0, "1/2");
  process.stdout.write("Desktop task controls passed at 1920×1080. Running counts 3 → 2 → 1 → 0; selected and unselected deletions verified.\n");
}

async function waitFor(check, label) {
  const deadline = Date.now() + 8_000;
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
      reject(new Error(`${command} timed out after 45 seconds`));
    }, 45_000);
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
