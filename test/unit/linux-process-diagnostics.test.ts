import assert from "node:assert/strict";
import { readFile, readlink } from "node:fs/promises";
import test from "node:test";

import {
  LinuxProcessDiagnosticsError,
  parseLinuxProcessPs,
  parseLinuxProcessStatus,
  runLinuxProcessDiagnostics,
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
