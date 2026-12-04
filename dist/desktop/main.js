// Keep this entry free of business/daemon imports: ESM evaluates every static
// dependency before running even the first line that can create the splash.
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { app, BrowserWindow, dialog } from "electron";
import { captureRendererDiagnostics, runDesktopSmokeStep, waitFor, waitForRenderer } from "./renderer-diagnostics.js";
import { matchesUpgradeQuit, upgradeQuitRequest } from "./upgrade-quit.js";
import { DESKTOP_ICON } from "./security.js";
import { connectNativeStartup } from "./native-startup.js";
import { initialInterfaceLocale, interfaceLocale, mt, readRememberedLocale } from "./main-i18n.js";
import { hardenWindow, installSessionSecurity } from "./window-security.js";
const arguments_ = parseArguments(process.argv.slice(1));
const windowsSmoke = process.platform === "win32" && Boolean(arguments_.smokeDirectory);
if (arguments_.smokeDirectory)
    app.disableHardwareAcceleration();
app.setName("pSpore");
// A visual check starts from defaults: the developer's own window state (theme,
// language) lives in the real profile and must not leak into its assertions.
if (arguments_.smokeDirectory && arguments_.home)
    app.setPath("userData", join(resolve(arguments_.home), "electron"));
if (process.platform === "linux") {
    // Keep the existing identity: pinned launchers survive overlay upgrades.
    app.setDesktopName("pSpore.desktop");
    app.commandLine.appendSwitch("class", "pSpore");
}
let splash;
let nativeStartup;
let shuttingDown = false;
let stopApplication;
let reopenApplication;
app.on("window-all-closed", () => shutdown(0));
app.on("before-quit", (event) => {
    event.preventDefault();
    shutdown(0);
});
process.once("SIGINT", () => shutdown(0));
process.once("SIGTERM", () => shutdown(0));
const upgradeQuit = process.platform === "win32" && app.isPackaged
    ? upgradeQuitRequest(process.argv, process.execPath) : undefined;
