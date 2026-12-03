import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { realpath } from "node:fs/promises";
import { win32 } from "node:path";
import { promisify } from "node:util";

import { protectedProcessCollector, protectedProcessHelperResolver, WINDOWS_PROCESS_IMAGE_QUERY } from "./windows-protected-process-node.js";

export type WindowsProcessDiagnosticsScope = "standard" | "administrator";
export type WindowsProcessDiagnosticsErrorCode =
  | "cancelled" | "not-interactive" | "elevation-unverified" | "consent-unavailable"
  | "protected-install-required" | "script-policy-restricted" | "script-signature-required"
  | "failed" | "timeout" | "unsupported";

export interface WindowsProcessDiagnosticsResult {
  scope: WindowsProcessDiagnosticsScope;
  runtime: "node" | "powershell";
  processes: { pid: number; name: string; workingSetBytes: number; imagePath: string | null }[];
  permissionDeniedPids: number[];
}

const errorMessages: Record<WindowsProcessDiagnosticsErrorCode, string> = {
  cancelled: "The Windows elevation request was cancelled.",
  "not-interactive": "Open the app on the unlocked Windows console desktop before requesting administrator diagnostics.",
  "elevation-unverified": "The process diagnostics could not confirm the requested Windows permissions.",
  "consent-unavailable": "The current Windows permissions or UAC policy do not allow this interactive elevation request.",
  "protected-install-required": "Administrator diagnostics require the protected pSpore installation in Windows Program Files.",
  "script-policy-restricted": "Windows PowerShell's Restricted execution policy blocks the administrator helper. Standard diagnostics remain available.",
  "script-signature-required": "The current Windows PowerShell policy requires the installed administrator helper to be signed by a trusted publisher. Standard diagnostics remain available.",
  failed: "The Windows process diagnostics did not return a valid result.",
  timeout: "The standard Windows process query timed out after 60 seconds.",
  unsupported: "These system process diagnostics require Windows.",
};

export class WindowsProcessDiagnosticsError extends Error {
  constructor(readonly code: WindowsProcessDiagnosticsErrorCode) {
    super(errorMessages[code]);
    this.name = "WindowsProcessDiagnosticsError";
  }
}

const resultLimit = 128 * 1024;
const standardTimeoutMs = 60_000;
const execute = promisify(execFile);

