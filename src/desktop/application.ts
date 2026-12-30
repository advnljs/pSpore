import { mkdir, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { app, BrowserWindow, dialog, ipcMain, screen, type IpcMainInvokeEvent, type WebContents } from "electron";

import type { DaemonSupervisor, DaemonOwnership } from "../daemon/supervisor.js";
import type { SystemServiceLaunchSpec } from "../service/system-service.js";
import type { UserService } from "../service/user-service.js";
import type { IndexingSettingsService } from "../settings/indexing-settings-service.js";
import type { createProcessModelValidator } from "../settings/llm-model-validator-process.js";
import type { LlmSettingsService } from "../settings/llm-settings-service.js";
import { BYPASS_PERMISSION_MODE } from "../settings/llm-settings.js";
import type { PsporePaths } from "../storage/home.js";
import { PI_VERSION, PSPORE_VERSION } from "../version.js";
import { decodeLocalPathRequest, resolveLocalPath } from "./local-path.js";
import { openLocalItem, revealLocalItem } from "./system-open.js";
import type { DaemonBridge } from "./daemon-bridge.js";
import { DesktopNotifications, openNotificationTarget } from "./desktop-notifications.js";
import {
  DAEMON_NOT_CONNECTED_MESSAGE,
  DESKTOP_AGENT_UPGRADE_CHANNEL,
  DESKTOP_ARTICLE_EXPORT_CHANNEL,
  DESKTOP_OPEN_LOCAL_PATH_CHANNEL,
  DESKTOP_BOOTSTRAP_CHANNEL,
  DESKTOP_LANGUAGE_RELOAD_CHANNEL,
  DESKTOP_SESSION_SELECTED_CHANNEL,
  DESKTOP_RETRY_STARTUP_CHANNEL,
  DESKTOP_DISPATCH_CHANNEL,
  DESKTOP_FRAME_CHANNEL,
  DESKTOP_INDEXING_GET_CHANNEL,
  DESKTOP_ATTACH_CHANNEL,
  DESKTOP_INDEXING_PICK_CHANNEL,
  decodeAttachmentKind,
  decodeDesktopLanguageReload,
  decodeAgentInstanceId,
  decodeSelectedSession,
  type DesktopAttachment,
  type DesktopBootstrap,
  type DesktopPlaces,
  DESKTOP_INDEXING_SAVE_CHANNEL,
  DESKTOP_SETTINGS_GET_CHANNEL,
  DESKTOP_SETTINGS_SAVE_CHANNEL,
  decodeArticleExportRequest,
  decodeDesktopIndexingSettingsUpdate,
  decodeDesktopLlmSettingsUpdate,
  type DesktopFrame,
  type DesktopIndexingSettings,
  type DesktopLanguageReload,
  type DesktopSettingsSaveResult,
} from "./ipc-contract.js";
import { MIN_ARTICLE_WIDTH, MIN_CONVERSATION_WIDTH } from "./renderer/article-split.js";
import { DESKTOP_CSP, desktopWindowOptions, isTrustedRendererUrl } from "./security.js";

import type { DesktopArguments, DesktopStartup } from "./main.js";
import { hardenWindow } from "./window-security.js";
import { captureRendererDiagnostics, runDesktopSmokeStep, waitFor, waitForRenderer } from "./renderer-diagnostics.js";
import { interfaceLocale, mt, rememberLocale, setInterfaceLocale } from "./main-i18n.js";

interface HistoryBrowsePosition {
  scrollTop: number;
  tailDistance: number;
  firstVisible: { key: string; offset: number } | null;
}

interface SmokeReport {
  connection: { phase: string };
  daemonOwnership: DaemonOwnership;
  localLinks?: {
    fileOpened: boolean;
    directoryOpened: boolean;
    codePathOpened: boolean;
    fileRevealed: boolean;
    iconRevealed: boolean;
    openedPaths: string[];
  };
  sessionSearch?: { opened: boolean; matched: boolean; closed: boolean };
  reconnectVerified: boolean;
  /** A brief outage must stay presented as connected before the settle window expires. */
  reconnectMasked: boolean;
  images: {
    main: { width: number; height: number };
    light: { width: number; height: number };
    settings: { width: number; height: number };
    medium: { width: number; height: number };
    compact: { width: number; height: number };
    fileDrop?: { width: number; height: number };
    approval?: { width: number; height: number };
  };
  themes: {
    dark: { colorScheme: string; backgroundColor: string; surfaceColor: string };
    light: { colorScheme: string; backgroundColor: string; surfaceColor: string };
  };
  typography: Record<string, number>;
  mainVisual: {
    transcriptScrollable: boolean;
    codeContained: boolean;
    composerVisible: boolean;
    streamingVisible: boolean;
    streamingActive: boolean;
    thinkingVisible: boolean;
    thinkingSeparate: boolean;
    thinkingHiddenAfterCompletion: boolean;
    truncationNoticeVisible: boolean;
    truncationRetryOffered: boolean;
    legacyComposerModes: number;
    attachButtonsOffered: number;
    attachTooltips: string[];
    virtualIndices: number[];
    scrollDistance: number;
    renderedMessages: number;
    authoritativeMessages: number;
    historyBrowse: {
      requested: HistoryBrowsePosition | null;
      afterIdle: HistoryBrowsePosition | null;
      afterDelta: HistoryBrowsePosition | null;
    };
    tailDistanceAfterReturn: number;
    directQueueVisibleBeforeToolCompletion: boolean;
    followUpQueueVisible: boolean;
  };
  sessionRail: {
    /** Visible root labels and summaries in render order. */
    labels: string[];
    summaries: string[];
    summariesBelowLabels: boolean;
    /** Times rendered beside each root row. */
    times: string[];
    totalRows: number;
    rootRows: number;
    /** Delete controls: one per root row, and none on a child agent row. */
    deleteControls: number;
    agentDeleteControls: number;
    hiddenUntilHover: boolean;
    armedLabel: string;
    armedAfterFirstClick: boolean;
    /** A first click must only arm the control, so the row is still there. */
    rowsAfterFirstClick: number;
    /** Still armed when the evidence screenshot was taken. */
    armedAtCapture: boolean;
  };
  runActivity: {
    /** Phase shown while a tool is running and no text is streaming. */
    toolPhase: string;
    toolLabel: string;
    /** Phase once text starts arriving, so the two are distinguishable. */
    streamingPhase: string;
    /** Absent while nothing is running, so an idle session shows no clutter. */
    hiddenWhenIdle: boolean;
  };
  integrations: {
    /** Fixed tool names rendered in the integrations tab. */
    builtinTools: string[];
    /** Installed skills shown alongside them. */
    skills: string[];
    /** Every skill new sessions are offered — bundled and workspace ones included. */
    skillChips: string[];
    /** Skills found but not loaded, each listed with its reason. */
    unloadedSkills: string[];
  };
  /** Copying while a reply streams: the transcript must stop destroying the reader's selection. */
  selection: {
    historyBefore: string;
    historyAfter: string;
    /** The tail pin stands down while a selection is held, so the drag stays put. */
    scrollHeldDuringSelection: boolean;
    streamingBefore: string;
    streamingAfter: string;
  };
  indexingPanel: {
    phase: string;
    phaseLabel: string;
    counts: string;
    note: string;
  };
  articlePanel: {
    /** Offered without a click: the session is selected for the user, not by one. */
    reopenLabel: string;
    title: string;
    version: string;
    versionChips: string[];
    renderedBlocks: number;
    /** A document opens at its title, not at whatever line happens to be last. */
    scrollTop: number;
    diffSummary: string;
    /** Enabled once the version it replaced has been fetched. */
    comparable: boolean;
    /** Rows the revision view drew, and how they were marked. */
    diffRows: number;
    removedRows: number;
    addedRows: number;
    /** Words marked inside a rewritten line, rather than the whole line. */
    inlineMarks: number;
    /** Line granularity drops the intra-line marks and keeps the rows. */
    lineViewRows: number;
    lineViewInlineMarks: number;
    /** Unchanged blocks keep their element when a new version lands. */
    reusedAcrossVersions: boolean;
    exportLabel: string;
    /** Another session's document must not be left behind when the session changes. */
    clearedOnSessionChange: boolean;
    /** The boundary between conversation and document is draggable. */
    resizedWidth: number;
    widthAfterKeyboardStep: number;
    /** Opening and closing move the column rather than snapping it. */
    animatedOpen: boolean;
    exportFormats: string[];
    /** The panel takes its column without pushing the workspace into a scrollbar. */
    documentOverflow: number;
    /**
     * The open split after each thing that used to break it: a reopen, a long
     * unbreakable notice, and windows down to the shell's minimum size.
     */
    split: ArticleSplitLayout[];
    /** A reopen arrives the way the first open does instead of appearing at full size. */
    reopenAnimated: boolean;
    /** Shrinking the window and growing it back returns the reader's split. */
    splitKeptAcrossResize: boolean;
    /** The boundary still drags in the smallest window, where it used to be a drawer. */
    compactDrag: { before: number; after: number };
  };
  /** A resize inside one breakpoint must still reflow the conversation. */
  inBandResize: {
    beforeWidth: number;
    afterWidth: number;
    beforeScrollHeight: number;
    afterScrollHeight: number;
    /** Panels must not move: this is the case the breakpoints never covered. */
    panelsUnchanged: boolean;
  };
  responsive: {
    medium: ResponsiveLayoutProbe;
    compact: ResponsiveLayoutProbe;
    compactInspector: ResponsiveLayoutProbe;
  };
  settings: {
    dialogContained: boolean;
    backgroundInert: boolean;
    apiKeyInputType: string;
    cookieInputType: string;
    returnedSecret: boolean;
    fieldFontSize: number;
    providerOptions: string[];
    permissionModes: string[];
    permissionWarningHidden: boolean;
    bypassWarningShown: boolean;
    customBaseUrlEnabled: boolean;
    customApiEnabled: boolean;
    autoCompactionControls: boolean;
    /** The form has to accept the values it was just filled with, or nothing can be saved. */
    formAcceptsPersistedValues: boolean;
    invalidFields: string[];
    /** Headers beyond the cookie can be added, named and given a value. */
    headerRowsAfterAdd: number;
    headerValueInputType: string;
  };
  fileDrop?: {
    activeIndicatorVisible: boolean;
    inputPreserved: boolean;
    notSubmitted: boolean;
    overlayHiddenAfterDrop: boolean;
    referenceCount: number;
    referencedPaths: string[];
    referencedKinds: string[];
  };
  probe: {
    viewport: { width: number; height: number; devicePixelRatio: number };
    globals: Record<string, string>;
    apiKeys: string[];
    document: {
      scrollWidth: number;
      scrollHeight: number;
      shellHeight: number;
      workspaceBottom: number;
      bodyOverflow: string;
      csp: string | null;
      approval: string | null;
      transcriptScrollable: boolean;
      codeContained: boolean;
      composerVisible: boolean;
      modalContained: boolean;
      backgroundInert: boolean;
      focusLabel: string | null;
    };
  };
  ipcProbe: { jobsArray: boolean; rejected: boolean; rejectionMessage: string; invalidSelectionRejected: boolean };
}

interface ResponsiveLayoutProbe {
  viewport: { width: number; height: number };
  scrollWidth: number;
  scrollHeight: number;
  shellHeight: number;
  workspaceBottom: number;
  navigationVisible: boolean;
  inspectorVisible: boolean;
  inspectorContained: boolean;
  conversationWidth: number;
  composerVisible: boolean;
}

let arguments_: DesktopArguments;
let startup: DesktopStartup;

let window: BrowserWindow | undefined;
let bridge: DaemonBridge | undefined;
let notifications: DesktopNotifications | undefined;
let selectedSessionId: string | undefined;
let daemonSupervisor: DaemonSupervisor | undefined;
let ownedDaemonStartup: Promise<DaemonOwnership> | undefined;
let systemService: UserService | undefined;
let desktopWorkspace: Promise<{ home: string; paths: PsporePaths; launch?: SystemServiceLaunchSpec }> | undefined;
let settingsServices: Promise<{ model: LlmSettingsService; indexing: IndexingSettingsService }> | undefined;
let modelValidator: ReturnType<typeof createProcessModelValidator> | undefined;
let savingModelSettings: Promise<unknown> | undefined;
let unsubscribeBridge: (() => void) | undefined;
let rendererUrl = "";
let exitCode = 0;
let shuttingDown = false;
let savingSettings = false;
let startupFailure: Error | undefined;
let connectionStage = "正在整理工作空间";
let startupAttempt: Promise<void> | undefined;
const desktopVersions = {
  pspore: PSPORE_VERSION,
  pi: PI_VERSION,
  electron: process.versions.electron,
  node: process.versions.node,
};
const smokeOpenedPaths: string[] = [];
const smokeRevealedPaths: string[] = [];

export async function startDesktop(options: DesktopArguments, startupWindow: DesktopStartup): Promise<void> {
  arguments_ = options;
  startup = startupWindow;
  const windowsSmoke = process.platform === "win32" && Boolean(options.smokeDirectory);
  const moduleDirectory = fileURLToPath(new URL(".", import.meta.url));
  const preloadPath = join(moduleDirectory, "preload.cjs");
  const rendererPath = join(moduleDirectory, "renderer", "index.html");
  rendererUrl = pathToFileURL(rendererPath).href;

  await startup.setMessage(mt("正在整理工作空间"));
  if (shuttingDown) return;
  const target = new BrowserWindow(desktopWindowOptions(preloadPath, primaryWorkArea()));
  window = target;
  // Closing the main window must also close a still-visible startup window.
  target.on("closed", () => requestShutdown(0));
  captureRendererDiagnostics(target);
  hardenWindow(target, rendererUrl);
  installIpc(target);
  target.on("close", (event) => {
    // Existing smoke scripts close the window to clean up their isolated daemon.
    if (!shuttingDown && !arguments_.smokeDirectory) notifications?.hideOnClose(event);
  });
  const rendererTimeout = 15_000 * (options.smokeTimeoutScale ?? 1);
  await runDesktopSmokeStep(windowsSmoke, "Load workspace window", () => target.loadFile(rendererPath));
  await runDesktopSmokeStep(windowsSmoke, `Wait for workspace renderer (timeout ${rendererTimeout} ms)`, () =>
    waitForRenderer(target, "document.documentElement.dataset.ready === 'true'", rendererTimeout));
  if (shuttingDown) return;

  await runDesktopSmokeStep(windowsSmoke, "Show workspace with draft input", async () => {
    if (options.smokeDirectory) {
      target.setContentSize(1_920, 1_080);
      target.show();
    } else showMaximized(target);
    startup.close();
  });
  if (shuttingDown) return;
  const localAppData = process.env["LOCALAPPDATA"];
  if (process.platform === "win32" && app.isPackaged && !options.smokeDirectory && localAppData) {
    const installation = dirname(process.execPath);
    void import("../platform/windows-portable-installation.js")
      .then(({ rememberPortableInstallation }) => rememberPortableInstallation(localAppData, installation))
      .catch((error: unknown) => process.stderr.write(`Could not record the portable installation: ${String(error)}\n`));
  }
  await connectDesktopBackend(target, windowsSmoke);
  const daemonBridge = bridge;
  if (shuttingDown || !daemonBridge) return;

  if (options.smokeDirectory) {
    if (process.platform === "win32") {
      const { runWindowsSmoke } = await import("./windows-smoke.js");
      await runWindowsSmoke(target, daemonBridge, options.smokeDirectory, options.smokeTimeoutScale ?? 1);
      requestShutdown(exitCode);
      return;
    }
    await runSmoke(target, daemonBridge, options.smokeDirectory, options.smokeFixture);
    // Explicit development preview; still uses an isolated smoke home, never systemd.
    if (process.env["PSPORE_SMOKE_KEEP_OPEN"] === "1") return;
    await daemonBridge.stop();
    requestShutdown(exitCode);
  }
}

function connectDesktopBackend(target: BrowserWindow, windowsSmoke: boolean): Promise<void> {
  if (startupAttempt) return startupAttempt;
  startupAttempt = (async () => {
    startupFailure = undefined;
    connectionStage = "正在整理工作空间";
    sendFrame(target, { version: 1, kind: "connection", connection: desktopBootstrap().connection });
    try {
      // Preserve the same home checks on a retry, and retire any settings clients
      // for the previous workspace before resolving its location again.
      const previousValidator = modelValidator;
      desktopWorkspace = undefined;
      settingsServices = undefined;
      modelValidator = undefined;
      if (previousValidator) await previousValidator.close();
      if (shuttingDown) return;
      // Keep the first paint ahead of private-home setup and the Agent's startup IO.
      desktopWorkspace = prepareDesktopWorkspace(arguments_, windowsSmoke);
      await startDesktopAgent(target, windowsSmoke);
    } catch (error) {
      if (shuttingDown) return;
      if (arguments_.smokeDirectory) throw error;
      startupFailure = toError(error);
      process.stderr.write(`pSpore desktop: ${startupFailure.message}\n`);
      sendFrame(target, { version: 1, kind: "connection", connection: desktopBootstrap().connection });
    }
  })().finally(() => { startupAttempt = undefined; });
  return startupAttempt;
}

async function prepareDesktopWorkspace(options: DesktopArguments, windowsSmoke: boolean): Promise<{
  home: string; paths: PsporePaths; launch?: SystemServiceLaunchSpec;
}> {
  const [{ resolvePsporeHome }, { initializePsporeHome }] = await Promise.all([
    import("../config/config.js"), import("../storage/home.js"),
  ]);
  const home = resolvePsporeHome(options.home);
  const { paths } = await runDesktopSmokeStep(windowsSmoke, "Initialize desktop home", () => initializePsporeHome(home));
  // Linux visual tests use an isolated daemon and never install systemd units.
  if (options.smokeDirectory && process.platform !== "win32") return { home, paths };
  const { serviceLaunchSpec } = await import("../service/service-launch.js");
  const launch = await serviceLaunchSpec(home, paths.workspace, {
    execPath: process.execPath,
    moduleUrl: import.meta.url,
    electron: true,
    ...(app.isPackaged ? { resourcesPath: process.resourcesPath } : {}),
  });
  return { home, paths, launch };
}

async function startDesktopAgent(target: BrowserWindow, windowsSmoke: boolean): Promise<void> {
  const { home, paths, launch } = await requireDesktopWorkspace();
  if (shuttingDown) return;
  connectionStage = "正在唤醒本地助手";
  sendFrame(target, { version: 1, kind: "connection", connection: desktopBootstrap().connection });
  if (launch) {
    const { createUserService } = await import("../service/user-service.js");
    if (shuttingDown) return;
    const service = createUserService(home, launch);
    systemService = service;
    const ensured = await runDesktopSmokeStep(windowsSmoke, "Start or reuse the Agent", () => service.ensureRunning(launch, "desktop"));
    if (ensured.lingerWarning) process.stderr.write(`pSpore service warning: ${ensured.lingerWarning}\n`);
    if (ensured.recoveredFromFailure) {
      process.stderr.write("pSpore service: cleared a failed unit state before starting the daemon\n");
    }
  } else {
    const { DaemonSupervisor } = await import("../daemon/supervisor.js");
    if (shuttingDown) return;
    daemonSupervisor = new DaemonSupervisor({ home });
    ownedDaemonStartup = daemonSupervisor.start();
    try {
      await ownedDaemonStartup;
    } finally {
      ownedDaemonStartup = undefined;
    }
  }
  const { DaemonBridge } = await import("./daemon-bridge.js");
  if (shuttingDown) return;
  const service = systemService;
  const daemonBridge = new DaemonBridge({
    socketPath: paths.socket,
    stagingRoot: join(paths.workspace, "staging"),
    versions: desktopVersions,
    ...(process.platform === "win32" && service && launch ? {
      startAgent: async () => { await service.ensureRunning(launch, "desktop"); },
    } : {}),
  });
  notifications = new DesktopNotifications({ target, bootstrap: desktopBootstrap,
    open: openDesktopNotification, quit: () => requestShutdown(0), tray: !arguments_.smokeDirectory });
  if (selectedSessionId !== undefined) notifications.setSelectedSession(selectedSessionId);
  bridge = daemonBridge;
  unsubscribeBridge = daemonBridge.subscribe((frame) => { sendFrame(window, frame); notifications?.receive(frame); });
  daemonBridge.start();
}

function retryDesktopBackend(target: BrowserWindow): Promise<void> {
  if (shuttingDown) return Promise.resolve();
  if (savingSettings) return Promise.reject(new Error(mt("请等待设置保存完成再重试。")));
  if (bridge) return bridge.startAgent();
  return startupFailure ? connectDesktopBackend(target, false) : Promise.resolve();
}

export function reopenDesktopBackend(): void {
  const target = window;
  if (process.platform !== "win32" || !target || target.isDestroyed()) return;
  void retryDesktopBackend(target).catch((error: unknown) => {
    process.stderr.write(`pSpore desktop: ${toError(error).message}\n`);
  });
}

function desktopBootstrap(): DesktopBootstrap {
  return bridge?.bootstrap() ?? {
    version: 1,
    connection: startupFailure
      ? { phase: "disconnected", attempt: 0, startupFailed: true,
        message: mt("本地助手启动失败。{message}", { message: startupFailure.message }) }
      : { phase: "connecting", attempt: 0, message: mt(connectionStage) },
    snapshot: null,
    cursors: {},
    versions: desktopVersions,
  };
}

async function requireDesktopWorkspace(): Promise<{ home: string; paths: PsporePaths; launch?: SystemServiceLaunchSpec }> {
  if (!desktopWorkspace) throw new Error(mt("工作空间正在初始化。"));
  return desktopWorkspace;
}

function getSettingsServices(): Promise<{ model: LlmSettingsService; indexing: IndexingSettingsService }> {
  if (settingsServices) return settingsServices;
  const workspace = desktopWorkspace;
  const loading = (async () => {
    const { home, paths, launch } = await requireDesktopWorkspace();
    const [{ createProcessModelValidator }, { LlmSettingsService }, { IndexingSettingsService }] = await Promise.all([
      import("../settings/llm-model-validator-process.js"),
      import("../settings/llm-settings-service.js"),
      import("../settings/indexing-settings-service.js"),
    ]);
    if (shuttingDown) throw new Error("Desktop is closing");
    if (workspace !== desktopWorkspace) throw new Error(mt("工作空间正在初始化。"));
    modelValidator = createProcessModelValidator(launch ?? {
      executable: process.execPath, environment: { ELECTRON_RUN_AS_NODE: "1" },
    });
    return {
      model: new LlmSettingsService(home, paths, process.platform, modelValidator.validate),
      indexing: new IndexingSettingsService(home, paths),
    };
  })().catch((error: unknown) => {
    if (settingsServices === loading) settingsServices = undefined;
    throw error;
  });
  settingsServices = loading;
  return loading;
}

async function openDesktopNotification(sessionId?: string): Promise<void> {
  const target = window;
  if (!target || target.isDestroyed() || shuttingDown) return;
  await openNotificationTarget(target, desktopBootstrap, sessionId);
  reopenDesktopBackend();
}

/** At most this many paths from one chooser, matching the composer's own ceiling. */
const MAX_ATTACHMENTS = 32;

/**
 * Where this system keeps the user's own directories. Electron resolves the XDG
 * entries, so a desktop named 桌面 is found without the renderer guessing.
 */
function desktopPlaces(): DesktopPlaces {
  const place = (name: "desktop" | "home"): string => {
    try {
      return app.getPath(name);
    } catch {
      return "";
    }
  };
  return { desktop: place("desktop"), home: place("home") };
}

function primaryWorkArea(): { width: number; height: number } | undefined {
  try {
    const { width, height } = screen.getPrimaryDisplay().workAreaSize;
    return { width, height };
  } catch {
    // Headless or display-less startup: fall back to the design baseline size.
    return undefined;
  }
}

function showMaximized(target: BrowserWindow | undefined): void {
  if (!target || target.isDestroyed()) return;
  if (!target.isMaximized()) target.maximize();
  if (!target.isVisible()) target.show();
}

function installIpc(target: BrowserWindow): void {
  let pendingLanguageReload: DesktopLanguageReload | undefined;
  target.webContents.once("destroyed", () => { pendingLanguageReload = undefined; });
  ipcMain.removeHandler(DESKTOP_BOOTSTRAP_CHANNEL);
  ipcMain.removeHandler(DESKTOP_LANGUAGE_RELOAD_CHANNEL);
  ipcMain.removeHandler(DESKTOP_SESSION_SELECTED_CHANNEL);
  ipcMain.removeHandler(DESKTOP_RETRY_STARTUP_CHANNEL);
  ipcMain.removeHandler(DESKTOP_AGENT_UPGRADE_CHANNEL);
  ipcMain.removeHandler(DESKTOP_DISPATCH_CHANNEL);
  ipcMain.removeHandler(DESKTOP_SETTINGS_GET_CHANNEL);
  ipcMain.removeHandler(DESKTOP_SETTINGS_SAVE_CHANNEL);
  ipcMain.removeHandler(DESKTOP_INDEXING_GET_CHANNEL);
  ipcMain.removeHandler(DESKTOP_INDEXING_SAVE_CHANNEL);
  ipcMain.removeHandler(DESKTOP_INDEXING_PICK_CHANNEL);
  ipcMain.removeHandler(DESKTOP_ATTACH_CHANNEL);
  ipcMain.removeHandler(DESKTOP_ARTICLE_EXPORT_CHANNEL);
  ipcMain.removeHandler(DESKTOP_OPEN_LOCAL_PATH_CHANNEL);
  ipcMain.handle(DESKTOP_BOOTSTRAP_CHANNEL, (event, reportedLocale: unknown) => {
    assertTrustedSender(event, target.webContents);
    if (event.senderFrame !== target.webContents.mainFrame) throw new Error("Rejected bootstrap from an untrusted frame");
    const languageReload = pendingLanguageReload;
    pendingLanguageReload = undefined;
    // The window owns the language choice; dialogs and messages from here follow it.
    const previous = interfaceLocale();
    const next = setInterfaceLocale(reportedLocale);
    if (next && next !== previous) void rememberLocale(app.getPath("userData"), next);
    notifications?.updateLocale();
    return { ...desktopBootstrap(), places: desktopPlaces(), ...(languageReload ? { languageReload } : {}) };
  });
  ipcMain.handle(DESKTOP_LANGUAGE_RELOAD_CHANNEL, (event, state: unknown) => {
    assertTrustedSender(event, target.webContents);
    if (event.senderFrame !== target.webContents.mainFrame) throw new Error("Rejected language reload from an untrusted frame");
    if (pendingLanguageReload) return;
    pendingLanguageReload = decodeDesktopLanguageReload(state);
    try {
      target.webContents.reload();
    } catch (error) {
      pendingLanguageReload = undefined;
      throw error;
    }
  });
  ipcMain.handle(DESKTOP_SESSION_SELECTED_CHANNEL, (event, sessionId: unknown) => {
    assertTrustedSender(event, target.webContents);
    if (event.senderFrame !== target.webContents.mainFrame) throw new Error("Rejected selection from an untrusted frame");
    selectedSessionId = decodeSelectedSession(sessionId);
    notifications?.setSelectedSession(selectedSessionId);
  });
  ipcMain.handle(DESKTOP_RETRY_STARTUP_CHANNEL, async (event) => {
    assertTrustedSender(event, target.webContents);
    await retryDesktopBackend(target);
  });
  ipcMain.handle(DESKTOP_AGENT_UPGRADE_CHANNEL, async (event, candidate: unknown) => {
    assertTrustedSender(event, target.webContents);
    if (event.senderFrame !== target.webContents.mainFrame) throw new Error("Rejected Agent upgrade from an untrusted frame");
    const instanceId = decodeAgentInstanceId(candidate);
    const daemonBridge = bridge;
    const service = systemService;
    if (shuttingDown || !daemonBridge || !service) throw new Error(mt("当前无法切换后台，请在重新连接后重试。"));
    if (savingSettings) throw new Error(mt("请等待设置保存完成再重试。"));
    await daemonBridge.upgradeAgent(instanceId, async () => {
      if (shuttingDown || bridge !== daemonBridge || systemService !== service) {
        throw new Error(mt("后台连接已变化，请重新确认。"));
      }
      await service.restart("start");
    });
  });
  ipcMain.handle(DESKTOP_DISPATCH_CHANNEL, async (event, command: unknown) => {
    assertTrustedSender(event, target.webContents);
    if (!bridge) throw new Error(DAEMON_NOT_CONNECTED_MESSAGE);
    return bridge.dispatch(command);
  });
  ipcMain.handle(DESKTOP_SETTINGS_GET_CHANNEL, async (event) => {
    assertTrustedSender(event, target.webContents);
    return (await getSettingsServices()).model.get();
  });
  ipcMain.handle(DESKTOP_INDEXING_GET_CHANNEL, async (event) => {
    assertTrustedSender(event, target.webContents);
    return (await getSettingsServices()).indexing.get();
  });
  ipcMain.handle(DESKTOP_INDEXING_SAVE_CHANNEL, async (event, candidate: unknown) => {
    assertTrustedSender(event, target.webContents);
    const update = decodeDesktopIndexingSettingsUpdate(candidate);
    return withSettingsSave(async () => {
      const { indexing } = await getSettingsServices();
      const settings = await indexing.save(update);
      return { settings, ...await applySavedSettings(indexingNotice(settings)) };
    });
  });
  ipcMain.handle(DESKTOP_ARTICLE_EXPORT_CHANNEL, async (event, candidate: unknown) => {
    assertTrustedSender(event, target.webContents);
    const request = decodeArticleExportRequest(candidate);
    const [{ paths }, { ArticleStore }, { exportArticleFile }] = await Promise.all([
      requireDesktopWorkspace(), import("../articles/store.js"), import("./article-export.js"),
    ]);
    return exportArticleFile(new ArticleStore(join(paths.workspace, "articles")), request, target);
  });
  ipcMain.handle(DESKTOP_OPEN_LOCAL_PATH_CHANNEL, async (event, candidate: unknown) => {
    assertTrustedSender(event, target.webContents);
    const request = decodeLocalPathRequest(candidate);
    const path = await resolveLocalPath(request.path, request.action);
    if (arguments_.smokeFixture) {
      if (request.action === "reveal") smokeRevealedPaths.push(path);
      else smokeOpenedPaths.push(path);
      return;
    }
    if (request.action === "reveal") {
      await revealLocalItem(path);
      return;
    }
    await openLocalItem(path);
  });
  ipcMain.handle(DESKTOP_ATTACH_CHANNEL, async (event, candidate: unknown) => {
    assertTrustedSender(event, target.webContents);
    const kind = decodeAttachmentKind(candidate);
    const result = await dialog.showOpenDialog(target, {
      title: kind === "directory" ? mt("选择要引用的文件夹") : mt("选择要引用的文件"),
      // One kind per call: the GTK chooser honours only one of openFile and
      // openDirectory, and answers with directories when given both.
      // Only the path is ever sent; nothing here is read or uploaded.
      properties: kind === "directory"
        ? ["openDirectory", "multiSelections"]
        : ["openFile", "multiSelections"],
    });
    if (result.canceled) return [];
    const attachments: DesktopAttachment[] = [];
    for (const path of result.filePaths.slice(0, MAX_ATTACHMENTS)) {
      try {
        // The chooser is asked for one kind, but a symlink can still answer
        // with the other, so the reference says what the path actually is.
        attachments.push({ path, kind: (await stat(path)).isDirectory() ? "directory" : "file" });
      } catch {
        // Gone between choosing and answering; the renderer simply gets fewer.
      }
    }
    return attachments;
  });
  ipcMain.handle(DESKTOP_INDEXING_PICK_CHANNEL, async (event) => {
    assertTrustedSender(event, target.webContents);
    // A native chooser is the only way the renderer learns an absolute path: it
    // has no filesystem access of its own.
    const result = await dialog.showOpenDialog(target, {
      title: mt("选择要索引的目录"),
      properties: ["openDirectory", "createDirectory"],
    });
    return result.canceled ? undefined : result.filePaths[0];
  });
  ipcMain.handle(DESKTOP_SETTINGS_SAVE_CHANNEL, async (event, candidate: unknown, indexingCandidate: unknown) => {
    assertTrustedSender(event, target.webContents);
    const update = decodeDesktopLlmSettingsUpdate(candidate);
    const indexingUpdate = indexingCandidate === undefined ? undefined : decodeDesktopIndexingSettingsUpdate(indexingCandidate);
    return withSettingsSave(async () => {
      const { model, indexing: indexingSettings } = await getSettingsServices();
      const saving = model.save(update);
      savingModelSettings = saving;
      const settings = await saving.finally(() => { savingModelSettings = undefined; });
      let indexing: DesktopIndexingSettings | undefined;
      let notice = bypassNotice(settings);
      if (indexingUpdate) {
        // Both services write config.json. Save them in order, then apply both
        // sections in one restart, including when only the first write succeeds.
        try {
          indexing = await indexingSettings.save(indexingUpdate);
          notice += indexingNotice(indexing);
        } catch (error) {
          notice += mt(" 索引设置未保存。{message}", { message: toError(error).message });
        }
      }
      const application = await applySavedSettings(notice);
      return {
        settings,
        ...(indexing ? { indexing } : {}),
        ...application,
        restartRequired: !application.applied,
      } satisfies DesktopSettingsSaveResult;
    });
  });
}

async function withSettingsSave<T>(save: () => Promise<T>): Promise<T> {
  if (savingSettings) throw new Error("Desktop settings are already being saved");
  if (bridge?.upgradingAgent) throw new Error(mt("正在切换后台，请稍候。"));
  savingSettings = true;
  try {
    return await save();
  } finally {
    savingSettings = false;
  }
}

async function applySavedSettings(notice: string): Promise<{ applied: boolean; message: string }> {
  const daemonBridge = bridge;
  const service = systemService;
  const supervisor = daemonSupervisor;
  if (!daemonBridge?.canRestartToApplySettings || (!service && supervisor?.ownership !== "owned")) {
    return { applied: false, message: mt("设置已保存，将在后台助手重启后生效。{notice}", { notice }) };
  }
  try {
    await daemonBridge.restartAndReconnect(async () => {
      if (service) await service.restart();
      else if (supervisor) {
        await supervisor.stop();
        await supervisor.start();
      }
    });
    return { applied: true, message: mt("设置已应用，后台助手已重启。{notice}", { notice }) };
  } catch (error) {
    return {
      applied: false,
      message: mt("设置已保存，后台助手尚未确认应用。请重试保存或重启后台助手。{notice} {message}", {
        notice, message: toError(error).message,
      }),
    };
  }
}

function indexingNotice(settings: DesktopIndexingSettings): string {
  if (!settings.enabled) return "";
  if (settings.directories.length === 0) return mt(" 尚未选择索引目录，索引不会运行。");
  return settings.indexerAvailable ? "" : mt(" 本次发行版未包含索引程序，索引不会运行。");
}

/** Bypassing approvals is a standing risk, so every save restates it. */
function bypassNotice(settings: { permissionMode: string }): string {
  return settings.permissionMode === BYPASS_PERMISSION_MODE
    ? mt(" 启用绕过模式后，工具会以当前用户权限直接执行。")
    : "";
}

function assertTrustedSender(event: IpcMainInvokeEvent, expected: WebContents): void {
  if (event.sender !== expected || !isTrustedRendererUrl(event.senderFrame?.url ?? "", rendererUrl)) {
    throw new Error("Rejected IPC from an untrusted renderer");
  }
}

function sendFrame(target: BrowserWindow | undefined, frame: DesktopFrame): void {
  if (!target || target.isDestroyed() || target.webContents.isDestroyed() || target.webContents.isLoadingMainFrame()) return;
  target.webContents.send(DESKTOP_FRAME_CHANNEL, frame);
}

async function runSmoke(
  target: BrowserWindow,
  daemonBridge: DaemonBridge,
  outputDirectory: string,
  fixture: boolean,
): Promise<void> {
  const { createDesktopSmokeState } = await import("./smoke-fixture.js");
  if (BrowserWindow.getAllWindows().length !== 1 || BrowserWindow.getAllWindows()[0] !== target) throw new Error("Startup window survived the handoff");
  if (!isAbsolute(outputDirectory)) throw new Error("--smoke-dir must be an absolute path");
  await mkdir(outputDirectory, { recursive: true, mode: 0o700 });
  const linkedFile = join(outputDirectory, "example report.txt");
  const linkedDirectory = join(outputDirectory, "example-directory");
  if (fixture) {
    await writeFile(linkedFile, "A real file opened from an assistant reply.\n", { mode: 0o600 });
    await mkdir(linkedDirectory, { mode: 0o700 });
  }
  target.setContentSize(1_920, 1_080);
  target.show();
  await waitForRenderer(target, "document.documentElement.dataset.ready === 'true'", 10_000);
  await waitFor(() => selectedSessionId !== undefined, 5_000);
  await waitFor(() => daemonBridge.bootstrap().connection.phase === "connected", 8_000).catch(() => undefined);

  let reconnectVerified = false;
  let reconnectMasked = false;
  let sessionSearchProbe = { opened: false, matched: false, closed: false };
  if (fixture && daemonBridge.bootstrap().connection.phase === "connected") {
    await daemonBridge.stop();
    // A long run drops and re-establishes the socket constantly; the shell must
    // keep presenting the last good state until the settle window expires,
    // instead of strobing the badge, banner and every connection-gated control.
    await waitForRenderer(target, "document.documentElement.dataset.reconnecting === 'true'", 3_000);
    reconnectMasked = await target.webContents.executeJavaScript(
      "document.documentElement.dataset.connection === 'connected'",
    );
    // A genuine outage still has to surface once the window elapses.
    await waitForRenderer(target, "document.documentElement.dataset.connection === 'disconnected'", 8_000);
    daemonBridge.start();
    await waitFor(() => daemonBridge.bootstrap().connection.phase === "connected", 8_000);
    await waitForRenderer(target, "document.documentElement.dataset.connection === 'connected'", 5_000);
    reconnectVerified = true;
  }

  const runActivity: SmokeReport["runActivity"] = {
    toolPhase: "unmeasured",
    toolLabel: "",
    streamingPhase: "unmeasured",
    hiddenWhenIdle: false,
  };
  let fixtureState: ReturnType<typeof createDesktopSmokeState> | undefined;
  let directQueueVisibleBeforeToolCompletion = false;
  const selection: SmokeReport["selection"] = {
    historyBefore: "",
    historyAfter: "",
    scrollHeldDuringSelection: false,
    streamingBefore: "",
    streamingAfter: "",
  };
  // Nothing is running yet, so the activity line must be absent. Checked here
  // rather than by faking a settle later: the real daemon's session is idle.
  runActivity.hiddenWhenIdle = await target.webContents.executeJavaScript(
    "document.querySelector('#run-activity')?.hidden === true",
  );
  if (fixture) {
    // Open the inspector explicitly for the live activity and three-column resize probes.
    await waitForRenderer(target, "document.querySelector('#inspector-toggle')?.getAttribute('aria-expanded') === 'false' && document.querySelector('#inspector-panel')?.offsetWidth === 0", 5_000);
    await target.webContents.executeJavaScript("document.querySelector('#inspector-toggle').click()");
    await waitForRenderer(target, "document.querySelector('#inspector-panel')?.offsetWidth > 0", 5_000);
    const base = daemonBridge.bootstrap();
    const cursors = { ...base.cursors, "desktop-smoke": 10 };
    fixtureState = createDesktopSmokeState(base.snapshot, false);
    sendFrame(target, { version: 1, kind: "snapshot", snapshot: fixtureState, cursors });
    sendFrame(target, smokeEvent(11, "tool.started", { sessionId: "main", toolCallId: "smoke-tool-1", toolName: "shell", input: { command: "npm run check" } }));
    await waitForRenderer(target, "Boolean(document.querySelector('#message-queue [data-queue-mode=direct]'))", 5_000);
    directQueueVisibleBeforeToolCompletion = true;
    // A tool is running and nothing is streaming yet: the state that used to
    // leave the conversation looking dead. Waited for rather than sampled: the
    // queue control appears a render before the activity line catches up, so a
    // loaded machine reads the frame that still says "waiting".
    await waitForRenderer(target, "document.querySelector('#run-activity')?.dataset.phase === 'tool'", 5_000)
      .catch(() => undefined);
    runActivity.toolPhase = await target.webContents.executeJavaScript(
      "document.querySelector('#run-activity')?.dataset.phase ?? 'hidden'",
    );
    runActivity.toolLabel = await target.webContents.executeJavaScript(
      "document.querySelector('#run-activity-label')?.textContent ?? ''",
    );
    await waitForRenderer(target, "Boolean(document.querySelector('#activity-list [data-status=running] details:not([hidden])'))", 5_000);
    await target.webContents.executeJavaScript(`(() => {
      const details = document.querySelector('#activity-list [data-status=running] details');
      details.querySelector('summary').click();
      details.dataset.stabilityProbe = 'open';
    })()`);
    sendFrame(target, smokeEvent(12, "tool.completed", {
      sessionId: "main",
      toolCallId: "smoke-tool-1",
      toolName: "shell",
      status: "succeeded",
      result: Array.from({ length: 80 }, (_, index) => `verification line ${index + 1}: pass`).join("\n"),
    }));
    await waitForRenderer(target, "document.querySelector('#activity-list [data-status=succeeded] details[data-stability-probe]')?.open === true", 5_000);
    await target.webContents.executeJavaScript("document.querySelector('#activity-list details[data-stability-probe] > summary').click()");
    sendFrame(target, {
      version: 1,
      kind: "delta",
      streamId: "desktop-smoke",
      fromSeq: 13,
      seq: 14,
      sessionId: "main",
      itemId: "smoke-item-1",
      channel: "thinking",
      text: "正在核对测试结果、运行时版本与升级边界。",
    });
    sendFrame(target, {
      version: 1,
      kind: "delta",
      streamId: "desktop-smoke",
      fromSeq: 15,
      seq: 17,
      sessionId: "main",
      itemId: "smoke-item-1",
      channel: "text",
      text: "正在归并最终证据；这段文字来自连续 streaming delta。",
    });
  }

  await waitForRenderer(target, "Number(document.documentElement.dataset.renderSequence || '0') > 0", 5_000);
  if (fixture) {
    await waitForRenderer(target, "Boolean(document.querySelector('.message.streaming'))", 5_000);
    runActivity.streamingPhase = await target.webContents.executeJavaScript(
      "document.querySelector('#run-activity')?.dataset.phase ?? 'hidden'",
    );
  }
  await setRendererTheme(target, "dark");
  let fileDrop: SmokeReport["fileDrop"];
  let fileDropSize: { width: number; height: number } | undefined;
  if (fixture) {
    const result = await exerciseComposerFileDrop(target, outputDirectory);
    fileDrop = result.probe;
    fileDropSize = result.imageSize;
  }
  await settlePaint();
  const mainVisual: SmokeReport["mainVisual"] = await target.webContents.executeJavaScript(`(() => {
    const transcript = document.querySelector('#transcript');
    const code = document.querySelector('.message.assistant pre');
    const composerRect = document.querySelector('.composer')?.getBoundingClientRect();
    return {
      transcriptScrollable: Boolean(transcript && transcript.scrollHeight > transcript.clientHeight),
      codeContained: Boolean(code && code.scrollWidth > code.clientWidth && getComputedStyle(code).overflowX !== 'visible'),
      composerVisible: Boolean(composerRect && composerRect.top >= 0 && composerRect.bottom <= innerHeight),
      streamingVisible: Boolean(document.querySelector('.message.streaming')),
      streamingActive: transcript?.getAttribute('aria-busy') === 'true',
      thinkingVisible: Boolean(document.querySelector('.thinking-stream:not([hidden])')),
      thinkingSeparate: Boolean(document.querySelector('.thinking-stream:not([hidden])') && document.querySelector('.message.streaming > .message-body:not([hidden])')),
      thinkingHiddenAfterCompletion: false,
      truncationNoticeVisible: Boolean(document.querySelector('#transcript .message-truncated button')),
      truncationRetryOffered: false,
      legacyComposerModes: document.querySelectorAll('#composer-mode, .mode-select').length,
    // Dragging is not always possible, so a chooser has to be reachable too.
    attachButtonsOffered: [
      document.querySelector('#attach-file-button'),
      document.querySelector('#attach-directory-button'),
    ].filter(Boolean).length,
    // Hovering has to say which is which; the icons alone do not.
    attachTooltips: ['#attach-file-button', '#attach-directory-button']
      .map((id) => document.querySelector(id)?.title ?? ''),
      virtualIndices: Array.from(document.querySelectorAll('#transcript > .message')).map((node) => Number(node.dataset.virtualIndex)),
      scrollDistance: transcript ? transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight : -1,
      renderedMessages: document.querySelectorAll('#transcript > .message').length,
      authoritativeMessages: 1008,
      historyBrowse: { requested: null, afterIdle: null, afterDelta: null },
      tailDistanceAfterReturn: -1,
      directQueueVisibleBeforeToolCompletion: ${directQueueVisibleBeforeToolCompletion},
      followUpQueueVisible: Boolean(document.querySelector('#message-queue [data-queue-mode="follow-up"]'))
    };
  })()`);
  const sessionRail: SmokeReport["sessionRail"] = await target.webContents.executeJavaScript(`(() => {
    const rows = Array.from(document.querySelectorAll('#session-list .session-row'));
    const rootRows = rows.filter((row) => Number(row.querySelector('.session-item')?.dataset.depth ?? '0') === 0);
    const agentRows = rows.filter((row) => Number(row.querySelector('.session-item')?.dataset.depth ?? '0') > 0);
    const first = rootRows[0]?.querySelector('.session-delete');
    const hiddenUntilHover = Boolean(first) && Number(getComputedStyle(first).opacity) === 0;
    const probe = {
      labels: rootRows.map((row) => row.querySelector('.session-name')?.textContent ?? ''),
      summaries: rootRows.map((row) => row.querySelector('.session-summary')?.textContent ?? ''),
      summariesBelowLabels: rootRows.every((row) =>
        row.querySelector('.session-summary').getBoundingClientRect().top >
        row.querySelector('.session-name').getBoundingClientRect().top),
      times: rootRows.map((row) => row.querySelector('.session-time')?.textContent ?? ''),
      totalRows: rows.length,
      rootRows: rootRows.length,
      deleteControls: rootRows.filter((row) => row.querySelector('.session-delete')).length,
      agentDeleteControls: agentRows.filter((row) => row.querySelector('.session-delete')).length,
      hiddenUntilHover
    };
    // Deleting a session destroys its transcript, so one click may only arm the
    // control: the row it belongs to has to survive it.
    const neighbour = rootRows[1]?.querySelector('.session-item strong');
    first?.click();
    if (rootRows.length > 1 && !neighbour?.isConnected) {
      throw new Error("Refreshing the delete control detached another conversation's click target");
    }
    return {
      ...probe,
      armedLabel: document.querySelector('#session-list .session-delete.armed')?.textContent ?? '',
      armedAfterFirstClick: Boolean(document.querySelector('#session-list .session-row.arming')),
      rowsAfterFirstClick: document.querySelectorAll('#session-list .session-row').length,
      armedAtCapture: false
    };
  })()`);
  // Read the panel without activating its tab: clicking one moves focus, and the
  // approval modal's focus is asserted later from wherever it was left.
  const integrations: SmokeReport["integrations"] = await target.webContents.executeJavaScript(`(() => {
    const rows = Array.from(document.querySelectorAll('#integration-list > *'));
    return {
      builtinTools: Array.from(document.querySelectorAll('#integration-list .tool-chips:not(.skill-chips) .tool-chip')).map((chip) => chip.textContent ?? ''),
      skills: rows.map((row) => row.textContent ?? '').filter((text) => text.startsWith('Skill ·')).map((text) => text.trim().slice(0, 40)),
      skillChips: Array.from(document.querySelectorAll('#integration-list .skill-chips .tool-chip')).map((chip) => chip.textContent ?? ''),
      unloadedSkills: rows.map((row) => row.textContent ?? '').filter((text) => text.startsWith('未加载 Skill ·')).map((text) => text.trim().slice(0, 160))
    };
  })()`);
  const indexingPanel: SmokeReport["indexingPanel"] = await target.webContents.executeJavaScript(`(() => ({
    phase: document.querySelector('#indexing-panel')?.dataset.phase ?? '',
    phaseLabel: document.querySelector('#indexing-phase')?.textContent ?? '',
    counts: document.querySelector('#indexing-counts')?.textContent ?? '',
    note: document.querySelector('#indexing-note')?.textContent ?? ''
  }))()`);
  // Evidence for the one destructive control in the rail: the armed state is
  // captured on its own, because the main capture is taken after it reverts.
  const railRect: { x: number; y: number; width: number; height: number } = await target.webContents.executeJavaScript(`(() => {
    const rect = document.querySelector('#session-list')?.getBoundingClientRect();
    return rect ? { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(Math.min(rect.height, 220)) } : { x: 0, y: 0, width: 320, height: 220 };
  })()`);
  const armedRailImage = await target.webContents.capturePage(railRect);
  await writeFile(join(outputDirectory, "desktop-session-delete-armed.png"), armedRailImage.toPNG(), { mode: 0o600 });
  sessionRail.armedAtCapture = await target.webContents.executeJavaScript(
    "Boolean(document.querySelector('#session-list .session-row.arming'))",
  );
  // Narrow the window without crossing a breakpoint. Nothing used to re-render
  // here, so the transcript kept the heights it measured at the old width.
  const beforeResize: { width: number; scrollHeight: number; panels: string } = await target.webContents.executeJavaScript(`(() => ({
    width: document.querySelector('#transcript')?.clientWidth ?? 0,
    scrollHeight: document.querySelector('#transcript')?.scrollHeight ?? 0,
    panels: \`\${document.documentElement.dataset.navigation}/\${document.documentElement.dataset.inspector}\`
  }))()`);
  target.setContentSize(1_700, 1_080);
  await settlePaint();
  await waitForRenderer(target, `(document.querySelector('#transcript')?.scrollHeight ?? 0) !== ${beforeResize.scrollHeight}`, 5_000)
    .catch(() => undefined);
  const afterResize: { width: number; scrollHeight: number; panels: string } = await target.webContents.executeJavaScript(`(() => ({
    width: document.querySelector('#transcript')?.clientWidth ?? 0,
    scrollHeight: document.querySelector('#transcript')?.scrollHeight ?? 0,
    panels: \`\${document.documentElement.dataset.navigation}/\${document.documentElement.dataset.inspector}\`
  }))()`);
  const inBandResize: SmokeReport["inBandResize"] = {
    beforeWidth: beforeResize.width,
    afterWidth: afterResize.width,
    beforeScrollHeight: beforeResize.scrollHeight,
    afterScrollHeight: afterResize.scrollHeight,
    panelsUnchanged: beforeResize.panels === afterResize.panels,
  };
  target.setContentSize(1_920, 1_080);
  // The reflow is debounced, so it must be allowed to land before anything else
  // touches the transcript; otherwise it resets the scroll mid-assertion.
  await waitForRenderer(
    target,
    `(document.querySelector('#transcript')?.scrollHeight ?? 0) === ${beforeResize.scrollHeight}`,
    5_000,
  ).catch(() => undefined);
  await settlePaint();

  const mainImage = await target.webContents.capturePage();
  await writeFile(join(outputDirectory, "desktop-main-dark-1920x1080.png"), mainImage.toPNG(), { mode: 0o600 });
  if (fixture) {
    mainVisual.historyBrowse.requested = await captureHistoryBrowsePosition(target, true);
    await settlePaint();
    mainVisual.historyBrowse.afterIdle = await captureHistoryBrowsePosition(target);
    const historyBrowseDelta = "浏览历史期间的新输出不应抢走滚动位置。";
    sendFrame(target, {
      version: 1,
      kind: "delta",
      streamId: "desktop-smoke",
      fromSeq: 18,
      seq: 19,
      sessionId: "main",
      itemId: "smoke-item-1",
      channel: "text",
      text: ` ${historyBrowseDelta}`,
    });
    await settlePaint();
    mainVisual.historyBrowse.afterDelta = await captureHistoryBrowsePosition(target);
    await target.webContents.executeJavaScript(`(() => {
      const transcript = document.querySelector('#transcript');
      if (!transcript) return;
      transcript.scrollTop = transcript.scrollHeight;
      transcript.dispatchEvent(new Event('scroll'));
    })()`);
    await waitForRenderer(target, `Boolean(document.querySelector('.message.streaming .message-body')
      ?.textContent.includes(${JSON.stringify(historyBrowseDelta)}))`, 5_000);
    await settlePaint();

    // Copying out of a conversation that is still being written. Every frame
    // used to rebuild the transcript, so a selection survived for one frame at
    // most — the reader had to wait for the reply to finish before they could
    // take anything out of it.
    const streamDelta = async (seq: number, text: string) => {
      sendFrame(target, {
        version: 1,
        kind: "delta",
        streamId: "desktop-smoke",
        fromSeq: seq,
        seq,
        sessionId: "main",
        itemId: "smoke-item-1",
        channel: "text",
        text,
      });
      await settlePaint();
    };
    // A second paragraph, so the streaming body has a block that later tokens
    // do not touch. Without one there is nothing in it that could be kept.
    await streamDelta(20, "\n\n第二段：证据编号与耗时。");
    selection.historyBefore = await target.webContents.executeJavaScript(`(() => {
      const body = Array.from(document.querySelectorAll('#transcript > .message:not(.streaming) .message-body'))
        .find((node) => (node.textContent ?? '').trim().length > 24);
      if (!body) return '';
      const range = document.createRange();
      range.selectNodeContents(body);
      const active = getSelection();
      if (!active) return '';
      active.removeAllRanges();
      active.addRange(range);
      return active.toString();
    })()`);
    const scrollBeforeDelta: number = await target.webContents.executeJavaScript(
      "document.querySelector('#transcript')?.scrollTop ?? -1",
    );
    await streamDelta(21, " 历史选区期间仍在输出。");
    selection.historyAfter = await target.webContents.executeJavaScript("getSelection()?.toString() ?? ''");
    const scrollAfterDelta: number = await target.webContents.executeJavaScript(
      "document.querySelector('#transcript')?.scrollTop ?? -1",
    );
    selection.scrollHeldDuringSelection = scrollBeforeDelta >= 0 && scrollBeforeDelta === scrollAfterDelta;
    selection.streamingBefore = await target.webContents.executeJavaScript(`(() => {
      const first = document.querySelector('.message.streaming .message-body:not([hidden]) > *');
      if (!first) return '';
      const range = document.createRange();
      range.selectNodeContents(first);
      const active = getSelection();
      if (!active) return '';
      active.removeAllRanges();
      active.addRange(range);
      return active.toString();
    })()`);
    await streamDelta(22, " 又一批 token。");
    selection.streamingAfter = await target.webContents.executeJavaScript("getSelection()?.toString() ?? ''");
    await target.webContents.executeJavaScript("getSelection()?.removeAllRanges(); true");
    await settlePaint();

    sendFrame(target, smokeEvent(23, "transcript.item.finished", {
      sessionId: "main",
      item: {
        id: "smoke-item-1", role: "assistant",
        text: `最终证据已归并。[打开文件](${pathToFileURL(linkedFile).href})，目录 ${linkedDirectory}，代码路径 \`${linkedFile}\`。`,
        status: "complete", ts: "2026-08-10T08:10:00.000Z",
      },
    }));
    await waitForRenderer(target, "!document.querySelector('.thinking-stream:not([hidden])')", 5_000);
    await settlePaint();
    await target.webContents.executeJavaScript(`(() => {
      const file = [...document.querySelectorAll('.message.assistant .md-local-link')]
        .find((node) => node.title === ${JSON.stringify(pathToFileURL(linkedFile).href)});
      const directory = [...document.querySelectorAll('.message.assistant .md-local-link')]
        .find((node) => node.title === ${JSON.stringify(linkedDirectory)});
      const code = [...document.querySelectorAll('.message.assistant .md-local-link')]
        .find((node) => node.title === ${JSON.stringify(linkedFile)});
      file?.click();
      directory?.click();
      code?.click();
    })()`);
    await waitFor(() => smokeOpenedPaths.filter((path) => path === linkedFile).length === 2
      && smokeOpenedPaths.includes(linkedDirectory), 3_000);
    await target.webContents.executeJavaScript(`(() => {
      const file = [...document.querySelectorAll('.message.assistant .md-local-link')]
        .find((node) => node.title === ${JSON.stringify(linkedFile)});
      if (!file) return;
      const rect = file.getBoundingClientRect();
      file.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: rect.left + 8,
        clientY: rect.bottom + 4,
      }));
    })()`);
    await waitForRenderer(
      target,
      `(() => {
        const menu = document.querySelector('.local-link-menu');
        const open = menu?.querySelector('[data-action="open"]');
        const reveal = menu?.querySelector('[data-action="reveal"]');
        return Boolean(menu && open && reveal && open.textContent?.includes('打开') && reveal.textContent?.includes('打开所在目录'));
      })()`,
      2_000,
    );
    await target.webContents.executeJavaScript(`document.querySelector('.local-link-menu [data-action="reveal"]')?.click()`);
    await waitFor(() => smokeRevealedPaths.includes(linkedFile), 3_000);
    await target.webContents.executeJavaScript(`(() => {
      const code = [...document.querySelectorAll('.message.assistant .md-local-link')]
        .find((node) => node.title === ${JSON.stringify(linkedFile)});
      const icon = code?.nextElementSibling;
      if (!(icon instanceof HTMLButtonElement) || !icon.classList.contains('md-local-reveal')) return;
      icon.click();
    })()`);
    await waitFor(() => smokeRevealedPaths.filter((path) => path === linkedFile).length >= 2, 3_000);
    await writeFile(
      join(outputDirectory, "desktop-local-links-1920x1080.png"),
      (await target.webContents.capturePage()).toPNG(),
      { mode: 0o600 },
    );
    mainVisual.tailDistanceAfterReturn = await target.webContents.executeJavaScript(`(() => {
      const transcript = document.querySelector('#transcript');
      return transcript ? transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight : -1;
    })()`);
    mainVisual.thinkingHiddenAfterCompletion = true;

    // Clicking "载入全文" reaches the daemon through the allowlisted command.
    // The smoke fixture's transcript is not the daemon's, so the request is
    // refused — which is exactly the path that has to leave the button usable.
    await target.webContents.executeJavaScript(
      "document.querySelector('#transcript .message-truncated button')?.click()",
    );
    mainVisual.truncationRetryOffered = await waitForRenderer(
      target,
      "(() => { const b = document.querySelector('#transcript .message-truncated button'); return Boolean(b && !b.disabled && b.textContent === '重试载入全文'); })()",
      5_000,
    ).then(() => true, () => false);
    sessionSearchProbe = await target.webContents.executeJavaScript(`(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true, cancelable: true }));
      const bar = document.querySelector('#session-search');
      const input = document.querySelector('#session-search-input');
      if (!(input instanceof HTMLInputElement) || bar?.hidden !== false) return { opened: false, matched: false, closed: false };
      input.value = 'virtual rendering fixture';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return { opened: true, matched: false, closed: false };
    })()`);
    sessionSearchProbe.matched = await waitForRenderer(
      target,
      `(() => {
        const count = document.querySelector('#session-search-count')?.textContent ?? '';
        return count.includes('/') && Boolean(document.querySelector('mark.session-find-hit.current'));
      })()`,
      3_000,
    ).then(() => true, () => false);
    await target.webContents.executeJavaScript(`(() => {
      document.querySelector('#session-search-close')?.click();
      const transcript = document.querySelector('#transcript');
      if (!transcript) return;
      transcript.scrollTop = transcript.scrollHeight;
      transcript.dispatchEvent(new Event('scroll'));
    })()`);
    sessionSearchProbe.closed = await waitForRenderer(
      target,
      `document.querySelector('#session-search')?.hidden === true && !document.querySelector('mark.session-find-hit')`,
      2_000,
    ).then(() => true, () => false);
  }
  const darkTheme = await readThemeSnapshot(target);
  const typography: Record<string, number> = await target.webContents.executeJavaScript(`(() => {
    const size = (selector) => Number.parseFloat(getComputedStyle(document.querySelector(selector)).fontSize);
    return {
      body: Number.parseFloat(getComputedStyle(document.body).fontSize),
      conversationTitle: size('.conversation-header h2'),
      messageBody: size('.message-body'),
      composerInput: size('#composer-input'),
      sectionHeading: size('.section-heading h2'),
      sessionPrimary: size('.session-item strong'),
      sessionSecondary: size('.session-item small'),
      denseTitle: size('.dense-item b'),
      auxiliary: size('.eyebrow')
    };
  })()`);
  await setRendererTheme(target, "light");
  await settlePaint();
  const lightTheme = await readThemeSnapshot(target);
  const lightImage = await target.webContents.capturePage();
  await writeFile(join(outputDirectory, "desktop-main-light-1920x1080.png"), lightImage.toPNG(), { mode: 0o600 });
  await setRendererTheme(target, "dark");

  await target.webContents.executeJavaScript("document.querySelector('#settings-button')?.click()");
  await waitForRenderer(target, "document.querySelector('#settings-overlay')?.hidden === false", 5_000);
  await waitForRenderer(target, "document.querySelector('#settings-save')?.disabled === false", 5_000);
  await settlePaint();
  const settingsImage = await target.webContents.capturePage();
  await writeFile(join(outputDirectory, "desktop-settings-1920x1080.png"), settingsImage.toPNG(), { mode: 0o600 });
  const settingsProbe: SmokeReport["settings"] = await target.webContents.executeJavaScript(`(async () => {
    const dialog = document.querySelector('.settings-dialog');
    const dialogRect = dialog?.getBoundingClientRect();
    const settings = await window.pspore.getSettings();
    const provider = document.querySelector('#settings-provider');
    // Checked before the provider is switched: making Base URL required is this
    // probe's doing, not something the panel was filled with.
    const form = document.querySelector('#settings-form');
    const invalidFields = Array.from(form?.elements ?? [])
      .filter((field) => field.willValidate && !field.checkValidity())
      .map((field) => field.id);
    provider.value = 'custom-openai';
    provider.dispatchEvent(new Event('change'));
    // Adding a row is the only way to see the header editor holding anything.
    document.querySelector('#settings-header-add')?.click();
    const headerRows = document.querySelectorAll('#settings-header-list .settings-header-row').length;
    return {
      dialogContained: Boolean(dialogRect && dialogRect.left >= 0 && dialogRect.top >= 0 && dialogRect.right <= innerWidth && dialogRect.bottom <= innerHeight),
      backgroundInert: Boolean(document.querySelector('#app-shell')?.inert),
      apiKeyInputType: document.querySelector('#settings-api-key')?.type || '',
      cookieInputType: document.querySelector('#settings-cookie')?.type || '',
      returnedSecret: Object.prototype.hasOwnProperty.call(settings, 'apiKey') || Object.prototype.hasOwnProperty.call(settings, 'cookie'),
      fieldFontSize: Number.parseFloat(getComputedStyle(provider).fontSize),
      providerOptions: Array.from(provider.options).map((option) => option.value),
      permissionModes: Array.from(document.querySelector('#settings-permission-mode')?.options || []).map((option) => option.value),
      permissionWarningHidden: document.querySelector('#settings-permission-warning')?.hidden !== false,
      bypassWarningShown: (() => {
        const mode = document.querySelector('#settings-permission-mode');
        mode.value = 'allow_all';
        mode.dispatchEvent(new Event('change'));
        const shown = document.querySelector('#settings-permission-warning')?.hidden === false;
        mode.value = 'ask_risky';
        mode.dispatchEvent(new Event('change'));
        return shown && document.querySelector('#settings-permission-warning')?.hidden === true;
      })(),
      customBaseUrlEnabled: !document.querySelector('#settings-base-url')?.disabled && Boolean(document.querySelector('#settings-base-url')?.required),
      customApiEnabled: !document.querySelector('#settings-api')?.disabled && document.querySelector('#settings-api')?.value === 'openai-completions',
      autoCompactionControls: document.querySelector('#settings-auto-compaction')?.checked === settings.autoCompactionEnabled
        && Number(document.querySelector('#settings-compaction-trigger')?.value) === settings.autoCompactionTriggerTokens
        && Number(document.querySelector('#settings-compaction-reserve')?.value) === settings.autoCompactionReserveTokens
        && Number(document.querySelector('#settings-compaction-keep-recent')?.value) === settings.autoCompactionKeepRecentTokens,
      headerRowsAfterAdd: headerRows,
      headerValueInputType: document.querySelector('#settings-header-list .settings-header-value')?.type ?? '',
      formAcceptsPersistedValues: invalidFields.length === 0,
      invalidFields
    };
  })()`);
  await target.webContents.executeJavaScript("document.querySelector('#settings-close')?.click()");
  await waitForRenderer(target, "document.querySelector('#settings-overlay')?.hidden === true", 2_000);
  await target.webContents.executeJavaScript("document.activeElement?.blur()");

  if (fixture) await target.webContents.executeJavaScript("document.querySelector('#inspector-close').click()");
  target.setContentSize(1_440, 900);
  await settlePaint();
  const mediumLayout = await readResponsiveLayout(target);
  const mediumImage = await target.webContents.capturePage();
  await writeFile(join(outputDirectory, "desktop-responsive-1440x900.png"), mediumImage.toPNG(), { mode: 0o600 });

  target.setContentSize(1_180, 720);
  await settlePaint();
  const compactLayout = await readResponsiveLayout(target);
  const compactImage = await target.webContents.capturePage();
  await writeFile(join(outputDirectory, "desktop-responsive-1180x720.png"), compactImage.toPNG(), { mode: 0o600 });
  await target.webContents.executeJavaScript("document.querySelector('#inspector-toggle')?.click()");
  await settlePaint();
  const compactInspectorLayout = await readResponsiveLayout(target);
  await target.webContents.executeJavaScript("document.querySelector('#inspector-close')?.click()");

  target.setContentSize(1_920, 1_080);
  await settlePaint();

  // Back at the baseline viewport, before the approval overlay goes up: the
  // panel needs the full width it is designed for and an unblocked page.
  const articlePanel = await exerciseArticlePanel(target);

  let approvalSize: { width: number; height: number } | undefined;
  if (fixture) {
    const base = daemonBridge.bootstrap();
    sendFrame(target, {
      version: 1,
      kind: "snapshot",
      snapshot: createDesktopSmokeState(base.snapshot, true),
      cursors: { ...base.cursors, "desktop-smoke": 24 },
    });
    await waitForRenderer(target, "document.documentElement.dataset.approval === 'visible'", 5_000);
    // The overlay is marked visible a frame before focus moves into it, so
    // waiting on visibility alone races the assertion below on a loaded machine.
    // Wait for the thing actually being checked instead.
    await waitForRenderer(target, "document.activeElement?.textContent?.trim() === '拒绝'", 5_000);
    await settlePaint();
    const approvalImage = await target.webContents.capturePage();
    await writeFile(join(outputDirectory, "desktop-approval-1920x1080.png"), approvalImage.toPNG(), { mode: 0o600 });
    approvalSize = approvalImage.getSize();
  }

  const probe: SmokeReport["probe"] = await target.webContents.executeJavaScript(`(() => {
    const transcript = document.querySelector('#transcript');
    const code = document.querySelector('.message.assistant pre');
    const composer = document.querySelector('.composer');
    const modal = document.querySelector('.approval-dialog');
    const composerRect = composer?.getBoundingClientRect();
    const modalRect = modal?.getBoundingClientRect();
    return {
    viewport: { width: innerWidth, height: innerHeight, devicePixelRatio },
    globals: {
      process: typeof process,
      require: typeof require,
      Buffer: typeof Buffer,
      electron: typeof electron
    },
    apiKeys: Object.keys(window.pspore || {}).sort(),
    document: {
      scrollWidth: document.documentElement.scrollWidth,
      scrollHeight: document.documentElement.scrollHeight,
      shellHeight: document.querySelector('#app-shell')?.getBoundingClientRect().height || 0,
      workspaceBottom: document.querySelector('#main-workspace')?.getBoundingClientRect().bottom || 0,
      bodyOverflow: getComputedStyle(document.body).overflow,
      csp: document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content || null,
      approval: document.documentElement.dataset.approval || null,
      transcriptScrollable: Boolean(transcript && transcript.scrollHeight > transcript.clientHeight),
      codeContained: Boolean(code && code.scrollWidth > code.clientWidth && getComputedStyle(code).overflowX !== 'visible'),
      composerVisible: Boolean(composerRect && composerRect.top >= 0 && composerRect.bottom <= innerHeight),
      modalContained: Boolean(modalRect && modalRect.left >= 0 && modalRect.top >= 0 && modalRect.right <= innerWidth && modalRect.bottom <= innerHeight),
      backgroundInert: Boolean(document.querySelector('#app-shell')?.inert),
      focusLabel: document.activeElement?.textContent?.trim() || null
    }
  }})()`);
  const ipcProbe: SmokeReport["ipcProbe"] = await target.webContents.executeJavaScript(`(async () => {
    const jobs = await window.pspore.dispatch({ action: 'jobs.list' });
    let rejected = false;
    let rejectionMessage = '';
    try {
      await window.pspore.dispatch({ action: 'shell.exec', command: 'id' });
    } catch (error) {
      rejected = true;
      rejectionMessage = String(error?.message || error);
    }
    let invalidSelectionRejected = false;
    try {
      await window.pspore.reportSelectedSession('');
    } catch (error) {
      invalidSelectionRejected = String(error?.message || error).includes('selected session');
    }
    return { jobsArray: Array.isArray(jobs), rejected, rejectionMessage, invalidSelectionRejected };
  })()`);
  const report: SmokeReport & { version: 1; capturedAt: string } = {
    version: 1,
    capturedAt: new Date().toISOString(),
    connection: daemonBridge.bootstrap().connection,
    daemonOwnership: daemonSupervisor?.ownership ?? "external",
    ...(fixture ? {
      localLinks: {
        fileOpened: smokeOpenedPaths.includes(linkedFile),
        directoryOpened: smokeOpenedPaths.includes(linkedDirectory),
        codePathOpened: smokeOpenedPaths.filter((path) => path === linkedFile).length === 2,
        fileRevealed: smokeRevealedPaths.includes(linkedFile),
        iconRevealed: smokeRevealedPaths.filter((path) => path === linkedFile).length >= 2,
        openedPaths: [...smokeOpenedPaths],
      },
      sessionSearch: sessionSearchProbe,
    } : {}),
    reconnectVerified,
    reconnectMasked,
    images: {
      main: mainImage.getSize(),
      light: lightImage.getSize(),
      settings: settingsImage.getSize(),
      medium: mediumImage.getSize(),
      compact: compactImage.getSize(),
      ...(fileDropSize ? { fileDrop: fileDropSize } : {}),
      ...(approvalSize ? { approval: approvalSize } : {}),
    },
    themes: { dark: darkTheme, light: lightTheme },
    typography,
    mainVisual,
    inBandResize,
    integrations,
    runActivity,
    sessionRail,
    selection,
    indexingPanel,
    articlePanel,
    responsive: { medium: mediumLayout, compact: compactLayout, compactInspector: compactInspectorLayout },
    settings: settingsProbe,
    ...(fileDrop ? { fileDrop } : {}),
    probe,
    ipcProbe,
  };
  await writeFile(join(outputDirectory, "desktop-security.json"), `${JSON.stringify(report, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  assertSmokeReport(report, fixture);
  if (fixture) {
    const { exerciseConversation } = await import("./conversation-smoke.js");
    await exerciseConversation(target, daemonBridge.bootstrap(), outputDirectory);
  }
}

/** The shell keeps a 10px gutter below the workspace; anything more is dead space. */
const SHELL_PADDING_TOLERANCE = 12;

function assertSmokeReport(report: SmokeReport, fixture: boolean): void {
  const failures: string[] = [];
  if (report.connection.phase !== "connected") failures.push("desktop did not connect to the real daemon");
  if (fixture && !report.reconnectVerified) failures.push("desktop reconnect path was not verified");
  if (fixture && (!report.localLinks?.fileOpened || !report.localLinks.directoryOpened || !report.localLinks.codePathOpened)) {
    failures.push("assistant output did not open its linked file, directory and inline-code path");
  }
  if (fixture && !report.localLinks?.fileRevealed) {
    failures.push("the local-link menu did not reveal the file in its directory");
  }
  if (fixture && !report.localLinks?.iconRevealed) {
    failures.push("the folder icon after a local link did not reveal the file");
  }
  if (fixture && (!report.sessionSearch?.opened || !report.sessionSearch.matched || !report.sessionSearch.closed)) {
    failures.push("current-session search did not open, match, and close");
  }
  if (fixture && !report.reconnectMasked) failures.push("a brief outage was surfaced instead of being settled");
  if (report.images.main.width !== 1_920 || report.images.main.height !== 1_080) failures.push("main capture is not 1920x1080");
  if (report.images.light.width !== 1_920 || report.images.light.height !== 1_080) failures.push("light capture is not 1920x1080");
  if (report.images.settings.width !== 1_920 || report.images.settings.height !== 1_080) failures.push("settings capture is not 1920x1080");
  if (report.images.medium.width !== 1_440 || report.images.medium.height !== 900) failures.push("medium capture is not 1440x900");
  if (report.images.compact.width !== 1_180 || report.images.compact.height !== 720) failures.push("compact capture is not 1180x720");
  if (report.themes.dark.colorScheme !== "dark" || report.themes.light.colorScheme !== "light") failures.push("theme color-scheme did not switch");
  if (report.themes.dark.backgroundColor === report.themes.light.backgroundColor) failures.push("theme canvas colors did not switch");
  if (report.themes.dark.surfaceColor === report.themes.light.surfaceColor) failures.push("theme surface colors did not switch");
  const minimumFontSizes: Record<string, number> = {
    body: 14,
    conversationTitle: 20,
    messageBody: 15,
    composerInput: 14,
    sectionHeading: 15,
    sessionPrimary: 13,
    sessionSecondary: 11.5,
    denseTitle: 12.5,
    auxiliary: 11.5,
  };
  for (const [name, minimum] of Object.entries(minimumFontSizes)) {
    const actual = report.typography[name];
    if (actual === undefined || !Number.isFinite(actual) || actual < minimum) failures.push(`${name} font size is below ${minimum}px`);
  }
  if (report.probe.viewport.width !== 1_920 || report.probe.viewport.height !== 1_080) failures.push("renderer viewport is not 1920x1080");
  if (report.probe.document.scrollWidth !== 1_920 || report.probe.document.scrollHeight !== 1_080) failures.push("document overflows the viewport");
  if (report.probe.document.bodyOverflow !== "hidden") failures.push("body overflow is not contained");
  if (Math.abs(report.probe.document.shellHeight - 1_080) > 1) failures.push("app shell does not fill the viewport height");
  if (1_080 - report.probe.document.workspaceBottom > SHELL_PADDING_TOLERANCE) failures.push("main workspace leaves vertical dead space");
  if (report.probe.document.csp !== DESKTOP_CSP) failures.push("renderer CSP does not match the strict policy");
  for (const global of ["process", "require", "Buffer", "electron"]) {
    if (report.probe.globals[global] !== "undefined") failures.push(`renderer exposes ${global}`);
  }
  // Pinned deliberately: the preload is the renderer's only capability surface,
  // so a new method must be a conscious change rather than an accident.
  const expectedApi = [
    "bootstrap",
    "dispatch",
    "exportArticle",
    "getIndexing",
    "getPathForFile",
    "getSettings",
    "openLocalPath",
    "pickAttachments",
    "pickIndexDirectory",
    "reloadLanguage",
    "reportSelectedSession",
    "retryStartup",
    "saveIndexing",
    "saveSettings",
    "subscribe",
    "upgradeAgent",
  ].join(",");
  if (report.probe.apiKeys.join(",") !== expectedApi) {
    failures.push(`preload API surface changed: ${report.probe.apiKeys.join(",")} (expected ${expectedApi})`);
  }
  if (!report.ipcProbe.jobsArray) failures.push("allowlisted IPC round trip failed");
  if (!report.ipcProbe.rejected || !report.ipcProbe.rejectionMessage.includes("not allowlisted")) failures.push("non-allowlisted IPC was not rejected");
  if (!report.ipcProbe.invalidSelectionRejected) failures.push("an invalid workspace selection was not rejected");
  if (!report.settings.dialogContained || !report.settings.backgroundInert) failures.push("settings dialog is not contained and modal");
  if (report.settings.apiKeyInputType !== "password" || report.settings.cookieInputType !== "password" || report.settings.returnedSecret) failures.push("settings API exposed an API key or cookie");
  if (report.settings.fieldFontSize < 14) failures.push("settings field font size is below 14px");
  if (report.settings.providerOptions.join(",") !== "deepseek,openai,custom-openai") failures.push("settings provider choices changed");
  if (report.settings.permissionModes.join(",") !== "ask_risky,ask_all,allow_all,deny") failures.push("settings permission modes changed");
  if (!report.settings.permissionWarningHidden) failures.push("bypass warning is shown while approvals are still enforced");
  if (!report.settings.bypassWarningShown) failures.push("selecting the bypass mode did not surface its risk warning");
  if (!report.settings.customBaseUrlEnabled || !report.settings.customApiEnabled) failures.push("custom OpenAI controls are not enabled correctly");
  if (!report.settings.autoCompactionControls) failures.push("auto-compaction controls do not reflect persisted settings");
  if (!report.settings.formAcceptsPersistedValues) {
    // The browser refuses to submit a form with an invalid field, so this makes
    // the save button do nothing at all.
    failures.push(`settings panel rejects its own persisted values: ${report.settings.invalidFields.join(", ")}`);
  }
  if (report.settings.headerRowsAfterAdd < 1) failures.push("settings panel does not offer a custom request header row");
  // A header value can be a proxy token, so it is masked like the key and cookie.
  if (report.settings.headerValueInputType !== "password") failures.push("custom header value is not masked");
  const expectedResponsive: Array<[string, ResponsiveLayoutProbe, number, number]> = [
    ["medium", report.responsive.medium, 1_440, 900],
    ["compact", report.responsive.compact, 1_180, 720],
    ["compact inspector", report.responsive.compactInspector, 1_180, 720],
  ];
  for (const [name, layout, width, height] of expectedResponsive) {
    if (layout.viewport.width !== width || layout.viewport.height !== height) failures.push(`${name} viewport changed unexpectedly`);
    if (layout.scrollWidth !== width || layout.scrollHeight !== height) failures.push(`${name} document overflows the viewport`);
    if (Math.abs(layout.shellHeight - height) > 1) failures.push(`${name} app shell does not fill the viewport height`);
    if (height - layout.workspaceBottom > SHELL_PADDING_TOLERANCE) failures.push(`${name} main workspace leaves vertical dead space`);
    if (!layout.composerVisible || layout.conversationWidth < 520) failures.push(`${name} conversation does not use the available space`);
    if (!layout.inspectorContained) failures.push(`${name} inspector escapes the viewport`);
  }
  if (!report.responsive.medium.navigationVisible || report.responsive.medium.inspectorVisible) failures.push("medium layout did not maximize the conversation canvas by default");
  if (!report.responsive.compact.navigationVisible || report.responsive.compact.inspectorVisible) failures.push("compact layout did not collapse the inspector");
  if (!report.responsive.compactInspector.inspectorVisible) failures.push("compact inspector drawer did not open");
  if (fixture) {
    if (report.images.fileDrop?.width !== 1_920 || report.images.fileDrop.height !== 1_080) failures.push("file-drop capture is not 1920x1080");
    if (!report.fileDrop?.activeIndicatorVisible) failures.push("file-drop target did not show its active state");
    if (!report.fileDrop?.inputPreserved || !report.fileDrop.notSubmitted || !report.fileDrop.overlayHiddenAfterDrop) failures.push("file drop submitted or replaced the composer draft");
    if (report.fileDrop?.referenceCount !== 2 || report.fileDrop.referencedPaths.length !== 2) failures.push("file and directory paths were not added as two references");
    if (report.fileDrop?.referencedKinds.slice().sort().join(",") !== "directory,file") failures.push("file drop did not preserve file/directory reference kinds");
    if (report.images.approval?.width !== 1_920 || report.images.approval.height !== 1_080) failures.push("approval capture is not 1920x1080");
    if (!report.mainVisual.transcriptScrollable || !report.probe.document.transcriptScrollable) failures.push("transcript fixture did not exercise vertical scrolling");
    // A windowed transcript does not promise that the long-code fixture and
    // the streaming tail coexist in one DOM window. The approval capture
    // scroll state independently exercises the code overflow contract.
    if (!report.probe.document.codeContained) failures.push("long code did not exercise contained horizontal scrolling");
    if (!report.mainVisual.composerVisible || !report.probe.document.composerVisible) failures.push("composer is not fully visible");
    if (!report.mainVisual.streamingVisible) failures.push("streaming delta is not visible in the main capture");
    if (!report.mainVisual.thinkingVisible || !report.mainVisual.thinkingSeparate) failures.push("thinking was not rendered separately from response text");
    if (!report.mainVisual.thinkingHiddenAfterCompletion) failures.push("thinking did not hide after message completion");
    // One dialog each: the GTK chooser answers a request for both with
    // directories only, so a single button could never attach a file.
    if (report.mainVisual.attachButtonsOffered !== 2) {
      failures.push("composer does not offer separate file and folder choosers");
    }
    if (report.mainVisual.attachTooltips.some((tooltip) => tooltip.length < 4)) {
      failures.push(`an attach button has no tooltip: ${JSON.stringify(report.mainVisual.attachTooltips)}`);
    }
    // Text already on screen has to stay selectable while the reply continues.
    if (report.selection.historyBefore.length < 12) failures.push("smoke could not select a settled message to copy from");
    if (report.selection.historyAfter !== report.selection.historyBefore) {
      failures.push("a streaming token destroyed the selection held on an earlier message");
    }
    if (!report.selection.scrollHeldDuringSelection) failures.push("the transcript scrolled out from under a held selection");
    if (report.selection.streamingBefore.length < 6) failures.push("smoke could not select the settled part of the streaming reply");
    if (report.selection.streamingAfter !== report.selection.streamingBefore) {
      failures.push("a streaming token destroyed the selection held on the part it had already written");
    }
    if (!report.mainVisual.truncationNoticeVisible) failures.push("a message cut by the publishing ceiling offered no way to load it in full");
    if (!report.mainVisual.truncationRetryOffered) failures.push("a refused full-text load left its button stuck");
    if (report.mainVisual.legacyComposerModes !== 0) failures.push("legacy composer mode controls are still visible");
    if (report.mainVisual.authoritativeMessages < 1_000 || report.mainVisual.renderedMessages >= 40) failures.push("long history was not virtualized");
    failures.push(...historyBrowseFailures(report.mainVisual.historyBrowse));
    if (report.mainVisual.tailDistanceAfterReturn < 0 || report.mainVisual.tailDistanceAfterReturn > 32) {
      failures.push("transcript did not resume tail following after returning to the bottom");
    }
    if (!report.mainVisual.directQueueVisibleBeforeToolCompletion) failures.push("direct-send queue was hidden until tool completion");
    if (!report.mainVisual.followUpQueueVisible) failures.push("follow-up queue is not visible alongside direct-send messages");
    // A run that produces no text still has to look alive, and the tool phase has
    // to be distinguishable from the streaming one.
    if (report.runActivity.toolPhase !== "tool") {
      failures.push(`run activity did not show the tool phase: ${report.runActivity.toolPhase}`);
    }
    if (!report.runActivity.toolLabel.includes("shell")) {
      failures.push(`run activity did not name the running tool: ${report.runActivity.toolLabel}`);
    }
    if (report.runActivity.streamingPhase === report.runActivity.toolPhase) {
      failures.push("run activity does not distinguish streaming from a running tool");
    }
    if (!report.runActivity.hiddenWhenIdle) failures.push("run activity was visible while nothing was running");
    // The panel has to answer "what can this agent do", not only "what was added".
    for (const expected of ["list", "read", "document", "edit", "search", "shell"]) {
      if (!report.integrations.builtinTools.includes(expected)) {
        failures.push(`integrations tab is missing the ${expected} tool`);
      }
    }
    if (report.integrations.skills.length === 0) failures.push("integrations tab lists no installed skill");
    // A skill the user put in the workspace must be visible, not only trusted installs:
    // the smoke harness seeds one loadable skill and one without an entry point.
    for (const expected of ["doc-extract", "smoke-mail"]) {
      if (!report.integrations.skillChips.includes(expected)) failures.push(`integrations tab does not offer the ${expected} skill`);
    }
    if (report.integrations.builtinTools.includes("smoke-mail")) failures.push("a skill was rendered as a built-in tool");
    if (!report.integrations.unloadedSkills.some((row) => row.includes("smoke-draft") && row.includes("SKILL_DRAFT.md"))) {
      failures.push("integrations tab does not explain why the smoke-draft skill was not loaded");
    }
    // Panels stay put inside a band; the transcript still has to re-lay out.
    if (!report.inBandResize.panelsUnchanged) failures.push("in-band resize crossed a breakpoint, so it tests nothing");
    if (report.inBandResize.afterWidth >= report.inBandResize.beforeWidth) {
      failures.push(`in-band resize did not narrow the conversation: ${report.inBandResize.beforeWidth} -> ${report.inBandResize.afterWidth}`);
    }
    if (report.inBandResize.afterScrollHeight === report.inBandResize.beforeScrollHeight) {
      failures.push("transcript kept its old measurements after the window was resized");
    }
    if (report.sessionRail.rootRows < 1) failures.push("session rail rendered no root session row");
    // Newest first: the fixture's later session was created after main, so it
    // leads even though main is inserted first and used to be pinned there.
    if (report.sessionRail.labels.join(",") !== "session-later,发布前检查") {
      failures.push(`session rail labels or newest-first order are wrong: ${report.sessionRail.labels.join(", ")}`);
    }
    if (report.sessionRail.summaries.join("|") !== "刚开的会话|构建和测试已通过，等待复核。" || !report.sessionRail.summariesBelowLabels) {
      failures.push("session rail did not show first-message and generated previews below their labels");
    }
    if (report.sessionRail.times.some((time) => time === "")) {
      failures.push("a root session row rendered without its time");
    }
    if (report.sessionRail.deleteControls !== report.sessionRail.rootRows) {
      failures.push("not every root session row offers a delete control");
    }
    // Child agents are cancelled through their own controls; deleting one would
    // orphan the transcript its root session still owns.
    if (report.sessionRail.agentDeleteControls !== 0) failures.push("a child agent row offered a session delete control");
    if (!report.sessionRail.hiddenUntilHover) failures.push("session delete control is visible before the row is hovered");
    if (!report.sessionRail.armedAfterFirstClick) failures.push("session delete control did not arm on its first click");
    if (!report.sessionRail.armedLabel.includes("确认")) failures.push("armed session delete control does not ask for confirmation");
    if (!report.sessionRail.armedAtCapture) failures.push("armed session delete control reverted before it could be captured");
    if (report.sessionRail.rowsAfterFirstClick !== report.sessionRail.totalRows) {
      failures.push("a single click on the delete control changed the session rail");
    }
    // The status panel must agree with the settings panel that switched it on.
    if (report.indexingPanel.phase !== "unconfigured") failures.push("indexing panel did not render the unconfigured phase");
    if (report.indexingPanel.phaseLabel.includes("未启用")) failures.push("indexing panel reported an enabled indexer as switched off");
    if (!report.indexingPanel.note.includes("已启用")) failures.push("indexing panel did not report the configured enable state");
    // The document panel: chat keeps a receipt, the article is rendered here.
    const article = report.articlePanel;
    if (article.reopenLabel !== "季度复盘") failures.push("document panel was not offered for the session's own article");
    if (article.version !== "v2") failures.push(`document panel opened ${article.version || "nothing"} instead of the latest version`);
    if (article.versionChips.join(",") !== "v1,v2") failures.push("document panel did not list both saved versions");
    if (article.renderedBlocks < 4) failures.push("document panel did not render the article body");
    if (article.scrollTop !== 0) failures.push("document panel opened part-way down the article instead of at its title");
    if (!article.comparable) failures.push("document panel could not compare against the version it replaced");
    if (!article.diffSummary.includes("+3 段")) failures.push(`document panel summarised the change as "${article.diffSummary}"`);
    if (article.exportLabel !== "导出") failures.push("export formats are offered without a label saying what they are");
    // The revision view, not a one-line count of what changed.
    if (article.diffRows < 10) failures.push(`revision view drew ${article.diffRows} lines instead of the whole document`);
    if (article.removedRows < 1) failures.push("revision view did not show the line the new version dropped");
    if (article.addedRows < 2) failures.push("revision view did not show the lines the new version added");
    if (article.inlineMarks < 1) failures.push("revision view marked whole lines instead of the words that changed");
    if (article.lineViewRows !== article.diffRows) failures.push("line granularity changed which lines the revision shows");
    if (article.lineViewInlineMarks !== 0) failures.push("line granularity still marked changes inside a line");
    if (!article.reusedAcrossVersions) failures.push("switching versions rebuilt blocks the new version had not changed");
    if (!article.clearedOnSessionChange) failures.push("another session's document was left in the panel");
    if (!article.animatedOpen) failures.push("the document column appeared at full width instead of arriving");
    if (Math.abs(article.resizedWidth - Math.round(1_920 * 0.34)) > 24) {
      failures.push(`dragging the boundary left the document ${article.resizedWidth}px wide`);
    }
    // Arrow keys reach the same boundary, so the width is not pointer-only.
    if (article.widthAfterKeyboardStep <= article.resizedWidth) {
      failures.push("the arrow keys did not widen the document column");
    }
    for (const layout of article.split) {
      const at = `${layout.name} (${layout.viewport.width}x${layout.viewport.height})`;
      if (!layout.column) failures.push(`at ${at} the document floats over the conversation instead of taking a column`);
      if (layout.overlap > 0) failures.push(`at ${at} the document covers ${layout.overlap}px of the conversation`);
      if (layout.conversationWidth < MIN_CONVERSATION_WIDTH - 1) {
        failures.push(`at ${at} the conversation was squeezed to ${layout.conversationWidth}px`);
      }
      if (layout.articleWidth < MIN_ARTICLE_WIDTH - 1) failures.push(`at ${at} the document was squeezed to ${layout.articleWidth}px`);
      if (layout.conversationOverflow > 1) {
        failures.push(`at ${at} the conversation's content sticks ${layout.conversationOverflow}px out under the document`);
      }
      if (!layout.handle) failures.push(`at ${at} there is no boundary to drag`);
      if (layout.documentOverflow > 0) failures.push(`at ${at} the split pushed the workspace into a horizontal scrollbar`);
    }
    if (article.split.length < 6) failures.push("the split was not measured across reopen and resize");
    if (!article.reopenAnimated) failures.push("a reopened document appeared at full width instead of arriving");
    if (!article.splitKeptAcrossResize) failures.push("shrinking the window and growing it back lost the reader's split");
    if (article.compactDrag.after <= article.compactDrag.before) {
      failures.push("the boundary did not drag in the smallest window");
    }
    if (article.exportFormats.join(",") !== "txt,md,docx,pdf") failures.push("document panel does not offer all four exports");
    if (article.documentOverflow > 0) failures.push("document panel pushed the workspace into a horizontal scrollbar");
    if (!report.probe.document.modalContained) failures.push("approval modal escapes the viewport");
    if (!report.probe.document.backgroundInert) failures.push("approval modal did not make the background inert");
    if (report.probe.document.focusLabel !== "拒绝") failures.push("approval modal did not receive deterministic focus");
  }
  if (failures.length > 0) throw new Error(`Electron smoke validation failed: ${failures.join("; ")}`);
}