if (upgradeQuit) {
    // If the original exited already, relinquish the newly acquired lock and exit.
    app.requestSingleInstanceLock(upgradeQuit);
    app.exit(0);
}
else if (arguments_.smokeDirectory || app.requestSingleInstanceLock()) {
    app.on("second-instance", (_event, _argv, _cwd, data) => {
        if (process.platform === "win32" && app.isPackaged && typeof data === "object" && data !== null && "action" in data && data.action === "quit-for-upgrade") {
            if (matchesUpgradeQuit(data, process.pid, process.execPath))
                shutdown(0);
            return;
        }
        focusDesktop();
        reopenApplication?.();
    });
    runDesktopSmokeStep(windowsSmoke, "Wait for Electron to start", () => app.whenReady()).then(async () => {
        installSessionSecurity();
        initialInterfaceLocale(app.getLocale(), await readRememberedLocale(app.getPath("userData")));
        nativeStartup = await connectNativeStartup(focusDesktop);
        if (!nativeStartup)
            await showStartupWindow();
        if (shuttingDown)
            return;
        // No workspace IO, settings, service management or model SDK may run until
        // the startup card has painted and its native window is actually visible.
        const application = await runDesktopSmokeStep(windowsSmoke, "Load desktop application", () => import("./application.js"));
        if (shuttingDown)
            return;
        stopApplication = application.requestShutdown;
        reopenApplication = application.reopenDesktopBackend;
        await application.startDesktop(arguments_, nativeStartup ?? {
            setMessage: setStartupMessage,
            close: closeStartupWindow,
        });
    }).catch(failStartup);
}
else {
    app.exit(0);
}
function focusDesktop() {
    // PDF export also creates a hidden BrowserWindow; only restore the workspace.
    const target = splash ?? BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.getURL() === new URL("./renderer/index.html", import.meta.url).href);
    if (!target || target.isDestroyed())
        return;
    if (target.isMinimized())
        target.restore();
    target.show();
    target.focus();
}
async function showStartupWindow() {
    const startupPath = fileURLToPath(new URL("./splash/index.html", import.meta.url));
    const target = new BrowserWindow({
        width: 512, height: 332, useContentSize: true, center: true,
        show: false, frame: false, transparent: true, backgroundColor: "#00000000",
        resizable: false, maximizable: false, minimizable: false,
        // Electron 43's skipTaskbar is only implemented on macOS/Windows. Linux
        // window managers use the native splash type to omit this transient window.
        ...(process.platform === "linux" ? { type: "splash" } : {}),
        skipTaskbar: true, autoHideMenuBar: true, title: mt("pSpore · 正在启动"), icon: DESKTOP_ICON,
        webPreferences: {
            contextIsolation: true, sandbox: true, nodeIntegration: false,
            webSecurity: true, webviewTag: false, spellcheck: false,
        },
    });
    splash = target;
    captureRendererDiagnostics(target);
    hardenWindow(target, pathToFileURL(startupPath).href);
    target.on("closed", () => {
        if (splash !== target)
            return;
        splash = undefined;
        shutdown(0);
    });
    target.once("ready-to-show", () => {
        if (!shuttingDown && !target.isDestroyed())
            target.show();
    });
    const timeout = 10_000 * (arguments_.smokeTimeoutScale ?? 1);
    await runDesktopSmokeStep(windowsSmoke, "Load startup window", () => target.loadFile(startupPath, { query: { lang: interfaceLocale() } }));
    await runDesktopSmokeStep(windowsSmoke, `Show startup window (timeout ${timeout} ms)`, () => waitFor(() => shuttingDown || target.isVisible(), timeout));
    if (shuttingDown)
        return;
    await runDesktopSmokeStep(windowsSmoke, `Wait for startup renderer (timeout ${timeout} ms)`, () => waitForRenderer(target, "document.documentElement.dataset.ready === 'true'", timeout));
    if (shuttingDown)
        return;
    if (arguments_.smokeDirectory) {
        await mkdir(arguments_.smokeDirectory, { recursive: true, mode: 0o700 });
        const probe = await target.webContents.executeJavaScript(`({
      width: innerWidth, height: innerHeight,
      node: typeof process, preload: typeof window.pspore,
      iconLoaded: document.querySelector('img').complete && document.querySelector('img').naturalWidth > 0,
      overflow: document.documentElement.scrollWidth > innerWidth || document.documentElement.scrollHeight > innerHeight,
      status: document.getElementById('status').textContent
    })`);
        await writeFile(join(arguments_.smokeDirectory, "desktop-startup.json"), JSON.stringify({
            visible: target.isVisible(), mainCreated: BrowserWindow.getAllWindows().some((candidate) => candidate !== target),
            probe,
        }, null, 2));
        const startupImagePath = join(arguments_.smokeDirectory, "desktop-startup.png");
        await runDesktopSmokeStep(windowsSmoke, "Capture startup window", async () => writeFile(startupImagePath, (await target.webContents.capturePage()).toPNG()));
    }
}
async function setStartupMessage(message) {
    if (!splash || splash.isDestroyed() || shuttingDown)
        return;
    await splash.webContents.executeJavaScript(`document.getElementById('status').textContent = ${JSON.stringify(message)}`);
}
function closeStartupWindow() {
    const target = splash;
    splash = undefined;
    if (target && !target.isDestroyed())
        target.destroy();
}
function parseArguments(argv) {
    let home;
    let smokeDirectory;
    let smokeScaleArgument;
    let smokeFixture = false;
    for (let index = 0; index < argv.length; index++) {
        const argument = argv[index];
        if (argument === "--home") {
            const value = argv[++index];
            if (!value)
                throw new Error("--home requires a path");
            home = value;
        }
        else if (argument?.startsWith("--home=")) {
            home = argument.slice("--home=".length);
        }
        else if (argument === "--smoke-dir") {
            const value = argv[++index];
            if (!value)
                throw new Error("--smoke-dir requires a path");
            smokeDirectory = value;
        }
        else if (argument?.startsWith("--smoke-dir=")) {
            smokeDirectory = argument.slice("--smoke-dir=".length);
        }
        else if (argument === "--smoke-timeout-scale") {
            smokeScaleArgument = argv[++index] ?? "";
        }
        else if (argument === "--smoke-fixture") {
            smokeFixture = true;
        }
    }
    const smokeTimeoutScale = process.platform === "win32" && smokeDirectory && smokeScaleArgument !== undefined
        ? parseSmokeTimeoutScale(smokeScaleArgument) : undefined;
    return {
        ...(home ? { home } : {}),
        ...(smokeDirectory ? { smokeDirectory } : {}),
        ...(smokeTimeoutScale === undefined ? {} : { smokeTimeoutScale }),
        smokeFixture,
    };
}
function parseSmokeTimeoutScale(value) {
    if (!/^(?:[1-9]|10)$/.test(value))
        throw new Error("--smoke-timeout-scale must be an integer from 1 to 10");
    return Number(value);
}
function failStartup(error) {
    if (shuttingDown)
        return;
    process.stderr.write(`pSpore desktop: ${toError(error).message}\n`);
    if (!arguments_.smokeDirectory && app.isReady()) {
        // A service/configuration failure must not leave an endless loading card.
        const message = toError(error).message;
        const hint = process.platform === "win32" && app.isPackaged
            ? mt("无法打开工作空间。\n\n{message}\n\n可在应用目录打开终端，再运行 {command} 查看后台助手日志。", { message, command: ".\\pspore.cmd service logs" })
            : mt("无法打开工作空间。\n\n{message}\n\n可从应用快捷方式菜单打开启动日志。", { message });
        dialog.showErrorBox(mt("pSpore 启动失败"), hint);
    }
    shutdown(1);
}
function shutdown(code) {
    if (shuttingDown)
        return;
    shuttingDown = true;
    if (stopApplication)
        stopApplication(code);
    else {
        nativeStartup?.close();
        closeStartupWindow();
        app.exit(code);
    }
}
function toError(error) {
    return error instanceof Error ? error : new Error(String(error));
}
//# sourceMappingURL=main.js.map