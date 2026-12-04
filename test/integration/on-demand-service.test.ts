import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { initialKernelState } from "../../src/kernel/state.js";
import { encodeFrame } from "../../src/protocol/schema.js";
import { OnDemandService } from "../../src/service/on-demand-service.js";
import { WindowsLogonTask } from "../../src/service/windows-logon-task.js";
import { atomicWriteFile } from "../../src/storage/atomic.js";
import { writeEndpoint } from "../../src/storage/daemon-lock.js";
import { initializePsporeHome } from "../../src/storage/home.js";

for (const initialState of ["starting", "ready"] as const) {
  test(`on-demand readiness retries an existing ${initialState} instance after a transient hello failure`, {
    skip: process.platform === "win32",
    timeout: 12_000,
  }, async () => {
    const home = await mkdtemp(join(tmpdir(), "ps-rdy-"));
    const { paths } = await initializePsporeHome(home);
    const instanceId = "concurrent-agent";
    const endpoint = {
      instanceId, socket: paths.socket, pid: process.pid, startedAt: new Date().toISOString(),
    };
    await writeEndpoint(paths.endpoint, { ...endpoint, state: initialState });
    let probes = 0;
    const expectedProbes = initialState === "ready" ? 4 : 2;
    const server = createServer(socket => {
      socket.once("data", () => {
        probes += 1;
        if (probes === 1) return; // Time out while waiting for the first hello.
        socket.write(encodeFrame({
          v: 1, kind: "hello_ack", id: "hello", protocolVersion: 1,
          instanceId: initialState === "ready" && probes === 2 ? "former-agent" : instanceId, streamId: "stream",
          latestSeq: 0, replayFromSeq: 0,
          snapshot: { ...initialKernelState(), daemon: { phase: probes === expectedProbes ? "ready" : "draining" } },
        }));
      });
    });
    const listening = once(server, "listening");
    server.listen(paths.socket);
    try {
      await listening;
      // This child represents a concurrent launch. It can publish readiness
      // for the existing ID only after the manager decides to launch it.
      const spec = {
        executable: process.execPath,
        args: ["-e", `
          const fs = require("node:fs");
          const [file, record] = process.argv.slice(1);
          fs.writeFileSync(file + ".tmp", record);
          fs.renameSync(file + ".tmp", file);
        `, paths.endpoint, JSON.stringify({ ...endpoint, state: "ready" })],
        workingDirectory: paths.workspace,
      };
      assert.equal((await new OnDemandService(home, spec).ensureRunning(spec)).active, true);
      assert.equal(probes, expectedProbes);
    } finally {
      await new Promise<void>((resolve) => { server.close(() => resolve()); });
      await rm(home, { recursive: true, force: true });
    }
  });
}

