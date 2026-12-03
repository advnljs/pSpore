import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { win32 } from "node:path";
import test from "node:test";

import {
  decodeWindowsProcessDiagnostics,
  runWithWindowsStandardProcessDeadline,
  runWindowsProcessDiagnostics,
  WindowsProcessDiagnosticsError,
  windowsProcessDiagnosticsScript,
  windowsProcessDiagnosticsWorkerScript,
} from "../../src/shell/windows-process-diagnostics.js";
import { WINDOWS_PROCESS_IMAGE_QUERY } from "../../src/shell/windows-protected-process-node.js";

const requestId = "a".repeat(32);
const processes = [
  { pid: 320, name: "演示程序", workingSetBytes: 4_000_000, imagePath: String.raw`C:\Program Files\Demo\app.exe` },
  { pid: 240, name: "Protected", workingSetBytes: 2_000_000, imagePath: null },
  { pid: 180, name: "Unavailable", workingSetBytes: 1_000_000, imagePath: null },
  { pid: 4, name: "System", workingSetBytes: 100_000, imagePath: null },
];
const permissionDeniedPids = [240];
const success = { requestId, ok: true, scope: "standard", runtime: "powershell", processes, permissionDeniedPids };

test("accepts sorted local rows and keeps inaccessible image paths null", () => {
  assert.deepEqual(decodeWindowsProcessDiagnostics(JSON.stringify(success), "standard", requestId), {
    scope: "standard", runtime: "powershell", processes, permissionDeniedPids,
  });
  for (const runtime of ["node", "powershell"]) {
    assert.deepEqual(decodeWindowsProcessDiagnostics(
      JSON.stringify({ ...success, scope: "administrator", runtime }),
      "administrator",
      requestId,
    ), { scope: "administrator", runtime, processes, permissionDeniedPids });
  }
  assert.deepEqual(decodeWindowsProcessDiagnostics(
    JSON.stringify({ ...success, processes: [], permissionDeniedPids: [] }), "standard", requestId,
  ).processes, []);
});

test("preserves cancellation, policy denial, protected install and token verification failures", () => {
  for (const code of [
    "cancelled", "not-interactive", "consent-unavailable", "protected-install-required", "elevation-unverified",
    "script-policy-restricted", "script-signature-required", "failed",
  ]) {
    assert.throws(() => decodeWindowsProcessDiagnostics(
      JSON.stringify({ requestId, ok: false, code }), "administrator", requestId,
    ), (error) => error instanceof WindowsProcessDiagnosticsError && error.code === code);
  }
});

test("rejects a mismatched identity, scope, runtime, or malformed or excessive rows", () => {
  const malformed = [
    { ...success, requestId: "b".repeat(32) },
    { ...success, scope: "administrator" },
    { ...success, runtime: "node" },
    { ...success, unexpected: null },
    { ...success, permissionDeniedPids: undefined },
    { ...success, permissionDeniedPids: [4] },
    { ...success, permissionDeniedPids: [320] },
    { ...success, permissionDeniedPids: [240, 240] },
    { ...success, permissionDeniedPids: [9999] },
    { ...success, permissionDeniedPids: ["240"] },
    { ...success, processes: [...processes].reverse() },
    { ...success, processes: [processes[0], { ...processes[1], pid: 320 }] },
    { ...success, processes: [{ ...processes[0], pid: 1.5 }] },
    { ...success, processes: [{ ...processes[0], name: "invalid\nname" }] },
    { ...success, processes: [{ ...processes[0], workingSetBytes: -1 }] },
    { ...success, processes: [{ ...processes[0], workingSetBytes: Number.MAX_SAFE_INTEGER + 1 }] },
    { ...success, processes: [{ ...processes[0], imagePath: "relative.exe" }] },
    { ...success, processes: [{ ...processes[0], extra: null }] },
    { ...success, processes: Array.from({ length: 11 }, (_, pid) => ({ ...processes[0], pid })) },
    { requestId, ok: false, code: "cancelled", extra: null },
    { requestId, ok: false, code: "arbitrary" },
    null,
  ];
  for (const response of malformed) {
    assert.throws(() => decodeWindowsProcessDiagnostics(JSON.stringify(response), "standard", requestId), { code: "failed" });
  }
  assert.throws(() => decodeWindowsProcessDiagnostics(" ".repeat(128 * 1024) + JSON.stringify(success), "standard", requestId), { code: "failed" });
});

