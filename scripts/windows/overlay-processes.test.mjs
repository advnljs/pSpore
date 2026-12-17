import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

import { readShellResult, runWindowsShell } from "./app/powershell-result.mjs";
import { buildConsoleUpgrade } from "./build-compat-upgrade.mjs";
import {
  classifyOverlayProcesses, closeOverlayProcesses, matchesLegacyDesktopConfirmation, matchesOverlayAgentEndpoint,
} from "./overlay-processes.mjs";

const target = String.raw`C:\QA 安装\pSpore`;
const gui = win32.join(target, "pSpore.exe");
const node = win32.join(target, "resources", "node", "node.exe");
const cli = win32.join(target, "resources", "app", "dist", "cli", "main.js");
const home = String.raw`C:\Users\QA\数据 目录`;
const profile = String.raw`C:\QA 另一个\电子配置`;
const creationTime = "134406000006000000";
const login = { sessionId: 2, ownerSid: "S-1-5-21-1040" };

const row = (pid, path, commandLine, time = creationTime) => ({ ...login, pid, path, commandLine, creationTime: time });
const daemon = `"${node}" "${cli}" --home "${home}" daemon`;

test("the standalone console entry extracts only its four helpers and verifies its own process before allowing a swap", async t => {
  const work = await mkdtemp(join(tmpdir(), "pspore-console-"));
  t.after(() => rm(work, { recursive: true, force: true }));
  const script = buildConsoleUpgrade();
  const [header, ...parts] = script.split(/^@@PSPORE-FILE@@\r\n/m);
  assert.equal(parts.length, 4);
  assert.doesNotMatch(header, /powershell|__NODE_SHA256__/i);
  const runtimes = JSON.parse(await readFile(join(import.meta.dirname, "runtimes.json"), "utf8"));
  assert.ok(!header.includes(runtimes.node.sha256), "never hash node.exe against the download ZIP digest");
  const extract = header.match(/"!runtime!" -e "(.+?)"\r/)[1];
  const entry = join(work, "Win10 Console Upgrade.cmd");
  await writeFile(entry, script);
  execFileSync(process.execPath, ["-e", extract], {
    env: { ...process.env, PSPORE_COMPAT_CMD: entry, PSPORE_COMPAT_WORK: work },
  });
  const names = ["apply-overlay.mjs", "overlay-layout.mjs", "overlay-processes.mjs", "compat-idle.js"];
  assert.deepEqual(await Promise.all(names.map(name => readFile(join(work, name), "utf8"))), parts);

  // Simulate Windows Script Host with unrelated installs, a missing self
  // record, and both kinds of blocker. No external process is stopped.
  function scan(rows) {
    const quit = new Error("WScript.Quit");
    let status;
    assert.throws(() => runInNewContext(parts[3], {
      WScript: { Arguments: { Item: i => [target, 10][i] }, Quit(code) { status = code; throw quit; } },
      GetObject: () => ({ ExecQuery: () => rows }),
      Enumerator: class {
        index = 0;
        atEnd() { return this.index === rows.length; }
        item() { return rows[this.index]; }
        moveNext() { this.index++; }
      },
    }), error => error === quit);
    return status;
  }
  const self = { ProcessId: 10, ExecutablePath: node };
  assert.equal(scan([]), 23);
  assert.equal(scan([{ ...self, ExecutablePath: gui }]), 23);
  assert.equal(scan([self, { ProcessId: 11, ExecutablePath: "D:\\Elsewhere\\pSpore.exe" }]), 22);
  assert.equal(scan([self, { ProcessId: 12, ExecutablePath: node.toUpperCase() }]), 10);
  assert.equal(scan([self, { ProcessId: 13, ExecutablePath: gui }]), 10);
});

test("Windows Script Host recognizes the updater under a Unicode installation path",
  { skip: process.platform !== "win32" }, async t => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "升级测试 & ! ")));
    t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
    const runtime = join(root, "resources", "node");
    await mkdir(runtime, { recursive: true });
    await copyFile(process.execPath, join(runtime, "node.exe"));
    execFileSync(join(runtime, "node.exe"), ["--input-type=module", "-e", `
      import { inspectOverlayProcesses } from "./compat-processes.mjs";
      const result = await inspectOverlayProcesses(process.env.TEST_INSTALL, { excludePid: process.pid });
      if (result.blockers.length) process.exitCode = 1;
    `], { cwd: import.meta.dirname, env: { ...process.env, TEST_INSTALL: root }, timeout: 60_000 });
  });

test("identifies only the chosen portable app, skips its updater and preserves other CLI users", () => {
  const result = classifyOverlayProcesses(target, [
    row(100, gui, `"${gui}" --home "${home}" "--user-data-dir=${profile}"`),
    row(101, gui, `"${gui}" --type=renderer --user-data-dir="${profile}"`),
    row(102, node, daemon),
    row(103, node.toUpperCase(), daemon + " --scheduled"),
    row(104, node, `"${node}" "${cli}" --home "${home}" prompt "arbitrary daemon text"`),
    row(105, node, `"${node}" "${cli}" --home "${home}" daemon extra`),
    row(106, node, `"${node}" "C:\\different\\main.js" --home "${home}" daemon`),
    row(107, String.raw`C:\Another\pSpore.exe`, "ignored"),
    row(108, String.raw`C:\Another\resources\node\node.exe`, "ignored"),
    row(109, node, daemon),
    row(110, node, `"${node}" "${cli}" --home relative daemon`),
    row(111, node, daemon, ""),
    row(112, node, null),
    { ...row(113, gui, `"${gui}"`), sessionId: 1 },
    { ...row(114, node, daemon), ownerSid: "S-1-5-21-1041" },
    { ...row(115, node, daemon), ownerSid: null },
    row(116, gui, null),
  ], { ...login, excludePid: 109 });
  assert.deepEqual(result.gui.map(item => [item.pid, item.child, item.userDataDir]), [
    [100, false, profile], [101, true, profile],
  ]);
  assert.deepEqual(result.agents.map(item => [item.pid, item.home]), [[102, home], [103, home]]);
  assert.deepEqual(result.blockers.map(item => [item.pid, item.kind]), [
    [104, "terminal"], [105, "terminal"], [106, "terminal"], [110, "terminal"], [111, "unknown"], [112, "terminal"],
    [113, "other-session"], [114, "other-session"], [115, "other-session"], [116, "unknown"],
  ]);
  assert.equal(Object.values(result).flat().some(item => Object.hasOwn(item, "commandLine")), false);
});

