import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { win32 } from "node:path";
import test from "node:test";

import {
  decodeWindowsProcessDiagnostics,
  runWindowsProcessDiagnostics,
  WindowsProcessDiagnosticsError,
  windowsProcessDiagnosticsScript,
  windowsProcessDiagnosticsWorkerScript,
} from "../../src/shell/windows-process-diagnostics.js";
import { WINDOWS_PROCESS_IMAGE_QUERY } from "../../src/shell/windows-protected-process-node.js";

const requestId = "a".repeat(32);
const processes = [
  { pid: 320, name: "演示程序", workingSetBytes: 4_000_000, imagePath: String.raw`C:\Program Files\Demo\app.exe` },
  { pid: 4, name: "System", workingSetBytes: 100_000, imagePath: null },
];
const success = { requestId, ok: true, scope: "standard", runtime: "powershell", processes };

test("accepts sorted local rows and keeps inaccessible image paths null", () => {
  assert.deepEqual(decodeWindowsProcessDiagnostics(JSON.stringify(success), "standard", requestId), {
    scope: "standard", runtime: "powershell", processes,
  });
  for (const runtime of ["node", "powershell"]) {
    assert.deepEqual(decodeWindowsProcessDiagnostics(
      JSON.stringify({ ...success, scope: "administrator", runtime }),
      "administrator",
      requestId,
    ), { scope: "administrator", runtime, processes });
  }
  assert.deepEqual(decodeWindowsProcessDiagnostics(
    JSON.stringify({ ...success, processes: [] }), "standard", requestId,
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
  assert.match(standard, /\$administrator.*'elevation-unverified'/u);
  assert.doesNotMatch(standard, /RunAs|NamedPipe|Invoke-pSporeProtectedNode/u);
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

test("Windows PowerShell 5.1 parses the standard, administrator broker and protected helper scripts", {
  skip: process.platform !== "win32",
}, () => {
  const root = process.env["SystemRoot"];
  assert.ok(root);
  const systemPowerShell = win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const scripts = [
    windowsProcessDiagnosticsScript("standard", requestId),
    windowsProcessDiagnosticsScript("administrator", requestId),
    windowsProcessDiagnosticsWorkerScript(),
  ];
  const parser = String.raw`
$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSVersion.Major -ne 5 -or $PSVersionTable.PSVersion.Minor -ne 1) { throw 'Expected Windows PowerShell 5.1' }
$scripts = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
foreach ($source in $scripts) {
  $tokens = $null
  $parseErrors = $null
  $null = [System.Management.Automation.Language.Parser]::ParseInput($source, [ref]$tokens, [ref]$parseErrors)
  if ($parseErrors.Count) { throw ($parseErrors.Message -join [Environment]::NewLine) }
}
[Console]::WriteLine('Parsed ' + $scripts.Count + ' scripts')
`;
  assert.equal(execFileSync(systemPowerShell, [
    "-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(parser, "utf16le").toString("base64"),
  ], { input: JSON.stringify(scripts), encoding: "utf8", windowsHide: true, timeout: 15_000 }).trim(), "Parsed 3 scripts");
});

test("ordinary Windows token returns actual local process names and working-set sizes", {
  skip: process.platform !== "win32",
}, async (context) => {
  const result = await runWindowsProcessDiagnostics("standard").catch((error: unknown) => {
    if (error instanceof WindowsProcessDiagnosticsError && error.code === "elevation-unverified" &&
      process.env["PSPORE_REQUIRE_STANDARD_DIAGNOSTICS"] !== "1") {
      context.skip("The Windows test process is elevated. Run with an ordinary account and PSPORE_REQUIRE_STANDARD_DIAGNOSTICS=1.");
      return undefined;
    }
    throw error;
  });
  if (!result) return;
  assert.equal(result.scope, "standard");
  assert.equal(result.runtime, "powershell");
  assert.equal(result.processes.length, 10);
  assert.ok(result.processes.some(({ workingSetBytes }) => workingSetBytes > 0));
});