// The elevated worker repeats the system path check and clears inherited module searches.
const configure = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$system = [Environment]::SystemDirectory
$systemPowerShell = [IO.Path]::Combine($system, 'WindowsPowerShell\v1.0\powershell.exe')
if ([Diagnostics.Process]::GetCurrentProcess().MainModule.FileName -ine $systemPowerShell) { throw 'Unexpected PowerShell executable' }
$env:PSModulePath = [IO.Path]::Combine([IO.Path]::GetDirectoryName($systemPowerShell), 'Modules')
`;

// Windows PowerShell 5.1 Add-Type compiles through TEMP. Emit only these native
// declarations in a run-only assembly, including in the administrator worker.
const nativeMethods = String.raw`
function New-pSporeNative {
  $name = [Reflection.AssemblyName]::new('pSpore.ProcessDiagnostics.Native')
  $assembly = [AppDomain]::CurrentDomain.DefineDynamicAssembly($name, [Reflection.Emit.AssemblyBuilderAccess]::Run)
  $builder = $assembly.DefineDynamicModule('Native').DefineType('pSporeProcessNative', [Reflection.TypeAttributes]::Public)
  function Add-pSporeMethod($name, $library, [type]$result, [type[]]$parameters) {
    $flags = [Reflection.MethodAttributes]::Public -bor [Reflection.MethodAttributes]::Static -bor [Reflection.MethodAttributes]::PinvokeImpl
    $method = $builder.DefinePInvokeMethod($name, [IO.Path]::Combine([Environment]::SystemDirectory, $library), $flags,
      [Reflection.CallingConventions]::Standard, $result, $parameters,
      [Runtime.InteropServices.CallingConvention]::Winapi, [Runtime.InteropServices.CharSet]::Unicode)
    $method.SetImplementationFlags($method.GetMethodImplementationFlags() -bor [Reflection.MethodImplAttributes]::PreserveSig)
  }
  $refInt = ([int]).MakeByRefType()
  $refPid = ([uint32]).MakeByRefType()
  Add-pSporeMethod 'GetTokenInformation' 'advapi32.dll' ([bool]) @([IntPtr], [int], $refInt, [int], $refInt)
  Add-pSporeMethod 'GetNamedPipeServerProcessId' 'kernel32.dll' ([bool]) @([IntPtr], $refPid)
  Add-pSporeMethod 'GetNamedPipeClientProcessId' 'kernel32.dll' ([bool]) @([IntPtr], $refPid)
  Add-pSporeMethod 'GetCurrentThreadId' 'kernel32.dll' ([uint32]) @()
  Add-pSporeMethod 'WTSGetActiveConsoleSessionId' 'kernel32.dll' ([uint32]) @()
  Add-pSporeMethod 'OpenInputDesktop' 'user32.dll' ([IntPtr]) @([int], [bool], [uint32])
  Add-pSporeMethod 'GetThreadDesktop' 'user32.dll' ([IntPtr]) @([uint32])
  Add-pSporeMethod 'GetUserObjectInformationW' 'user32.dll' ([bool]) @([IntPtr], [int], [Text.StringBuilder], [int], $refInt)
  Add-pSporeMethod 'CloseDesktop' 'user32.dll' ([bool]) @([IntPtr])
  return $builder.CreateType()
}
function Get-pSporeTokenValue($native, [int]$kind) {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  try {
    [int]$value = 0
    [int]$length = 0
    if (!$native::GetTokenInformation($identity.Token, $kind, [ref]$value, 4, [ref]$length) -or $length -ne 4) {
      throw 'Token query failed'
    }
    return $value
  } finally { $identity.Dispose() }
}
`;

// The elevated client needs only an outbound handle. Generic write also
// includes FILE_CREATE_PIPE_INSTANCE, which the client does not need.
const pipeClientAccess = String.raw`
$pipeClientAccess = [IO.Pipes.PipeAccessRights]::WriteData -bor [IO.Pipes.PipeAccessRights]::ReadAttributes -bor [IO.Pipes.PipeAccessRights]::Synchronize
`;

const reply = String.raw`
function New-pSporeError([string]$code) { return @{requestId=$requestId;ok=$false;code=$code} }
function New-pSporeResult($rows, [string]$runtime) {
  $processes = @(foreach ($row in $rows) {
    [pscustomobject]@{pid=$row.pid;name=$row.name;workingSetBytes=$row.workingSetBytes;imagePath=$row.imagePath}
  })
  $denied = @(foreach ($row in $rows) { if ($row.permissionDenied) { $row.pid } })
  return @{requestId=$requestId;ok=$true;scope=$scope;runtime=$runtime;processes=$processes;permissionDeniedPids=$denied}
}
function Write-pSporeReply($value) {
  [Console]::WriteLine((Microsoft.PowerShell.Utility\ConvertTo-Json -InputObject $value -Depth 5 -Compress))
}
`;

const query = `$rows = @(\n${WINDOWS_PROCESS_IMAGE_QUERY}\n)\n`;

/** Build input for the single protected Windows PowerShell diagnostic helper. */
export function windowsProcessDiagnosticsWorkerScript(): string {
  return `[CmdletBinding(PositionalBinding=$false)]
param(
  [Parameter(Mandatory=$true)][ValidatePattern('\\Apspore-proc-[a-f0-9]{32}\\z')][string]$pipeName,
  [Parameter(Mandatory=$true)][ValidateRange(1,2147483647)][int]$brokerPid,
  [Parameter(Mandatory=$true)][ValidateRange(1,2147483647)][int]$brokerSession,
  [Parameter(Mandatory=$true)][ValidatePattern('\\A[a-f0-9]{32}\\z')][string]$requestId
)
if ($PSBoundParameters.Count -ne 4 -or $args.Count) { exit 1 }
${configure}${nativeMethods}${reply}${protectedProcessHelperResolver()}
${protectedProcessCollector()}
$scope = 'administrator'
$native = New-pSporeNative
${pipeClientAccess}
$pipe = [IO.Pipes.NamedPipeClientStream]::new('.', $pipeName, $pipeClientAccess,
  [IO.Pipes.PipeOptions]::None, [Security.Principal.TokenImpersonationLevel]::Anonymous, [IO.HandleInheritability]::None)
