@echo off
setlocal DisableDelayedExpansion
set "ELECTRON_RUN_AS_NODE="
set "NODE_OPTIONS="
if not exist "%~dp0pSpore.exe" (
  echo Extract all files from the ZIP and keep this script next to pSpore.exe.
  pause
  exit /b 1
)
"%~dp0pSpore.exe" --create-desktop-shortcut
exit /b %errorlevel%
