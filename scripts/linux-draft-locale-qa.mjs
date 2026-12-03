import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { cp, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";

const run = promisify(execFile);
const mainTitle = "QA locale main-seed";
const sideTitle = "QA locale secondary";
const sideSeed = "QA locale side-seed";
const marker = "QA_LOCALE_SIDE_DRAFT_36f7";
const answer = "QA_LOCALE_SIDE_REPLY_36f7";
const model = "qa-pc-draft-locale";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function waitFor(check, label, timeout = 25_000) {
  const begun = Date.now();
  let lastError;
  while (Date.now() - begun < timeout) {
    try {
      const result = await check();
      if (result) return result;
    } catch (error) {
      lastError = error;
    }
    await delay(60);
  }
  throw Error("Timed out waiting for " + label, { cause: lastError });
}

async function record(file, value) {
  await writeFile(file, JSON.stringify(value, null, 2) + "\n");
}

function collect(child) {
  const result = { stdout: "", stderr: "" };
  child.stdout?.setEncoding("utf8").on("data", (chunk) => { result.stdout += chunk; });
  child.stderr?.setEncoding("utf8").on("data", (chunk) => { result.stderr += chunk; });
  return { result, exited: once(child, "exit") };
}

async function shutdown(child, exited) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  if (await Promise.race([exited.then(() => true), delay(3_000, false)])) return;
  child.kill("SIGKILL");
  await exited;
}

function provider() {
  const messages = [];
  const server = createServer((request, response) => void (async () => {
    if (request.method === "GET" && request.url === "/v1/models") {
      response.writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ data: [{ id: model }] }));
      return;
    }
    assert.equal(request.method, "POST");
    assert.equal(request.url, "/v1/chat/completions");
    const data = [];
    for await (const chunk of request) data.push(chunk);
    const body = JSON.parse(Buffer.concat(data).toString("utf8"));
    assert.equal(body.model, model);
    const users = body.messages.filter(({ role }) => role === "user")
      .map(({ content }) => typeof content === "string" ? content : content.map((part) => part.text ?? "").join(""));
    messages.push(users);
    const latest = users.at(-1);
    const text = latest.includes(marker) ? answer : "Received " + latest;
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const [delta, finish_reason] of [[{ role: "assistant", content: text }, null], [{}, "stop"]]) {
      response.write("data: " + JSON.stringify({
        id: "draft-locale-qa", object: "chat.completion.chunk", created: 1, model,
        choices: [{ index: 0, delta, finish_reason }],
      }) + "\n\n");
    }
    response.end("data: [DONE]\n\n");
  })().catch(() => {
    if (!response.headersSent) response.writeHead(400);
    response.end();
  }));
  return { server, messages };
}

