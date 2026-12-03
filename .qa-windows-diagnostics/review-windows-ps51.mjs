import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve, win32 } from "node:path";
import { pathToFileURL } from "node:url";

assert.equal(process.platform, "win32", "Run on a Windows x64 test runner");
const dist = resolve(process.argv[2] ?? "dist");
const load = (path) => import(pathToFileURL(resolve(dist, path)).href);
const { windowsProcessDiagnosticsScript, windowsProcessDiagnosticsWorkerScript, decodeWindowsProcessDiagnostics } =
  await load("shell/windows-process-diagnostics.js");
const { WINDOWS_PROCESS_IMAGE_QUERY, protectedProcessCollector } = await load("shell/windows-protected-process-node.js");
const requestId = "0123456789abcdef0123456789abcdef";
const ordinary = windowsProcessDiagnosticsScript("standard", requestId);
const broker = windowsProcessDiagnosticsScript("administrator", requestId);
const worker = windowsProcessDiagnosticsWorkerScript();
const nativeStart = worker.indexOf("function New-pSporeNative ");
const nativeEnd = worker.indexOf("function New-pSporeError");
assert.ok(nativeStart >= 0 && nativeEnd > nativeStart, "Refresh references to the Windows native declarations");
const native = worker.slice(nativeStart, nativeEnd);

const tests = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
if ($PSVersionTable.PSVersion.Major -ne 5 -or $PSVersionTable.PSVersion.Minor -ne 1) {
  throw 'Expected Windows PowerShell 5.1'
}
[Console]::Error.WriteLine('WinPS 5.1: decode inputs')
function NextSource {
  return [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String([Console]::In.ReadLine()))
}
$ordinary = NextSource
$broker = NextSource
$worker = NextSource
$native = NextSource
$query = NextSource
$collector = NextSource
$fixtureNode = NextSource
[Console]::Error.WriteLine('WinPS 5.1: parse three scripts')
foreach ($source in @($ordinary, $broker, $worker)) {
  $tokens = $null
  $parseErrors = $null
  $null = [Management.Automation.Language.Parser]::ParseInput($source, [ref]$tokens, [ref]$parseErrors)
  if ($parseErrors.Count) { throw (($parseErrors | ForEach-Object Message) -join '; ') }
}
[Console]::Error.WriteLine('WinPS 5.1: run fixed process query')
$sample = & ([ScriptBlock]::Create('$rows = @(' + [Environment]::NewLine + $query + [Environment]::NewLine + '); $rows'))
if (!($sample -is [array]) -or $sample.Count -ne 10) { throw 'No real ten-row process sample' }
foreach ($row in $sample) {
  if ($row.workingSetBytes -lt 0 -or $row.pid -lt 0 -or !$row.name) { throw 'Invalid fixed query row' }
}

# Resolve the actual generated Reflection.Emit signatures. Connect only a pipe
# in this process using the same directional rights. This never starts a worker.
[Console]::Error.WriteLine('WinPS 5.1: bind native declarations')
. ([ScriptBlock]::Create($native))
$binding = New-pSporeNative
$sessionName = 'pspore-proc-' + [Guid]::NewGuid().ToString('N')
$server = [IO.Pipes.NamedPipeServerStream]::new($sessionName, [IO.Pipes.PipeDirection]::In,
  1, [IO.Pipes.PipeTransmissionMode]::Byte, [IO.Pipes.PipeOptions]::Asynchronous)
$clientRights = [IO.Pipes.PipeAccessRights]::WriteData -bor [IO.Pipes.PipeAccessRights]::ReadAttributes -bor [IO.Pipes.PipeAccessRights]::Synchronize
$client = [IO.Pipes.NamedPipeClientStream]::new('.', $sessionName, $clientRights,
  [IO.Pipes.PipeOptions]::Asynchronous, [Security.Principal.TokenImpersonationLevel]::Anonymous, [IO.HandleInheritability]::None)
