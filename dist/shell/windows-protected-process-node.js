// Keep the privileged operation independent of workspace files and model input.
// WorkingSet64 is in bytes. Windows can withhold an image path even from an administrator.
export const WINDOWS_PROCESS_IMAGE_QUERY = String.raw `
function Test-pSporeImagePermissionDenied([Exception]$cause) {
  while ($null -ne $cause) {
    if ($cause -is [UnauthorizedAccessException]) { return $true }
    if ($cause -is [ComponentModel.Win32Exception]) { return @(5,1314) -contains $cause.NativeErrorCode }
    if ($cause -is [InvalidOperationException]) { return $false }
    $cause = $cause.InnerException
  }
  return $false
}
# Calling the getter explicitly preserves errors instead of PowerShell's
# property adapter converting an unsuccessful read into an ordinary null.
$getMainModule = [Diagnostics.Process].GetProperty('MainModule').GetGetMethod()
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
    $image = $null
    $denied = $false
    # The Idle and System pseudo-processes do not have executable images.
    if ($proc.Id -gt 4) {
      try {
        $module = $getMainModule.Invoke($proc, $null)
        if ($null -ne $module) { $image = $module.FileName }
      } catch { $denied = Test-pSporeImagePermissionDenied $_.Exception }
    }
    [pscustomobject]@{pid=$proc.Id;name=$proc.ProcessName;workingSetBytes=$bytes;imagePath=$image;permissionDenied=$denied}
  }`.trim();
// Hash of node.exe inside the pinned Windows x64 Node distribution. The Windows
// packager checks this against the binary it actually puts in the portable package.
export const WINDOWS_DIAGNOSTIC_NODE_SHA256 = "86fc4785327db5f5c7558dc6156c543b433c313e813a222e088086222ab4afa6";
// Node receives this source on stdin. It never evaluates filenames or command text
// from a conversation. The native query supplies metrics absent from Node's OS API.
const queryCommand = Buffer.from("[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)\n"
    + "$ErrorActionPreference = 'Stop'\n"
    + "$rows = @(\n" + WINDOWS_PROCESS_IMAGE_QUERY + "\n)\n"
    + "Microsoft.PowerShell.Utility\\ConvertTo-Json -InputObject $rows -Compress", "utf16le").toString("base64");
const nodeCollector = `
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const ps = join(process.cwd(), 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const output = execFileSync(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', '${queryCommand}'],
  { encoding: 'utf8', timeout: 10000, maxBuffer: 65536, windowsHide: true });
const rows = JSON.parse(output.replace(/^\\uFEFF/, ''));
if (!Array.isArray(rows) || !rows.every(row => Number.isSafeInteger(row.pid) && Number.isSafeInteger(row.workingSetBytes) &&
    typeof row.permissionDenied === 'boolean')) process.exit(1);
process.stdout.write(JSON.stringify(rows.sort((a, b) => b.workingSetBytes - a.workingSetBytes).slice(0, 10)));
`.trim();
/** Both peers resolve the same administrator-controlled installation independently. */
export function protectedProcessHelperResolver() {
    return String.raw `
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
}`.trim();
}
/** A fixed, one-shot collector available only to a protected, pinned Windows Node installation. */
export function protectedProcessCollector() {
    return String.raw `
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
      if ($hash -ne '${WINDOWS_DIAGNOSTIC_NODE_SHA256}') { continue }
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
${nodeCollector}
'@)
        $child.StandardInput.Close()
        if (!$child.WaitForExit(15000)) { $child.Kill(); throw 'Protected Node process timed out.' }
        if ($child.ExitCode -ne 0) { throw 'Protected Node process query failed.' }
        return $read.GetAwaiter().GetResult()
      } finally { $child.Dispose() }
    } finally { $stream.Dispose() }
  }
  return $null
}`.trim();
}
//# sourceMappingURL=windows-protected-process-node.js.map