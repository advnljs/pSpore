param([Parameter(Mandatory)][string]$Bundle, [Parameter(Mandatory)][string]$Destination)
$ErrorActionPreference = 'Stop'
# Windows PowerShell may run against older .NET Framework compatibility defaults.
[AppContext]::SetSwitch('Switch.System.IO.Compression.ZipFile.UseBackslash', $false)
[AppContext]::SetSwitch('Switch.System.IO.UseLegacyPathHandling', $false)
[AppContext]::SetSwitch('Switch.System.IO.BlockLongPaths', $false)
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory(
    $Bundle, $Destination, [System.IO.Compression.CompressionLevel]::Optimal,
    $true, [System.Text.Encoding]::UTF8
)
