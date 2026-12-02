$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'overlay-discovery.ps1')
$fixture = Join-Path ([IO.Path]::GetTempPath()) ('pspore-find-' + [Guid]::NewGuid())
$originalAppData = $env:LOCALAPPDATA
$originalHome = $env:PSPORE_HOME
try {
    $env:LOCALAPPDATA = Join-Path $fixture 'LocalAppData'
    $env:PSPORE_HOME = Join-Path $fixture 'home'
    $records = [IO.Path]::Combine($env:LOCALAPPDATA, 'pSpore\PortableInstallations')
    [void][IO.Directory]::CreateDirectory($records)
    $overlay = Join-Path $fixture 'download\windows-x64-example-overlay\upgrade'
    [void][IO.Directory]::CreateDirectory($overlay)
    $unicode = [string][char]0x6d4b + [char]0x8bd5
    $tracked = Join-Path $fixture ("elsewhere\$unicode [old] & new!")
    $neighbor = Join-Path $fixture 'download\windows-x64-pspore-desktop-0.1.62\pSpore'
    $broken = Join-Path $fixture 'download\pSpore-damaged'
    foreach ($path in @($tracked, $neighbor, $broken)) {
        foreach ($rel in @('pSpore.exe','resources\node\node.exe','resources\app\dist\desktop\main.js','resources\app\dist\cli\main.js')) {
            $out = [IO.Path]::Combine($path, $rel)
            [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($out))
            [IO.File]::WriteAllText($out, '')
        }
        [IO.File]::WriteAllText([IO.Path]::Combine($path, 'resources\app\package.json'), '{"name":"p-spore","main":"dist/desktop/main.js","version":"0.1.62"}')
    }
    [IO.File]::Delete([IO.Path]::Combine($broken, 'resources\node\node.exe'))
    foreach ($pair in @(@('one', $tracked), @('duplicate', $tracked.ToUpperInvariant()), @('old', (Join-Path $fixture 'moved')), @('invalid', $broken))) {
        [IO.File]::WriteAllText([IO.Path]::Combine($records, ($pair[0]+'.json')), (@{path=$pair[1]} | ConvertTo-Json))
    }
    $found = @(Find-PSporeInstallations -OverlayDirectory $overlay | Where-Object { $_.Path.StartsWith($fixture, [StringComparison]::OrdinalIgnoreCase) })
    if ($found.Count -ne 2 -or $found.Path -notcontains $tracked -or $found.Path -notcontains $neighbor) { throw "Expected two distinct complete fixture installations, discovered $($found.Count)" }
    if (@($found | Where-Object { $_.Version -ne '0.1.62' }).Count -gt 0) { throw 'Wrong installed version' }
    if (Get-PSporeInstallation -Path $broken) { throw 'Incomplete installation was accepted' }
    if ((Get-PSporeInstallation -Path $tracked).Path -ne $tracked) { throw 'Manual selection failed' }
    'PASS: remembered and adjacent installations; Unicode; duplicates; moved and incomplete paths; manual selection'
} finally {
    $env:LOCALAPPDATA = $originalAppData
    $env:PSPORE_HOME = $originalHome
    if ([IO.Directory]::Exists($fixture)) { [IO.Directory]::Delete($fixture, $true) }
}
