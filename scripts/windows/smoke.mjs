import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, openSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { homedir, release, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";

assert.equal(process.platform, "win32", "Run the smoke on Windows.");
assert.equal(process.arch, "x64", "The packaged runtime must be x64.");
assert.match(process.version, /^v24\./);
const exec = promisify(execFile);
const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  "cli-only": { type: "boolean", default: false },
  "shortcut-only": { type: "boolean", default: false },
  output: { type: "string" },
  "timeout-scale": { type: "string", default: process.env.PSPORE_WINDOWS_SMOKE_TIMEOUT_SCALE ?? "1" },
} });
assert.ok(positionals.length <= 1, "Expected at most one package directory.");
assert.match(values["timeout-scale"], /^(?:[1-9]|10)$/, "--timeout-scale must be an integer from 1 to 10.");
const timeoutScale = Number(values["timeout-scale"]);
const bundle = resolve(positionals[0] ?? join(import.meta.dirname, "../.."));
const cliOnly = values["cli-only"];
const shortcutOnly = values["shortcut-only"];
assert.ok(!shortcutOnly || (!cliOnly && positionals.length === 0), "--shortcut-only builds its own fixture.");
const output = resolve(values.output ?? tmpdir());
await mkdir(output, { recursive: true });
const results = await mkdtemp(join(output, "pspore-windows-smoke-"));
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

function readShortcutIcon(bytes) {
  // MS-SHLLINK sections 2.1–2.4. Read the icon independently of the writer and
  // avoid the Explorer COM GetIconLocation method's by-reference string.
  const headerSize = 0x4c;
  assert.equal(bytes.readUInt32LE(0), headerSize, "Expected a Windows Shell Link header.");
  assert.equal(bytes.subarray(4, 20).toString("hex"), "0114020000000000c000000000000046");
  const flags = bytes.readUInt32LE(0x14);
  assert.ok(flags & 0x80, "The shortcut should use Unicode StringData.");
  let offset = headerSize;
  if (flags & 1) offset += 2 + bytes.readUInt16LE(offset); // LinkTargetIDList
  if (flags & 2) offset += bytes.readUInt32LE(offset); // LinkInfo
  for (const field of [4, 8, 16, 32, 64]) {
    if (!(flags & field)) continue;
    const end = offset + 2 + 2 * bytes.readUInt16LE(offset);
    assert.ok(end <= bytes.length, "Truncated Shell Link StringData.");
    if (field === 64) return { IconLocation: bytes.toString("utf16le", offset + 2, end), IconIndex: bytes.readInt32LE(0x38) };
    offset = end;
  }
  throw new Error("The shortcut has no IconLocation field.");
}