try {
  [Console]::Error.WriteLine('WinPS 5.1: connect local pipe')
  $waiting = $server.BeginWaitForConnection($null, $null)
  $client.Connect(5000)
  if (!$waiting.AsyncWaitHandle.WaitOne(5000)) { throw 'Timed out waiting for the local pipe connection' }
  $server.EndWaitForConnection($waiting)
  [Console]::Error.WriteLine('WinPS 5.1: verify both pipe process IDs')
  [uint32]$serverPid = 0
  [uint32]$clientPid = 0
  if (!$binding::GetNamedPipeServerProcessId($client.SafePipeHandle.DangerousGetHandle(), [ref]$serverPid) -or $serverPid -ne $PID) {
    throw 'GetNamedPipeServerProcessId failed on the outbound client handle'
  }
  if (!$binding::GetNamedPipeClientProcessId($server.SafePipeHandle.DangerousGetHandle(), [ref]$clientPid) -or $clientPid -ne $PID) {
    throw 'GetNamedPipeClientProcessId failed on the inbound server handle'
  }
  [Console]::Error.WriteLine('WinPS 5.1: send one pipe byte')
  $buffer = [byte[]]::new(1)
  $read = $server.ReadAsync($buffer, 0, 1)
  $write = $client.WriteAsync([byte[]]@(42), 0, 1)
  if (!$write.Wait(5000) -or !$read.Wait(5000) -or $read.Result -ne 1 -or $buffer[0] -ne 42) {
    throw 'Expected one byte from the local pipe within five seconds'
  }
} finally { $client.Dispose(); $server.Dispose() }

[Console]::Error.WriteLine('WinPS 5.1: read token and JSON array forms')
$n = Get-pSporeTokenValue $binding 20
$one = ConvertFrom-Json -InputObject '[{"pid":1}]'
$two = ConvertFrom-Json -InputObject '[{"pid":1},{"pid":2}]'
$parsedOne = @(foreach ($row in $one) { $row })
$parsedTwo = @(foreach ($row in $two) { $row })
if ($parsedOne.Count -ne 1 -or $parsedOne[0].pid -ne 1 -or $parsedTwo.Count -ne 2 -or $parsedTwo[1].pid -ne 2) {
  throw 'The Windows PowerShell JSON array handling changed'
}
$report = @{ powershell = $PSVersionTable.PSVersion.ToString(); scriptsParsed = 3; queryRows = $sample.Count;
  tokenElevated = ($n -ne 0); pipe = 'pass'; json = 'pass'; collector = 'not-requested' }
if ($fixtureNode) {
  [Console]::Error.WriteLine('WinPS 5.1: run pinned Node collector')
  # Drive the production Node collection step without invoking the privileged
  # broker or claiming this fixture validates the protected-directory ACL.
  function Get-pSporeProtectedFile([string]$relative) { return [IO.FileInfo]::new($fixtureNode) }
  . ([ScriptBlock]::Create($collector))
  $output = Invoke-pSporeProtectedNode
  if (!$output) { throw 'The pinned Node collector returned no stdout' }
  $parsed = ConvertFrom-Json -InputObject $output
  $rows = @(foreach ($row in $parsed) { $row })
  if ($rows.Count -ne 10) { throw 'No real ten-row Node process sample' }
  $report.collector = 'pass-with-runner-token'
}
[Console]::WriteLine((ConvertTo-Json -InputObject $report -Compress))
`;
const file = win32.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
function invoke(launcher, ...input) {
  const { status, stdout, stderr, error } = spawnSync(file, ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand",
    Buffer.from(launcher, "utf16le").toString("base64")], {
    encoding: "utf8",
    input: input.map((code) => Buffer.from(code, "utf16le").toString("base64")).join("\n") + "\n",
    timeout: 30_000,
    windowsHide: true,
  });
  if (error) throw new Error("Windows PowerShell probe did not finish:\n" + stderr, { cause: error });
  assert.equal(status, 0, stderr);
  return stdout;
}
const fixtureNode = process.argv[3] === "--current-node" ? process.execPath : process.argv[3] ? resolve(process.argv[3]) : "";
const report = JSON.parse(invoke(tests, ordinary, broker, worker, native, WINDOWS_PROCESS_IMAGE_QUERY,
  protectedProcessCollector(), fixtureNode));
const normalResult = invoke(
  "$ErrorActionPreference = 'Stop'\n"
  + "& ([ScriptBlock]::Create([Text.Encoding]::Unicode.GetString([Convert]::FromBase64String([Console]::In.ReadLine()))))",
  ordinary,
);
// Report only the shape of the real standard query, never process names or paths.
const result = decodeWindowsProcessDiagnostics(normalResult, "standard", requestId);
assert.equal(result.scope, "standard");
assert.equal(result.processes.length, 10);
assert.ok(result.permissionDeniedPids.every(pid =>
  result.processes.some(row => row.pid === pid && row.imagePath === null)));
report.permissionDeniedPaths = result.permissionDeniedPids.length;
report.ordinary = "pass";
console.log(JSON.stringify(report));
const invalid = '{"requestId":"other","ok":true,"scope":"standard","runtime":"powershell","processes":[]}';
assert.throws(() => decodeWindowsProcessDiagnostics(invalid, "standard", requestId), /valid result/);
