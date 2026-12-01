import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, openSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { homedir, release, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs, promisify } from "node:util";

assert.equal(process.platform, "win32", "Run the smoke on Windows.");
assert.equal(process.arch, "x64", "The packaged runtime must be x64.");
assert.match(process.version, /^v24\./);
const exec = promisify(execFile);
const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  "cli-only": { type: "boolean", default: false },
  output: { type: "string" },
  "timeout-scale": { type: "string", default: process.env.PSPORE_WINDOWS_SMOKE_TIMEOUT_SCALE ?? "1" },
} });
assert.ok(positionals.length <= 1, "Expected at most one package directory.");
assert.match(values["timeout-scale"], /^(?:[1-9]|10)$/, "--timeout-scale must be an integer from 1 to 10.");
const timeoutScale = Number(values["timeout-scale"]);
const bundle = resolve(positionals[0] ?? join(import.meta.dirname, "../.."));
const cliOnly = values["cli-only"];
const output = resolve(values.output ?? tmpdir());
await mkdir(output, { recursive: true });
const results = await mkdtemp(join(output, "pspore-windows-smoke-"));
const home = join(homedir(), `.pspore-windows-smoke-${randomUUID()}`);
const system = process.env.SystemRoot ?? "C:\\Windows";
const system32 = join(system, "System32");
const environment = { ...process.env };
for (const key of Object.keys(environment)) {
  if (/^(?:path|node_options|node_path|electron_run_as_node|pspore_home)$/i.test(key)) delete environment[key];
}
environment.Path = [system32, system, join(system32, "WindowsPowerShell", "v1.0")].join(";");
console.log(`Windows evidence directory: ${results}`);
console.log(`Windows smoke timeout scale: ${timeoutScale}x`);

const steps = [];
async function step(label, work) {
  const result = { label };
  steps.push(result);
  const name = `[#${steps.length}] ${label}`;
  const started = performance.now();
  console.log(`[${new Date().toISOString()}] START ${name}`);
  try {
    const value = await work();
    result.elapsedMs = Math.round(performance.now() - started);
    console.log(`[${new Date().toISOString()}] DONE ${name} (${result.elapsedMs} ms)`);
    return value;
  } catch (error) {
    console.error(`[${new Date().toISOString()}] FAILED ${name} (${Math.round(performance.now() - started)} ms)`);
    throw error;
  }
}

async function cli(args, { alias = "pspore.cmd", expectedError } = {}) {
  const timeout = 45_000 * timeoutScale;
  return step(`${alias} ${args}${expectedError ? " (expect stopped)" : ""}, timeout ${timeout} ms`, async () => {
    const command = `""%PSPORE_SMOKE_LAUNCHER%" --home "%PSPORE_SMOKE_HOME%" ${args}"`;
    const invoke = () => exec(join(system32, "cmd.exe"), ["/d", "/s", "/c", command], {
      cwd: bundle,
      env: { ...environment, PSPORE_SMOKE_LAUNCHER: join(bundle, alias), PSPORE_SMOKE_HOME: home },
      windowsHide: true, windowsVerbatimArguments: true, timeout,
    });
    if (expectedError) {
      await assert.rejects(invoke(), (error) => error.code === 1 && expectedError.test(error.stderr));
      return "";
    }
    return (await invoke()).stdout.trim();
  });
}

function runningInstance(status) {
  assert.match(status, /^Daemon: (?:ready|degraded)\r?$/m);
  const instance = /^Instance: (\S+)\r?$/m.exec(status)?.[1];
  assert.ok(instance && instance !== "unknown", status);
  return instance;
}

async function startTwice() {
  const starts = await Promise.allSettled([cli("service start"), cli("service start")]);
  for (const start of starts) {
    if (start.status === "rejected") throw start.reason;
    assert.match(start.value, /^Active: yes\r?$/m);
  }
}

