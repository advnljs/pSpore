import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, openSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, release, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

assert.equal(process.platform, "win32", "Run the smoke on Windows.");
assert.equal(process.arch, "x64", "The packaged runtime must be x64.");
assert.match(process.version, /^v24\./);
const exec = promisify(execFile);
const args = process.argv.slice(2);
const bundle = resolve(args[0] && !args[0].startsWith("--") ? args.shift() : join(import.meta.dirname, "../.."));
const cliOnly = args.includes("--cli-only");
if (cliOnly) args.splice(args.indexOf("--cli-only"), 1);
assert.ok(args.length === 0 || (args.length === 2 && args[0] === "--output"), "Expected [package directory] [--cli-only] [--output directory].");
const output = resolve(args[1] ?? tmpdir());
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

async function cli(args, alias = "pspore.cmd") {
  const command = `""%PSPORE_SMOKE_LAUNCHER%" --home "%PSPORE_SMOKE_HOME%" ${args}"`;
  const result = await exec(join(system32, "cmd.exe"), ["/d", "/s", "/c", command], {
    cwd: bundle,
    env: { ...environment, PSPORE_SMOKE_LAUNCHER: join(bundle, alias), PSPORE_SMOKE_HOME: home },
    windowsHide: true, windowsVerbatimArguments: true, timeout: 45_000,
  });
  return result.stdout.trim();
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

function launchDesktop() {
  const log = openSync(join(results, "windows-desktop.log"), "w");
  try {
    return spawn(join(bundle, "pSpore.exe"), [
      "--home", home, "--smoke-dir", results, "--force-device-scale-factor=1", "--enable-logging=stderr",
    ], { cwd: bundle, env: environment, stdio: ["ignore", log, log] });
  } finally {
    closeSync(log);
  }
}

async function waitForDesktopReady(desktopExit) {
  const deadline = Date.now() + 60_000;
  const path = join(results, "windows-ready.json");
  while (Date.now() < deadline) {
    try {
      return JSON.parse(await readFile(path, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
    }
    const earlyExit = await Promise.race([desktopExit, delay(150, undefined, { ref: false })]);
    if (earlyExit) throw new Error(`Packaged desktop exited before connecting: ${JSON.stringify(earlyExit)}`);
  }
  throw new Error("Timed out waiting for the packaged desktop to connect to the Agent.");
}

let stopped = false;
let desktop;
try {
  const sig = await cli("version");
  assert.match(sig, /^pSpore \d+\.\d+\.\d+/);
  assert.equal(await cli("version", "p-spore.cmd"), sig);
  // Establish the private ACL before Electron creates its isolated profile below this home.
  await cli("init");
  // Session creation needs a model configuration. The smoke never submits a prompt.
  await cli("config set custom-openai portable-acceptance http://127.0.0.1:1/v1 chat off");
  let instance;
  let desktopExit;
  if (!cliOnly) {
    desktop = launchDesktop();
    desktopExit = new Promise((resolveExit) => {
      desktop.once("error", (error) => resolveExit({ error: error.message }));
      desktop.once("exit", (code, signal) => resolveExit({ code, signal }));
    });
    ({ instance } = await waitForDesktopReady(desktopExit));
    assert.equal(runningInstance(await cli("status")), instance);
  }
  await startTwice();
  instance ??= runningInstance(await cli("status"));
  assert.equal(runningInstance(await cli("status")), instance);

  assert.match(await cli('session new "Portable package smoke"'), /Portable package smoke$/);
  assert.ok(JSON.parse(await cli("sessions")).some((session) => session.title === "Portable package smoke"));
  let desktopReport;
  if (desktopExit) {
    const exited = await Promise.race([desktopExit, delay(55_000, undefined, { ref: false })]);
    assert.equal(exited?.code, 0, `Desktop did not complete the GUI checks: ${JSON.stringify(exited)}`);
    desktopReport = JSON.parse(await readFile(join(results, "windows-desktop.json"), "utf8"));
    assert.equal(desktopReport.instance, instance);
    for (const image of Object.values(desktopReport.images)) assert.deepEqual(image, { width: 1920, height: 1080 });
  }
  assert.equal(runningInstance(await cli("status")), instance);

  await cli("service stop");
  assert.match(await cli("service status"), /^Active: no\r?$/m);
  await assert.rejects(cli("status"));
  await startTwice();
  const restartedInstance = runningInstance(await cli("status"));
  assert.notEqual(restartedInstance, instance);
  assert.ok(JSON.parse(await cli("sessions")).some((session) => session.title === "Portable package smoke"));
  await cli("service stop");
  assert.match(await cli("service status"), /^Active: no\r?$/m);
  stopped = true;
  await writeFile(join(results, "windows-package.json"), `${JSON.stringify({
    version: sig.split("\n")[0], windowsBuild: release(), embeddedNode: process.version,
    mode: cliOnly ? "cli-only" : "desktop-and-cli", sameAgent: true, concurrentStart: true, sessionPersisted: true,
    gracefulStop: true, ...(desktopReport ? { daemonSurvivesDesktopExit: true, desktop: desktopReport } : {}),
  }, null, 2)}\n`);
  console.log(cliOnly ? "Packaged CLI aliases and Agent passed." : "Packaged desktop, aliases and shared Agent passed.");
} finally {
  if (desktop && desktop.exitCode === null && desktop.signalCode === null) desktop.kill();
  if (!stopped) {
    const log = await cli("service logs").catch((error) => error.stderr || error.message);
    await writeFile(join(results, "windows-agent.log"), log);
    stopped = await cli("service stop").then(() => true, () => false);
  }
  if (stopped) await rm(home, { recursive: true, force: true, maxRetries: 4 });
}