$broker = $null
try {
  $pipe.Connect(5000)
  [uint32]$serverPid = 0
  if (!$native::GetNamedPipeServerProcessId($pipe.SafePipeHandle.DangerousGetHandle(), [ref]$serverPid) -or $serverPid -ne $brokerPid) { return }
  $broker = [Diagnostics.Process]::GetProcessById($brokerPid)
  if ($broker.HasExited -or $broker.SessionId -ne $brokerSession) { return }
  $value = New-pSporeError 'elevation-unverified'
  try {
    # TOKEN_ELEVATION (20) must report elevation in our original interactive session.
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    try { $administrator = [Security.Principal.WindowsPrincipal]::new($identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) }
    finally { $identity.Dispose() }
    $elevated = (Get-pSporeTokenValue $native 20) -eq 1 -and $administrator -and [Diagnostics.Process]::GetCurrentProcess().SessionId -eq $brokerSession
  } catch { $elevated = $false }
  if ($elevated) {
    try {
      $expectedHelper = Get-pSporeProtectedProcessHelper
      if (!$expectedHelper -or $PSCommandPath -ine $expectedHelper) {
        $value = New-pSporeError 'protected-install-required'
      } else {
        if ($broker.HasExited) { return }
        $protected = Invoke-pSporeProtectedNode
        if ($null -ne $protected) {
          # Windows PowerShell 5.1 emits a JSON array as one pipeline object.
          $parsed = Microsoft.PowerShell.Utility\\ConvertFrom-Json -InputObject $protected
          $value = New-pSporeResult $parsed 'node'
        } else {
          if ($broker.HasExited) { return }
          ${query}
          $value = New-pSporeResult $rows 'powershell'
        }
      }
    } catch { $value = New-pSporeError 'failed' }
  }
  $json = Microsoft.PowerShell.Utility\\ConvertTo-Json -InputObject $value -Depth 5 -Compress
  $bytes = [Text.Encoding]::UTF8.GetBytes($json)
  if ($broker.HasExited -or $bytes.Length -gt ${resultLimit}) { return }
  $pipe.Write($bytes, 0, $bytes.Length)
} finally {
  if ($null -ne $broker) { $broker.Dispose() }
  $pipe.Dispose()
}
`;
}

const workerPolicyCheck = String.raw`
function Get-pSporeWorkerPolicyFailure([string]$helper, [bool]$sameUser) {
  $policy = Microsoft.PowerShell.Security\Get-ExecutionPolicy
  if ($policy -eq 'Restricted') { return 'script-policy-restricted' }
  if ($policy -notin @('AllSigned','RemoteSigned','Unrestricted')) { return }
  if ($policy -ne 'AllSigned') {
    $streams = @(Microsoft.PowerShell.Management\Get-Item -LiteralPath $helper -Stream '*')
    if ($streams.Stream -notcontains 'Zone.Identifier') { return }
    $zone = Microsoft.PowerShell.Management\Get-Content -LiteralPath $helper -Stream 'Zone.Identifier' -Raw
    if ($zone -notmatch '(?im)^ZoneId[ \t]*=[ \t]*[34][ \t]*\r?$') { return }
  }
  $signature = Microsoft.PowerShell.Security\Get-AuthenticodeSignature -LiteralPath $helper
  if ($signature.Status -ne 'Valid' -or $null -eq $signature.SignerCertificate) { return 'script-signature-required' }
  $thumb = $signature.SignerCertificate.Thumbprint
  if ((Microsoft.PowerShell.Management\Test-Path -LiteralPath "Cert:\LocalMachine\Disallowed\$thumb") -or
      (Microsoft.PowerShell.Management\Test-Path -LiteralPath "Cert:\CurrentUser\Disallowed\$thumb")) {
    return 'script-signature-required'
  }
  if ((Microsoft.PowerShell.Management\Test-Path -LiteralPath "Cert:\LocalMachine\TrustedPublisher\$thumb") -or
      ($sameUser -and (Microsoft.PowerShell.Management\Test-Path -LiteralPath "Cert:\CurrentUser\TrustedPublisher\$thumb"))) { return }
  return 'script-signature-required'
}
`;

function administratorBroker(): string {
  return `${nativeMethods}${protectedProcessHelperResolver()}${workerPolicyCheck}
