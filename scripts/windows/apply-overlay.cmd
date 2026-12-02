@echo off
setlocal DisableDelayedExpansion
set "NODE_OPTIONS="
set "NODE_PATH="
rem Keep Windows PowerShell on its own system modules.
set "PSModulePath=%SystemRoot%\System32\WindowsPowerShell\v1.0\Modules"
set "PSPORE_OVERLAY_SOURCE=%~dp0"
set "PSPORE_OVERLAY_NODE_SHA256=__PSPORE_EMBEDDED_NODE_SHA256__"
set "PSPORE_OVERLAY_ARGUMENT_ONE=%~1"
set "PSPORE_OVERLAY_ARGUMENT_TWO=%~2"
set "PSPORE_OVERLAY_ARGUMENT_THREE=%~3"
set "POWERSHELL_EXE=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if defined PSPORE_OVERLAY_TARGET goto cli
if not defined PSPORE_OVERLAY_ARGUMENT_ONE if not defined PSPORE_OVERLAY_ARGUMENT_TWO if not defined PSPORE_OVERLAY_ARGUMENT_THREE goto gui
if /I "%PSPORE_OVERLAY_ARGUMENT_ONE%"=="--rollback" if not defined PSPORE_OVERLAY_ARGUMENT_TWO if not defined PSPORE_OVERLAY_ARGUMENT_THREE goto gui_rollback

:cli
chcp 65001 >nul
"%POWERSHELL_EXE%" -NoLogo -NoProfile -ExecutionPolicy Bypass -STA -Command ^
 "$ErrorActionPreference = 'Stop';" ^
 "$first = $env:PSPORE_OVERLAY_ARGUMENT_ONE; $second = $env:PSPORE_OVERLAY_ARGUMENT_TWO;" ^
 "$rollback = $first -eq '--rollback';" ^
 "if ($env:PSPORE_OVERLAY_ARGUMENT_THREE -or (!$rollback -and $second)) { throw 'Usage: Upgrade pSpore.cmd [--rollback] [installation folder]' };" ^
 "$target = if ($rollback) { $second } else { $first };" ^
 "if (!$target) { $target = $env:PSPORE_OVERLAY_TARGET };" ^
 "if (!$target) { throw 'Choose the existing pSpore installation folder.' };" ^
 "& (Join-Path $env:PSPORE_OVERLAY_SOURCE 'overlay-gui.ps1') -ExpectedNodeSha256 $env:PSPORE_OVERLAY_NODE_SHA256 -Target $target -Rollback:$rollback;" ^
 "exit $LASTEXITCODE"
exit /b %errorlevel%

:gui
"%POWERSHELL_EXE%" -NoLogo -NoProfile -ExecutionPolicy Bypass -STA -WindowStyle Hidden -File "%~dp0overlay-gui.ps1" -ExpectedNodeSha256 "%PSPORE_OVERLAY_NODE_SHA256%"
exit /b %errorlevel%

:gui_rollback
"%POWERSHELL_EXE%" -NoLogo -NoProfile -ExecutionPolicy Bypass -STA -WindowStyle Hidden -File "%~dp0overlay-gui.ps1" -ExpectedNodeSha256 "%PSPORE_OVERLAY_NODE_SHA256%" -Rollback
exit /b %errorlevel%