/**
 * Opens the document panel on the seeded article and reports what it rendered.
 *
 * This is the part of the feature no unit test reaches: the panel reads the
 * store through the daemon, renders markdown into real DOM, and has to take its
 * column without pushing the workspace into a horizontal scrollbar. Export
 * buttons are deliberately not clicked — each opens a native save dialog.
 */
interface ArticleSplitLayout {
  name: string;
  viewport: { width: number; height: number };
  /** Laid out in the grid beside the conversation, not positioned over it. */
  column: boolean;
  /** Pixels of the conversation the document covers. */
  overlap: number;
  conversationWidth: number;
  articleWidth: number;
  /** How far the conversation's own header, transcript or composer sticks out past its edge. */
  conversationOverflow: number;
  handle: boolean;
  documentOverflow: number;
}

/**
 * Measures the open split. A long unbreakable notice is put on the status line
 * first: the session-switch notice carries a whole session id, and that one line
 * used to set the conversation's minimum width, so it stopped shrinking and was
 * clipped under the document instead.
 */
async function readArticleSplit(target: BrowserWindow, name: string): Promise<ArticleSplitLayout> {
  const layout: Omit<ArticleSplitLayout, "name"> = await target.webContents.executeJavaScript(`(() => {
    const notice = document.querySelector('#notice-line');
    const previous = notice ? notice.textContent : '';
    if (notice) notice.textContent = '已切换到 session-' + 'f2fb0431d92a4424b705b55b82307dd0'.repeat(4);
    const conversation = document.querySelector('.conversation');
    const article = document.querySelector('#article-panel');
    const handle = document.querySelector('#article-resize');
    const c = conversation.getBoundingClientRect();
    const a = article.getBoundingClientRect();
    let overflow = 0;
    const parts = '.conversation-header, .conversation-header > *, .session-health > :not([hidden]), .transcript, .composer-wrap, .notice-line, .composer, .composer-toolbar, .composer-actions, #send-button';
    for (const node of conversation.querySelectorAll(parts)) {
      const r = node.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) overflow = Math.max(overflow, r.right - c.right);
    }
    const h = handle ? handle.getBoundingClientRect() : { width: 0 };
    const result = {
      viewport: { width: innerWidth, height: innerHeight },
      column: !article.hidden && getComputedStyle(article).position !== 'absolute',
      overlap: Math.max(0, Math.round(c.right - a.left)),
      conversationWidth: Math.round(c.width),
      articleWidth: Math.round(a.width),
      conversationOverflow: Math.max(0, Math.round(overflow)),
      handle: Boolean(handle) && h.width > 0 && getComputedStyle(handle).display !== 'none',
      documentOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
    };
    if (notice) notice.textContent = previous;
    return result;
  })()`);
  return { name, ...layout };
}

