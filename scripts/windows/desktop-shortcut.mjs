import { constants, copyFileSync, lstatSync, mkdtempSync, renameSync, rmSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

import { runWindowsShell } from "./app/powershell-result.mjs";

const chinese = Intl.DateTimeFormat().resolvedOptions().locale.toLowerCase().startsWith("zh");
const smokeDesktop = process.env.PSPORE_WINDOWS_SHORTCUT_SMOKE_DESKTOP;
const description = "pSpore Portable Desktop";
const shellLinkSource = join(import.meta.dirname, "shortcut-shell-link.cs");
const loadShellLink = `
  Add-Type -TypeDefinition ([IO.File]::ReadAllText($env:PSPORE_SHORTCUT_SHELL_LINK_SOURCE))
`;

async function isPSporeShortcut(shortcut) {
  if (!lstatSync(shortcut, { throwIfNoEntry: false })?.isFile()) return false;
  try {
    return await runWindowsShell("Read shortcut", `
      ${loadShellLink}
      [PSpore.WindowsShortcut.ShellLink]::ReadDescription($env:PSPORE_SHORTCUT_FILE)
    `, { PSPORE_SHORTCUT_FILE: shortcut, PSPORE_SHORTCUT_SHELL_LINK_SOURCE: shellLinkSource }) === description;
  } catch {
    // An unreadable link or ordinary file must be preserved.
    return false;
  }
}

async function createShortcut(desktop, bundle, target, icon) {
  const shortcut = join(desktop, "pSpore.lnk");
  const staging = mkdtempSync(join(desktop, ".pspore-shortcut-"));
  try {
    const staged = join(staging, "pSpore.lnk");
    await runWindowsShell("Write shortcut", `
      ${loadShellLink}
      [PSpore.WindowsShortcut.ShellLink]::Write($env:PSPORE_SHORTCUT_FILE, $env:PSPORE_SHORTCUT_TARGET,
        $env:PSPORE_SHORTCUT_WORKING_DIRECTORY, $env:PSPORE_SHORTCUT_ICON, $env:PSPORE_SHORTCUT_DESCRIPTION, '')
      $true
    `, {
      PSPORE_SHORTCUT_SHELL_LINK_SOURCE: shellLinkSource,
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
      if (!await isPSporeShortcut(shortcut)) {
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
  const desktop = smokeDesktop ?? await runWindowsShell("Locate desktop", `
    [Environment]::GetFolderPath([Environment+SpecialFolder]::DesktopDirectory)
  `);
  if (typeof desktop !== "string" || !isAbsolute(desktop)) {
    throw new Error(chinese ? "Windows 未返回可用的桌面目录。" : "Windows did not return a usable desktop folder.");
  }
  const shortcut = await createShortcut(desktop, bundle, target, icon);
  if (!smokeDesktop) {
    console.log(chinese ? "已创建 pSpore 桌面快捷方式。" : "The pSpore desktop shortcut is ready.");
    console.log(shortcut);
  }
} catch (error) {
  console.error(chinese ? "无法创建 pSpore 桌面快捷方式。" : "Could not create the pSpore desktop shortcut.");
  console.error(error.message);
  console.error(chinese ? "也可右键单击 pSpore.exe，选择“发送到 → 桌面快捷方式”。"
    : "You can also right-click pSpore.exe and select Send to > Desktop (create shortcut).");
  process.exitCode = 1;
}