async function checkShortcut() {
  const desktop = await mkdtemp(join(results, "测试桌面 & ! "));
  const shortcut = join(desktop, "pSpore.lnk");
  const timeout = 30_000 * timeoutScale;
  function runLauncher(name) {
    return exec(join(system32, "cmd.exe"), ["/d", "/v:off", "/s", "/c", '""%PSPORE_SMOKE_SHORTCUT_LAUNCHER%""'], {
      cwd: desktop,
      env: {
        ...environment,
        PSPORE_SMOKE_SHORTCUT_LAUNCHER: join(bundle, name),
        PSPORE_WINDOWS_SHORTCUT_SMOKE_DESKTOP: desktop,
      },
      windowsHide: true, windowsVerbatimArguments: true, timeout,
    });
  }
  async function inspectLink(edit = "", editEnvironment = {}) {
    const file = await stat(shortcut);
    assert.ok(file.isFile() && file.size > 0, "The launcher must produce a nonempty .lnk file.");
    // Independently read Windows Shell Link fields with the built-in COM object.
    const script = `
      $ErrorActionPreference = 'Stop'
      [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
      $link = (New-Object -ComObject WScript.Shell).CreateShortcut($env:PSPORE_SMOKE_LINK)
      ${edit}
      @{
        TargetPath = $link.TargetPath
        WorkingDirectory = $link.WorkingDirectory
        IconLocation = $link.IconLocation
        Arguments = $link.Arguments
      } | ConvertTo-Json -Compress
    `;
    const { stdout } = await exec(join(system32, "WindowsPowerShell", "v1.0", "powershell.exe"), [
      "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64"),
    ], { env: { ...environment, PSPORE_SMOKE_LINK: shortcut, ...editEnvironment }, windowsHide: true, timeout });
    return JSON.parse(stdout);
  }
  try {
    await runLauncher("创建桌面快捷方式.cmd");
    const properties = await inspectLink();
    assert.equal(properties.TargetPath.toLowerCase(), join(bundle, "pSpore.exe").toLowerCase());
    assert.equal(properties.WorkingDirectory.toLowerCase(), bundle.toLowerCase());
    assert.equal(properties.IconLocation.replace(/,\s*0$/, ",0").toLowerCase(), `${join(bundle, "resources", "pSpore.ico")},0`.toLowerCase());
    assert.equal(properties.Arguments, "");

    // Give the existing link an obsolete installation path and obsolete arguments.
    const oldBundle = join(desktop, "旧位置");
    await mkdir(oldBundle);
    await writeFile(join(oldBundle, "pSpore.exe"), "Shortcut target fixture, never run\n");
    const staleProperties = await inspectLink(`
      $link.TargetPath = Join-Path $env:PSPORE_SMOKE_OLD_BUNDLE 'pSpore.exe'
      $link.WorkingDirectory = $env:PSPORE_SMOKE_OLD_BUNDLE
      $link.IconLocation = (Join-Path $env:PSPORE_SMOKE_OLD_BUNDLE 'pSpore.ico') + ',0'
      $link.Arguments = '--obsolete'
      $link.Save()
    `, { PSPORE_SMOKE_OLD_BUNDLE: oldBundle });
    assert.equal(staleProperties.TargetPath.toLowerCase(), join(oldBundle, "pSpore.exe").toLowerCase());
    assert.equal(staleProperties.Arguments, "--obsolete");
    await rm(oldBundle, { recursive: true });
    await runLauncher("Create Desktop Shortcut.cmd");
    assert.deepEqual(await inspectLink(), properties);
    assert.deepEqual(await readdir(desktop), ["pSpore.lnk"]);

    await inspectLink(`
      $link.TargetPath = $env:PSPORE_SMOKE_FOREIGN_TARGET
      $link.Description = 'Unrelated shortcut'
      $link.Save()
    `, { PSPORE_SMOKE_FOREIGN_TARGET: process.execPath });
    const foreignLink = await readFile(shortcut);
    await assert.rejects(runLauncher("创建桌面快捷方式.cmd"), { code: 1 });
    assert.deepEqual(await readFile(shortcut), foreignLink);
    const foreignFile = Buffer.from("An unrelated file named pSpore.lnk\n");
    await writeFile(shortcut, foreignFile);
    await assert.rejects(runLauncher("创建桌面快捷方式.cmd"), { code: 1 });
    assert.deepEqual(await readFile(shortcut), foreignFile);
    assert.deepEqual(await readdir(desktop), ["pSpore.lnk"]);
    return { created: true, refreshed: true, preservedUnrelatedItems: true };
  } finally {
    await rm(desktop, { recursive: true, force: true, maxRetries: 4 });
  }
}

function launchDesktop() {
  const log = openSync(join(results, "windows-desktop.log"), "w");
  try {
    return spawn(join(bundle, "pSpore.exe"), [
      "--home", home, "--smoke-dir", results, "--smoke-timeout-scale", String(timeoutScale),
      "--force-device-scale-factor=1", "--enable-logging=stderr",
    ], { cwd: bundle, env: environment, stdio: ["ignore", log, log] });
  } finally {
    closeSync(log);
  }
}

