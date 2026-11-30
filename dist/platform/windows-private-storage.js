import { execFile } from "node:child_process";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
const runFile = promisify(execFile);
// Windows ignores Unix permission bits. Create the home with a protected
// NTFS DACL in one operation, and fail closed if an existing home is shared.
// Use Windows PowerShell's .NET Framework ACL APIs so paths are literal and
// the checks work independently of the Windows display language.
const privateStorageScript = String.raw `
$ErrorActionPreference = 'Stop'
$user = [Security.Principal.WindowsIdentity]::GetCurrent().User
$protectedSids = @($user.Value, 'S-1-5-18', 'S-1-5-32-544')
$ancestorSids = $protectedSids + 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464'

$newAcl = [Security.AccessControl.DirectorySecurity]::new()
$newAcl.SetOwner($user)
$newAcl.SetAccessRuleProtection($true, $false)
foreach ($sid in $protectedSids) {
  $identity = [Security.Principal.SecurityIdentifier]::new($sid)
  $newAcl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
    $identity, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))
}

# A traversable ancestor can be public, but another account must not be able
# to replace a component of the path, add a reparse point to it, or alter its DACL.
$ancestorMutation = 0x50000000 -bor [int][Security.AccessControl.FileSystemRights](
  'WriteData, WriteExtendedAttributes, DeleteSubdirectoriesAndFiles, WriteAttributes, Delete, ChangePermissions, TakeOwnership')

function Get-Attributes($item) {
  try {
    return [IO.File]::GetAttributes($item)
  } catch {
    $cause = $_.Exception.GetBaseException()
    if ($cause -is [IO.FileNotFoundException] -or $cause -is [IO.DirectoryNotFoundException]) {
      return $null
    }
    throw
  }
}

function Assert-Acl($item, [bool]$directory, [bool]$private) {
  $acl = if ($directory) { [IO.Directory]::GetAccessControl($item) } else { [IO.File]::GetAccessControl($item) }
  $descriptor = [Security.AccessControl.RawSecurityDescriptor]::new($acl.GetSecurityDescriptorBinaryForm(), 0)
  $allowed = if ($private) { $protectedSids } else { $ancestorSids }
  if ($allowed -notcontains $descriptor.Owner.Value -or $null -eq $descriptor.DiscretionaryAcl) {
    throw "Untrusted owner or missing DACL on $item"
  }
  foreach ($ace in $descriptor.DiscretionaryAcl) {
    if ($ace.AceType -eq [Security.AccessControl.AceType]::AccessDenied) { continue }
    if ($ace.AceType -ne [Security.AccessControl.AceType]::AccessAllowed) { throw "Unsupported DACL entry on $item" }
    $inheritedOnly = $ace.AceFlags -band [Security.AccessControl.AceFlags]::InheritOnly
    $sid = $ace.SecurityIdentifier.Value
    if ($allowed -contains $sid -or ($inheritedOnly -and $sid -eq 'S-1-3-0')) { continue }
    if (($private -and $ace.AccessMask -ne 0) -or
        (!$private -and !$inheritedOnly -and ($ace.AccessMask -band $ancestorMutation))) {
      throw "DACL permits access by another Windows account on $item"
    }
  }
}

function Assert-Path($value, [bool]$file, [bool]$create) {
  if ($value -notmatch '^[a-zA-Z]:\\' -or $value.Substring(2).Contains(':')) {
    throw "Local drive path required: $value"
  }
  $root = [IO.Path]::GetPathRoot($value)
  $drive = [IO.DriveInfo]::new($root)
  if ($drive.DriveFormat -ne 'NTFS' -or $drive.DriveType -ne [IO.DriveType]::Fixed) {
    throw "A local fixed NTFS drive is required: $value"
  }
  $parts = $value.Substring($root.Length).Split([char[]]@([char]92), [StringSplitOptions]::RemoveEmptyEntries)
  if ($parts.Length -eq 0) { throw "The drive root cannot be a pSpore path" }
  $item = $root
  for ($i = -1; $i -lt $parts.Length; $i++) {
    if ($i -ge 0) {
      if ($parts[$i].IndexOfAny([IO.Path]::GetInvalidFileNameChars()) -ge 0 -or
          $parts[$i] -match '[. ]$' -or
          $parts[$i] -match '^(CON|CONIN\$|CONOUT\$|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(\.|$)') {
        throw "Unsupported Windows path component: $($parts[$i])"
      }
      $item = [IO.Path]::Combine($item, $parts[$i])
    }
    $private = $i -eq ($parts.Length - 1)
    $directory = !$private -or !$file
    $attributes = Get-Attributes $item
    if ($null -eq $attributes) {
      if (!$create) { return $false }
      [void][IO.Directory]::CreateDirectory($item, $newAcl)
      $attributes = Get-Attributes $item
    }
    if (($attributes -band [IO.FileAttributes]::ReparsePoint) -or
        ([bool]($attributes -band [IO.FileAttributes]::Directory) -ne $directory)) {
      throw "Unexpected file type or reparse point: $item"
    }
    Assert-Acl $item $directory $private
  }
  return $true
}

function Assert-CredentialTree($directory) {
  foreach ($item in [IO.Directory]::EnumerateFileSystemEntries($directory)) {
    $attributes = Get-Attributes $item
    if ($null -eq $attributes) { continue }
    if ($attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Unexpected reparse point: $item" }
    $isDirectory = [bool]($attributes -band [IO.FileAttributes]::Directory)
    Assert-Acl $item $isDirectory $true
    if ($isDirectory) { Assert-CredentialTree $item }
  }
}

try {
  $target = $env:PSPORE_PRIVATE_STORAGE_PATH
  switch ($env:PSPORE_PRIVATE_STORAGE_ACTION) {
    'prepare' {
      [void](Assert-Path $target $false $true)
      foreach ($directory in @('run', 'credentials', 'state', 'state\pi', 'plugins')) {
        [void](Assert-Path ([IO.Path]::Combine($target, $directory)) $false $false)
      }
      foreach ($file in @('config.json', 'run\daemon.lock', 'run\endpoint.json', 'run\daemon.transport.json',
                          'run\daemon.log', 'run\on-demand.service', 'state\resource-trust.json',
                          'state\pi\auth.json', 'state\pi\models.json')) {
        [void](Assert-Path ([IO.Path]::Combine($target, $file)) $true $false)
      }
      $credentials = [IO.Path]::Combine($target, 'credentials')
      if ([IO.Directory]::Exists($credentials)) { Assert-CredentialTree $credentials }
    }
    'directory' {
      if (!(Assert-Path $target $false $false)) { throw "Directory does not exist: $target" }
    }
    'file' {
      if (!(Assert-Path $target $true $false)) { exit 3 }
    }
  }
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
`;
export async function prepareWindowsPrivateHome(home) {
    await verifyWindowsStorage("prepare", home);
}
export async function assertWindowsPrivateDirectory(path) {
    await verifyWindowsStorage("directory", path);
}
export async function assertWindowsPrivateFile(path, signal) {
    await verifyWindowsStorage("file", path, signal);
}
async function verifyWindowsStorage(action, path, signal) {
    if (process.platform !== "win32")
        return;
    const systemRoot = process.env["SystemRoot"] ?? "C:\\Windows";
    const powershell = join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const encoded = Buffer.from(privateStorageScript, "utf16le").toString("base64");
    try {
        await runFile(powershell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], {
            windowsHide: true,
            timeout: 10_000,
            signal,
            env: {
                ...process.env,
                PSPORE_PRIVATE_STORAGE_PATH: resolve(path),
                PSPORE_PRIVATE_STORAGE_ACTION: action,
            },
        });
    }
    catch (error) {
        signal?.throwIfAborted();
        if (error instanceof Error && Reflect.get(error, "code") === 3) {
            throw Object.assign(new Error(`File does not exist: ${path}`), { code: "ENOENT" });
        }
        const details = error instanceof Error ? Reflect.get(error, "stderr") : undefined;
        const detail = typeof details === "string" ? details.trim() : "";
        throw new Error(`Cannot verify private pSpore storage at ${path}${detail ? `: ${detail}` : ""}`, { cause: error });
    }
}
//# sourceMappingURL=windows-private-storage.js.map