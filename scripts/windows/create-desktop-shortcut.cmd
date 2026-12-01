@echo off
setlocal DisableDelayedExpansion
set "NODE_OPTIONS="
set "NODE_PATH="
if not exist "%~dp0resources\node\node.exe" (
  echo Extract the complete ZIP and keep the pSpore files together.
  if not defined PSPORE_WINDOWS_SHORTCUT_SMOKE_DESKTOP pause
  exit /b 1
)
"%~dp0resources\node\node.exe" "%~dp0resources\desktop-shortcut.mjs"
set "PSPORE_SHORTCUT_EXIT=%errorlevel%"
if not defined PSPORE_WINDOWS_SHORTCUT_SMOKE_DESKTOP pause
exit /b %PSPORE_SHORTCUT_EXIT%
