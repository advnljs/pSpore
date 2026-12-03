import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, lstat, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

assert.equal(process.platform, "linux");
assert.notEqual(process.geteuid(), 0, "Run the probe as an ordinary user.");
const mode = process.argv[2];
assert.ok(["standard", "noninteractive", "administrator"].includes(mode));
const { runLinuxProcessDiagnostics } = await import(
  pathToFileURL(resolve("src/shell/linux-process-diagnostics.ts"))
);
const work = await mkdtemp(join(tmpdir(), "pspore-linux-process-diagnostics-"));
const children = [];
const marker = join(work, "unexpected-program-executed");
const environment = { ...process.env };

function startMemory(mib, name, foreignUser = false) {
  const source = [
    "import ctypes, os, signal, sys",
    "ctypes.CDLL(None).prctl(15, sys.argv[2].encode(), 0, 0, 0)",
    "data = bytearray(int(sys.argv[1]) * 1024 * 1024)",
    "for index in range(0, len(data), 4096): data[index] = 1",
    "signal.alarm(30)",
    "print(os.getpid(), flush=True)",
    "signal.pause()",
  ].join("\n");
  const args = ["-c", source, String(mib), name];
  // The extra fixture runs as Ubuntu's unprivileged nobody user, through the
  // runner's preexisting no-password policy. The project request still uses its
  // own one-shot, fixed root-owned ps operation.
  const child = foreignUser
    ? spawn("/usr/bin/sudo", ["-k", "-n", "-u", "nobody", "--", "/usr/bin/python3", ...args], { stdio: ["ignore", "pipe", "inherit"] })
    : spawn("/usr/bin/python3", args, { stdio: ["ignore", "pipe", "inherit"] });
  children.push(child);
  return new Promise((done, reject) => {
    let output = "";
    const timer = setTimeout(() => reject(new Error("Memory fixture startup timed out")), 10_000);
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.once("exit", (code) => { clearTimeout(timer); reject(new Error("Memory fixture exited: " + code)); });
    child.stdout.on("data", (chunk) => {
      output += chunk.toString("ascii");
      const pid = /^(\d+)\r?\n/u.exec(output)?.[1];
      if (pid) { clearTimeout(timer); done(Number(pid)); }
    });
  });
}

async function verifyTrusted(executable) {
  let path = await realpath(executable);
  while (true) {
    const item = await stat(path);
    assert.equal(item.uid, 0, path + " owner");
    assert.equal(item.mode & 0o022, 0, path + " allows non-root writes");
    const parent = dirname(path);
    if (parent === path) return;
    path = parent;
  }
}

function validate(result, scope, runtime, larger, smaller, expectDenied = false) {
  assert.equal(result.scope, scope);
  assert.equal(result.runtime, runtime);
  assert.equal(result.processes.length, 10);
  assert.equal(new Set(result.processes.map(({ pid }) => pid)).size, 10);
  assert.ok(Array.isArray(result.permissionDeniedPids));
  assert.equal(new Set(result.permissionDeniedPids).size, result.permissionDeniedPids.length);
  for (const pid of result.permissionDeniedPids) {
    assert.equal(result.processes.find((row) => row.pid === pid)?.imagePath, null);
  }
  for (const [index, row] of result.processes.entries()) {
    assert.ok(Number.isSafeInteger(row.pid) && row.pid > 0);
    assert.ok(row.name.length > 0);
    assert.ok(Number.isSafeInteger(row.workingSetBytes) && row.workingSetBytes >= 0);
    assert.equal(row.workingSetBytes % 1024, 0);
    assert.ok(row.imagePath === null || row.imagePath.startsWith("/"));
    if (index) assert.ok(result.processes[index - 1].workingSetBytes >= row.workingSetBytes);
  }
  const a = result.processes.findIndex(({ pid }) => pid === larger);
  const b = result.processes.findIndex(({ pid }) => pid === smaller);
  assert.ok(a >= 0 && b > a, "Both touched-memory fixtures rank in order: " + a + ", " + b);
  assert.ok(result.processes[a].workingSetBytes >= 240 * 1024 * 1024);
  assert.ok(result.processes[b].workingSetBytes >= 120 * 1024 * 1024);
  assert.equal(result.processes[a].name, "pSpore high");
  assert.equal(result.processes[b].name, "pSpore low");
  if (expectDenied) {
    assert.equal(result.processes[a].imagePath, null);
    assert.ok(result.permissionDeniedPids.includes(larger), "Foreign process must report a real permission denial");
  } else {
    assert.match(result.processes[a].imagePath, /^\/usr\/bin\/python3(?:\.\d+)?$/u);
    assert.ok(!result.permissionDeniedPids.includes(larger));
  }
  assert.match(result.processes[b].imagePath, /^\/usr\/bin\/python3(?:\.\d+)?$/u);
  return { scope, runtime, rows: 10, fixtureRanks: [a + 1, b + 1] };
}

try {
  const canaryDirectory = join(work, "bin");
  await mkdir(canaryDirectory);
  for (const name of ["ps", "sudo", "askpass"]) {
    await writeFile(join(canaryDirectory, name), "#!/bin/sh\n: > \"$PSPORE_QA_CANARY_MARKER\"\nexit 125\n", { mode: 0o700 });
  }
  process.env.PATH = canaryDirectory + ":" + environment.PATH;
  process.env.SUDO_ASKPASS = join(canaryDirectory, "askpass");
  process.env.PSPORE_QA_CANARY_MARKER = marker;
  process.env.PS_FORMAT = "pid";
  process.env.COLUMNS = "8";

  const aborted = AbortSignal.abort();
  await assert.rejects(runLinuxProcessDiagnostics("administrator", aborted), { code: "cancelled" });
  const foreign = mode === "administrator";
  const [larger, smaller] = await Promise.all([startMemory(256, "pSpore high", foreign), startMemory(128, "pSpore low")]);
  const standard = await runLinuxProcessDiagnostics("standard");
  const report = [validate(standard, "standard", "node", larger, smaller, foreign)];
  if (mode === "noninteractive") {
    await assert.rejects(runLinuxProcessDiagnostics("administrator"), { code: "authentication-unavailable" });
    report.push({ scope: "administrator", status: "authentication-unavailable" });
  }
  if (mode === "administrator") {
    await verifyTrusted("/usr/bin/sudo");
    await verifyTrusted("/usr/bin/ps");
    const elevated = await runLinuxProcessDiagnostics("administrator");
    report.push(validate(elevated, "administrator", "ps", larger, smaller));
    const previouslyUnreadable = new Set(standard.processes.filter(({ imagePath }) => imagePath === null).map(({ pid }) => pid));
    report.push({
      samePidImagesRestored: elevated.processes.filter(({ pid, imagePath }) => imagePath && previouslyUnreadable.has(pid)).length,
      osAuthentication: "GitHub runner policy; no password challenge or human acceptance verified",
    });
  }
  await assert.rejects(lstat(marker), { code: "ENOENT" });
  process.stdout.write(JSON.stringify({ mode, report }) + "\n");
} finally {
  for (const child of children) child.kill();
  await rm(work, { recursive: true, force: true });
}
