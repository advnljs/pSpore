// Build a standalone entry point for an already extracted Windows overlay.
// Only helpers are unpacked to a temporary directory. Checks, payload and
// backup handling are shared with the normal release scripts.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

if (process.argv.length !== 3) throw new Error("Usage: node scripts/windows/build-compat-upgrade.mjs OUTPUT.cmd");
const source = file => readFileSync(join(import.meta.dirname, file), "utf8").replaceAll('\r\n', '\n');
const { node } = JSON.parse(source('runtimes.json'));
const marker = '@@PSPORE-FILE@@';
const files = ['overlay-gui.ps1', 'overlay-discovery.ps1', 'apply-overlay.mjs', 'overlay-layout.mjs', 'overlay-processes.mjs', 'app/powershell-result.mjs'];
const replaceOnce = (s, from, to) => {
  assert.equal(s.split(from).length, 2);
  return s.replace(from, () => to);
};
const contents = files.map(file => {
  let s = source(file);
  if (file === "overlay-gui.ps1") {
    s = replaceOnce(s, "Join-Path $PSScriptRoot 'overlay-manifest.json'", "Join-Path $env:PSPORE_COMPAT_ROOT 'overlay-manifest.json'");
    s = replaceOnce(s, "-OverlayDirectory $PSScriptRoot", "-OverlayDirectory $env:PSPORE_COMPAT_ROOT");
    s = replaceOnce(s, "'pSpore 覆盖升级' 'pSpore Overlay Upgrade'", "'pSpore 覆盖升级 · Win10 兼容版' 'pSpore Overlay Upgrade - Win10 compatibility'");
  }
  if (file === "apply-overlay.mjs") {
    s = replaceOnce(s, 'runInstallation(import.meta.dirname, target,', 'runInstallation(process.env.PSPORE_COMPAT_ROOT, target,');
  }
  return s;
});
const launch = String.raw`@echo off
setlocal DisableDelayedExpansion
rem Use with the extracted pSpore Windows x64 overlay, beside overlay-manifest.json.
set "NODE_OPTIONS="
set "NODE_PATH="
set "PSModulePath=%SystemRoot%\System32\WindowsPowerShell\v1.0\Modules"
set "PSPORE_COMPAT_CMD=%~f0"
set "PSPORE_COMPAT_ROOT=%~dp0"
if not exist "%~dp0overlay-manifest.json" if exist "%~dp0upgrade\overlay-manifest.json" set "PSPORE_COMPAT_ROOT=%~dp0upgrade\"
if not exist "%PSPORE_COMPAT_ROOT%overlay-manifest.json" goto missing
if not exist "%PSPORE_COMPAT_ROOT%payload\resources\app\package.json" goto missing
echo Opening pSpore Win10 upgrade. Keep this window open.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -STA -ExecutionPolicy Bypass -Command ^
 "$ErrorActionPreference = 'Stop';" ^
 "$utf8 = [Text.UTF8Encoding]::new($false,$true);" ^
 "$parts = [IO.File]::ReadAllText($env:PSPORE_COMPAT_CMD,$utf8) -split '(?m)^@@PSPORE-FILE@@\r?\n';" ^
 "$files = @(${files.map(file => "'" + file + "'").join(',')});" ^
 "if ($parts.Count -ne 1+$files.Count) { throw 'Incomplete upgrade script. Copy the original CMD again.' };" ^
 "$work = [IO.Path]::Combine([IO.Path]::GetTempPath(), 'pSpore-' + [Guid]::NewGuid().ToString('N'));" ^
 "[void][IO.Directory]::CreateDirectory($work);" ^
 "try {" ^
 "  [void][IO.Directory]::CreateDirectory([IO.Path]::Combine($work,'app'));" ^
 "  for ($i=0; $i -lt $files.Count; $i++) {" ^
 "    $enc = if ($files[$i].EndsWith('.ps1')) { [Text.Encoding]::UTF8 } else { $utf8 };" ^
 "    [IO.File]::WriteAllText([IO.Path]::Combine($work,$files[$i]),$parts[$i+1],$enc);" ^
 "  };" ^
 "  & ([IO.Path]::Combine($work,'overlay-gui.ps1')) -ExpectedNodeSha256 '${node.sha256}';" ^
 "  $code = $LASTEXITCODE;" ^
 "} finally { [IO.Directory]::Delete($work,$true) };" ^
 "exit $code"
set "PSPORE_COMPAT_STATUS=%errorlevel%"
if not "%PSPORE_COMPAT_STATUS%"=="0" pause
exit /b %PSPORE_COMPAT_STATUS%

:missing
echo Extract the entire Windows overlay ZIP first.
echo Put this CMD next to overlay-manifest.json and the payload folder.
pause
exit /b 1
`;
assert.match(launch, /^[\x00-\x7f]+$/);
const cmd = [launch, ...contents].join('\n' + marker + '\n').replaceAll('\n', '\r\n');
const parts = cmd.split(/^@@PSPORE-FILE@@\r?\n/m);
assert.equal(parts.length, files.length + 1);
for (const [index, content] of contents.entries()) {
  assert.equal(parts[index + 1].replaceAll("\r\n", "\n").trimEnd(), content.trimEnd());
}
writeFileSync(process.argv[2], cmd, { flag: "wx" });
