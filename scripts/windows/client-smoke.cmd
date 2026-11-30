@echo off
setlocal EnableExtensions DisableDelayedExpansion
set "bundle=%~dp0."
if not "%~1"=="" set "bundle=%~f1"
set "cli=%bundle%\pspore.cmd"
if not exist "%cli%" goto usage
if not exist "%bundle%\pSpore.exe" goto usage
tasklist /fi "IMAGENAME eq pSpore.exe" /nh | findstr /b /i /c:"pSpore.exe" >nul
if not errorlevel 1 (
  echo Exit pSpore using its tray menu before starting the isolated desktop.
  exit /b 2
)
set "runId=%RANDOM%-%RANDOM%"
set "home=%USERPROFILE%\.pspore-client-smoke-%runId%"
if exist "%home%" exit /b 3
set "output=%TEMP%\pspore-client-smoke-%runId%"
if not "%~2"=="" set "output=%~f2\client-smoke-%runId%"
if not exist "%output%\." mkdir "%output%"
if not exist "%output%\." exit /b 3
>"%output%\client-home.txt" echo(%home%
call :cli init || goto failed
call :cli config set custom-openai client-acceptance http://127.0.0.1:1/v1 chat off || goto failed
call :cli service start || goto failed
call :cli session new "CLI parity probe" || goto failed
call :cli status >"%output%\status-before.txt" || goto failed
start "" "%bundle%\pSpore.exe" --home "%home%"
echo.
echo GUI: verify the CLI parity probe session. Test Ctrl+F and Esc.
echo Attach a demonstration file and check Shift+Enter in a draft. Do not send the draft.
echo In Settings change Thinking to Low, save and wait for the Agent to reconnect.
echo TUI: enter /new TUI parity probe, /config, /help, /back and /quit.
echo Verify the new TUI session appears in the open desktop.
echo Press a key to start TUI in this console.
pause >nul
call :cli tui || goto failed
call :cli status >"%output%\status-after.txt" || goto failed
call :cli sessions >"%output%\sessions.json" || goto failed
findstr /c:"TUI parity probe" "%output%\sessions.json" >nul || goto failed
call :cli config show >"%output%\config-after.txt" || goto failed
findstr /b /c:"Thinking: low" "%output%\config-after.txt" >nul || goto failed
for /f "tokens=2" %%I in ('findstr /b /c:"Instance:" "%output%\status-before.txt"') do set "before=%%I"
for /f "tokens=2" %%I in ('findstr /b /c:"Instance:" "%output%\status-after.txt"') do set "after=%%I"
if not defined before goto failed
if not defined after goto failed
if "%before%"=="%after%" goto failed
echo Evidence directory: "%output%"
echo Check that the desktop still works after TUI exits and can reopen from the tray.
echo When finished, quit the desktop and stop the isolated Agent:
echo "%cli%" --home "%home%" service stop
exit /b 0
:cli
"%SystemRoot%\System32\cmd.exe" /d /s /c ""%cli%" --home "%home%" %*"
exit /b %ERRORLEVEL%
:failed
echo The client check did not complete. Inspect evidence in "%output%".
echo To stop the isolated Agent, run:
echo "%cli%" --home "%home%" service stop
exit /b 1
:usage
echo Usage: client-smoke.cmd "path to extracted pSpore" ["evidence directory"]
exit /b 2