async function checkShortcut(bundle, verifyLaunch = false) {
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
  async function runPowerShell(command, shellEnvironment = {}) {
    const script = `
      $ErrorActionPreference = 'Stop'
      $ProgressPreference = 'SilentlyContinue'
      [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
      ${command}
    `;
    const { stdout } = await exec(join(system32, "WindowsPowerShell", "v1.0", "powershell.exe"), [
      "-NoProfile", "-NonInteractive", "-STA", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64"),
    ], { cwd: desktop, env: { ...environment, ...shellEnvironment }, windowsHide: true, timeout });
    return stdout;
  }
  const findExplorerLink = `
    $explorer = New-Object -ComObject Shell.Application
    $folder = $explorer.NameSpace([IO.Path]::GetDirectoryName($env:PSPORE_SMOKE_LINK))
    if ($null -eq $folder) { throw 'Explorer could not open the shortcut folder.' }
    $item = $folder.ParseName([IO.Path]::GetFileName($env:PSPORE_SMOKE_LINK))
    if ($null -eq $item -or !$item.IsLink) { throw 'Explorer did not recognize the Shell Link.' }
    $link = $item.GetLink
    if ($null -eq $link) { throw 'Explorer could not read the Shell Link.' }
  `;
  async function inspectLink() {
    const file = await stat(shortcut);
    assert.ok(file.isFile() && file.size > 0, "The launcher must produce a nonempty .lnk file.");
    // Explorer automation reads these independently of the package's writer.
    const stdout = await runPowerShell(`
      ${findExplorerLink}
      @{
        TargetPath = $link.Path
        WorkingDirectory = $link.WorkingDirectory
        Arguments = $link.Arguments
        Description = $link.Description
      } | ConvertTo-Json -Compress
    `, { PSPORE_SMOKE_LINK: shortcut });
    return { ...JSON.parse(stdout), ...readShortcutIcon(await readFile(shortcut)) };
  }
  async function writeLinkFixture(target, workingDirectory, icon, description, args) {
    await runPowerShell(`
      Add-Type -TypeDefinition ([IO.File]::ReadAllText($env:PSPORE_SMOKE_LINK_SOURCE))
      [PSpore.WindowsShortcut.ShellLink]::Write($env:PSPORE_SMOKE_LINK, $env:PSPORE_SMOKE_TARGET,
        $env:PSPORE_SMOKE_WORKING_DIRECTORY, $env:PSPORE_SMOKE_ICON, $env:PSPORE_SMOKE_DESCRIPTION,
        [string]$env:PSPORE_SMOKE_ARGS)
    `, {
      PSPORE_SMOKE_LINK_SOURCE: join(bundle, "resources", "shortcut-shell-link.cs"),
      PSPORE_SMOKE_LINK: shortcut,
      PSPORE_SMOKE_TARGET: target,
      PSPORE_SMOKE_WORKING_DIRECTORY: workingDirectory,
      PSPORE_SMOKE_ICON: icon,
      PSPORE_SMOKE_DESCRIPTION: description,
      PSPORE_SMOKE_ARGS: args,
    });
  }
  async function verifyExplorerLaunch() {
    // Only the temporary fixture holds Node under the pSpore.exe name.
    // Never open an installed pSpore shortcut with its default user profile.
    const probeDirectory = await mkdtemp(join(bundle, "验证快捷方式 & ! "));
    try {
      const script = join(probeDirectory, "launch-proof.cjs");
      const result = join(probeDirectory, "launch-proof.json");
      const launchLink = join(probeDirectory, "验证启动.lnk");
      await writeFile(script, `
        const fs = require("node:fs");
        fs.writeFileSync(process.argv[2] + ".tmp", JSON.stringify({ executable: process.execPath, cwd: process.cwd() }));
        fs.renameSync(process.argv[2] + ".tmp", process.argv[2]);
      `);
      await copyFile(shortcut, launchLink);
      // This copy differs from the generated link only in its fixture arguments.
      await runPowerShell(`
        ${findExplorerLink}
        $link.Arguments = $env:PSPORE_SMOKE_ARGS
        $link.Save()
        $explorer.ShellExecute($env:PSPORE_SMOKE_LINK, '', '', 'open', 0)
      `, { PSPORE_SMOKE_LINK: launchLink, PSPORE_SMOKE_ARGS: `"${script}" "${result}"` });
      const deadline = performance.now() + timeout;
      let proof;
      do {
        try {
          proof = JSON.parse(await readFile(result, "utf8"));
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
          await delay(50);
        }
      } while (!proof && performance.now() < deadline);
      assert.ok(proof, "Opening the shortcut did not run the Node fixture.");
      assert.equal(proof.executable.toLowerCase(), join(bundle, "pSpore.exe").toLowerCase());
      assert.equal(proof.cwd.toLowerCase(), bundle.toLowerCase());
    } finally {
      await rm(probeDirectory, { recursive: true, force: true, maxRetries: 4 });
    }
  }
  try {
    await runLauncher("创建桌面快捷方式.cmd");
    const properties = await inspectLink();
    const icon = join(bundle, "resources", "pSpore.ico");
    assert.equal(properties.TargetPath.toLowerCase(), join(bundle, "pSpore.exe").toLowerCase());
    assert.equal(properties.WorkingDirectory.toLowerCase(), bundle.toLowerCase());
    assert.equal(properties.IconLocation.toLowerCase(), icon.toLowerCase());
    assert.equal(properties.IconIndex, 0);
    assert.equal(properties.Arguments, "");
    assert.equal(properties.Description, "pSpore Portable Desktop");
    if (verifyLaunch) await verifyExplorerLaunch();

    // Give the existing link an obsolete installation path and obsolete arguments.
    const oldBundle = join(desktop, "旧位置");
    const oldTarget = join(oldBundle, "pSpore.exe");
    const oldIcon = join(oldBundle, "pSpore.ico");
    await mkdir(oldBundle);
    await writeFile(oldTarget, "Shortcut target fixture, never run\n");
    await copyFile(icon, oldIcon);
    await writeLinkFixture(oldTarget, oldBundle, oldIcon, properties.Description, "--obsolete");
    const staleProperties = await inspectLink();
    assert.equal(staleProperties.TargetPath.toLowerCase(), oldTarget.toLowerCase());
    assert.equal(staleProperties.Arguments, "--obsolete");
    await rm(oldBundle, { recursive: true });
    await runLauncher("Create Desktop Shortcut.cmd");
    assert.deepEqual(await inspectLink(), properties);
    assert.deepEqual(await readdir(desktop), ["pSpore.lnk"]);

    await writeLinkFixture(process.execPath, bundle, icon, "Unrelated shortcut", "");
    const foreignLink = await readFile(shortcut);
    await assert.rejects(runLauncher("创建桌面快捷方式.cmd"), { code: 1 });
    assert.deepEqual(await readFile(shortcut), foreignLink);
    const foreignFile = Buffer.from("An unrelated file named pSpore.lnk\n");
    await writeFile(shortcut, foreignFile);
    await assert.rejects(runLauncher("创建桌面快捷方式.cmd"), { code: 1 });
    assert.deepEqual(await readFile(shortcut), foreignFile);
    assert.deepEqual(await readdir(desktop), ["pSpore.lnk"]);
    return { created: true, refreshed: true, preservedUnrelatedItems: true, ...(verifyLaunch ? { shellLaunchVerified: true } : {}) };
  } finally {
    await rm(desktop, { recursive: true, force: true, maxRetries: 4 });
  }
}