async function exerciseArticlePanel(target: BrowserWindow): Promise<SmokeReport["articlePanel"]> {
  const empty: SmokeReport["articlePanel"] = {
    reopenLabel: "",
    title: "",
    version: "",
    versionChips: [],
    renderedBlocks: 0,
    scrollTop: -1,
    diffSummary: "",
    comparable: false,
    diffRows: 0,
    removedRows: 0,
    addedRows: 0,
    inlineMarks: 0,
    lineViewRows: 0,
    lineViewInlineMarks: 0,
    reusedAcrossVersions: false,
    exportLabel: "",
    clearedOnSessionChange: false,
    resizedWidth: 0,
    widthAfterKeyboardStep: 0,
    animatedOpen: false,
    exportFormats: [],
    documentOverflow: 0,
    split: [],
    reopenAnimated: false,
    splitKeptAcrossResize: false,
    compactDrag: { before: 0, after: 0 },
  };
  const offered = await waitForRenderer(
    target,
    "document.querySelector('#open-article-button')?.hidden === false",
    6_000,
  ).then(() => true).catch(() => false);
  if (!offered) return empty;
  const reopenLabel: string = await target.webContents.executeJavaScript(
    "document.querySelector('#open-article-button')?.textContent ?? ''",
  );
  await target.webContents.executeJavaScript("document.querySelector('#open-article-button')?.click(); true");
  await waitForRenderer(target, "document.documentElement.dataset.article === 'open'", 6_000);
  // The column has to arrive, not appear: sampled immediately after the click
  // it is still narrower than it settles at.
  const openingWidth: number = await target.webContents.executeJavaScript(
    "Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--article-width')) || 0",
  );
  // The version it replaced is fetched after the first paint, so the compare
  // control only becomes usable once that lands.
  await waitForRenderer(target, "document.querySelector('#article-view-token')?.disabled === false", 6_000)
    .catch(() => undefined);
  await settlePaint();
  const opened: Omit<SmokeReport["articlePanel"], "reopenLabel" | "removedBlocks"> = await target.webContents.executeJavaScript(`(() => {
    const stage = document.querySelector('#article-stage');
    return {
      title: document.querySelector('#article-title')?.textContent ?? '',
      version: document.querySelector('#article-version')?.textContent ?? '',
      versionChips: Array.from(document.querySelectorAll('.article-version')).map((node) => node.textContent ?? ''),
      renderedBlocks: document.querySelectorAll('#article-render .article-block').length,
      scrollTop: stage ? stage.scrollTop : -1,
      diffSummary: document.querySelector('#article-diff-summary')?.textContent ?? '',
      comparable: document.querySelector('#article-view-token')?.disabled === false,
      exportLabel: document.querySelector('#article-export-label')?.textContent ?? '',
      exportFormats: Array.from(document.querySelectorAll('#article-panel [data-export]')).map((node) => node.dataset.export ?? ''),
      documentOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
    };
  })()`);
  // Reading the revision: the rows the diff drew, and the marks inside the line
  // that was rewritten rather than replaced.
  await target.webContents.executeJavaScript("document.querySelector('#article-view-token')?.click(); true");
  await settlePaint();
  const revision: {
    diffRows: number;
    removedRows: number;
    addedRows: number;
    inlineMarks: number;
  } = await target.webContents.executeJavaScript(`(() => ({
    diffRows: document.querySelectorAll('#article-render .article-diff-line').length,
    removedRows: document.querySelectorAll('#article-render .article-diff-line[data-change="remove"]').length,
    addedRows: document.querySelectorAll('#article-render .article-diff-line[data-change="add"]').length,
    inlineMarks: document.querySelectorAll('#article-render .article-diff-text ins, #article-render .article-diff-text del').length
  }))()`);
  await target.webContents.executeJavaScript("document.querySelector('#article-view-line')?.click(); true");
  await settlePaint();
  const lineView: { lineViewRows: number; lineViewInlineMarks: number } = await target.webContents.executeJavaScript(`(() => ({
    lineViewRows: document.querySelectorAll('#article-render .article-diff-line').length,
    lineViewInlineMarks: document.querySelectorAll('#article-render .article-diff-text ins, #article-render .article-diff-text del').length
  }))()`);
  await target.webContents.executeJavaScript("document.querySelector('#article-view-read')?.click(); true");
  await settlePaint();
  // A version lands on top of the one already drawn: the blocks it did not
  // touch have to be the same elements, not fresh copies of the same words.
  const reusedAcrossVersions: boolean = await target.webContents.executeJavaScript(`(async () => {
    const stage = document.querySelector('#article-render');
    const first = stage?.firstElementChild;
    if (!first) return false;
    document.querySelector('.article-version[aria-pressed="false"]')?.click();
    await new Promise((resolve) => setTimeout(resolve, 400));
    const back = document.querySelectorAll('.article-version');
    back[back.length - 1]?.click();
    await new Promise((resolve) => setTimeout(resolve, 400));
    return document.querySelector('#article-render')?.firstElementChild === first;
  })()`);
  const settledWidth: number = await target.webContents.executeJavaScript(
    "Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--article-width')) || 0",
  );
  // Dragging the boundary, and the same boundary reached from the keyboard.
  const resize: { resizedWidth: number; widthAfterKeyboardStep: number } = await target.webContents.executeJavaScript(`(async () => {
    const handle = document.querySelector('#article-resize');
    const read = () => Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--article-width')) || 0;
    if (!handle) return { resizedWidth: 0, widthAfterKeyboardStep: 0 };
    const target = Math.round(innerWidth * 0.34);
    const options = { bubbles: true, pointerId: 1, button: 0, clientX: innerWidth - target, clientY: 400 };
    handle.setPointerCapture = () => undefined;
    handle.releasePointerCapture = () => undefined;
    handle.hasPointerCapture = () => false;
    handle.dispatchEvent(new PointerEvent('pointerdown', { ...options, clientX: innerWidth - read() }));
    handle.dispatchEvent(new PointerEvent('pointermove', options));
    handle.dispatchEvent(new PointerEvent('pointerup', options));
    await new Promise((resolve) => setTimeout(resolve, 120));
    const resizedWidth = read();
    handle.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowLeft' }));
    await new Promise((resolve) => setTimeout(resolve, 120));
    return { resizedWidth, widthAfterKeyboardStep: read() };
  })()`);
  // The split has to survive what used to turn it into a document floating over
  // a clipped conversation: closing and reopening, and every window size the
  // shell allows. It stays a column with a boundary to drag throughout.
  const readWidth = "Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--article-width')) || 0";
  const split: ArticleSplitLayout[] = [await readArticleSplit(target, "1920x1080")];
  await target.webContents.executeJavaScript("document.querySelector('#article-close')?.click(); true");
  await waitForRenderer(target, "document.documentElement.dataset.article === undefined", 4_000);
  await target.webContents.executeJavaScript("document.querySelector('#open-article-button')?.click(); true");
  const reopeningWidth: number = await target.webContents.executeJavaScript(readWidth);
  await settlePaint();
  const reopened = await readArticleSplit(target, "reopened");
  split.push(reopened);
  target.setContentSize(1_440, 900);
  await settlePaint();
  split.push(await readArticleSplit(target, "1440x900"));
  target.setContentSize(1_920, 1_080);
  await settlePaint();
  const restored = await readArticleSplit(target, "1920x1080 again");
  split.push(restored);
  target.setContentSize(1_180, 720);
  await settlePaint();
  split.push(await readArticleSplit(target, "1180x720"));
  const compactDrag: { before: number; after: number } = await target.webContents.executeJavaScript(`(async () => {
    const handle = document.querySelector('#article-resize');
    const read = () => Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--article-width')) || 0;
    const before = read();
    if (!handle) return { before, after: before };
    const box = handle.getBoundingClientRect();
    const start = { bubbles: true, pointerId: 2, button: 0, clientX: box.left + box.width / 2, clientY: 300 };
    handle.setPointerCapture = () => undefined;
    handle.releasePointerCapture = () => undefined;
    handle.hasPointerCapture = () => false;
    handle.dispatchEvent(new PointerEvent('pointerdown', start));
    handle.dispatchEvent(new PointerEvent('pointermove', { ...start, clientX: start.clientX - 40 }));
    handle.dispatchEvent(new PointerEvent('pointerup', { ...start, clientX: start.clientX - 40 }));
    await new Promise((resolve) => setTimeout(resolve, 120));
    return { before, after: read() };
  })()`);
  split.push(await readArticleSplit(target, "1180x720 dragged"));
  target.setContentSize(1_920, 1_080);
  await settlePaint();
  // Switching session has to take the document with it. The panel keeps the
  // current text to diff the next version against and a pool of rendered
  // blocks; carried across, they become the previous session's article showing
  // underneath a new one being written.
  const clearedOnSessionChange: boolean = await target.webContents.executeJavaScript(`(async () => {
    const rows = Array.from(document.querySelectorAll('#session-list button'));
    const current = document.querySelector('#session-title')?.textContent ?? '';
    const other = rows.find((row) => !(row.textContent ?? '').includes(current));
    if (!other) return false;
    other.click();
    await new Promise((resolve) => setTimeout(resolve, 400));
    const cleared = document.querySelectorAll('#article-render .article-block').length === 0
      && document.documentElement.dataset.article === undefined
      && document.querySelector('#open-article-button')?.hidden === true;
    const back = rows.find((row) => (row.textContent ?? '').includes(current));
    back?.click();
    await new Promise((resolve) => setTimeout(resolve, 400));
    return cleared;
  })()`);
  await target.webContents.executeJavaScript("document.querySelector('#article-close')?.click(); true");
  await waitForRenderer(target, "document.documentElement.dataset.article === undefined", 4_000).catch(() => undefined);
  await settlePaint();
  return {
    ...opened,
    ...revision,
    ...lineView,
    ...resize,
    reopenLabel,
    reusedAcrossVersions,
    clearedOnSessionChange,
    animatedOpen: openingWidth < settledWidth,
    split,
    reopenAnimated: reopeningWidth < reopened.articleWidth,
    splitKeptAcrossResize: Math.abs(restored.articleWidth - reopened.articleWidth) <= 2,
    compactDrag,
  };
}