test("a failed pre-endpoint launch waits for its own child to exit", { timeout: 120_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "ps-rdy-"));
  const { paths } = await initializePsporeHome(home);
  const pidFile = join(paths.run, "test-child.pid");
  const spec = {
    executable: process.execPath,
    args: ["-e", `
      const fs = require("node:fs");
      const [pidFile, endpoint] = process.argv.slice(1);
      fs.writeFileSync(pidFile, String(process.pid));
      fs.writeFileSync(endpoint + ".tmp", "{}");
      fs.renameSync(endpoint + ".tmp", endpoint);
      setInterval(() => {}, 60_000);
    `, pidFile, paths.endpoint],
    workingDirectory: paths.workspace,
  };
  try {
    await assert.rejects(new OnDemandService(home, spec).ensureRunning(spec), /Invalid daemon endpoint record/);
    const pid = Number(await readFile(pidFile, "utf8"));
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("Windows reports its own early exit when no other Agent holds the lock", {
  skip: process.platform !== "win32", timeout: 120_000,
}, async () => {
  const home = await mkdtemp(join(homedir(), ".ps-rdy-"));
  const { paths } = await initializePsporeHome(home);
  const spec = {
    executable: process.execPath, args: ["-e", "process.exit(23)"], workingDirectory: paths.workspace,
  };
  try {
    const manager = new OnDemandService(home, spec);
    await assert.rejects(manager.ensureRunning(spec), /exited before becoming ready.*exit code 23/);
    assert.equal((await manager.status()).active, false);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("Windows stop waits for another process's startup guard and recovers when it exits", {
  skip: process.platform !== "win32", timeout: 120_000,
}, async () => {
  const home = await mkdtemp(join(homedir(), ".ps-rdy-"));
  const { paths } = await initializePsporeHome(home);
  const moduleUrl = new URL("../../src/platform/windows-runtime-guard.ts", import.meta.url).href;
  const spec = { executable: process.execPath, args: [], workingDirectory: paths.workspace };
  const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), "-e", `
    (async () => {
      const { acquireWindowsRuntimeGuard } = await import(process.argv[1]);
      await acquireWindowsRuntimeGuard(process.argv[2]);
      process.send("guard-held");
    })().catch(error => { console.error(error); process.exit(1); });
  `, moduleUrl, join(paths.run, "on-demand-lifecycle.lock")], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
  const exit = once(child, "exit");
  try {
    const [message] = await Promise.race([once(child, "message"), exit]);
    assert.equal(message, "guard-held");
    let stopped = false;
    const stop = new OnDemandService(home, spec).stop().then(() => { stopped = true; });
    await delay(500);
    assert.equal(stopped, false);
    child.kill("SIGKILL");
    await stop;
    assert.equal(stopped, true);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exit;
    await rm(home, { recursive: true, force: true });
  }
});

test("on-demand clients share a daemon and restart through its protocol", {
  skip: process.platform !== "linux" && process.platform !== "win32",
  timeout: 120_000,
}, async () => {
  const scratch = await mkdtemp(join(tmpdir(), "ps-ondemand-"));
  const home = join(scratch, "home");
  const { paths } = await initializePsporeHome(home);
  const spec = {
    executable: process.execPath,
    args: ["--import", import.meta.resolve("tsx"), fileURLToPath(new URL("../../src/cli/main.ts", import.meta.url)), "--home", home, "daemon"],
    workingDirectory: paths.workspace,
  };
  const manager = new OnDemandService(home, spec);
  const instance = async () => JSON.parse(await readFile(paths.endpoint, "utf8")).instanceId as string;
  try {
    assert.equal((await manager.status()).active, false);
    // A former daemon can leave endpoint metadata after its transport is gone.
    await writeEndpoint(paths.endpoint, {
      instanceId: "stale-instance", socket: paths.socket, pid: process.pid,
      state: "ready", startedAt: new Date().toISOString(),
    });
    assert.equal((await manager.status()).active, false);
    assert.equal((await manager.ensureRunning(spec)).active, true);
    const first = await instance();
    assert.notEqual(first, "stale-instance");
    const other = new OnDemandService(home, spec);
    await other.ensureRunning(spec);
    assert.equal(await instance(), first);
    assert.match(await manager.logs(), /pSpore service process/);
    await manager.restart();
    assert.notEqual(await instance(), first);
    await manager.stop();
    assert.equal((await manager.status()).active, false);
    await manager.uninstall();
    assert.equal((await manager.status()).installed, false);
  } finally {
    await manager.stop();
    await rm(scratch, { recursive: true, force: true });
  }
});

test("opt-in Windows login task preserves the current Agent, takes over on restart, and uninstalls", {
  skip: process.platform !== "win32" || process.env["PSPORE_TEST_LOGON_TASK"] !== "1",
  timeout: 1_200_000,
}, async () => {
  const scratch = await mkdtemp(join(homedir(), ".pspore-logon-test-"));
  const home = join(scratch, "home with spaces");
  const { paths } = await initializePsporeHome(home);
  const spec = {
    executable: process.execPath,
    args: ["--import", import.meta.resolve("tsx"), fileURLToPath(new URL("../../src/cli/main.ts", import.meta.url)), "--home", home, "daemon"],
    workingDirectory: paths.workspace,
  };
  const manager = new OnDemandService(home, spec);
  let uninstalled = false;
  try {
    const portable = await manager.ensureRunning(spec);
    assert.equal(portable.enabled, false);
    const first = JSON.parse(await readFile(paths.endpoint, "utf8")) as { instanceId: string };
    const registered = await manager.ensureRunning(spec, "enable");
    assert.match(registered.unitPath, /^\\pSpore Agent [0-9a-f]+-[0-9a-f]+$/);
    assert.equal(registered.enabled, true);
    assert.equal(registered.linger, false);
    const task = new WindowsLogonTask(paths, spec);
    assert.equal((await task.status())?.running, false);
    assert.equal((JSON.parse(await readFile(paths.endpoint, "utf8")) as { instanceId: string }).instanceId, first.instanceId);
    assert.equal((await manager.ensureRunning(spec, "enable")).unitChanged, false);

    await manager.restart();
    const scheduled = JSON.parse(await readFile(paths.endpoint, "utf8")) as { instanceId: string; scheduled?: boolean };
    assert.notEqual(scheduled.instanceId, first.instanceId);
    assert.equal(scheduled.scheduled, true);

    const endpointBeforeStop = await readFile(paths.endpoint);
    try {
      await atomicWriteFile(paths.endpoint, "{}", 0o600);
      await assert.rejects(manager.stop(), /Invalid daemon endpoint record/);
      assert.equal((await task.status())?.enabled, true);
    } finally {
      await atomicWriteFile(paths.endpoint, endpointBeforeStop, 0o600);
    }

    await manager.stop();
    const stopped = await manager.status();
    assert.equal(stopped.active, false);
    assert.equal(stopped.enabled, true);
    assert.equal((await manager.ensureRunning(spec)).active, true);

    // Disabling the registration in Task Scheduler is distinct from stopping
    // the current process through pSpore.
    await task.disable();
    await manager.stop();
    const disabled = await manager.status();
    assert.equal(disabled.enabled, false);
    await assert.rejects(manager.ensureRunning(spec), /login task is disabled/);
    await assert.rejects(manager.restart(), /login task is disabled/);
    const opened = await manager.ensureRunning(spec, "desktop");
    assert.equal(opened.active, true);
    assert.equal(opened.enabled, false);
    assert.equal((await task.status())?.enabled, false);
    assert.equal((JSON.parse(await readFile(paths.endpoint, "utf8")) as { scheduled?: boolean }).scheduled, undefined);
    assert.equal((await manager.ensureRunning(spec, "start")).enabled, true);
    await manager.uninstall();
    uninstalled = true;
    assert.equal((await manager.status()).installed, false);
  } finally {
    if (!uninstalled) await manager.uninstall();
    await rm(scratch, { recursive: true, force: true, maxRetries: 3 });
  }
});