async function checkShortcutFixture() {
  const fixture = await mkdtemp(join(results, "测试安装 & ! "));
  try {
    const resources = join(fixture, "resources");
    const runtime = join(resources, "node");
    await mkdir(runtime, { recursive: true });
    await mkdir(join(resources, "app"));
    const launcher = await readFile(join(import.meta.dirname, "create-desktop-shortcut.cmd"), "utf8");
    await Promise.all([
      copyFile(process.execPath, join(fixture, "pSpore.exe")),
      copyFile(process.execPath, join(runtime, "node.exe")),
      copyFile(join(import.meta.dirname, "app/powershell-result.mjs"), join(resources, "app/powershell-result.mjs")),
      copyFile(join(import.meta.dirname, "desktop-shortcut.mjs"), join(resources, "desktop-shortcut.mjs")),
      copyFile(join(import.meta.dirname, "pspore.ico"), join(resources, "pSpore.ico")),
      ...["创建桌面快捷方式.cmd", "Create Desktop Shortcut.cmd"].map((name) =>
        writeFile(join(fixture, name), launcher.replace(/\r?\n/g, "\r\n"))),
    ]);
    const helper = "shortcut-shell-link.cs";
    await copyFile(join(import.meta.dirname, helper), join(resources, helper));
    return await checkShortcut(fixture, true);
  } finally {
    await rm(fixture, { recursive: true, force: true, maxRetries: 4 });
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

async function checkPackagedSchemaValidation() {
  const modules = join(bundle, "resources", "app", "node_modules");
  for (const directory of [modules, join(modules, "@earendil-works", "pi-coding-agent", "node_modules")]) {
    const root = join(directory, "typebox");
    const metadata = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    const load = name => import(pathToFileURL(join(root, metadata.exports[name].import)).href);
    const [{ Type }, { String: stringType }, { Compile }, { Value }, { Format }] = await Promise.all(
      [".", "./type", "./compile", "./value", "./format"].map(load),
    );
    assert.equal(Type.String, stringType);
    Format.Set("pspore-smoke-format", value => value === "valid");
    const schema = Type.Object({ text: Type.String({ format: "pspore-smoke-format" }) });
    const validator = Compile(schema);
    for (const [text, expected] of [["valid", true], ["invalid", false]]) {
      assert.equal(validator.Check({ text }), expected);
      assert.equal(Value.Check(schema, { text }), expected);
    }
  }
}

if (shortcutOnly) {
  const shortcut = await step("Verify both shortcut launchers in a temporary installation", checkShortcutFixture);
  await writeFile(join(results, "windows-shortcut.json"), `${JSON.stringify({ shortcut, steps }, null, 2)}\n`);
  process.exit(0);
}

const home = join(homedir(), `.pspore-windows-smoke-${randomUUID()}`);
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
  await step("Validate shared schema registries in the packaged runtime", checkPackagedSchemaValidation);
  const shortcutReport = cliOnly ? undefined : await step("Verify both desktop shortcut launchers", () => checkShortcut(bundle));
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