async function exerciseComposerFileDrop(
  target: BrowserWindow,
  outputDirectory: string,
): Promise<{
  probe: NonNullable<SmokeReport["fileDrop"]>;
  imageSize: { width: number; height: number };
}> {
  const fixtureRoot = join(outputDirectory, "file-drop-fixture");
  const filePath = join(fixtureRoot, "dragged file.txt");
  const directoryPath = join(fixtureRoot, "dragged folder");
  await mkdir(directoryPath, { recursive: true, mode: 0o700 });
  await writeFile(filePath, "The renderer must not read this file during drop.\n", { encoding: "utf8", mode: 0o600 });
  await target.webContents.executeJavaScript(`(() => {
    const input = document.querySelector('#composer-input');
    const form = document.querySelector('#composer-form');
    if (input) input.value = '请检查拖入的上下文';
    if (form) {
      form.dataset.smokeSubmitCount = '0';
      form.addEventListener('submit', () => {
        form.dataset.smokeSubmitCount = String(Number(form.dataset.smokeSubmitCount || '0') + 1);
      });
    }
  })()`);
  const point: { x: number; y: number } = await target.webContents.executeJavaScript(`(() => {
    const rect = document.querySelector('#composer-form')?.getBoundingClientRect();
    if (!rect) throw new Error('Missing composer drop target');
    return { x: rect.left + rect.width / 2, y: rect.top + Math.min(rect.height / 2, 56) };
  })()`);
  const dragData = {
    items: [{
      mimeType: "text/uri-list",
      data: `${pathToFileURL(filePath).href}\r\n${pathToFileURL(directoryPath).href}`,
    }],
    files: [filePath, directoryPath],
    dragOperationsMask: 1,
  };
  const debugging = target.webContents.debugger;
  const attachedHere = !debugging.isAttached();
  let dropped = false;
  try {
    if (attachedHere) debugging.attach("1.3");
    await debugging.sendCommand("Input.dispatchDragEvent", { type: "dragEnter", ...point, data: dragData });
    await debugging.sendCommand("Input.dispatchDragEvent", { type: "dragOver", ...point, data: dragData });
    await waitForRenderer(target, "document.querySelector('#composer-form')?.dataset.dropActive === 'true'", 2_000);
    await settlePaint();
    const activeIndicatorVisible = await target.webContents.executeJavaScript(
      "document.querySelector('#composer-drop-overlay')?.hidden === false",
    );
    const image = await target.webContents.capturePage();
    await writeFile(join(outputDirectory, "desktop-file-drop-1920x1080.png"), image.toPNG(), { mode: 0o600 });
    await debugging.sendCommand("Input.dispatchDragEvent", { type: "drop", ...point, data: dragData });
    dropped = true;
    await waitForRenderer(target, "document.querySelectorAll('#composer-references .composer-reference').length === 2", 2_000);
    await settlePaint();
    const probe = await target.webContents.executeJavaScript(`(() => ({
      activeIndicatorVisible: ${Boolean(activeIndicatorVisible)},
      inputPreserved: document.querySelector('#composer-input')?.value === '请检查拖入的上下文',
      notSubmitted: document.querySelector('#composer-form')?.dataset.smokeSubmitCount === '0',
      overlayHiddenAfterDrop: document.querySelector('#composer-drop-overlay')?.hidden === true,
      referenceCount: document.querySelectorAll('#composer-references .composer-reference').length,
      referencedPaths: Array.from(document.querySelectorAll('#composer-references .composer-reference-path')).map((node) => node.title),
      referencedKinds: Array.from(document.querySelectorAll('#composer-references .composer-reference')).map((node) => node.dataset.kind || '')
    }))()`);
    return { probe, imageSize: image.getSize() };
  } finally {
    if (!dropped && debugging.isAttached()) {
      await debugging.sendCommand("Input.dispatchDragEvent", { type: "dragCancel", ...point, data: dragData }).catch(() => undefined);
    }
    if (attachedHere && debugging.isAttached()) debugging.detach();
  }
}

