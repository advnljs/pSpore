import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setImmediate as yieldLoop } from "node:timers/promises";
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
  let instanceId = "live-agent";
  const createGateway = (id: string) => new LocalGateway({ socketPath: socket, instanceId: id,
    snapshot: () => ({ ...initialKernelState(), daemon: { phase: "ready", instanceId: id } }),
    handleCommand: async () => null });
  let gateway = createGateway(instanceId);
  let active = false;
  let launchReplacement = false;
  const calls: string[] = [];
  const runner = async (executable: string, args: readonly string[]): Promise<SystemServiceCommandResult> => {
    calls.push([executable, ...args].join(" "));
    if (executable === "loginctl") return result(0, "yes\n");
    if (args[1] === "show") return result(0, `MainPID=${process.pid}\nActiveState=active\nResult=success\nNeedDaemonReload=no\nFragmentPath=${manager.unitPath}\nDropInPaths=\n`);
    if (args[1] === "is-active") return result(active ? 0 : 3, active ? "active\n" : "inactive\n");
    if (args[1] === "enable") active = true;
    if (args[1] === "restart" && launchReplacement) {
      await gateway.stop();
      instanceId += "-replacement";
      gateway = createGateway(instanceId);
      await writeEndpoint(endpoint, { instanceId, socket, pid: process.pid, state: "ready", startedAt: "2026-11-30T00:00:00Z" });
      await gateway.start();
    }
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
    launchReplacement = true;
    assert.equal((await manager.ensureRunning(cliSpec, "enable")).unitChanged, true);
    launchReplacement = false;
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
    launchReplacement = true;
    assert.equal((await manager.ensureRunning(cliSpec, "start")).unitChanged, true, "explicit start selects the requested runtime");
    assert.equal(restarts(), 7 + invalidUnits.length);

    await manager.install({ ...seaSpec, executable: process.execPath });
    assert.doesNotMatch(await readFile(manager.unitPath, "utf8"), /# pSpore JavaScript build/, "a normal Node process cannot claim an embedded identity");
  } finally {
    await gateway.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test("explicit Linux start waits for the live protocol while automatic startup can return earlier", {
  skip: process.platform === "win32",
}, async (t) => {
  const root = await mkdtemp("/tmp/pspore-ready-");
  const run = join(root, "run");
  const socket = join(run, "daemon.sock");
  const endpoint = join(run, "endpoint.json");
  await mkdir(run, { mode: 0o700 });
  const spec = { executable: "/usr/bin/node", args: ["/opt/pspore/main.js", "daemon"], workingDirectory: root };
  const startingHandshake = deferredVoid();
  const secondProbe = deferredVoid();
  let probes = 0;
  let phase: "starting" | "degraded" = "starting";
  const instanceId = "started-agent";
  const gateway = new LocalGateway({ socketPath: socket, instanceId,
    snapshot: () => {
      if (phase === "starting") startingHandshake.resolve();
      return { ...initialKernelState(), daemon: { phase, instanceId } };
    },
    handleCommand: async () => null });
  t.after(async () => { await gateway.stop(); await rm(root, { recursive: true, force: true }); });
  const manager = new SystemServiceManager({ home: root, userConfigDirectory: join(root, "config"), readyTimeoutMs: 4_000,
    runner: async (executable, args) => {
      if (executable === "loginctl") return result(0, "yes\n");
      if (args[1] === "is-active") return result(0, "active\n");
      if (args[1] === "is-enabled") return result(0, "enabled\n");
      if (args[1] === "show") {
        probes += 1;
        if (probes === 2) secondProbe.resolve();
        return result(0, `MainPID=${process.pid}\nActiveState=active\nResult=success\n`);
      }
      return result(0);
    },
  });
  assert.ok((await manager.ensureRunning(spec)).active);
  assert.equal(probes, 0);
  await gateway.start();
  await writeEndpoint(endpoint, { instanceId, socket, pid: process.pid, state: "ready", startedAt: new Date().toISOString() });
  let settled = false;
  const started = manager.ensureRunning(spec, "start").finally(() => { settled = true; });
  await startingHandshake.promise;
  await secondProbe.promise;
  assert.equal(settled, false, "a claimed endpoint is insufficient when the live Agent still reports starting");
  phase = "degraded";
  await writeEndpoint(endpoint, { instanceId, socket, pid: process.pid, state: "degraded", startedAt: new Date().toISOString() });
  assert.ok((await started).active);
  assert.equal((await manager.ensureRunning(spec, "enable")).unitChanged, false, "an explicit enable may retain the healthy instance");
});

test("explicit Linux restart requires a replacement instance and the actual systemd MainPID", {
  skip: process.platform === "win32",
}, async (t) => {
  const home = await mkdtemp("/tmp/pspore-restart-ready-");
  const run = join(home, "run");
  await mkdir(run, { mode: 0o700 });
  const socket = join(run, "daemon.sock");
  const endpoint = join(run, "endpoint.json");
  function open(id: string) {
    return new LocalGateway({ socketPath: socket, instanceId: id,
      snapshot: () => ({ ...initialKernelState(), daemon: { phase: "ready", instanceId: id } }),
      handleCommand: async () => null });
  }
  const old = open("original");
  const replacement = open("replacement");
  t.after(async () => { await old.stop(); await replacement.stop(); await rm(home, { recursive: true, force: true }); });
  const publish = (id: string, pid: number) => writeEndpoint(endpoint, {
    instanceId: id, socket, pid, state: "ready", startedAt: new Date().toISOString(),
  });
  await old.start();
  await publish("original", process.pid);
  const staleInstanceRejected = deferredVoid();
  const wrongPidProbe = deferredVoid();
  let probes = 0;
  let replacementPublished = false;
  const manager = new SystemServiceManager({ home, userConfigDirectory: join(home, "config"), readyTimeoutMs: 4_000,
    runner: async (_executable, args) => {
      if (args[1] === "show") {
        probes += 1;
        if (probes === 2) staleInstanceRejected.resolve();
        if (replacementPublished) wrongPidProbe.resolve();
        return result(0, `MainPID=${process.pid}\nActiveState=active\nResult=success\n`);
      }
      return result(args[1] === "is-failed" ? 1 : 0);
    },
  });
  let settled = false;
  const restarted = manager.restart("start").finally(() => { settled = true; });
  await staleInstanceRejected.promise;
  assert.equal(settled, false);
  await old.stop();
  await replacement.start();
  await publish("replacement", process.pid + 1);
  replacementPublished = true;
  await wrongPidProbe.promise;
  await yieldLoop();
  assert.equal(settled, false);
  await publish("replacement", process.pid);
  await restarted;
  assert.ok(probes >= 4);
});

test("explicit Linux readiness exits on a failed unit and bounds waits for a missing Agent", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "pspore-ready-errors-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  let active = "failed";
  let probes = 0;
  const manager = new SystemServiceManager({ home, readyTimeoutMs: 100,
    runner: async (_executable, args) => {
      if (args[1] === "show") {
        probes += 1;
        return result(0, `MainPID=${process.pid}\nActiveState=${active}\nResult=exit-code\n`);
      }
      return result(0);
    },
  });
  await assert.rejects(manager.restart("start"), /became failed before the Agent was ready \(exit-code\)/);
  assert.equal(probes, 1);
  active = "active";
  await assert.rejects(manager.restart("start"), /Timed out waiting for the Agent/);
  assert.ok(probes > 1);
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

function deferredVoid(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