async function waitForDesktopReady(desktopExit, timeout) {
  const deadline = performance.now() + timeout;
  const path = join(results, "windows-ready.json");
  while (performance.now() < deadline) {
    try {
      return JSON.parse(await readFile(path, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
    }
    const earlyExit = await Promise.race([desktopExit, delay(150, undefined, { ref: false })]);
    if (earlyExit) throw new Error(`Packaged desktop exited before connecting: ${JSON.stringify(earlyExit)}`);
  }
  throw new Error(`Timed out after ${timeout} ms waiting for the packaged desktop to connect to the Agent. See windows-desktop.log.`);
}

let stopped = false;
let desktop;
let desktopExit;
let smokeFailed = false;
let report;
try {
  const sig = await cli("version");
  assert.match(sig, /^pSpore \d+\.\d+\.\d+/);
  assert.equal(await cli("version", { alias: "p-spore.cmd" }), sig);
  // Establish the private ACL before Electron creates its isolated profile below this home.
  await cli("init");
  // Session creation needs a model configuration. The smoke never submits a prompt.
  await cli("config set custom-openai portable-acceptance http://127.0.0.1:1/v1 chat off");
  let instance;
  if (!cliOnly) {
    desktop = launchDesktop();
    desktopExit = new Promise((resolveExit) => {
      desktop.once("error", (error) => resolveExit({ error: error.message }));
      desktop.once("exit", (code, signal) => resolveExit({ code, signal }));
    });
    const timeout = 60_000 * timeoutScale;
    ({ instance } = await step(`Wait for the desktop to connect (timeout ${timeout} ms)`, () => waitForDesktopReady(desktopExit, timeout)));
    // The renderer is waiting for this session. Let one CLI command consume its budget before issuing other checks.
    assert.match(await cli('session new "Portable package smoke"'), /Portable package smoke$/);
    assert.equal(runningInstance(await cli("status")), instance);
  }
  await startTwice();
  instance ??= runningInstance(await cli("status"));
  assert.equal(runningInstance(await cli("status")), instance);

  if (cliOnly) assert.match(await cli('session new "Portable package smoke"'), /Portable package smoke$/);
  assert.ok(JSON.parse(await cli("sessions")).some((session) => session.title === "Portable package smoke"));
  let desktopReport;
  if (desktopExit) {
    const timeout = 55_000 * timeoutScale;
    desktopReport = await step(`Verify desktop report and captures (timeout ${timeout} ms)`, async () => {
      const exited = await Promise.race([desktopExit, delay(timeout, undefined, { ref: false })]);
      if (!exited) throw new Error(`Timed out after ${timeout} ms waiting for the desktop checks. See windows-desktop.log.`);
      assert.equal(exited.code, 0, `Desktop did not complete the GUI checks: ${JSON.stringify(exited)}`);
      const report = JSON.parse(await readFile(join(results, "windows-desktop.json"), "utf8"));
      assert.equal(report.instance, instance);
      for (const image of Object.values(report.images)) assert.deepEqual(image, { width: 1920, height: 1080 });
      return report;
    });
  }
  assert.equal(runningInstance(await cli("status")), instance);

  await cli("service stop");
  assert.match(await cli("service status"), /^Active: no\r?$/m);
  await cli("status", { expectedError: /No service endpoint at / });
  await startTwice();
  const restartedInstance = runningInstance(await cli("status"));
  assert.notEqual(restartedInstance, instance);
  assert.ok(JSON.parse(await cli("sessions")).some((session) => session.title === "Portable package smoke"));
  await cli("service stop");
  assert.match(await cli("service status"), /^Active: no\r?$/m);
  stopped = true;
  const shortcutReport = cliOnly ? undefined : await step("Verify both desktop shortcut launchers", checkShortcut);
  report = {
    version: sig.split("\n")[0], windowsBuild: release(), embeddedNode: process.version, timeoutScale,
    instance, restartedInstance,
    mode: cliOnly ? "cli-only" : "desktop-and-cli", sameAgent: true, concurrentStart: true, sessionPersisted: true,
    gracefulStop: true, ...(desktopReport ? { daemonSurvivesDesktopExit: true, desktop: desktopReport } : {}),
    ...(shortcutReport ? { shortcut: shortcutReport } : {}),
  };
} catch (error) {
  smokeFailed = true;
  throw error;
} finally {
  const cleanupFailures = [];
  async function cleanup(label, work) {
    try {
      await work();
      return true;
    } catch (error) {
      cleanupFailures.push(error);
      console.error(`Cleanup failed for ${label}:`, error);
      return false;
    }
  }

  if (desktop && desktop.exitCode === null && desktop.signalCode === null) {
    await cleanup("the isolated desktop", () => step("Close the isolated desktop", async () => {
      desktop.kill();
      const exited = await Promise.race([desktopExit, delay(5_000 * timeoutScale, undefined, { ref: false })]);
      if (!exited) throw new Error("Timed out waiting for the isolated desktop to exit");
    }));
  }
  if (!stopped) {
    const log = await cli("service logs").catch((error) => error.stderr || error.message);
    await cleanup("the Agent log", () => writeFile(join(results, "windows-agent.log"), log));
    stopped = await cleanup("the isolated Agent", () => cli("service stop"));
  }
  if (stopped) {
    await cleanup("the isolated home", () =>
      step("Remove the isolated home", () => rm(home, { recursive: true, force: true, maxRetries: 4 })));
  }
  if (cleanupFailures.length > 0 && !smokeFailed) throw new AggregateError(cleanupFailures, "Windows smoke cleanup failed");
}

await writeFile(join(results, "windows-package.json"), `${JSON.stringify({ ...report, steps }, null, 2)}\n`);
console.log(cliOnly ? "Packaged CLI aliases and Agent passed." : "Packaged desktop, aliases and shared Agent passed.");
