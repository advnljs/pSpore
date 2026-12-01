@echo off
setlocal DisableDelayedExpansion
set "NODE_OPTIONS="
set "NODE_PATH="
rem Keep the Windows PowerShell child on its own system modules.
set "PSModulePath=%SystemRoot%\System32\WindowsPowerShell\v1.0\Modules"
set "PSPORE_OVERLAY_SOURCE=%~dp0"
set "PSPORE_OVERLAY_ARGUMENT_ONE=%~1"
set "PSPORE_OVERLAY_ARGUMENT_TWO=%~2"
set "PSPORE_OVERLAY_ARGUMENT_THREE=%~3"
chcp 65001 >nul
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -STA -Command ^
 "$ErrorActionPreference = 'Stop';" ^
 "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false);" ^
 "$first = $env:PSPORE_OVERLAY_ARGUMENT_ONE; $second = $env:PSPORE_OVERLAY_ARGUMENT_TWO;" ^
 "$rollback = $first -eq '--rollback';" ^
 "if ($env:PSPORE_OVERLAY_ARGUMENT_THREE -or (!$rollback -and $second)) { throw 'Usage: Upgrade pSpore.cmd [--rollback] [installation folder]' };" ^
 "$target = if ($rollback) { $second } else { $first };" ^
 "if (!$target) { $target = $env:PSPORE_OVERLAY_TARGET };" ^
 "if (!$target) {" ^
 "  Add-Type -AssemblyName System.Windows.Forms;" ^
 "  $picker = New-Object Windows.Forms.FolderBrowserDialog;" ^
 "  $picker.Description = 'Choose the existing pSpore installation folder';" ^
 "  $picker.ShowNewFolderButton = $false;" ^
 "  try { if ($picker.ShowDialog() -ne [Windows.Forms.DialogResult]::OK) { exit 2 }; $target = $picker.SelectedPath } finally { $picker.Dispose() };" ^
 "};" ^
 "$target = (Get-Item -LiteralPath $target -ErrorAction Stop).FullName;" ^
 "$embedded = Join-Path $target 'resources\node\node.exe';" ^
 "$script = Join-Path $env:PSPORE_OVERLAY_SOURCE 'apply-overlay.mjs';" ^
 "$expected = '__PSPORE_EMBEDDED_NODE_SHA256__';" ^
 "if ($expected -cnotmatch '^[0-9a-f]{64}$' -or !(Test-Path -LiteralPath $embedded -PathType Leaf) -or (Get-FileHash -LiteralPath $embedded -Algorithm SHA256).Hash -ne $expected) { throw 'Choose a compatible pSpore installation or download the full Windows portable ZIP.' };" ^
 "if ($rollback) { & $embedded $script '--rollback' $target } else { & $embedded $script $target };" ^
 "exit $LASTEXITCODE"
set "PSPORE_OVERLAY_EXIT=%errorlevel%"
if "%PSPORE_OVERLAY_EXIT%"=="2" exit /b 0
if not defined PSPORE_OVERLAY_NO_PAUSE if not defined PSPORE_OVERLAY_ARGUMENT_ONE if not defined PSPORE_OVERLAY_TARGET pause
exit /b %PSPORE_OVERLAY_EXIT%
