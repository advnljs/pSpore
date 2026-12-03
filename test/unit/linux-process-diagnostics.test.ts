import assert from "node:assert/strict";
import { readFile, readlink } from "node:fs/promises";
import test from "node:test";

import {
  isActiveLinuxGraphicalSession,
  LinuxProcessDiagnosticsError,
  linuxProcessAuthenticationFailure,
  parseLinuxProcessPs,
  parseLinuxProcessStatus,
  runLinuxProcessDiagnostics,
  selectLinuxProcessAuthentication,
} from "../../src/shell/linux-process-diagnostics.js";

test("reads Linux KiB RSS as bytes without assuming the host page size", () => {
  const status = "Name:\t进程 带空格\nPid:\t131\nVmRSS:\t    12345 kB\n";
  assert.deepEqual(parseLinuxProcessStatus(status, 131), {
    pid: 131, name: "进程 带空格", workingSetBytes: 12_641_280,
  });
  assert.equal(parseLinuxProcessStatus(status, 987), undefined);
  assert.equal(parseLinuxProcessStatus(status.replace("12345 kB", "12345 pages"), 131), undefined);
  assert.equal(parseLinuxProcessStatus(status.replace("12345", "9007199254740991"), 131), undefined);
  assert.equal(parseLinuxProcessStatus("Name:\tkthread\nPid:\t77\n", 77), undefined);
});

test("preserves names from procfs while replacing control characters", () => {
  const status = String.raw`a\\literal\n程序`;
  assert.equal(parseLinuxProcessStatus(`Name:\t${status}\nPid:\t39\nVmRSS:\t0 kB\n`, 39)?.name, "a\\literal\ufffd程序");
  assert.equal(parseLinuxProcessStatus("Name:\t\nPid:\t39\nVmRSS:\t0 kB\n", 39)?.name, "");
});

const psRow = (pid: number, kib: number, name: string, path = "-") => ` ${pid}  ${kib} ${name.padEnd(128)} ${path}`;

test("keeps process and executable names with spaces and sorts ps output by numeric RSS", () => {
  assert.deepEqual(parseLinuxProcessPs([
    psRow(15, 90, "worker low", "/tmp/示例 程序"),
    psRow(203, 1100, "worker high", "/var/lib/应用 程序 "),
    psRow(8, 1100, "worker tie", "/usr/bin/worker"),
    psRow(29, 0, "worker no permissions"),
    psRow(31, 0, "worker ambiguous path", "/tmp/maybe?escaped"),
  ].join("\n") + "\n"), [
    { pid: 8, name: "worker tie", workingSetBytes: 1_126_400, imagePath: "/usr/bin/worker" },
    { pid: 203, name: "worker high", workingSetBytes: 1_126_400, imagePath: "/var/lib/应用 程序 " },
    { pid: 15, name: "worker low", workingSetBytes: 92_160, imagePath: "/tmp/示例 程序" },
    { pid: 29, name: "worker no permissions", workingSetBytes: 0, imagePath: null },
    { pid: 31, name: "worker ambiguous path", workingSetBytes: 0, imagePath: null },
  ]);
});

test("rejects ambiguous rows and limits the diagnostic to ten measured processes", () => {
  assert.throws(() => parseLinuxProcessPs("1 2 short invalid field spec\n"), { code: "failed" });
  assert.throws(() => parseLinuxProcessPs([psRow(1, 2, "abc"), psRow(1, 3, "def")].join("\n")), { code: "failed" });
  const rows = Array.from({ length: 15 }, (_, index) => psRow(index + 1, index, "worker fixture"));
  assert.deepEqual(parseLinuxProcessPs(rows.join("\n")).map(row => row.pid), [15, 14, 13, 12, 11, 10, 9, 8, 7, 6]);
});

test("reports cancellation before starting any Linux diagnostic", async () => {
  await assert.rejects(runLinuxProcessDiagnostics("administrator", AbortSignal.abort()),
    (error: unknown) => error instanceof LinuxProcessDiagnosticsError && error.code === "cancelled");
  if (process.platform !== "linux") {
    await assert.rejects(runLinuxProcessDiagnostics("standard"), { code: "unsupported" });
  }
});