function smokeEvent(seq: number, type: string, payload: Record<string, unknown>): DesktopFrame {
  return {
    version: 1,
    kind: "event",
    event: {
      v: 1,
      kind: "event",
      id: `desktop-smoke-${seq}`,
      streamId: "desktop-smoke",
      seq,
      ts: new Date(Date.parse("2026-08-10T08:30:00.000Z") + seq).toISOString(),
      durable: false,
      type,
      payload,
    },
  };
}

async function settlePaint(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 320));
}

async function captureHistoryBrowsePosition(target: BrowserWindow, scrollUp = false): Promise<HistoryBrowsePosition | null> {
  return target.webContents.executeJavaScript(`(() => {
    const transcript = document.querySelector('#transcript');
    if (!transcript) return null;
    if (${scrollUp}) {
      transcript.scrollTop = Math.max(0, transcript.scrollHeight - transcript.clientHeight - Math.max(600, transcript.clientHeight));
      transcript.dispatchEvent(new Event('scroll'));
    }
    const viewport = transcript.getBoundingClientRect();
    const firstVisible = [...transcript.querySelectorAll(':scope > .message:not(.streaming)[data-virtual-key]')]
      .find((row) => {
        const rect = row.getBoundingClientRect();
        return rect.bottom > viewport.top && rect.top < viewport.bottom;
      });
    return {
      scrollTop: transcript.scrollTop,
      tailDistance: transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight,
      firstVisible: firstVisible ? {
        key: firstVisible.dataset.virtualKey,
        offset: firstVisible.getBoundingClientRect().top - viewport.top,
      } : null,
    };
  })()`);
}