function Test-pSporeDefaultDesktop($native, [IntPtr]$desktop) {
  if ($desktop -eq [IntPtr]::Zero) { return $false }
  $name = [Text.StringBuilder]::new(128)
  [int]$length = 0
  return $native::GetUserObjectInformationW($desktop, 2, $name, $name.Capacity * 2, [ref]$length) -and $name.ToString() -ieq 'Default'
}
try {
  $native = New-pSporeNative
  $session = [Diagnostics.Process]::GetCurrentProcess().SessionId
  if (![Environment]::UserInteractive -or $session -le 0 -or $native::WTSGetActiveConsoleSessionId() -ne $session) {
    Write-pSporeReply (New-pSporeError 'not-interactive'); return
  }
  $threadDesktop = $native::GetThreadDesktop($native::GetCurrentThreadId())
  if (!(Test-pSporeDefaultDesktop $native $threadDesktop)) { Write-pSporeReply (New-pSporeError 'not-interactive'); return }
  $desktop = $native::OpenInputDesktop(0, $false, 1)
  if ($desktop -eq [IntPtr]::Zero) { Write-pSporeReply (New-pSporeError 'not-interactive'); return }
  try {
    if (!(Test-pSporeDefaultDesktop $native $desktop)) {
      Write-pSporeReply (New-pSporeError 'not-interactive'); return
    }
  } finally { [void]$native::CloseDesktop($desktop) }
  try {
    $alreadyElevated = Get-pSporeTokenValue $native 20
    $elevationType = Get-pSporeTokenValue $native 18
  } catch { Write-pSporeReply (New-pSporeError 'elevation-unverified'); return }
  if ($alreadyElevated -ne 0) { Write-pSporeReply (New-pSporeError 'consent-unavailable'); return }
  $policy = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System')
  try {
    $interactiveConsent = $null -ne $policy -and $policy.GetValue('EnableLUA', 1) -eq 1
    if ($interactiveConsent) {
      if ($elevationType -eq 3) {
        # The default policy leaves prompting to Windows. The desktop's
        # separate approval is still required before requesting runas.
        $interactiveConsent = @(1,2,3,4,5) -contains $policy.GetValue('ConsentPromptBehaviorAdmin', 5)
      } elseif ($elevationType -eq 1) {
        $interactiveConsent = @(1,3) -contains $policy.GetValue('ConsentPromptBehaviorUser', 3)
      } else { $interactiveConsent = $false }
    }
  } finally { if ($null -ne $policy) { $policy.Dispose() } }
  if (!$interactiveConsent) { Write-pSporeReply (New-pSporeError 'consent-unavailable'); return }
  $helper = Get-pSporeProtectedProcessHelper
  if (!$helper) { Write-pSporeReply (New-pSporeError 'protected-install-required'); return }
  $policyFailure = Get-pSporeWorkerPolicyFailure $helper ($elevationType -eq 3)
  if ($policyFailure) { Write-pSporeReply (New-pSporeError $policyFailure); return }

  $pipeName = 'pspore-proc-' + [Guid]::NewGuid().ToString('N')
  $sidType = [Security.Principal.SecurityIdentifier]
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  try { $self = $identity.User } finally { $identity.Dispose() }
  $admin = $sidType::new([Security.Principal.WellKnownSidType]::BuiltinAdministratorsSid, $null)
  $network = $sidType::new([Security.Principal.WellKnownSidType]::NetworkSid, $null)
  $security = [IO.Pipes.PipeSecurity]::new()
  $security.SetAccessRuleProtection($true, $false)
  $security.AddAccessRule([IO.Pipes.PipeAccessRule]::new($network, [IO.Pipes.PipeAccessRights]::FullControl, 'Deny'))
  $security.AddAccessRule([IO.Pipes.PipeAccessRule]::new($self, [IO.Pipes.PipeAccessRights]::FullControl, 'Allow'))
  ${pipeClientAccess}
  $security.AddAccessRule([IO.Pipes.PipeAccessRule]::new($admin, $pipeClientAccess, 'Allow'))
  $pipe = [IO.Pipes.NamedPipeServerStream]::new($pipeName, [IO.Pipes.PipeDirection]::In, 1, [IO.Pipes.PipeTransmissionMode]::Byte,
    [IO.Pipes.PipeOptions]::Asynchronous, 4096, 4096, $security, [IO.HandleInheritability]::None)
  try {
    $connected = $pipe.BeginWaitForConnection($null, $null)
    try {
      $launch = @{
        FilePath=$systemPowerShell
        WorkingDirectory=[IO.Path]::GetDirectoryName($systemPowerShell)
        Verb='RunAs'
        WindowStyle='Hidden'
        PassThru=$true
        ErrorAction='Stop'
        ArgumentList=@('-NoLogo','-NoProfile','-NonInteractive','-File',('"' + $helper + '"'),
          '-pipeName',$pipeName,'-brokerPid',"$PID",'-brokerSession',"$session",'-requestId',$requestId)
      }
      $child = Microsoft.PowerShell.Management\\Start-Process @launch
    } catch {
      $cause = $_.Exception
      while ($null -ne $cause) {
        if ($cause -is [ComponentModel.Win32Exception] -and $cause.NativeErrorCode -eq 1223) {
          Write-pSporeReply (New-pSporeError 'cancelled'); return
        }
        if ($cause -is [ComponentModel.Win32Exception] -and @(740,1260) -contains $cause.NativeErrorCode) {
          Write-pSporeReply (New-pSporeError 'consent-unavailable'); return
        }
        $cause = $cause.InnerException
      }
      throw
    }
    try {
      if (!$connected.AsyncWaitHandle.WaitOne(8000)) { throw 'Worker did not connect' }
      $pipe.EndWaitForConnection($connected)
      [uint32]$clientPid = 0
      if (!$native::GetNamedPipeClientProcessId($pipe.SafePipeHandle.DangerousGetHandle(), [ref]$clientPid) -or $clientPid -ne $child.Id) {
        throw 'Unexpected pipe client'
      }
      $contents = [IO.MemoryStream]::new()
      try {
        $buffer = [byte[]]::new(4096)
        $watch = [Diagnostics.Stopwatch]::StartNew()
        do {
          $left = 22000 - $watch.ElapsedMilliseconds
          if ($left -le 0) { throw 'Worker output timeout' }
          $read = $pipe.ReadAsync($buffer, 0, $buffer.Length)
          if (!$read.Wait([int]$left)) { throw 'Worker output timeout' }
          $count = $read.GetAwaiter().GetResult()
          if ($contents.Length + $count -gt ${resultLimit}) { throw 'Worker exceeded output cap' }
          $contents.Write($buffer, 0, $count)
        } while ($count -gt 0)
        $json = [Text.UTF8Encoding]::new($false, $true).GetString($contents.ToArray())
        $value = Microsoft.PowerShell.Utility\\ConvertFrom-Json -InputObject $json
        if ($value.requestId -cne $requestId) { throw 'Unexpected worker request identity' }
        [Console]::WriteLine($json)
      } finally { $contents.Dispose() }
    } finally { $child.Dispose() }
  } finally { $pipe.Dispose() }
} catch { Write-pSporeReply (New-pSporeError 'failed') }
`;
}

/** The broker accepts only a generated request identity and a fixed query. */
export function windowsProcessDiagnosticsScript(scope: WindowsProcessDiagnosticsScope, requestId: string): string {
  if (requestId.length !== 32 || !/^[a-f0-9]{32}$/u.test(requestId) || (scope !== "standard" && scope !== "administrator")) {
    throw new WindowsProcessDiagnosticsError("failed");
  }
  const prefix = `$scope = '${scope}'\n$requestId = '${requestId}'\n${reply}\n`;
  if (scope === "administrator") return prefix + configure + administratorBroker();
  return prefix + configure + `