test("requires the current user's active, unlocked local graphical session for Polkit", () => {
  const x11 = "User=1001\nClass=user\nActive=yes\nRemote=no\nLockedHint=no\nType=x11\n";
  assert.equal(isActiveLinuxGraphicalSession(x11, 1001), true);
  assert.equal(isActiveLinuxGraphicalSession(x11.replace("x11", "wayland"), 1001), true);
  assert.equal(isActiveLinuxGraphicalSession(x11, 1002), false);
  for (const output of [
    x11.replace("Active=yes", "Active=no"), x11.replace("Remote=no", "Remote=yes"),
    x11.replace("LockedHint=no", "LockedHint=yes"), x11.replace("Type=x11", "Type=tty"),
    x11.replace("Class=user", "Class=greeter"), x11.replace("Remote=no\n", ""), x11 + "Remote=yes\n",
  ]) assert.equal(isActiveLinuxGraphicalSession(output, 1001), false);
});

test("chooses existing sudo authentication first and otherwise uses only the registered Polkit agent", () => {
  const sudo = "/usr/bin/sudo", pkexec = "/usr/bin/pkexec", ps = "/usr/bin/ps";
  const askpass = { SUDO_ASKPASS: "/usr/lib/openssh/ssh-askpass", DISPLAY: ":0" };
  const available = { sudo, askpass, pkexec, activeGraphicalSession: true };
  const terminal = selectLinuxProcessAuthentication({ ...available, terminal: true }, ps);
  const graphicalSudo = selectLinuxProcessAuthentication(available, ps);
  const polkit = selectLinuxProcessAuthentication({ sudo, pkexec, activeGraphicalSession: true }, ps);
  const query = [ps, "-e", "--sort=-rss,pid", "-ww", "-o", "pid=", "-o", "rss=", "-o", "comm:128=", "-o", "exe="];
  assert.equal(terminal?.file, sudo);
  assert.deepEqual(terminal?.arguments, ["-k", "-u", "root", "--", ...query]);
  assert.equal(terminal?.env["SUDO_ASKPASS"], undefined);
  assert.equal(graphicalSudo?.file, sudo);
  assert.deepEqual(graphicalSudo?.arguments, ["-k", "-A", "-u", "root", "--", ...query]);
  assert.equal(graphicalSudo?.env["SUDO_ASKPASS"], askpass.SUDO_ASKPASS);
  assert.equal(polkit?.file, pkexec);
  assert.deepEqual(polkit?.arguments, ["--disable-internal-agent", ...query]);
  assert.equal(polkit?.env["SUDO_ASKPASS"], undefined);
  assert.equal(selectLinuxProcessAuthentication({ sudo, pkexec, activeGraphicalSession: false }, ps), undefined);
  assert.equal(selectLinuxProcessAuthentication({ sudo, activeGraphicalSession: true }, ps), undefined);
});

test("reports true Polkit dismissal separately from sudo's ambiguous status", () => {
  assert.equal(linuxProcessAuthenticationFailure("pkexec", 126, null), "cancelled");
  assert.equal(linuxProcessAuthenticationFailure("pkexec", 127, null), "authorization-incomplete");
  assert.equal(linuxProcessAuthenticationFailure("sudo", 126, null), "authorization-incomplete");
  assert.equal(linuxProcessAuthenticationFailure("sudo", 1, null), "authorization-incomplete");
  assert.equal(linuxProcessAuthenticationFailure("sudo", undefined, "SIGINT"), "cancelled");
});

test("reads actual Linux process identities and paths without invoking an interpreter", {
  skip: process.platform !== "linux",
}, async () => {
  const result = await runLinuxProcessDiagnostics("standard");
  assert.equal(result.scope, "standard");
  assert.equal(result.runtime, "node");
  assert.ok(result.processes.length > 0 && result.processes.length <= 10);
  assert.ok(result.processes.some(row => row.workingSetBytes > 0));
  assert.ok(result.processes.every((row, i, rows) =>
    i === 0 || row.workingSetBytes <= rows[i - 1]!.workingSetBytes));
  assert.ok(result.permissionDeniedPids.every(pid =>
    result.processes.some(row => row.pid === pid && row.imagePath === null)));
  const self = result.processes.find(row => row.pid === process.pid);
  if (self) {
    assert.equal(self.imagePath, await readlink("/proc/self/exe"));
    assert.equal(self.name, parseLinuxProcessStatus(await readFile("/proc/self/status", "utf8"), process.pid)?.name);
  }
});