async function shell() {
  const [mode, requestedDist] = process.argv.slice(2);
  const bootstrapOnly = mode === "--bootstrap-only";
  assert.ok(bootstrapOnly || ["baseline", "candidate"].includes(mode));
  if (!bootstrapOnly) {
    assert.equal(process.platform, "linux", "Run Linux GUI QA on the Linux runner");
    assert.ok(process.env.DISPLAY, "Use xvfb-run on the runner");
  }
  const repo = resolve(process.env.PSPORE_LANGUAGE_QA_REPO ?? join(dirname(fileURLToPath(import.meta.url)), ".."));
  const checkoutDist = resolve(requestedDist ?? join(repo, "dist"));
  const evidence = resolve(process.env.PSPORE_LANGUAGE_QA_EVIDENCE ?? "./language-draft-evidence", mode);
  const scratch = await mkdtemp(join(tmpdir(), "psdlg."));
  const home = join(scratch, "h"), dist = join(scratch, "dist");
  const fixturePath = join(scratch, "synthetic reference.txt");
  const secondFixturePath = join(scratch, "synthetic second reference.txt");
  const { server, messages } = provider();
  const report = { mode, source: checkoutDist, versions: {}, releaseRendererSha256: "", observations: {} };
  let daemon, daemonRun, electron, electronRun;
  try {
    await mkdir(evidence, { recursive: true });
    await cp(checkoutDist, dist, { recursive: true });
    await symlink(join(repo, "node_modules"), join(scratch, "node_modules"), "dir");
    await cp(fileURLToPath(import.meta.url), join(scratch, "probe.mjs"));
    await writeFile(join(scratch, "package.json"), '{"type":"module"}');
    const sourceService = join(checkoutDist, "service/user-service.js");
    const isolatedService = join(dist, "service/user-service.js");
    const stagedReplacement = join(scratch, "qa-user-service.js");
    const originalServiceHash = sha256(await readFile(sourceService));
    assert.equal(await realpath(dirname(isolatedService)), join(await realpath(scratch), "dist", "service"));
    assert.ok((await lstat(isolatedService)).isFile(), "The copied service module must be regular");
    assert.equal(sha256(await readFile(isolatedService)), originalServiceHash);
    const stagedOriginal = join(dirname(isolatedService), "qa-original-user-service.js");
    await rename(isolatedService, stagedOriginal);
    await writeFile(stagedReplacement, `
      export * from "./qa-original-user-service.js";
      import { createUserService as createRealUserService } from "./qa-original-user-service.js";
      // Only Electron skips creating a systemd unit. The separately spawned
      // Agent already owns the private socket and uses the original module.
      export function createUserService(...args) {
        if (!process.versions.electron) return createRealUserService(...args);
        return { async ensureRunning() { return { active: true }; } };
      }
    `, { flag: "wx" });
    await rename(stagedReplacement, isolatedService);
    assert.equal(sha256(await readFile(sourceService)), originalServiceHash);
    report.isolation = { supervisorStubInTemporaryCopy: true, sourceServiceSha256: originalServiceHash };
    await writeFile(fixturePath, "This is a synthetic path-only desktop attachment.\n");
    await writeFile(secondFixturePath, "This is the second test's separate file.\n");
    report.releaseRendererSha256 = sha256(await readFile(join(dist, "desktop/renderer/renderer.js")));

    const env = { ...process.env, PSPORE_HOME: home, PI_OFFLINE: "1", NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1" };
    const entry = join(dist, "cli/main.js");
    async function cli(args, input) {
      const pending = run(process.execPath, [entry, "--home", home, ...args], { cwd: scratch, env, timeout: 90_000 });
      if (input !== undefined) pending.child.stdin.end(input);
      return (await pending).stdout.trim();
    }
    report.versions.cli = await cli(["version"]);
    await cli(["init"]);
    if (bootstrapOnly) {
      const config = await cli(["config", "show"]);
      assert.match(config, /^Provider:/m);
      const result = await run(process.execPath, ["--input-type=module", "-e", `
        import assert from "node:assert/strict";
        import {runUserDaemon, createUserService} from ${JSON.stringify(pathToFileURL(isolatedService).href)};
        assert.equal(typeof createUserService, "function");
        assert.equal(await runUserDaemon(process.argv[1], [], async (home) => { assert.equal(home,process.argv[1]); return 42; }), 42);
      `, home], { cwd: scratch, env, timeout: 30_000 });
      assert.equal(result.stderr, "");
      report.results = "bootstrap-passed";
      console.log(report.results);
      return;
    }
    await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
    await cli(["config", "set", "custom-openai", model, `http://127.0.0.1:${server.address().port}/v1`, "chat", "off"]);
    await cli(["config", "key"], "qa-only-placeholder\n");

    daemon = spawn(process.execPath, [entry, "--home", home, "daemon"], { cwd: scratch, env, stdio: ["ignore", "pipe", "pipe"] });
    daemonRun = collect(daemon);
    await waitFor(async () => {
      if (daemon.exitCode !== null) throw Error(daemonRun.result.stderr);
      const ready = JSON.parse(await readFile(join(home, "run/endpoint.json"), "utf8"));
      return ready.state === "ready";
    }, "the real local Agent");
    assert.equal(await cli(["prompt", "--session", "main", mainTitle]), "Received " + mainTitle);
    await cli(["session", "new", sideTitle]);
    const side = JSON.parse(await cli(["sessions"])).find((session) => session.title === sideTitle);
    assert.ok(side?.id && side.id !== "main");
    assert.equal(await cli(["prompt", "--session", side.id, sideSeed]), "Received " + sideSeed);
    const catalog = JSON.parse(await readFile(join(home, "state/session-catalog.json"), "utf8"));
    const mainFile = catalog.sessions.find(({ id }) => id === "main").sessionFile;
    const sideFile = catalog.sessions.find(({ id }) => id === side.id).sessionFile;
    const beforeMain = await readFile(mainFile);
    const beforeSide = await readFile(sideFile);
    assert.deepEqual(messages, [[mainTitle], [sideSeed]]);

    const electronBin = createRequire(join(repo, "package.json"))("electron");
    const flag = process.env.PSPORE_ELECTRON_NO_SANDBOX === "1" ? ["--no-sandbox"] : [];
    const args = [
      ...flag, "--lang=zh-CN", "--force-device-scale-factor=1", "--disable-dev-shm-usage",
      join(scratch, "probe.mjs"), "--home", home, "--user-data-dir=" + join(scratch, "profile"),
    ];
    electron = spawn(electronBin, args, {
      cwd: scratch, stdio: ["ignore", "pipe", "pipe"],
      env: { ...env, QA_DRAFT_RUN: JSON.stringify({ evidence, fixturePath, secondFixturePath, side: side.id, mode }) },
    });
    electronRun = collect(electron);
    const [code] = await Promise.race([
      electronRun.exited,
      delay(100_000, [null], { ref: false }),
    ]);
    report.observations.gui = JSON.parse(await readFile(join(evidence, "gui.json"), "utf8"));
    assert.equal(code, 0, report.observations.gui.error ?? electronRun.result.stderr);
    assert.deepEqual(await readFile(mainFile), beforeMain, "main transcript changed");
    if (mode === "candidate") {
      const final = await waitFor(async () => {
        const body = await readFile(sideFile);
        return body.includes(answer) && body;
      }, "side transcript persisted");
      assert.deepEqual(final.subarray(0, beforeSide.length), beforeSide);
      assert.equal(messages.length, 3);
      assert.equal(messages[2][0], sideSeed);
      assert.ok(messages[2].at(-1).includes(marker));
      assert.ok(messages[2].every((message) => !message.includes(mainTitle)));
      report.sideFinalSha256 = sha256(final);
    } else {
      assert.deepEqual(await readFile(sideFile), beforeSide);
      assert.deepEqual(messages, [[mainTitle], [sideSeed]]);
    }
    report.mainBeforeSha256 = sha256(beforeMain);
    report.mainAfterSha256 = sha256(await readFile(mainFile));
    report.results = mode === "baseline" ? "baseline-reproduced" : "candidate-passed";
    console.log(report.results);
  } catch (error) {
    report.results = "failed";
    report.error = error.stack;
    console.error(error);
    process.exitCode = 1;
  } finally {
    await shutdown(electron, electronRun?.exited);
    await shutdown(daemon, daemonRun?.exited);
    server.close();
    server.closeAllConnections();
    report.modelRequests = messages;
    await record(join(evidence, "result.json"), report);
    if (electronRun) await writeFile(join(evidence, "electron.log"), electronRun.result.stdout + electronRun.result.stderr);
    if (daemonRun) await writeFile(join(evidence, "daemon.log"), daemonRun.result.stdout + daemonRun.result.stderr);
    await rm(scratch, { recursive: true, force: true });
  }
}

async function desktop() {
  const { app, BrowserWindow, ipcMain } = await import("electron");
  const { DESKTOP_DISPATCH_CHANNEL } = await import("./dist/desktop/ipc-contract.js");
  const { evidence, fixturePath, secondFixturePath, side, mode } = JSON.parse(process.env.QA_DRAFT_RUN);
  const draft = marker + "\n第二行，保留原文";
  const secondDraft = marker + "_SECOND_UNSENT\n第二个侧栏草稿";
  const observed = [];
  const report = { mode, side, expected: { draft, fixturePath }, observed };
  const startup = { appInitiallyReady: app.isReady(), appReadyEvent: false, loadedWindows: [] };
  report.startup = startup;
  app.once("ready", () => { startup.appReadyEvent = true; });
  app.on("browser-window-created", (_event, createdWindow) => {
    createdWindow.webContents.on("did-finish-load", () => {
      startup.loadedWindows.push(createdWindow.webContents.getURL());
    });
  });
  let window;
  const handle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, handler) => handle(channel, (event, ...args) => {
    if (channel === DESKTOP_DISPATCH_CHANNEL && args[0]?.action === "prompt") observed.push(args[0]);
    return handler(event, ...args);
  });
  let startupError;
  try {
    await import("./dist/desktop/main.js");
  } catch (error) {
    startupError = error;
  }
  // Electron dispatches app.ready after evaluating its ESM entry module.
  // Awaiting the workspace here would keep that event from firing.
  void verifyWorkspace();

  async function verifyWorkspace() {
    try {
      if (startupError) throw startupError;
      window = await waitFor(() => BrowserWindow.getAllWindows().find((current) =>
        current.isVisible() && current.webContents.getURL().endsWith("/renderer/index.html")), "the real workspace");
      const contents = window.webContents;
      const evaluate = (source) => contents.executeJavaScript(source);
      const snapshot = () => evaluate(`(() => ({
        lang: document.documentElement.lang,
        ready: document.documentElement.dataset.ready,
        connected: document.getElementById('connection-badge').classList.contains('connected'),
        selected: document.querySelector('#session-list .selected small')?.textContent ?? null,
        draft: document.getElementById('composer-input').value,
        references: [...document.querySelectorAll('#composer-references .composer-reference-path')].map((node) => node.title),
        width: innerWidth,
        height: innerHeight
      }))()`);
      const afterTwoFrames = "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))";
      async function capture(name, expected) {
        await evaluate("document.fonts.ready.then(() => " + afterTwoFrames + ")");
        // The normal entrance can animate the panel after the document is ready.
        await delay(800);
        await evaluate(afterTwoFrames);
        const settled = await snapshot();
        assert.deepEqual(settled, expected, "The workspace changed before capturing " + name);
        const image = await contents.capturePage();
        assert.deepEqual(image.getSize(), { width: 1920, height: 1080 });
        await writeFile(join(evidence, name + ".png"), image.toPNG());
      }
      await waitFor(async () => {
        const info = await snapshot();
        return info.ready === "true" && info.connected;
      }, "the real Agent connection");
      if (window.isMaximized()) window.unmaximize();
      await waitFor(() => !window.isMaximized(), "workspace unmaximize");
      window.setContentSize(1_920, 1_080);
      window.focus();
      contents.focus();

      async function click(selector, text) {
        const { x, y } = await waitFor(() => evaluate(`(() => {
          const node = Array.from(document.querySelectorAll(${JSON.stringify(selector)}))
            .find((item) => ${JSON.stringify(text ?? null)} === null || item.textContent.includes(${JSON.stringify(text ?? null)}));
          if (!node || node.disabled) return null;
          const r = node.getBoundingClientRect();
          const x = Math.round(r.x + r.width / 2), y = Math.round(r.y + r.height / 2);
          const found = document.elementFromPoint(x,y);
          return found && (node === found || node.contains(found)) ? {x,y} : null;
        })()`), selector);
        for (const type of ["mouseMove", "mouseDown", "mouseUp"]) {
          contents.sendInputEvent({ type, x, y, button: "left", clickCount: 1 });
        }
      }

      async function typeDraft(text) {
        await click("#composer-input");
        await waitFor(() => evaluate("document.activeElement?.id === 'composer-input' && document.hasFocus()"), "composer focus");
        await contents.insertText(text);
        await waitFor(async () => (await snapshot()).draft === text, "the input text");
      }

      async function dropAttachment(path) {
        const point = await evaluate(`(() => {
          const rect = document.querySelector('#composer-form').getBoundingClientRect();
          return {x: rect.x + rect.width / 2, y: rect.y + Math.min(44, rect.height / 2)};
        })()`);
        const data = {
          items: [{ mimeType: "text/uri-list", data: pathToFileURL(path).href }],
          files: [path], dragOperationsMask: 1,
        };
        if (!contents.debugger.isAttached()) contents.debugger.attach("1.3");
        for (const type of ["dragEnter", "dragOver", "drop"]) {
          await contents.debugger.sendCommand("Input.dispatchDragEvent", { type, ...point, data });
        }
        await waitFor(async () => (await snapshot()).references[0] === path, "the attachment chip");
      }

      async function pressEnter() {
        await click("#composer-input");
        await waitFor(() => evaluate("document.activeElement?.id === 'composer-input' && document.hasFocus()"), "composer focus before Enter");
        await evaluate(`(() => {
          const input = document.querySelector('#composer-input');
          delete input.dataset.qaEnter;
          input.addEventListener('keyup', event => {
            if (event.key === 'Enter' && event.isTrusted) input.dataset.qaEnter = 'true';
          }, { once: true });
        })()`);
        contents.sendInputEvent({ type: "keyDown", keyCode: "Enter" });
        contents.sendInputEvent({ type: "keyUp", keyCode: "Enter" });
        await waitFor(() => evaluate("document.querySelector('#composer-input').dataset.qaEnter === 'true'"), "trusted Enter");
      }

      await waitFor(async () => {
        const info = await snapshot();
        return info.width === 1920 && info.height === 1080;
      }, "the 1920×1080 viewport");
      await click("#session-list .session-item", sideTitle);
      await waitFor(async () => (await snapshot()).selected === sideTitle, "the non-main session");
      await typeDraft(draft);
      await dropAttachment(fixturePath);
      report.before = await snapshot();
      assert.deepEqual(report.before.references, [fixturePath]);
      await capture("before", report.before);

      async function switchLocale() {
        const old = (await snapshot()).lang;
        assert.ok(["zh-CN", "en"].includes(old));
        await click("#language-toggle");
        return waitFor(async () => {
          const next = await snapshot();
          return next.lang === (old === "en" ? "zh-CN" : "en") && next.ready === "true" && next.connected ? next : null;
        }, "the replacement language and the ready workspace");
      }
      report.after = await switchLocale();
      await capture("after", report.after);
      assert.deepEqual(observed, [], "A language change automatically submitted a draft");
      if (mode === "baseline") {
        assert.equal(report.after.draft, "");
        assert.deepEqual(report.after.references, []);
        await pressEnter();
        await delay(350);
        assert.deepEqual(observed, [], "The empty composer dispatched a prompt");
      } else {
        for (const state of [report.after, await switchLocale()]) {
          assert.equal(state.selected, sideTitle, "Reload changed the owner of the draft");
          assert.equal(state.draft, draft);
          assert.deepEqual(state.references, [fixturePath]);
        }
        assert.deepEqual(observed, []);
        await pressEnter();
        await waitFor(() => evaluate("document.body.textContent.includes(" + JSON.stringify(answer) + ")"), "the real model reply");
        assert.equal(observed.length, 1);
        assert.equal(observed[0].sessionId, side);
        assert.equal(observed[0].text, draft + "\n\n@" + JSON.stringify(fixturePath));
        await waitFor(async () => (await snapshot()).draft === "", "the first sent draft cleared");

        await typeDraft(secondDraft);
        await dropAttachment(secondFixturePath);
        const restored = await switchLocale();
        report.followUp = { restored };
        assert.equal(restored.selected, sideTitle);
        assert.equal(restored.draft, secondDraft);
        assert.deepEqual(restored.references, [secondFixturePath]);

        await click("#session-list .session-item", mainTitle);
        await waitFor(async () => (await snapshot()).selected === mainTitle, "main selected");
        report.followUp.main = await snapshot();
        assert.equal(report.followUp.main.draft, "", "The side draft appeared in main");
        assert.deepEqual(report.followUp.main.references, [], "The side attachment appeared in main");
        await pressEnter();
        await delay(350);
        assert.equal(observed.length, 1, "The empty main composer dispatched another prompt");

        await click("#session-list .session-item", sideTitle);
        await waitFor(async () => (await snapshot()).selected === sideTitle, "original side selected again");
        report.followUp.returned = await snapshot();
        assert.equal(report.followUp.returned.draft, secondDraft);
        assert.deepEqual(report.followUp.returned.references, [secondFixturePath]);
        assert.equal(observed.length, 1, "Returning to the side automatically sent the second draft");
        await capture("returned-side", report.followUp.returned);
      }
      report.status = "pass";
    } catch (error) {
      console.error(error);
      report.status = "fail";
      report.error = error.stack;
      startup.appReadyOnFailure = app.isReady();
      startup.windowsOnFailure = BrowserWindow.getAllWindows().map((current) => ({
        visible: current.isVisible(), url: current.webContents.getURL(),
      }));
      if (window && !window.isDestroyed()) {
        try { await writeFile(join(evidence, "failure.png"), (await window.webContents.capturePage()).toPNG()); } catch {}
      }
    } finally {
      if (window?.webContents.debugger.isAttached()) window.webContents.debugger.detach();
      await record(join(evidence, "gui.json"), report);
      app.exit(report.status === "pass" ? 0 : 1);
    }
  }
}

if (process.versions.electron) await desktop();
else await shell();
