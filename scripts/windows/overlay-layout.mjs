// Paths owned by the portable application. The two runtimes and everything
// the user keeps beside the application are outside this list.
// Preserve this order for journals written by Windows releases through 0.1.56.
export const LEGACY_OVERLAY_ENTRIES = Object.freeze([
  "resources/app",
  "resources/test",
  "resources/desktop-shortcut.mjs",
  "resources/shortcut-shell-link.cs",
  "resources/pSpore.ico",
  "pspore.cmd",
  "p-spore.cmd",
  "Create Desktop Shortcut.cmd",
  "创建桌面快捷方式.cmd",
  "client-smoke.cmd",
  "windows-smoke.cmd",
  "windows-sandbox.cmd",
  "README-Windows.txt",
  "LICENSE-pSpore.txt",
]);

export const OVERLAY_ENTRIES = Object.freeze([...LEGACY_OVERLAY_ENTRIES, "locales"]);
export const WINDOWS_LOCALE_PACKS = Object.freeze(["en-GB.pak", "en-US.pak", "zh-CN.pak", "zh-TW.pak"]);
