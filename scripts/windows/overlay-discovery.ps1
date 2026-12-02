# Discovery is read-only. The launcher independently pins the selected Node before executing it.
function Get-PSporeInstallation {
    param([string]$Path)
    if ([string]::IsNullOrWhiteSpace($Path)) { return }
    try {
        $root = [IO.DirectoryInfo]::new($Path)
        if (-not $root.Exists) { return }
        foreach ($file in @('pSpore.exe', 'resources\node\node.exe', 'resources\app\dist\desktop\main.js', 'resources\app\dist\cli\main.js')) {
            if (-not [IO.File]::Exists([IO.Path]::Combine($root.FullName, $file))) { return }
        }
        $file = [IO.FileInfo]::new([IO.Path]::Combine($root.FullName, 'resources\app\package.json'))
        if (-not $file.Exists -or $file.Length -gt 1MB) { return }
        $app = [IO.File]::ReadAllText($file.FullName) | ConvertFrom-Json -ErrorAction Stop
        if ($app.name -cne 'p-spore' -or $app.main -cne 'dist/desktop/main.js' -or ([string]$app.version).Length -gt 128 -or $app.version -notmatch '^\d+\.\d+\.\d+(?:-[0-9a-z.-]+)?(?:\+[0-9a-z.-]+)?$') { return }
        $canonical = if ($null -eq $root.Parent) { $root.FullName } else { $root.FullName.TrimEnd('\') }
        [pscustomobject]@{ Path = $canonical; Version = [string]$app.version }
    } catch {
        # Old records and shortcuts can point at moved or unreadable copies.
        Write-Verbose "Skipping an unavailable installation: $_"
    }
}

function Find-PSporeInstallations {
    param([Parameter(Mandatory)][string]$OverlayDirectory)
    $paths = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $bases = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $localDrives = @([IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -in @('Fixed', 'Removable') -and $_.IsReady } | ForEach-Object { $_.RootDirectory.FullName })

    function Add-LocalPath($set, [string]$value) {
        if (-not $value -or $value -notmatch '^[A-Za-z]:[\\/]') { return }
        try {
            $full = [IO.Path]::GetFullPath($value)
            if ($localDrives -contains [IO.Path]::GetPathRoot($full)) { [void]$set.Add($full) }
        } catch { Write-Verbose "Skipping an invalid path: $_" }
    }

    if ($env:LOCALAPPDATA) {
        $records = [IO.Path]::Combine($env:LOCALAPPDATA, 'pSpore\PortableInstallations')
        foreach ($file in @(Get-ChildItem -LiteralPath $records -Filter '*.json' -File -ErrorAction SilentlyContinue)) {
            if ($file.Length -gt 32KB -or $file.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
            try {
                $record = [IO.File]::ReadAllText($file.FullName) | ConvertFrom-Json -ErrorAction Stop
                Add-LocalPath $paths $record.path
            } catch { Write-Verbose "Skipping an outdated installation record: $_" }
        }
        Add-LocalPath $bases (Join-Path $env:LOCALAPPDATA 'Programs')
    }
    $session = [Diagnostics.Process]::GetCurrentProcess().SessionId
    foreach ($process in @(Get-Process -Name pSpore -ErrorAction SilentlyContinue)) {
        if ($process.SessionId -eq $session -and $process.Path) { Add-LocalPath $paths ([IO.Path]::GetDirectoryName($process.Path)) }
    }

    $sporeHome = $env:PSPORE_HOME
    if (-not $sporeHome -and $env:USERPROFILE) { $sporeHome = Join-Path $env:USERPROFILE '.pspore' }
    if ($sporeHome -and $localDrives -contains [IO.Path]::GetPathRoot($sporeHome)) {
        try {
            $endpoint = [IO.FileInfo]::new([IO.Path]::Combine($sporeHome, 'run\endpoint.json'))
            if ($endpoint.Exists -and $endpoint.Length -lt 32KB) {
                $service = [IO.File]::ReadAllText($endpoint.FullName) | ConvertFrom-Json -ErrorAction Stop
                $agent = Get-Process -Id ([int]$service.pid) -ErrorAction Stop
                if ($agent.Path -and $agent.Path.EndsWith('\resources\node\node.exe', [StringComparison]::OrdinalIgnoreCase)) {
                    Add-LocalPath $paths ([IO.FileInfo]::new($agent.Path).Directory.Parent.Parent.FullName)
                }
            }
        } catch { Write-Verbose "Skipping a stale background process record: $_" }
    }
    $linkReader = $null
    try {
        $linkReader = New-Object -ComObject WScript.Shell -ErrorAction Stop
        foreach ($folder in @('DesktopDirectory', 'CommonDesktopDirectory', 'Programs', 'CommonPrograms', 'Recent')) {
            $directory = [Environment]::GetFolderPath($folder)
            if (-not $directory -or $localDrives -notcontains [IO.Path]::GetPathRoot($directory)) { continue }
            foreach ($relative in @('pSpore.lnk', 'pSpore\pSpore.lnk')) {
                $link = [IO.Path]::Combine($directory, $relative)
                if (-not [IO.File]::Exists($link)) { continue }
                $shortcut = $linkReader.CreateShortcut($link)
                try {
                    $dest = $shortcut.TargetPath
                    if ($dest -and [IO.Path]::GetFileName($dest) -ieq 'pSpore.exe') { Add-LocalPath $paths ([IO.Path]::GetDirectoryName($dest)) }
                } finally { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($shortcut) }
            }
        }
    } catch { Write-Verbose "Shortcut discovery was unavailable: $_" }
    finally { if ($null -ne $linkReader) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($linkReader) } }

    $overlay = [IO.DirectoryInfo]::new($OverlayDirectory)
    foreach ($level in 1..3) {
        if (-not $overlay) { break }
        Add-LocalPath $bases $overlay.FullName
        $overlay = $overlay.Parent
    }
    Add-LocalPath $bases ([Environment]::GetFolderPath('DesktopDirectory'))
    Add-LocalPath $bases $env:ProgramFiles
    Add-LocalPath $bases ${env:ProgramFiles(x86)}
    if ($env:USERPROFILE) { Add-LocalPath $bases (Join-Path $env:USERPROFILE 'Downloads') }
    foreach ($drive in $localDrives) {
        Add-LocalPath $bases $drive
        Add-LocalPath $bases ([IO.Path]::Combine($drive, 'Apps'))
        Add-LocalPath $bases ([IO.Path]::Combine($drive, 'Tools'))
    }
    foreach ($base in $bases) {
        if (-not [IO.Directory]::Exists($base)) { continue }
        Add-LocalPath $paths $base
        foreach ($item in @(Get-ChildItem -LiteralPath $base -Directory -Filter '*pspore*' -ErrorAction SilentlyContinue)) {
            if ($item.Name -match 'overlay|upgrade|^\.pspore' -or $item.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
            Add-LocalPath $paths $item.FullName
            Add-LocalPath $paths ([IO.Path]::Combine($item.FullName, 'pSpore'))
        }
    }
    @($paths | ForEach-Object { Get-PSporeInstallation -Path $_ }) | Sort-Object Path -Unique
}