function historyBrowseFailures({ requested, afterIdle, afterDelta }: SmokeReport["mainVisual"]["historyBrowse"]): string[] {
  const failures: string[] = [];
  // Measuring previously virtualized rows can shrink the spacer and move
  // scrollTop. The first visible message should stay at the same visual offset.
  const kept = (before: HistoryBrowsePosition | null, after: HistoryBrowsePosition | null) =>
    before?.firstVisible && after?.firstVisible && after.tailDistance > 64
      && before.firstVisible.key === after.firstVisible.key
      && Math.abs(before.firstVisible.offset - after.firstVisible.offset) <= 4;
  if (!requested?.firstVisible || requested.scrollTop <= 0 || requested.tailDistance <= 64) {
    failures.push("history scroll fixture did not reach a visible message above the transcript tail");
  }
  if (!kept(requested, afterIdle)) failures.push("transcript lost the visible history anchor without a new message");
  if (!kept(afterIdle, afterDelta)) failures.push("streaming output stole the visible history anchor");
  return failures;
}

async function setRendererTheme(target: BrowserWindow, theme: "dark" | "light"): Promise<void> {
  await target.webContents.executeJavaScript(`(() => {
    if (document.documentElement.dataset.theme !== ${JSON.stringify(theme)}) {
      document.querySelector('#theme-toggle')?.click();
    }
  })()`);
  await waitForRenderer(target, `document.documentElement.dataset.theme === ${JSON.stringify(theme)}`, 2_000);
}