test("keeps profile paths and terminal blockers when Windows command lines contain quoted spaces or malformed quotes", () => {
  const withSlash = profile + "\\";
  const result = classifyOverlayProcesses(target, [
    row(201, gui, `"${gui}" --user-data-dir "${profile}\\\\"`),
    row(202, node, `"${node}" "${cli}" --home "${home} daemon`),
    row(203, node, `"${node}" "${cli}" --home "${home}" daemon --scheduled other`),
  ], login);
  assert.equal(result.gui[0].userDataDir, withSlash);
  assert.deepEqual(result.agents, []);
  assert.deepEqual(result.blockers.map(item => item.pid), [202, 203]);
});

test("requires an absolute verified overlay payload before closing an application", async () => {
  await assert.rejects(closeOverlayProcesses(target), /verified upgrade payload/);
  await assert.rejects(closeOverlayProcesses(target, { verifiedPayload: "relative" }), /verified upgrade payload/);
});

test("rejects Agent endpoint and PID drift before sending an authenticated shutdown", () => {
  const socket = win32.join(home, "run", "daemon.transport.json");
  const agent = { pid: 3232, home };
  const original = { version: 1, pid: agent.pid, instanceId: "chosen", socket };
  assert.equal(matchesOverlayAgentEndpoint(agent, original, socket, "chosen"), true);
  assert.equal(matchesOverlayAgentEndpoint(agent, { ...original, pid: 4112 }, socket, "chosen"), false);
  assert.equal(matchesOverlayAgentEndpoint(agent, { ...original, instanceId: "after-restart" }, socket, "chosen"), false);
  assert.equal(matchesOverlayAgentEndpoint(agent, { ...original, socket: socket.replace("daemon.transport.json","different.json") }, socket), false);
});

test("binds legacy desktop confirmation to the displayed PID and exact Windows creation time", () => {
  const windows = [{ pid: 131, creationTime }, { pid: 132, creationTime }];
  const confirmed = [`131:${creationTime}`, `132:${creationTime}`];
  assert.equal(matchesLegacyDesktopConfirmation(windows, confirmed), true);
  assert.equal(matchesLegacyDesktopConfirmation(windows.slice(1), confirmed), true);
  assert.equal(matchesLegacyDesktopConfirmation(windows, undefined), false);
  assert.equal(matchesLegacyDesktopConfirmation(windows, [confirmed[0]]), false);
  assert.equal(matchesLegacyDesktopConfirmation(windows, [`131:${BigInt(creationTime) + 1n}`, confirmed[1]]), false);
  assert.equal(matchesLegacyDesktopConfirmation([{ pid: 133, creationTime }], confirmed), false);
  assert.equal(matchesLegacyDesktopConfirmation([], confirmed), false);
});

test("keeps Windows process JSON and shortcut paths separate from console output", () => {
  const inventory = { ...login, processes: [row(103, node, daemon + " --scheduled")] };
  const json = JSON.stringify(inventory).padEnd(999);
  assert.throws(() => JSON.parse(json + "\0"), SyntaxError);
  const frame = Buffer.from("\x1e" + json + "\x1f");
  const noisy = Buffer.concat([Buffer.from("\ufeffwarning\r\n"), frame, Buffer.from("\0\r\n{}")]);
  assert.deepEqual(readShellResult(noisy, "process check"), inventory);
  assert.deepEqual(classifyOverlayProcesses(target, readShellResult(noisy).processes, login).agents[0].home, home);
  const path = String.raw`C:\Users\中文 & !\桌面 📁`;
  assert.equal(readShellResult(Buffer.from("\x1e" + JSON.stringify(path) + "\x1f\0")), path);
});

test("rejects absent, ambiguous, truncated or corrupt Windows replies without disclosing their contents", () => {
  const frame = '\x1e{"private":"command line"}\x1f';
  for (const bytes of [Buffer.from("{}"), Buffer.from(frame + frame), Buffer.from(frame.slice(0, -1)),
    Buffer.from(frame.replace("}", "}{}")), Buffer.from(frame.replace("}", "}\0")), Buffer.from([30, 34, 255, 34, 31])]) {
    assert.throws(() => readShellResult(bytes, "process check"), error =>
      error.message.includes("process check") && !error.message.includes("private"));
  }
});

test("Windows PowerShell returns Unicode regardless of console encoding and incidental output",
  { skip: process.platform !== "win32" }, async () => {
    const result = await runWindowsShell("path check", `
      [Console]::OutputEncoding = [Text.Encoding]::ASCII
      [Console]::Out.WriteLine('diagnostic output')
      @{ path = $env:PSPORE_TEST_PATH; processes = @() }
    `, { PSPORE_TEST_PATH: target });
    assert.deepEqual(result, { path: target, processes: [] });
    await assert.rejects(runWindowsShell("path check", "throw 'failure'"), /path check/);
  });
