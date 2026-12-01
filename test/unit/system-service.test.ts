import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

import { LocalGateway } from "../../src/gateway/local-gateway.js";
import { initialKernelState } from "../../src/kernel/state.js";
import { serviceLaunchSpec } from "../../src/service/service-launch.js";
import {
  renderSystemdUserUnit,
  serviceUnitName,
  SystemServiceManager,
  systemdQuote,
  type SystemServiceCommandResult,
} from "../../src/service/system-service.js";
import { writeEndpoint } from "../../src/storage/daemon-lock.js";

test("renders a restartable private user service without invoking a shell", () => {
  const unit = renderSystemdUserUnit("/home/user/.pspore", {
    executable: "/opt/pSpore 100%/pspore-desktop",
    args: ["/opt/pSpore/resources/app.asar/dist/cli/main.js", "--home", "/home/user/.pspore", "daemon"],
    workingDirectory: "/home/user/.pspore work 100%/workspace",
    environment: { ELECTRON_RUN_AS_NODE: "1" },
  });
  assert.match(unit, /ExecStart="\/opt\/pSpore 100%%\/pspore-desktop"/);
  assert.match(unit, /^WorkingDirectory=\/home\/user\/\.pspore work 100%%\/workspace$/m);
  assert.doesNotMatch(unit, /^WorkingDirectory="/m);
  assert.match(unit, /Environment="ELECTRON_RUN_AS_NODE=1"/);
  assert.match(unit, /Environment="PSPORE_HOME=\/home\/user\/\.pspore"/);
  assert.match(unit, /Restart=always/);
  assert.match(unit, /WantedBy=default\.target/);
  assert.doesNotMatch(unit, /sh -c/);
  assert.equal(systemdQuote('a "quoted" path'), '"a \\"quoted\\" path"');
  assert.throws(() => systemdQuote("bad\nargument"), /newlines/);
});

test("installs, enables, restarts and removes an isolated systemd user unit", async () => {
  const root = await mkdtemp(join(tmpdir(), "pspore-system-service-"));
  const config = join(root, "config");
  const home = join(root, "home");
  const workspace = join(home, "workspace");
  await mkdir(workspace, { recursive: true });
  let active = false;
  let enabled = false;
  let linger = false;
  let beforeStarts = 0;
  const calls: string[][] = [];
  const runner = async (executable: string, args: readonly string[]): Promise<SystemServiceCommandResult> => {
    calls.push([executable, ...args]);
    if (executable === "systemctl" && args.includes("is-active")) {
      return result(active ? 0 : 3, active ? "active\n" : "inactive\n");
    }
    if (executable === "systemctl" && args.includes("is-enabled")) {
      return result(enabled ? 0 : 1, enabled ? "enabled\n" : "disabled\n");
    }
    if (executable === "systemctl" && args.includes("enable")) {
      active = true;
      enabled = true;
    }
    if (executable === "systemctl" && args.includes("restart")) active = true;
    if (executable === "systemctl" && args.includes("stop")) active = false;
    if (executable === "systemctl" && args.includes("disable")) {
      active = false;
      enabled = false;
    }
    if (executable === "loginctl" && args.includes("enable-linger")) linger = true;
    if (executable === "loginctl" && args.includes("show-user")) return result(0, linger ? "yes\n" : "no\n");
    return result(0);
  };
  const manager = new SystemServiceManager({
    home,
    userConfigDirectory: config,
    username: "fixture-user",
    runner,
    beforeStart: async () => { beforeStarts += 1; },
  });
  const spec = { executable: "/usr/bin/node", args: ["/opt/pspore/main.js", "daemon"], workingDirectory: workspace };
  try {
    const first = await manager.ensureRunning(spec);
    assert.equal(first.unitChanged, true);
    assert.equal(first.active, true);
    assert.equal(first.enabled, true);
    assert.equal(first.linger, true);
    assert.equal(beforeStarts, 1);
    assert.match(await readFile(manager.unitPath, "utf8"), /\/opt\/pspore\/main\.js/);

    const second = await manager.ensureRunning(spec);
    assert.equal(second.unitChanged, false);
    assert.equal(beforeStarts, 1);
    assert.ok(calls.some((call) => call.join(" ").includes("systemctl --user enable --now")));

    await manager.restart();
    await manager.stop();
    assert.equal((await manager.status()).active, false);
    await manager.uninstall();
    assert.equal((await manager.status()).installed, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("automatic Linux callers reuse a healthy service only for the same application build and launch settings", {
  skip: process.platform === "win32",
}, async () => {
  const root = await mkdtemp("/tmp/pspore-unit-");
  const home = join(root, "home");
  const workspace = join(home, "workspace");
  const runtime = join(home, "run");
  const socket = join(runtime, "daemon.sock");
  const endpoint = join(runtime, "endpoint.json");
  const instanceId = "live-agent";
  const gateway = new LocalGateway({ socketPath: socket, instanceId,
    snapshot: () => ({ ...initialKernelState(), daemon: { phase: "ready", instanceId } }),
    handleCommand: async () => null });
  let active = false;
  const calls: string[] = [];
  const runner = async (executable: string, args: readonly string[]): Promise<SystemServiceCommandResult> => {
    calls.push([executable, ...args].join(" "));
    if (executable === "loginctl") return result(0, "yes\n");
    if (args[1] === "show") return result(0, `MainPID=${process.pid}\nNeedDaemonReload=no\nFragmentPath=${manager.unitPath}\nDropInPaths=\n`);
    if (args[1] === "is-active") return result(active ? 0 : 3, active ? "active\n" : "inactive\n");
    if (args[1] === "enable") active = true;
    if (args[1] === "is-enabled") return result(0, "enabled\n");
    return result(0);
  };
  const manager = new SystemServiceManager({ home, userConfigDirectory: join(root, "config"), runner });
  const desktop = join(root, "desktop/dist/cli/main.js");
  const npm = join(root, "npm/dist/cli/main.js");
  const desktopSpec = { executable: "/opt/portable/pspore-desktop", args: [desktop, "--home", home, "daemon"],
    workingDirectory: workspace, environment: { ELECTRON_RUN_AS_NODE: "1" } };
  const cliSpec = { executable: "/opt/node/bin/node", args: [npm, "--home", home, "daemon"], workingDirectory: workspace };
  const restarts = () => calls.filter((call) => call === `systemctl --user restart ${manager.unitName}`).length;
  try {
    for (const install of ["desktop", "npm"]) {
      for (const [path, text] of Object.entries({
        "cli/main.js": "// service entry\n", "daemon/daemon.js": "// same compiled daemon\n", "version.js": "// 0.1.48\n",
      })) {
        const destination = join(root, install, "dist", path);
        await mkdir(resolve(destination, ".."), { recursive: true });
        await writeFile(destination, text);
      }
    }
    await mkdir(workspace, { recursive: true });
    await mkdir(runtime, { mode: 0o700 });
    await writeEndpoint(endpoint, { instanceId, socket, pid: process.pid, state: "ready", startedAt: "2026-11-30T00:00:00Z" });
    await gateway.start();

    assert.equal((await manager.ensureRunning(desktopSpec)).unitChanged, true);
    const original = await readFile(manager.unitPath, "utf8");
    const originalBuild = /^# pSpore JavaScript build ([a-f0-9]{64})$/m.exec(original)?.[1];
    assert.ok(originalBuild);
    assert.equal((await manager.ensureRunning(cliSpec)).unitChanged, false);
    assert.equal(await readFile(manager.unitPath, "utf8"), original);
    assert.equal(restarts(), 0);

    const seaSpec = { executable: '/opt/portable "build" 100%/pspore', args: ["--home", home, "daemon"], workingDirectory: workspace };
    const originalSea = renderSystemdUserUnit(home, seaSpec, originalBuild);
    await writeFile(manager.unitPath, originalSea);
    assert.equal((await manager.ensureRunning(desktopSpec)).unitChanged, false, "desktop attaches to the running standalone build");
    assert.equal(await readFile(manager.unitPath, "utf8"), originalSea);
    assert.equal(restarts(), 0);

    // Explicit installation can switch the healthy service to the requested runtime.
    assert.equal((await manager.ensureRunning(cliSpec, "enable")).unitChanged, true);
    assert.equal(restarts(), 1);
    assert.equal((await manager.ensureRunning(desktopSpec)).unitChanged, false);

    const changedEnvironment = { ...desktopSpec, environment: { ...desktopSpec.environment, EXTRA_SETTING: "on" } };
    assert.equal((await manager.ensureRunning(changedEnvironment)).unitChanged, true);
    assert.equal(restarts(), 2);
    assert.equal((await manager.ensureRunning(desktopSpec)).unitChanged, true);
    assert.equal(restarts(), 3);

    // The hello response from a live socket still cannot stand in for another unit's PID or instance.
    await writeEndpoint(endpoint, { instanceId: "stale-endpoint", socket, pid: process.pid,
      state: "ready", startedAt: "2026-11-30T00:00:00Z" });
    assert.equal((await manager.ensureRunning(cliSpec)).unitChanged, true);
    assert.equal(restarts(), 4);
    await writeEndpoint(endpoint, { instanceId, socket, pid: process.pid + 1,
      state: "ready", startedAt: "2026-11-30T00:00:00Z" });
    assert.equal((await manager.ensureRunning(desktopSpec)).unitChanged, true);
    assert.equal(restarts(), 5);

    await writeEndpoint(endpoint, { instanceId, socket, pid: process.pid, state: "ready", startedAt: "2026-11-30T00:00:00Z" });
    await writeFile(join(root, "npm/dist/daemon/daemon.js"), "// rebuilt at the same version\n");
    assert.equal((await manager.ensureRunning(cliSpec)).unitChanged, true);
    assert.equal(restarts(), 6);

    const built = await readFile(manager.unitPath, "utf8");
    const build = /^# pSpore JavaScript build ([a-f0-9]{64})$/m.exec(built)?.[1];
    assert.ok(build);
    assert.notEqual(build, originalBuild, "changed compiled bytes produce another identity at the same version");
    const seaUnit = renderSystemdUserUnit(home, seaSpec, build);
    await writeFile(manager.unitPath, seaUnit);
    assert.equal((await manager.ensureRunning(cliSpec)).unitChanged, false, "npm attaches to the running standalone build");
    assert.equal(await readFile(manager.unitPath, "utf8"), seaUnit);
    assert.equal(restarts(), 6);

    const invalidUnits = [
      renderSystemdUserUnit(home, seaSpec),
      renderSystemdUserUnit(home, seaSpec, "invalid"),
      originalSea,
      renderSystemdUserUnit(home, { ...seaSpec, args: ["--home", join(root, "other-home"), "daemon"] }, build),
      renderSystemdUserUnit(home, { ...seaSpec, args: [...seaSpec.args, "--extra"] }, build),
      renderSystemdUserUnit(home, { ...seaSpec, args: [join(root, "not-the-cli.js"), ...seaSpec.args] }, build),
      renderSystemdUserUnit(home, { ...seaSpec, environment: { ELECTRON_RUN_AS_NODE: "1" } }, build),
      renderSystemdUserUnit(home, { ...seaSpec, environment: { EXTRA_SETTING: "on" } }, build),
      seaUnit.replace("RestartSec=2", "RestartSec=3"),
    ];
    for (const invalid of invalidUnits) {
      await writeFile(manager.unitPath, invalid);
      assert.equal((await manager.ensureRunning(cliSpec)).unitChanged, true);
    }
    assert.equal(restarts(), 6 + invalidUnits.length);

    await writeFile(manager.unitPath, seaUnit);
    assert.equal((await manager.ensureRunning(cliSpec, "start")).unitChanged, true, "explicit start selects the requested runtime");
    assert.equal(restarts(), 7 + invalidUnits.length);

    await manager.install({ ...seaSpec, executable: process.execPath });
    assert.doesNotMatch(await readFile(manager.unitPath, "utf8"), /# pSpore JavaScript build/, "a normal Node process cannot claim an embedded identity");
  } finally {
    await gateway.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test("clears a failed unit before starting so a start-limit lockout self-heals", async () => {
  const root = await mkdtemp(join(tmpdir(), "pspore-system-service-failed-"));
  const config = join(root, "config");
  const home = join(root, "home");
  const workspace = join(home, "workspace");
  await mkdir(workspace, { recursive: true });
  // A daemon that crashes repeatedly leaves the unit failed. Without a reset,
  // systemd refuses every later start and clients stay offline for good.
  let failed = true;
  let active = false;
  const calls: string[][] = [];
  const runner = async (executable: string, args: readonly string[]): Promise<SystemServiceCommandResult> => {
    calls.push([executable, ...args]);
    if (executable === "systemctl" && args.includes("is-active")) {
      return result(active ? 0 : 3, active ? "active\n" : "failed\n");
    }
    if (executable === "systemctl" && args.includes("is-enabled")) return result(0, "enabled\n");
    if (executable === "systemctl" && args.includes("is-failed")) {
      return result(failed ? 0 : 1, failed ? "failed\n" : "active\n");
    }
    if (executable === "systemctl" && args.includes("reset-failed")) {
      failed = false;
      return result(0);
    }
    if (executable === "systemctl" && args.includes("enable")) {
      if (failed) return result(1, "", "Failed to start: start request repeated too quickly");
      active = true;
    }
    if (executable === "loginctl" && args.includes("show-user")) return result(0, "yes\n");
    return result(0);
  };
  const manager = new SystemServiceManager({ home, userConfigDirectory: config, username: "fixture-user", runner });
  const spec = { executable: "/usr/bin/node", args: ["/opt/pspore/main.js", "daemon"], workingDirectory: workspace };
  try {
    const ensured = await manager.ensureRunning(spec);
    assert.equal(ensured.recoveredFromFailure, true);
    assert.equal(ensured.active, true);
    const order = calls.map((call) => call.join(" "));
    const reset = order.findIndex((call) => call.includes("reset-failed"));
    const start = order.findIndex((call) => call.includes("enable --now"));
    assert.ok(reset >= 0 && reset < start, "the reset must precede the start it unblocks");

    // A healthy unit is left alone.
    active = false;
    const second = await manager.ensureRunning(spec);
    assert.equal(second.recoveredFromFailure, undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("builds Node SEA and Electron-as-Node service launch commands", async () => {
  const root = await mkdtemp(join(tmpdir(), "pspore-service-launch-"));
  const desktopEntry = join(root, "dist", "desktop", "main.js");
  const cliEntry = join(root, "dist", "cli", "main.js");
  await mkdir(join(root, "dist", "desktop"), { recursive: true });
  await mkdir(join(root, "dist", "cli"), { recursive: true });
  await writeFile(desktopEntry, "");
  await writeFile(cliEntry, "");
  try {
    const sea = await serviceLaunchSpec("/tmp/home", "/tmp/workspace", {
      execPath: "/opt/pspore",
      argvEntry: "/opt/pspore",
      moduleUrl: pathToFileURL("/opt/pspore").href,
    });
    assert.deepEqual(sea.args, ["--home", "/tmp/home", "daemon"]);

    const electron = await serviceLaunchSpec("/tmp/home", "/tmp/workspace", {
      execPath: "/opt/pspore-desktop",
      moduleUrl: pathToFileURL(desktopEntry).href,
      electron: true,
    });
    assert.deepEqual(electron.args, [resolve(cliEntry), "--home", "/tmp/home", "daemon"]);
    assert.deepEqual(electron.environment, { ELECTRON_RUN_AS_NODE: "1" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("keeps Electron's Node mode for the packaged CLI service without forwarding the caller's environment", async () => {
  const root = await mkdtemp(join(tmpdir(), "pspore-electron-cli-service-"));
  const cli = join(root, "resources", "app.asar", "dist", "cli", "main.js");
  const home = join(root, "home");
  const workspace = join(home, "workspace");
  const metadata = { argvEntry: cli, moduleUrl: pathToFileURL(cli).href };
  const previousRunAsNode = process.env["ELECTRON_RUN_AS_NODE"];
  const previousElectron = Object.getOwnPropertyDescriptor(process.versions, "electron");
  try {
    await mkdir(dirname(cli), { recursive: true });
    await writeFile(cli, "");
    process.env["ELECTRON_RUN_AS_NODE"] = "1";
    const node = await serviceLaunchSpec(home, workspace, { ...metadata, execPath: process.execPath });
    assert.equal(node.environment, undefined);

    Object.defineProperty(process.versions, "electron", { value: "43.3.0", configurable: true });
    const executable = join(root, "pspore-desktop");
    const packaged = await serviceLaunchSpec(home, workspace, { ...metadata, execPath: executable });
    assert.deepEqual(packaged, {
      executable,
      args: [cli, "--home", home, "daemon"],
      workingDirectory: workspace,
      environment: { ELECTRON_RUN_AS_NODE: "1" },
    });
    assert.match(renderSystemdUserUnit(home, packaged), /^Environment="ELECTRON_RUN_AS_NODE=1"$/m);
  } finally {
    if (previousRunAsNode === undefined) delete process.env["ELECTRON_RUN_AS_NODE"];
    else process.env["ELECTRON_RUN_AS_NODE"] = previousRunAsNode;
    if (previousElectron === undefined) Reflect.deleteProperty(process.versions, "electron");
    else Object.defineProperty(process.versions, "electron", previousElectron);
    await rm(root, { recursive: true, force: true });
  }
});

test("uses a stable friendly unit for the default home and hashes custom homes", () => {
  assert.equal(serviceUnitName("/home/user/.pspore", "/home/user/.pspore"), "pspore.service");
  assert.match(serviceUnitName("/tmp/custom", "/home/user/.pspore"), /^pspore-[a-f0-9]{12}\.service$/);
});

function result(code: number, stdout = "", stderr = ""): SystemServiceCommandResult {
  return { code, stdout, stderr };
}
