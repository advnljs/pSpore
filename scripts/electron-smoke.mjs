import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { access, cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const cli = join(root, "dist", "cli", "main.js");
const desktop = join(root, "dist", "desktop", "main.js");
const require = createRequire(import.meta.url);
const electron = require("electron");
if (typeof electron !== "string") throw new Error("Could not resolve the local Electron executable");
// The checks read Chinese interface text, so the interface language is pinned
// rather than taken from whatever locale the machine running them has.
const electronFlags = [
  "--lang=zh-CN",
  ...(process.env["PSPORE_ELECTRON_NO_SANDBOX"] === "1" ? ["--no-sandbox", "--disable-dev-shm-usage"] : []),
];
const electronTimeoutMs = parseSmokeTimeout(process.env["PSPORE_ELECTRON_SMOKE_TIMEOUT_MS"]);

const temporaryHome = await mkdtemp(join(tmpdir(), "pspore-electron-smoke-"));
const outputDirectory = join(temporaryHome, "smoke");
const ownedHome = await mkdtemp(join(tmpdir(), "pspore-electron-owned-smoke-"));
const ownedOutputDirectory = join(ownedHome, "smoke");
let daemon;
let daemonExit;
let succeeded = false;

try {
  await verifyEarlyStartup();
  await verifyEarlyDraft();
  await seedWorkspaceSkills(temporaryHome);
  await seedWorkspaceSkills(ownedHome);
  await seedArticle(temporaryHome);
  await seedArticle(ownedHome);
  await run(process.execPath, [cli, "--home", temporaryHome, "init"]);
  daemon = spawn(process.execPath, [cli, "--home", temporaryHome, "daemon"], {
    cwd: root,
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  daemonExit = collectExit(daemon);
  await waitForDaemon(temporaryHome, daemonExit);
  await run(
    "xvfb-run",
    [
      "-a",
      "-s",
      "-screen 0 2048x1200x24",
      electron,
      ...electronFlags,
      desktop,
      "--home",
      temporaryHome,
      "--smoke-dir",
      outputDirectory,
      "--smoke-fixture",
    ],
    electronTimeoutMs,
  );
  const report = JSON.parse(await readFile(join(outputDirectory, "desktop-security.json"), "utf8"));
  await verifyStartup(outputDirectory);
  if (report?.probe?.viewport?.width !== 1_920 || report?.probe?.viewport?.height !== 1_080) {
    throw new Error("Electron smoke report did not contain the 1920x1080 viewport");
  }
  if (report?.daemonOwnership !== "external") {
    throw new Error("Electron did not reuse the externally started daemon");
  }
  await run(
    "xvfb-run",
    [
      "-a",
      "-s",
      "-screen 0 2048x1200x24",
      electron,
      ...electronFlags,
      desktop,
      "--home",
      ownedHome,
      "--smoke-dir",
      ownedOutputDirectory,
      "--smoke-fixture",
    ],
    electronTimeoutMs,
  );
  const ownedReport = JSON.parse(await readFile(join(ownedOutputDirectory, "desktop-security.json"), "utf8"));
  await verifyStartup(ownedOutputDirectory);
  if (ownedReport?.daemonOwnership !== "owned" || ownedReport?.connection?.phase !== "connected") {
    throw new Error("Electron did not initialize and own its desktop daemon");
  }
  if (await exists(join(ownedHome, "run", "daemon.sock")) || await exists(join(ownedHome, "run", "endpoint.json"))) {
    throw new Error("Electron-owned daemon did not clean up its runtime files on exit");
  }
  await run("xvfb-run", [
    "-a", "-s", "-screen 0 2048x1200x24", process.execPath,
    join(root, "test", "desktop", "task-controls.mjs"), "--compiled-dir", join(root, "dist"),
  ], electronTimeoutMs);
  await run("xvfb-run", [
    "-a", "-s", "-screen 0 2048x1200x24", process.execPath,
    join(root, "test", "desktop", "child-sessions.mjs"), "--compiled-dir", join(root, "dist"),
  ], electronTimeoutMs);
  process.stdout.write(
    `Electron 43 smoke passed: 1920x1080, 1440x900 and 1180x720 desktop layouts, clickable assistant file/directory paths, path-only drop references, dark/light themes, settings, typography, the document panel with its version diff, four exports and a draggable split that survives reopen and window resize, owned/external daemon, reconnect, IPC allowlist, child task records and session switching verified.\n`,
  );
  succeeded = true;
} finally {
  if (daemon && daemon.exitCode === null && daemon.signalCode === null) {
    daemon.kill("SIGTERM");
    if (daemonExit) await Promise.race([daemonExit.promise, delay(5_000)]);
    if (daemon.exitCode === null && daemon.signalCode === null) daemon.kill("SIGKILL");
  }
  if (succeeded && process.env["PSPORE_KEEP_SMOKE"] !== "1") {
    await rm(temporaryHome, { recursive: true });
    await rm(ownedHome, { recursive: true });
  }
  else if (!succeeded || process.env["PSPORE_KEEP_SMOKE"] === "1") {
    const externalFiles = await listEntries(outputDirectory);
    const ownedFiles = await listEntries(ownedOutputDirectory);
    process.stderr.write(
      `Electron smoke artifacts retained at ${temporaryHome} and ${ownedHome}; external output: ${externalFiles}; owned output: ${ownedFiles}\n`,
    );
  }
}

// Run the real entry with only its splash dependencies present. The replacement
// application asserts at module evaluation time, so moving a heavy import back
// ahead of the splash fails before it can silently regress launch feedback.
async function verifyEarlyStartup() {
  const isolated = join(temporaryHome, "early-startup");
  const output = join(isolated, "smoke");
  await mkdir(isolated, { recursive: true });
  await writeFile(join(isolated, "package.json"), JSON.stringify({ type: "module" }));
  for (const name of ["main.js", "main-i18n.js", "i18n.js", "upgrade-quit.js", "native-startup.js", "security.js", "window-security.js", "renderer-diagnostics.js", "assets", "splash"]) {
    await cp(join(root, "dist/desktop", name), join(isolated, name), { recursive: true });
  }
  await writeFile(join(isolated, "application.js"), `
    import assert from "node:assert/strict";
    import { app, BrowserWindow } from "electron";
    const windows = BrowserWindow.getAllWindows();
    assert.equal(windows.length, 1, "loading must exist before application import");
    assert.ok(windows[0].isVisible(), "loading must be visible before application import");
    assert.equal(await windows[0].webContents.executeJavaScript(
      "document.documentElement.dataset.ready"), "true");
    export function requestShutdown(code) { app.exit(code); }
    export async function startDesktop(_options, startup) {
      await startup.setMessage("启动顺序已验证");
      startup.close();
      app.exit(0);
    }
  `);
  await run("xvfb-run", ["-a", "-s", "-screen 0 1920x1080x24", electron,
    ...electronFlags, join(isolated, "main.js"), "--smoke-dir", output], electronTimeoutMs);
  await verifyStartup(output);
  process.stdout.write("Early startup passed: the painted loading window precedes application module evaluation.\n");
}

// Keep the production window, renderer and IPC. Only the isolated copy's
// service adapter is replaced, so the test can type before starting its Agent.
async function verifyEarlyDraft() {
  const isolated = join(temporaryHome, "early-draft");
  const dist = join(isolated, "dist");
  const profile = join(isolated, "profile");
  await mkdir(profile, { recursive: true });
  await cp(join(root, "dist"), dist, { recursive: true });
  await symlink(join(root, "node_modules"), join(isolated, "node_modules"), "dir");
  await writeFile(join(isolated, "package.json"), JSON.stringify({ type: "module" }));
  await writeFile(join(isolated, "probe.js"), `
    import { join } from "node:path";
    import { ipcMain } from "electron";
    import { DESKTOP_ATTACH_CHANNEL, DESKTOP_DISPATCH_CHANNEL, DESKTOP_LANGUAGE_RELOAD_CHANNEL } from "./dist/desktop/ipc-contract.js";
    const handle = ipcMain.handle.bind(ipcMain);
    globalThis.earlyDraftPrompts = 0;
    globalThis.earlyDraftReloads = 0;
    ipcMain.handle = (channel, handler) => handle(channel, (event, ...args) => {
      if (channel === DESKTOP_DISPATCH_CHANNEL && args[0]?.action === "prompt") globalThis.earlyDraftPrompts++;
      if (channel === DESKTOP_LANGUAGE_RELOAD_CHANNEL) globalThis.earlyDraftReloads++;
      if (channel === DESKTOP_ATTACH_CHANNEL) return [{ path: join(import.meta.dirname, "draft-file.txt"), kind: "file" }];
      return handler(event, ...args);
    });
    await import("./dist/desktop/main.js");
  `);
  await writeFile(join(dist, "service/user-service.js"), `
    import assert from "node:assert/strict";
    import { writeFile } from "node:fs/promises";
    import { app, BrowserWindow } from "electron";
    import { DaemonSupervisor } from "../daemon/supervisor.js";
    import { waitForRenderer } from "../desktop/renderer-diagnostics.js";

    const draft = "Draft before the local Agent starts";
    const value = "document.querySelector('#composer-input').value";
    function focusComposer() {
      const input = document.querySelector("#composer-input");
      const send = document.querySelector("#send-button");
      if (!input || !input.getClientRects().length || input.disabled || input.readOnly || !send?.disabled) return false;
      input.focus();
      input.addEventListener("keyup", event => {
        if (event.key === "Enter" && event.isTrusted) input.dataset.probeEnter = "true";
      }, { once: true });
      return document.activeElement === input;
    }
    export function createUserService(home) {
      const agent = new DaemonSupervisor({ home });
      async function finish(code) {
        try { await agent.stop(); } finally { app.exit(code); }
      }
      async function fail(error) {
        console.error(error);
        await finish(1);
      }
      return { async ensureRunning() {
        try {
          const target = BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().endsWith("/renderer/index.html"));
          assert.ok(target?.isVisible(), "The workspace must be visible before starting the Agent");
          target.focus();
          const contents = target.webContents;
          contents.focus();
          const progress = "document.querySelector('#connection-progress')";
          await waitForRenderer(target, progress + ".getBoundingClientRect().width > 0", 5_000);
          assert.equal(await contents.executeJavaScript(progress + ".getAttribute('role')"), "progressbar");
          assert.equal(await contents.executeJavaScript(progress + ".getAttribute('aria-valuenow')"), null);
          await waitForRenderer(target, "getComputedStyle(document.querySelector('#composer-input')).visibility === 'visible'", 5_000);
          assert.ok(await contents.executeJavaScript("(" + focusComposer + ")()"),
            "The visible composer must accept a draft while Send is disabled");
          await contents.insertText(draft);
          assert.equal(await contents.executeJavaScript(value), draft);
          contents.sendInputEvent({ type: "keyDown", keyCode: "Enter" });
          contents.sendInputEvent({ type: "keyUp", keyCode: "Enter" });
          await waitForRenderer(target, "document.querySelector('#composer-input').dataset.probeEnter === 'true'", 5_000);
          assert.equal(await contents.executeJavaScript(value), draft);
          assert.equal(globalThis.earlyDraftPrompts, 0, "Early Enter must not submit a prompt");

          await contents.executeJavaScript("document.querySelector('#attach-file-button').click()");
          const attachment = "document.querySelector('.composer-reference-path')?.title";
          await waitForRenderer(target, attachment + "?.endsWith('/draft-file.txt')", 5_000);
          const referencePath = await contents.executeJavaScript(attachment);
          const originalLanguage = await contents.executeJavaScript("document.documentElement.lang");
          const nextLanguage = originalLanguage === "en" ? "zh-CN" : "en";
          const loaded = new Promise((resolve) => contents.once("did-finish-load", resolve));
          await contents.executeJavaScript("(" + (() => {
            document.querySelector('#composer-input').setSelectionRange(2, 8, 'backward');
            const languageButton = document.querySelector('#language-toggle');
            languageButton.click();
            languageButton.click();
          }).toString() + ")()");
          await loaded;
          await waitForRenderer(target, "document.documentElement.lang === " + JSON.stringify(nextLanguage)
            + " && document.documentElement.dataset.ready === 'true'", 5_000);
          assert.deepEqual(await contents.executeJavaScript("(" + (() => {
              const input = document.querySelector('#composer-input');
              return [input.value, input.selectionStart, input.selectionEnd, input.selectionDirection,
                      document.querySelector('.composer-reference-path')?.title,
                      document.querySelector('#send-button').disabled];
          }).toString() + ")()"), [draft, 2, 8, "backward", referencePath, true]);
          assert.equal(globalThis.earlyDraftReloads, 1, "Rapid clicks should request only one language reload");
          assert.equal(globalThis.earlyDraftPrompts, 0, "Changing language while offline must not submit a prompt");
          await contents.executeJavaScript("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
          assert.equal(await contents.executeJavaScript("document.activeElement?.id"), "composer-input");
          await contents.insertText("edited");
          const editedDraft = draft.slice(0, 2) + "edited" + draft.slice(8);
          assert.equal(await contents.executeJavaScript(value), editedDraft, "Typing should replace the restored selection");

          await agent.start();
          void (async () => {
            await waitForRenderer(target, "document.querySelector('.connection-badge').classList.contains('connected')", 15_000);
            assert.equal(await contents.executeJavaScript(progress + ".hidden"), true);
            assert.equal(await contents.executeJavaScript(value), editedDraft);
            assert.equal(globalThis.earlyDraftPrompts, 0, "Connecting must not send the saved draft");
            await contents.executeJavaScript("document.querySelector('#composer-input').value = ''");
            await writeFile(new URL("../../draft-verified", import.meta.url), "ok");
            await finish(0);
          })().catch(fail);
          return { active: true };
        } catch (error) {
          await fail(error);
          throw error;
        }
      } };
    }
  `);
  const result = await run("xvfb-run", ["-a", "-s", "-screen 0 1920x1080x24", electron, ...electronFlags, join(isolated, "probe.js"),
    "--home", join(isolated, "home"), "--user-data-dir=" + profile], electronTimeoutMs);
  if (!await exists(join(isolated, "draft-verified"))) {
    throw new Error("Electron exited before checking the early draft: " + (result.stderr || result.stdout).trim());
  }
  process.stdout.write("Early draft passed: the visible workspace accepts typing, does not send early, and preserves the draft on connection.\n");
}

async function verifyStartup(directory) {
  const startup = JSON.parse(await readFile(join(directory, "desktop-startup.json"), "utf8"));
  if (!startup.visible || startup.mainCreated || !startup.probe.iconLoaded || startup.probe.overflow
    || startup.probe.width !== 512 || startup.probe.height !== 332
    || startup.probe.node !== "undefined" || startup.probe.preload !== "undefined") {
    throw new Error(`Invalid startup window: ${JSON.stringify(startup)}`);
  }
}

/**
 * Skills a user would drop into the workspace by hand: one loadable (its
 * description is not valid YAML, as hand-written Chinese frontmatter often is)
 * and one with sub-documents but no SKILL.md, which must be explained.
 */
async function seedWorkspaceSkills(home) {
  const skills = join(home, "workspace", "skills");
  await mkdir(join(skills, "smoke-mail"), { recursive: true, mode: 0o700 });
  await writeFile(join(skills, "smoke-mail", "SKILL.md"), "---\nname: smoke-mail\ndescription: 邮件: 发送与读取\n---\n\n# smoke-mail\n");
  await mkdir(join(skills, "smoke-draft"), { recursive: true, mode: 0o700 });
  await writeFile(join(skills, "smoke-draft", "SKILL_DRAFT.md"), "# draft\n");
}

/**
 * A two-version article owned by the fixture session, so the document panel has
 * something real to render: the store is on disk and the panel reads it through
 * the daemon, which no synthetic renderer state can stand in for.
 */
async function seedArticle(home) {
  const id = "art_5c0de0000001";
  const directory = join(home, "workspace", "articles", id);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const first = [
    "# 季度复盘",
    "",
    "## 一、结论",
    "",
    "营收同比增长 **23.4%**。",
    "",
    "- 华东区拉动",
    "  - 新增两个服务点",
    "- SaaS 订阅续约",
    "",
    "这一段在下一版会被删掉。",
    "",
  ].join("\n");
  const second = [
    "# 季度复盘",
    "",
    "## 一、结论",
    "",
    "营收同比增长 **31.8%**。",
    "",
    "- 华东区拉动",
    "  - 新增两个服务点",
    "- SaaS 订阅续约",
    "",
    "## 二、下季度动作",
    "",
    "1. 控制获客成本",
    "2. 提升续费率",
    "",
  ].join("\n");
  const now = "2026-09-22T02:00:00.000Z";
  const version = (number, content) => ({
    version: number,
    createdAt: now,
    chars: content.length,
    sha256: createHash("sha256").update(content, "utf8").digest("hex"),
  });
  await writeFile(join(directory, "v0001.md"), first, { mode: 0o600 });
  await writeFile(join(directory, "v0002.md"), second, { mode: 0o600 });
  await writeFile(join(directory, "current.md"), second, { mode: 0o600 });
  await writeFile(
    join(directory, "meta.json"),
    JSON.stringify({
      id,
      title: "季度复盘",
      sessionId: "main",
      createdAt: now,
      updatedAt: now,
      versions: [version(1, first), version(2, second)],
    }),
    { mode: 0o600 },
  );
}

async function waitForDaemon(home, daemonExit) {
  const endpoint = join(home, "run", "endpoint.json");
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (await exists(endpoint)) {
      try {
        const value = JSON.parse(await readFile(endpoint, "utf8"));
        if (value?.version === 1 && (value?.state === "ready" || value?.state === "degraded")) return;
      } catch {
        // Atomic endpoint publication can be retried until the complete JSON is visible.
      }
    }
    if (daemonExit.settled) throw new Error(`Daemon exited before Electron smoke startup: ${daemonExit.output()}`);
    await delay(50);
  }
  throw new Error("Timed out waiting for the pSpore daemon");
}

function collectExit(child) {
  let stdout = "";
  let stderr = "";
  let settled = false;
  child.stdout?.on("data", (chunk) => {
    stdout = boundedAppend(stdout, chunk.toString());
  });
  child.stderr?.on("data", (chunk) => {
    stderr = boundedAppend(stderr, chunk.toString());
  });
  const promise = new Promise((resolve, reject) => {
    child.once("error", (error) => {
      settled = true;
      reject(error);
    });
    child.once("exit", (code, signal) => {
      settled = true;
      resolve({ code, signal, stdout, stderr });
    });
  });
  return {
    promise,
    get settled() {
      return settled;
    },
    output: () => `${stdout}${stderr}`.trim(),
  };
}

async function run(command, args, timeoutMs = 15_000) {
  const child = spawn(command, args, { cwd: root, env: process.env, stdio: ["ignore", "pipe", "pipe"] });
  const exit = collectExit(child);
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      child.kill("SIGTERM");
      const output = exit.output();
      reject(new Error(`${command} timed out after ${timeoutMs}ms${output ? `: ${output}` : ""}`));
    }, timeoutMs);
  });
  try {
    const result = await Promise.race([exit.promise, timeout]);
    if (result.code !== 0) {
      throw new Error(`${command} exited ${result.code ?? result.signal}: ${(result.stderr || result.stdout).trim()}`);
    }
    return result;
  } finally {
    clearTimeout(timer);
  }
}

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function listEntries(path) {
  try {
    const entries = (await readdir(path)).sort();
    return entries.length > 0 ? entries.join(", ") : "(empty)";
  } catch (error) {
    return `(unavailable: ${error instanceof Error ? error.message : String(error)})`;
  }
}

function boundedAppend(previous, next) {
  const combined = previous + next;
  return combined.length > 32_000 ? combined.slice(-32_000) : combined;
}

function parseSmokeTimeout(value) {
  if (value === undefined) return 60_000;
  if (!/^\d+$/.test(value)) throw new Error("PSPORE_ELECTRON_SMOKE_TIMEOUT_MS must be an integer");
  const milliseconds = Number(value);
  if (milliseconds < 60_000 || milliseconds > 300_000) {
    throw new Error("PSPORE_ELECTRON_SMOKE_TIMEOUT_MS must be between 60000 and 300000");
  }
  return milliseconds;
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
