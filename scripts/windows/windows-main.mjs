import { constants, copyFileSync, lstatSync, mkdtempSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

if (process.argv[1] === "--create-desktop-shortcut") {
  const { app, dialog, shell } = await import("electron");
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch("disable-background-networking");
  // The packaged smoke substitutes a fresh, disposable desktop folder.
  const smokeDesktop = process.env.PSPORE_WINDOWS_SHORTCUT_SMOKE_DESKTOP;
  app.whenReady().then(() => {
    const chinese = app.getLocale().toLowerCase().startsWith("zh");
    try {
      if (smokeDesktop) app.setPath("desktop", smokeDesktop);
      const desktop = app.getPath("desktop");
      const shortcut = join(desktop, "pSpore.lnk");
      const icon = join(process.resourcesPath, "pSpore.ico");
      if (!statSync(icon, { throwIfNoEntry: false })?.isFile()) {
        throw new Error(chinese ? "找不到 pSpore 图标，请重新完整解压 ZIP。" : "The pSpore icon is missing. Extract the complete ZIP and try again.");
      }
      writeShortcut(shell, shortcut, {
        target: process.execPath,
        cwd: dirname(process.execPath),
        icon,
        iconIndex: 0,
        description: "pSpore Portable Desktop",
      }, chinese);
      if (!smokeDesktop) dialog.showMessageBoxSync({
        type: "info", title: "pSpore",
        message: chinese ? "已创建 pSpore 桌面快捷方式。" : "The pSpore desktop shortcut is ready.",
        detail: shortcut,
      });
      app.exit(0);
    } catch (error) {
      if (smokeDesktop) process.stderr.write(`${error.message}\n`, () => app.exit(1));
      else {
        dialog.showErrorBox(chinese ? "无法创建 pSpore 桌面快捷方式" : "Could not create the pSpore desktop shortcut", error.message);
        app.exit(1);
      }
    }
  });
} else {
  // Await normal entry registration before Electron emits ready.
  await import("./dist/desktop/main.js");
}

function writeShortcut(shell, shortcut, options, chinese) {
  const staging = mkdtempSync(join(dirname(shortcut), ".pspore-shortcut-"));
  try {
    const staged = join(staging, "pSpore.lnk");
    if (!shell.writeShortcutLink(staged, "create", options)) {
      throw new Error(chinese ? "Windows 无法写入快捷方式。" : "Windows could not write the shortcut.");
    }
    try {
      copyFileSync(staged, shortcut, constants.COPYFILE_EXCL);
      return;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }

    if (!isPSporeShortcut(shell, shortcut, options.description)) {
      throw new Error(chinese
        ? `桌面上已存在同名项目。请重命名该项目后重试。\n\n${shortcut}`
        : `An item with the same name already exists on your desktop. Rename it and try again.\n\n${shortcut}`);
    }
    renameSync(staged, shortcut);
  } finally {
    rmSync(staging, { recursive: true, force: true, maxRetries: 2 });
  }
}

function isPSporeShortcut(shell, shortcut, description) {
  if (!lstatSync(shortcut, { throwIfNoEntry: false })?.isFile()) return false;
  try {
    return shell.readShortcutLink(shortcut).description === description;
  } catch {
    // An unreadable link or ordinary file must be preserved.
    return false;
  }
}