try {
  ${query}
  Write-pSporeReply (New-pSporeResult $rows 'powershell')
} catch { Write-pSporeReply (New-pSporeError 'failed') }
`;
}

const bootstrap = Buffer.from(
  "$ErrorActionPreference = 'Stop'\n"
  + "& ([ScriptBlock]::Create([Text.Encoding]::Unicode.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd()))))",
  "utf16le",
).toString("base64");

export function decodeWindowsProcessDiagnostics(
  source: string, expectedScope: WindowsProcessDiagnosticsScope, requestId: string,
): WindowsProcessDiagnosticsResult {
  const invalid = () => new WindowsProcessDiagnosticsError("failed");
  if (Buffer.byteLength(source) > resultLimit) throw invalid();
  let wire: unknown;
  try { wire = JSON.parse(source); } catch { throw invalid(); }
  if (typeof wire !== "object" || wire === null) throw invalid();
  const result = wire as Record<string, unknown>;
  if (result["requestId"] !== requestId) throw invalid();
  if (result["ok"] === false) {
    const code = result["code"];
    if (Object.keys(result).length === 3 && typeof code === "string" && code !== "timeout" && Object.hasOwn(errorMessages, code)) {
      throw new WindowsProcessDiagnosticsError(code as WindowsProcessDiagnosticsErrorCode);
    }
    throw invalid();
  }
  const runtime = result["runtime"];
  const rows = result["processes"];
  const denied = result["permissionDeniedPids"];
  if (Object.keys(result).length !== 6 || result["ok"] !== true || result["scope"] !== expectedScope ||
    (runtime !== "powershell" && !(expectedScope === "administrator" && runtime === "node")) ||
    !Array.isArray(rows) || rows.length > 10 || !Array.isArray(denied) || denied.length > rows.length) throw invalid();
  const processes: WindowsProcessDiagnosticsResult["processes"] = [];
  const ids = new Set<number>();
  const missingImage = new Set<number>();
  let previous = Infinity;
  for (const row of rows) {
    if (typeof row !== "object" || row === null || Object.keys(row).length !== 4) throw invalid();
    const { pid, name, workingSetBytes, imagePath } = row as Record<string, unknown>;
    if (typeof pid !== "number" || !Number.isInteger(pid) || pid < 0 || pid > 0xffff_ffff || ids.has(pid) ||
      typeof name !== "string" || !name || name.length > 512 || /[\u0000-\u001f\u007f]/u.test(name) ||
      typeof workingSetBytes !== "number" || !Number.isSafeInteger(workingSetBytes) || workingSetBytes < 0 || workingSetBytes > previous ||
      !(imagePath === null || (typeof imagePath === "string" && win32.isAbsolute(imagePath) &&
        imagePath.length <= 32_767 && !/[\u0000-\u001f\u007f]/u.test(imagePath)))) throw invalid();
    processes.push({ pid, name, workingSetBytes, imagePath });
    previous = workingSetBytes;
    ids.add(pid);
    if (imagePath === null && pid > 4) missingImage.add(pid);
  }
  const permissionDeniedPids: number[] = [];
  for (const pid of denied) {
    if (typeof pid !== "number" || !missingImage.delete(pid)) throw invalid();
    permissionDeniedPids.push(pid);
  }
  return { scope: expectedScope, runtime, processes, permissionDeniedPids };
}

export async function runWithWindowsStandardProcessDeadline<T>(
  run: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted();
  const deadline = new AbortController();
  const executionSignal = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
  const timer = setTimeout(() => deadline.abort(new WindowsProcessDiagnosticsError("timeout")), standardTimeoutMs);
  timer.unref();
  try {
    return await run(executionSignal).finally(() => executionSignal.throwIfAborted());
  } finally {
    clearTimeout(timer);
  }
}

/** Run one fixed local query. The administrator path requires the desktop's explicit UAC action. */
export async function runWindowsProcessDiagnostics(
  scope: WindowsProcessDiagnosticsScope, signal?: AbortSignal,
): Promise<WindowsProcessDiagnosticsResult> {
  signal?.throwIfAborted();
  if (process.platform !== "win32") throw new WindowsProcessDiagnosticsError("unsupported");
  const requestId = randomBytes(16).toString("hex");
  const script = windowsProcessDiagnosticsScript(scope, requestId);
  const root = process.env["SystemRoot"];
  if (!root || !/^[a-z]:\\[^\r\n]+$/iu.test(root)) throw new WindowsProcessDiagnosticsError("failed");
  const system = win32.join(root, "System32");
  const file = win32.join(system, "WindowsPowerShell", "v1.0", "powershell.exe");
  let output: string;
  try {
    if ((await realpath(file)).toLowerCase() !== file.toLowerCase()) throw new WindowsProcessDiagnosticsError("failed");
    signal?.throwIfAborted();
    const invoke = async (executionSignal?: AbortSignal) => {
      const invocation = execute(file, ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", bootstrap], {
        encoding: "utf8", windowsHide: true, cwd: system, maxBuffer: resultLimit,
        ...(scope === "administrator" ? { timeout: 120_000 } : {}),
        env: { SystemRoot: root, windir: root, Path: system, PSModulePath: win32.join(win32.dirname(file), "Modules") },
        ...(executionSignal ? { signal: executionSignal } : {}),
      });
      // execFile reports startup failures. A broken stdin also terminates the
      // ordinary child instead of leaving it waiting for script input.
      invocation.child.stdin?.on("error", () => { invocation.child.kill(); });
      invocation.child.stdin?.end(Buffer.from(script, "utf16le").toString("base64"));
      return (await invocation).stdout;
    };
    output = scope === "standard" ? await runWithWindowsStandardProcessDeadline(invoke, signal) : await invoke(signal);
  } catch (error) {
    if (error instanceof WindowsProcessDiagnosticsError && error.code === "timeout") throw error;
    signal?.throwIfAborted();
    if (error instanceof WindowsProcessDiagnosticsError) throw error;
    throw new WindowsProcessDiagnosticsError("failed");
  }
  return decodeWindowsProcessDiagnostics(output, scope, requestId);
}