test("uses the fixed standard query and accepts only an internally formatted request identity", () => {
  const standard = windowsProcessDiagnosticsScript("standard", requestId);
  assert.ok(standard.includes(WINDOWS_PROCESS_IMAGE_QUERY));
  assert.doesNotMatch(standard, /RunAs|NamedPipe|Invoke-pSporeProtectedNode|IsInRole/u);
  assert.match(standard, /\$getMainModule.Invoke\(\$proc, \$null\)/u);
  assert.match(standard, /if \(\$row.permissionDenied\) \{ \$row.pid \}/u);
  for (const invalid of ["extra", requestId + "\n", requestId.toUpperCase(), "'; exit 0"]) {
    assert.throws(() => windowsProcessDiagnosticsScript("administrator", invalid), { code: "failed" });
  }
});

test("the one-shot broker invokes a protected static helper and both ends bind the local peer", () => {
  const broker = windowsProcessDiagnosticsScript("administrator", requestId);
  const worker = windowsProcessDiagnosticsWorkerScript();
  assert.match(broker, /Get-pSporeProtectedProcessHelper\s+if \(!\$helper\)/u);
  assert.match(broker, /Verb='RunAs'/u);
  assert.match(broker, /ArgumentList=@\('-NoLogo','-NoProfile','-NonInteractive','-File'/u);
  assert.match(broker, /GetNamedPipeClientProcessId.*\$clientPid -ne \$child.Id/u);
  assert.match(broker, /\$value.requestId -cne \$requestId/u);
  assert.match(broker, /GetThreadDesktop.*GetCurrentThreadId/u);
  assert.match(broker, /WTSGetActiveConsoleSessionId\(\) -ne \$session/u);
  assert.match(broker, /OpenInputDesktop/u);
  assert.match(broker, /@\(1,2,3,4,5\) -contains \$policy.GetValue\('ConsentPromptBehaviorAdmin', 5\)/u);
  assert.match(broker, /NativeErrorCode -eq 1223\)[\s\S]*'cancelled'/u);
  assert.match(broker, /Get-ExecutionPolicy[\s\S]*'Restricted'[\s\S]*'script-policy-restricted'/u);
  assert.match(broker, /Zone.Identifier[\s\S]*Get-AuthenticodeSignature[\s\S]*TrustedPublisher/u);
  assert.ok(broker.indexOf("$policyFailure = Get-pSporeWorkerPolicyFailure") < broker.indexOf("Verb='RunAs'"));
  assert.doesNotMatch(broker, /-EncodedCommand|['"]-ExecutionPolicy|Set-ExecutionPolicy|Add-Type/u);
  assert.doesNotMatch(broker, /Invoke-pSporeProtectedNode/u);
  assert.match(worker, /ValidatePattern\('\\Apspore-proc-\[a-f0-9\]\{32\}\\z'\)/u);
  assert.match(worker, /PipeAccessRights\]::WriteData/u);
  assert.match(worker, /TokenImpersonationLevel\]::Anonymous/u);
  assert.match(worker, /GetNamedPipeServerProcessId.*\$serverPid -ne \$brokerPid/u);
  assert.match(worker, /Get-pSporeTokenValue \$native 20\) -eq 1 -and \$administrator.*SessionId -eq \$brokerSession/u);
  assert.match(worker, /\$PSCommandPath -ine \$expectedHelper/u);
  assert.match(worker, /if \(\$broker.HasExited\) \{ return \}\s+\$protected = Invoke-pSporeProtectedNode/u);
  assert.match(worker, /\$protected = Invoke-pSporeProtectedNode/u);
  assert.ok(worker.includes(WINDOWS_PROCESS_IMAGE_QUERY));
  assert.doesNotMatch(worker, /ExecutionPolicy|Add-Type|PipeDirection\]::InOut/u);
});

test("aborts before spawning and declines unsupported hosts", async () => {
  const signal = AbortSignal.abort();
  await assert.rejects(runWindowsProcessDiagnostics("administrator", signal), { name: "AbortError" });
  if (process.platform !== "win32") {
    await assert.rejects(runWindowsProcessDiagnostics("standard"), { code: "unsupported" });
  }
});

test("a standard PowerShell response can finish after the former 15-second cap", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const result = runWithWindowsStandardProcessDeadline((signal) => new Promise<string>((resolve) => {
    setTimeout(() => {
      assert.equal(signal.aborted, false);
      resolve("normal result");
    }, 16_000);
  }));
  context.mock.timers.tick(16_000);
  assert.equal(await result, "normal result");
});