async function readThemeSnapshot(
  target: BrowserWindow,
): Promise<{ colorScheme: string; backgroundColor: string; surfaceColor: string }> {
  return target.webContents.executeJavaScript(`(() => ({
    colorScheme: getComputedStyle(document.documentElement).colorScheme,
    backgroundColor: getComputedStyle(document.body).backgroundColor,
    surfaceColor: getComputedStyle(document.querySelector('.panel')).backgroundColor
  }))()`);
}

async function readResponsiveLayout(target: BrowserWindow): Promise<ResponsiveLayoutProbe> {
  return target.webContents.executeJavaScript(`(() => {
    const visible = (selector) => {
      const node = document.querySelector(selector);
      return Boolean(node && getComputedStyle(node).display !== 'none');
    };
    const composerRect = document.querySelector('.composer')?.getBoundingClientRect();
    const conversationRect = document.querySelector('.conversation')?.getBoundingClientRect();
    const inspectorRect = document.querySelector('#inspector-panel')?.getBoundingClientRect();
    return {
      viewport: { width: innerWidth, height: innerHeight },
      scrollWidth: document.documentElement.scrollWidth,
      scrollHeight: document.documentElement.scrollHeight,
      shellHeight: document.querySelector('#app-shell')?.getBoundingClientRect().height || 0,
      workspaceBottom: document.querySelector('#main-workspace')?.getBoundingClientRect().bottom || 0,
      navigationVisible: visible('#navigation-panel'),
      inspectorVisible: visible('#inspector-panel'),
      inspectorContained: !visible('#inspector-panel') || Boolean(inspectorRect && inspectorRect.left >= 0 && inspectorRect.top >= 0 && inspectorRect.right <= innerWidth && inspectorRect.bottom <= innerHeight),
      conversationWidth: conversationRect?.width || 0,
      composerVisible: Boolean(composerRect && composerRect.top >= 0 && composerRect.bottom <= innerHeight)
    };
  })()`);
}

export function requestShutdown(code: number): void {
  if (shuttingDown) return;
  shuttingDown = true;
  startup.close();
  exitCode = code;
  unsubscribeBridge?.();
  unsubscribeBridge = undefined;
  notifications?.dispose();
  notifications = undefined;
  void (async () => {
    await modelValidator?.close();
    await savingModelSettings?.catch(() => undefined);
    await bridge?.stop();
    // Production GUI is only a shell. The system service intentionally keeps
    // sessions, automation, and integrations alive after every window closes.
    await ownedDaemonStartup?.catch(() => undefined);
    await daemonSupervisor?.stop();
  })()
    .catch((error: unknown) => {
      process.stderr.write(`pSpore desktop shutdown: ${toError(error).message}\n`);
      exitCode = 1;
    })
    .finally(() => app.exit(exitCode));
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
