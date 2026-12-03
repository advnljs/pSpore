[CmdletBinding(PositionalBinding=$false)]
param(
  [Parameter(Mandatory=$true)][ValidatePattern('\Apspore-proc-[a-f0-9]{32}\z')][string]$pipeName,
  [Parameter(Mandatory=$true)][ValidateRange(1,2147483647)][int]$brokerPid,
  [Parameter(Mandatory=$true)][ValidateRange(1,2147483647)][int]$brokerSession,
  [Parameter(Mandatory=$true)][ValidatePattern('\A[a-f0-9]{32}\z')][string]$requestId
)
if ($PSBoundParameters.Count -ne 4 -or $args.Count) { exit 1 }

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$system = [Environment]::SystemDirectory
$systemPowerShell = [IO.Path]::Combine($system, 'WindowsPowerShell\v1.0\powershell.exe')
if ([Diagnostics.Process]::GetCurrentProcess().MainModule.FileName -ine $systemPowerShell) { throw 'Unexpected PowerShell executable' }
$env:PSModulePath = [IO.Path]::Combine([IO.Path]::GetDirectoryName($systemPowerShell), 'Modules')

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

function New-pSporeError([string]$code) { return @{requestId=$requestId;ok=$false;code=$code} }
function New-pSporeResult($rows, [string]$runtime) {
  return @{requestId=$requestId;ok=$true;scope=$scope;runtime=$runtime;processes=@($rows)}
}
function Write-pSporeReply($value) {
  [Console]::WriteLine((Microsoft.PowerShell.Utility\ConvertTo-Json -InputObject $value -Depth 5 -Compress))
}
function Test-pSporeProtectedItem($item, [int]$mask, $trusted) {
  if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { return $false }
  $sid = [Security.Principal.SecurityIdentifier]
  $acl = $item.GetAccessControl()
  if ($trusted -notcontains $acl.GetOwner($sid).Value) { return $false }
  $descriptor = [Security.AccessControl.RawSecurityDescriptor]::new($acl.GetSecurityDescriptorBinaryForm(), 0)
  if ($null -eq $descriptor.DiscretionaryAcl) { return $false }
  foreach ($rule in $acl.GetAccessRules($true, $true, $sid)) {
    if ($rule.AccessControlType -eq 'Allow' -and ($rule.PropagationFlags -band 2) -eq 0 -and
        ([int]$rule.FileSystemRights -band $mask) -ne 0 -and $trusted -notcontains $rule.IdentityReference.Value) { return $false }
  }
  return $true
}
function Get-pSporeProtectedFile([string]$relative) {
  $programs = [Environment]::GetFolderPath('ProgramFiles')
  if ($programs -notmatch '^[A-Za-z]:\\') { return $null }
  $trusted = @('S-1-5-18', 'S-1-5-32-544', 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')
  $file = [IO.FileInfo]::new([IO.Path]::Combine($programs, $relative))
  if (!$file.Exists -or !(Test-pSporeProtectedItem $file 0x500d0156 $trusted)) { return $null }
  for ($dir = $file.Directory; $null -ne $dir; $dir = $dir.Parent) {
    $mask = if ($null -eq $dir.Parent) { 0x500d0040 } else { 0x500d0156 }
    if (!(Test-pSporeProtectedItem $dir $mask $trusted)) { return $null }
  }
  return $file
}
function Get-pSporeProtectedProcessHelper {
  $file = Get-pSporeProtectedFile 'pSpore\resources\app\dist\shell\windows-process-diagnostic.ps1'
  if ($file) { return $file.FullName }
}
function Invoke-pSporeProtectedNode {
  $system = [Environment]::SystemDirectory
  foreach ($relative in @('pSpore\resources\node\node.exe','nodejs\node.exe')) {
    $file = Get-pSporeProtectedFile $relative
    if (!$file) { continue }
    # Do not load adjacent DLLs, DLL redirection, or config files left by a different installation.
    $sidecar = $false
    foreach ($entry in $file.Directory.EnumerateFileSystemInfos()) {
      if ($entry.Extension -in @('.dll','.cnf') -or $entry.Name.StartsWith('node.exe.', [StringComparison]::OrdinalIgnoreCase)) {
        $sidecar = $true
        break
      }
    }
    if ($sidecar) { continue }
    $stream = $file.Open([IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    try {
      $sha = [Security.Cryptography.SHA256]::Create()
      try { $hash = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') } finally { $sha.Dispose() }
      if ($hash -ne '86fc4785327db5f5c7558dc6156c543b433c313e813a222e088086222ab4afa6') { continue }
      $start = [Diagnostics.ProcessStartInfo]::new()
      $start.FileName = $file.FullName
      $start.Arguments = '--no-addons --input-type=commonjs -'
      $start.WorkingDirectory = $system
      $start.UseShellExecute = $false
      $start.CreateNoWindow = $true
      $start.RedirectStandardInput = $true
      $start.RedirectStandardOutput = $true
      $start.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
      $start.EnvironmentVariables.Clear()
      $start.EnvironmentVariables['SystemRoot'] = [IO.Directory]::GetParent($system).FullName
      $start.EnvironmentVariables['windir'] = $start.EnvironmentVariables['SystemRoot']
      $start.EnvironmentVariables['Path'] = $system
      $start.EnvironmentVariables['PSModulePath'] = [IO.Path]::Combine($system, 'WindowsPowerShell\v1.0\Modules')
      $child = [Diagnostics.Process]::Start($start)
      try {
        $read = $child.StandardOutput.ReadToEndAsync()
        $child.StandardInput.WriteLine(@'
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const ps = join(process.cwd(), 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const output = execFileSync(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', 'WwBDAG8AbgBzAG8AbABlAF0AOgA6AE8AdQB0AHAAdQB0AEUAbgBjAG8AZABpAG4AZwAgAD0AIABbAFQAZQB4AHQALgBVAFQARgA4AEUAbgBjAG8AZABpAG4AZwBdADoAOgBuAGUAdwAoACQAZgBhAGwAcwBlACkACgAkAEUAcgByAG8AcgBBAGMAdABpAG8AbgBQAHIAZQBmAGUAcgBlAG4AYwBlACAAPQAgACcAUwB0AG8AcAAnAAoAJAByAG8AdwBzACAAPQAgAEAAKAAKAE0AaQBjAHIAbwBzAG8AZgB0AC4AUABvAHcAZQByAFMAaABlAGwAbAAuAE0AYQBuAGEAZwBlAG0AZQBuAHQAXABHAGUAdAAtAFAAcgBvAGMAZQBzAHMAIAB8AAoAIAAgAE0AaQBjAHIAbwBzAG8AZgB0AC4AUABvAHcAZQByAFMAaABlAGwAbAAuAEMAbwByAGUAXABGAG8AcgBFAGEAYwBoAC0ATwBiAGoAZQBjAHQAIAB7AAoAIAAgACAAIAAkAGIAeQB0AGUAcwAgAD0AIAAkAF8ALgBXAG8AcgBrAGkAbgBnAFMAZQB0ADYANAAKACAAIAAgACAAaQBmACAAKAAkAG4AdQBsAGwAIAAtAG4AZQAgACQAYgB5AHQAZQBzACkAIAB7ACAAWwBwAHMAYwB1AHMAdABvAG0AbwBiAGoAZQBjAHQAXQBAAHsAcAByAG8AYwBlAHMAcwA9ACQAXwA7AGIAeQB0AGUAcwA9AFsAbABvAG4AZwBdACQAYgB5AHQAZQBzAH0AIAB9AAoAIAAgAH0AIAB8AAoAIAAgAE0AaQBjAHIAbwBzAG8AZgB0AC4AUABvAHcAZQByAFMAaABlAGwAbAAuAFUAdABpAGwAaQB0AHkAXABTAG8AcgB0AC0ATwBiAGoAZQBjAHQAIAAtAFAAcgBvAHAAZQByAHQAeQAgAGIAeQB0AGUAcwAgAC0ARABlAHMAYwBlAG4AZABpAG4AZwAgAHwACgAgACAATQBpAGMAcgBvAHMAbwBmAHQALgBQAG8AdwBlAHIAUwBoAGUAbABsAC4AVQB0AGkAbABpAHQAeQBcAFMAZQBsAGUAYwB0AC0ATwBiAGoAZQBjAHQAIAAtAEYAaQByAHMAdAAgADEAMAAgAHwACgAgACAATQBpAGMAcgBvAHMAbwBmAHQALgBQAG8AdwBlAHIAUwBoAGUAbABsAC4AQwBvAHIAZQBcAEYAbwByAEUAYQBjAGgALQBPAGIAagBlAGMAdAAgAHsACgAgACAAIAAgACQAcAByAG8AYwAgAD0AIAAkAF8ALgBwAHIAbwBjAGUAcwBzAAoAIAAgACAAIAAkAGIAeQB0AGUAcwAgAD0AIAAkAF8ALgBiAHkAdABlAHMACgAgACAAIAAgAHQAcgB5ACAAewAgACQAaQBtAGEAZwBlACAAPQAgACQAcAByAG8AYwAuAE0AYQBpAG4ATQBvAGQAdQBsAGUALgBGAGkAbABlAE4AYQBtAGUAIAB9ACAAYwBhAHQAYwBoACAAWwBTAHkAcwB0AGUAbQAuAEMAbwBtAHAAbwBuAGUAbgB0AE0AbwBkAGUAbAAuAFcAaQBuADMAMgBFAHgAYwBlAHAAdABpAG8AbgBdACAAewAgACQAaQBtAGEAZwBlACAAPQAgACQAbgB1AGwAbAAgAH0AIABjAGEAdABjAGgAIABbAFMAeQBzAHQAZQBtAC4ASQBuAHYAYQBsAGkAZABPAHAAZQByAGEAdABpAG8AbgBFAHgAYwBlAHAAdABpAG8AbgBdACAAewAgACQAaQBtAGEAZwBlACAAPQAgACQAbgB1AGwAbAAgAH0ACgAgACAAIAAgAFsAcABzAGMAdQBzAHQAbwBtAG8AYgBqAGUAYwB0AF0AQAB7AHAAaQBkAD0AJABwAHIAbwBjAC4ASQBkADsAbgBhAG0AZQA9ACQAcAByAG8AYwAuAFAAcgBvAGMAZQBzAHMATgBhAG0AZQA7AHcAbwByAGsAaQBuAGcAUwBlAHQAQgB5AHQAZQBzAD0AJABiAHkAdABlAHMAOwBpAG0AYQBnAGUAUABhAHQAaAA9ACQAaQBtAGEAZwBlAH0ACgAgACAAfQAKACkACgBNAGkAYwByAG8AcwBvAGYAdAAuAFAAbwB3AGUAcgBTAGgAZQBsAGwALgBVAHQAaQBsAGkAdAB5AFwAQwBvAG4AdgBlAHIAdABUAG8ALQBKAHMAbwBuACAALQBJAG4AcAB1AHQATwBiAGoAZQBjAHQAIAAkAHIAbwB3AHMAIAAtAEMAbwBtAHAAcgBlAHMAcwA='],
  { encoding: 'utf8', timeout: 10000, maxBuffer: 65536, windowsHide: true });
const rows = JSON.parse(output.replace(/^\uFEFF/, ''));
if (!Array.isArray(rows) || !rows.every(row => Number.isSafeInteger(row.pid) && Number.isSafeInteger(row.workingSetBytes))) process.exit(1);
process.stdout.write(JSON.stringify(rows.sort((a, b) => b.workingSetBytes - a.workingSetBytes).slice(0, 10)));
'@)
        $child.StandardInput.Close()
        if (!$child.WaitForExit(15000)) { $child.Kill(); throw 'Protected Node process timed out.' }
        if ($child.ExitCode -ne 0) { throw 'Protected Node process query failed.' }
        return $read.GetAwaiter().GetResult()
      } finally { $child.Dispose() }
    } finally { $stream.Dispose() }
  }
  return $null
}
$scope = 'administrator'
$native = New-pSporeNative

$pipeClientAccess = [IO.Pipes.PipeAccessRights]::WriteData -bor [IO.Pipes.PipeAccessRights]::ReadAttributes -bor [IO.Pipes.PipeAccessRights]::Synchronize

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
          $parsed = Microsoft.PowerShell.Utility\ConvertFrom-Json -InputObject $protected
          $rows = @(foreach ($row in $parsed) {
            [pscustomobject]@{pid=$row.pid;name=$row.name;workingSetBytes=$row.workingSetBytes;imagePath=$row.imagePath}
          })
          $value = New-pSporeResult $rows 'node'
        } else {
          if ($broker.HasExited) { return }
          $rows = @(
Microsoft.PowerShell.Management\Get-Process |
  Microsoft.PowerShell.Core\ForEach-Object {
    $bytes = $_.WorkingSet64
    if ($null -ne $bytes) { [pscustomobject]@{process=$_;bytes=[long]$bytes} }
  } |
  Microsoft.PowerShell.Utility\Sort-Object -Property bytes -Descending |
  Microsoft.PowerShell.Utility\Select-Object -First 10 |
  Microsoft.PowerShell.Core\ForEach-Object {
    $proc = $_.process
    $bytes = $_.bytes
    try { $image = $proc.MainModule.FileName } catch [System.ComponentModel.Win32Exception] { $image = $null } catch [System.InvalidOperationException] { $image = $null }
    [pscustomobject]@{pid=$proc.Id;name=$proc.ProcessName;workingSetBytes=$bytes;imagePath=$image}
  }
)

          $value = New-pSporeResult $rows 'powershell'
        }
      }
    } catch { $value = New-pSporeError 'failed' }
  }
  $json = Microsoft.PowerShell.Utility\ConvertTo-Json -InputObject $value -Depth 5 -Compress
  $bytes = [Text.Encoding]::UTF8.GetBytes($json)
  if ($broker.HasExited -or $bytes.Length -gt 131072) { return }
  $pipe.Write($bytes, 0, $bytes.Length)
} finally {
  if ($null -ne $broker) { $broker.Dispose() }
  $pipe.Dispose()
}