test("only the standard query's own deadline produces a timeout", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const childFailure = Object.assign(new Error("child terminated"), { code: "ETIMEDOUT" });
  const child = (signal: AbortSignal) => new Promise<never>((_, reject) => {
    signal.addEventListener("abort", () => reject(childFailure), { once: true });
  });
  let childSignal: AbortSignal | undefined;
  const ranOut = assert.rejects(runWithWindowsStandardProcessDeadline((signal) => {
    childSignal = signal;
    return child(signal);
  }), { code: "timeout" });
  context.mock.timers.tick(59_999);
  assert.equal(childSignal?.aborted, false);
  context.mock.timers.tick(1);
  await ranOut;

  const caller = new AbortController();
  const cancelReason = new Error("user stopped the tool");
  const cancelled = assert.rejects(runWithWindowsStandardProcessDeadline(child, caller.signal),
    (error) => error === cancelReason);
  caller.abort(cancelReason);
  await cancelled;
  await assert.rejects(runWithWindowsStandardProcessDeadline(async () => { throw childFailure; }),
    (error) => error === childFailure);
  assert.throws(() => decodeWindowsProcessDiagnostics(JSON.stringify({ requestId, ok: false, code: "timeout" }),
    "standard", requestId), { code: "failed" });
});

test("Windows PowerShell 5.1 parses the standard, administrator broker and protected helper scripts", {
  skip: process.platform !== "win32",
}, () => {
  const root = process.env["SystemRoot"];
  assert.ok(root);
  const systemPowerShell = win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const scripts = {
    parsable: [
      windowsProcessDiagnosticsScript("standard", requestId),
      windowsProcessDiagnosticsScript("administrator", requestId),
      windowsProcessDiagnosticsWorkerScript(),
    ],
    query: WINDOWS_PROCESS_IMAGE_QUERY,
  };
  const parser = String.raw`
$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSVersion.Major -ne 5 -or $PSVersionTable.PSVersion.Minor -ne 1) { throw 'Expected Windows PowerShell 5.1' }
$scripts = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
foreach ($source in $scripts.parsable) {
  $tokens = $null
  $parseErrors = $null
  $null = [System.Management.Automation.Language.Parser]::ParseInput($source, [ref]$tokens, [ref]$parseErrors)
  if ($parseErrors.Count) { throw ($parseErrors.Message -join [Environment]::NewLine) }
}
$null = . ([ScriptBlock]::Create($scripts.query))
$ownModule = $getMainModule.Invoke([Diagnostics.Process]::GetCurrentProcess(), $null)
if (!$ownModule.FileName.EndsWith('\powershell.exe', [StringComparison]::OrdinalIgnoreCase)) {
  throw 'The explicit main-module getter did not return the current executable'
}
foreach ($code in @(5,1314)) {
  $wrapped = [Reflection.TargetInvocationException]::new([ComponentModel.Win32Exception]::new($code))
  if (!(Test-pSporeImagePermissionDenied $wrapped)) { throw 'Expected permission denial' }
}
if (!(Test-pSporeImagePermissionDenied ([UnauthorizedAccessException]::new()))) { throw 'Expected unauthorized-access denial' }
if (Test-pSporeImagePermissionDenied ([ComponentModel.Win32Exception]::new(299))) { throw 'Partial copy is not permission denial' }
if (Test-pSporeImagePermissionDenied ([InvalidOperationException]::new())) { throw 'Exited process is not permission denial' }
[Console]::WriteLine('Parsed ' + $scripts.parsable.Count + ' scripts and classified image query errors')
`;
  assert.equal(execFileSync(systemPowerShell, [
    "-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(parser, "utf16le").toString("base64"),
  ], { input: JSON.stringify(scripts), encoding: "utf8", windowsHide: true, timeout: 15_000 }).trim(),
  "Parsed 3 scripts and classified image query errors");
});

test("Windows standard scope returns actual rows and reports the test token's integrity level", {
  skip: process.platform !== "win32",
}, async (context) => {
  const root = process.env["SystemRoot"];
  assert.ok(root);
  const groups = execFileSync(win32.join(root, "System32", "whoami.exe"), ["/groups", "/fo", "csv", "/nh"], {
    encoding: "utf8", windowsHide: true, timeout: 10_000,
  });
  const integrity = /"S-1-16-(\d+)"/u.exec(groups)?.[1];
  assert.ok(integrity, "Unable to verify the current mandatory integrity level");
  if (process.env["PSPORE_REQUIRE_STANDARD_DIAGNOSTICS"] === "1") {
    assert.ok(Number(integrity) < 12288, "A low-privilege Windows token is required for this run");
  }
  context.diagnostic("Windows integrity level SID S-1-16-" + integrity);
  const result = await runWindowsProcessDiagnostics("standard");
  assert.equal(result.scope, "standard");
  assert.equal(result.runtime, "powershell");
  assert.equal(result.processes.length, 10);
  assert.ok(result.processes.some(({ workingSetBytes }) => workingSetBytes > 0));
  for (const pid of result.permissionDeniedPids) {
    assert.equal(result.processes.find(row => row.pid === pid)?.imagePath, null);
  }
});
