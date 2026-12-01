import { spawnSync } from "node:child_process";
import { constants, copyFileSync, lstatSync, mkdtempSync, renameSync, rmSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

const chinese = Intl.DateTimeFormat().resolvedOptions().locale.toLowerCase().startsWith("zh");
const smokeDesktop = process.env.PSPORE_WINDOWS_SHORTCUT_SMOKE_DESKTOP;
const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
const powershell = join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const description = "pSpore Portable Desktop";
const shellLinkSource = join(import.meta.dirname, "shortcut-shell-link.cs");
const loadShellLink = `
  Add-Type -TypeDefinition ([IO.File]::ReadAllText($env:PSPORE_SHORTCUT_SHELL_LINK_SOURCE))
`;

function runShell(command, environment = {}) {
  // Only fixed PowerShell code is evaluated. File paths and COM values travel
  // as data in the child environment and keep their original Unicode spelling.
  const script = `
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
    try {
      ${command}
    } catch {
      [Console]::Error.WriteLine($_.Exception.Message)
      exit 1
    }
  `;
  const result = spawnSync(powershell, [
    "-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64"),
  ], {
    env: { ...process.env, PSPORE_SHORTCUT_SHELL_LINK_SOURCE: shellLinkSource, ...environment },
    encoding: "utf8",
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.trim() || `Windows Shell exited with ${result.signal ?? result.status}`);
  return result.stdout.trim();
}

function isPSporeShortcut(shortcut) {
  if (!lstatSync(shortcut, { throwIfNoEntry: false })?.isFile()) return false;
  try {
    return runShell(`
      ${loadShellLink}
      [Console]::WriteLine([PSpore.WindowsShortcut.ShellLink]::ReadDescription($env:PSPORE_SHORTCUT_FILE))
    `, { PSPORE_SHORTCUT_FILE: shortcut }) === description;
  } catch {
    // An unreadable link or ordinary file must be preserved.
    return false;
  }
}

function createShortcut(desktop, bundle, target, icon) {
  const shortcut = join(desktop, "pSpore.lnk");
  const staging = mkdtempSync(join(desktop, ".pspore-shortcut-"));
  try {
    const staged = join(staging, "pSpore.lnk");
    runShell(`
      ${loadShellLink}
      [PSpore.WindowsShortcut.ShellLink]::Write($env:PSPORE_SHORTCUT_FILE, $env:PSPORE_SHORTCUT_TARGET,
        $env:PSPORE_SHORTCUT_WORKING_DIRECTORY, $env:PSPORE_SHORTCUT_ICON, $env:PSPORE_SHORTCUT_DESCRIPTION, '')
    `, {
      PSPORE_SHORTCUT_FILE: staged,
      PSPORE_SHORTCUT_TARGET: target,
      PSPORE_SHORTCUT_WORKING_DIRECTORY: bundle,
      PSPORE_SHORTCUT_ICON: icon,
      PSPORE_SHORTCUT_DESCRIPTION: description,
    });
    if (!statSync(staged, { throwIfNoEntry: false })?.size) {
      throw new Error(chinese ? "Windows 无法写入快捷方式。" : "Windows could not write the shortcut.");
    }
    try {
      copyFileSync(staged, shortcut, constants.COPYFILE_EXCL);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      if (!isPSporeShortcut(shortcut)) {
        throw new Error(chinese
          ? `桌面上已存在同名项目。请重命名该项目后重试。\n\n${shortcut}`
          : `An item with the same name already exists on your desktop. Rename it and try again.\n\n${shortcut}`);
      }
      renameSync(staged, shortcut);
    }
    return shortcut;
  } finally {
    rmSync(staging, { recursive: true, force: true, maxRetries: 2 });
  }
}

try {
  const bundle = resolve(import.meta.dirname, "..");
  const target = join(bundle, "pSpore.exe");
  const icon = join(import.meta.dirname, "pSpore.ico");
  if (!statSync(target, { throwIfNoEntry: false })?.isFile() || !statSync(icon, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(chinese ? "找不到 pSpore 程序或图标，请重新完整解压 ZIP。"
      : "The pSpore program or icon is missing. Extract the complete ZIP and try again.");
  }
  const desktop = smokeDesktop ?? runShell(`
    [Console]::WriteLine([Environment]::GetFolderPath([Environment+SpecialFolder]::DesktopDirectory))
  `);
  if (!isAbsolute(desktop)) {
    throw new Error(chinese ? "Windows 未返回可用的桌面目录。" : "Windows did not return a usable desktop folder.");
  }
  const shortcut = createShortcut(desktop, bundle, target, icon);
  if (!smokeDesktop) {
    console.log(chinese ? "已创建 pSpore 桌面快捷方式。" : "The pSpore desktop shortcut is ready.");
    console.log(shortcut);
  }
} catch (error) {
  console.error(chinese ? "无法创建 pSpore 桌面快捷方式。" : "Could not create the pSpore desktop shortcut.");
  console.error(error.message);
  process.exitCode = 1;
}
