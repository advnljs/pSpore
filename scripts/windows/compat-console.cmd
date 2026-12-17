@echo off
setlocal DisableDelayedExpansion
rem This console entry point uses the original manifest, payload and rollback journal.
set "NODE_OPTIONS="
set "NODE_PATH="
set "PSPORE_COMPAT_CMD=%~f0"
set "PSPORE_COMPAT_ROOT=%~dp0"
if not exist "%~dp0overlay-manifest.json" if exist "%~dp0upgrade\overlay-manifest.json" set "PSPORE_COMPAT_ROOT=%~dp0upgrade\"
if not exist "%PSPORE_COMPAT_ROOT%overlay-manifest.json" goto missing
if not exist "%PSPORE_COMPAT_ROOT%payload\resources\app\package.json" goto missing
echo pSpore Win10 - Console upgrade V3
echo [1/4] Quit pSpore from the tray and close its terminals first.
echo If the Agent is running, use pspore.cmd service stop in the old folder.
set "install=%~1"
if not defined install set /p "install=Drag the OLD pSpore folder or pSpore.exe here, then press Enter: "
if not defined install exit /b 1
setlocal EnableDelayedExpansion
set "install=!install:"=!"
if /i "!install:~-11!"=="\pSpore.exe" set "install=!install:~0,-11!"
if "!install:~-1!"=="\" set "install=!install:~0,-1!"
set "runtime=!install!\resources\node\node.exe"
if not exist "!runtime!" goto invalid
if not exist "!install!\pSpore.exe" goto invalid
if not exist "!install!\resources\app\package.json" goto invalid
echo Target: !install!
echo [2/4] Checking the installed Node runtime...
set "PSPORE_COMPAT_WORK=!TEMP!\pSpore-!RANDOM!-!RANDOM!-!RANDOM!"
mkdir "!PSPORE_COMPAT_WORK!" || goto failed
set "result=1"
"!SystemRoot!\System32\certutil.exe" -hashfile "!runtime!" SHA256 > "!PSPORE_COMPAT_WORK!\runtime.txt"
if errorlevel 1 goto badhash
set "matched="
for /f "usebackq delims=" %%L in ("!PSPORE_COMPAT_WORK!\runtime.txt") do (
  set "line=%%L"
  if /i "!line: =!"=="__NODE_SHA256__" set "matched=yes"
)
if not defined matched goto badhash
echo [3/4] Preparing the updater...
"!runtime!" -e "const fs=require('node:fs'),path=require('node:path'),env=process.env,parts=fs.readFileSync(env.PSPORE_COMPAT_CMD,'utf8').split(/^@@PSPORE-FILE@@\r?\n/m),files=['apply-overlay.mjs','overlay-layout.mjs','overlay-processes.mjs','compat-idle.js']; if(parts.length<5||parts.length>5)throw Error('Incomplete CMD'); files.forEach((f,i)=>fs.writeFileSync(path.join(env.PSPORE_COMPAT_WORK,f),parts[i+1],{flag:'wx'}))"
if errorlevel 1 goto done
echo [4/4] Verify and upgrade the installation at the path above.
"!SystemRoot!\System32\choice.exe" /C YN /N /M "Continue? [Y/N] "
if not "!errorlevel!"=="1" goto done
"!runtime!" "!PSPORE_COMPAT_WORK!\apply-overlay.mjs" "!install!"
set "result=!errorlevel!"
if "!result!"=="0" echo [OK] Upgrade complete.
if "!result!"=="3" echo [BUSY] Quit pSpore and run pspore.cmd service stop in the old installation.
goto done

:badhash
echo [STOP] Cannot verify node.exe. Check the installed version and certutil.
:done
for %%F in (runtime.txt apply-overlay.mjs overlay-layout.mjs overlay-processes.mjs compat-idle.js) do if exist "!PSPORE_COMPAT_WORK!\%%F" del /q "!PSPORE_COMPAT_WORK!\%%F"
rmdir "!PSPORE_COMPAT_WORK!"
pause
exit /b !result!

:invalid
echo [STOP] Select the original folder containing pSpore.exe and resources.
goto failed
:missing
echo [STOP] Place this file next to overlay-manifest.json in the extracted upgrade folder.
:failed
pause
exit /b 1
