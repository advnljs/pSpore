/// <reference lib="DOM" />

import type { JobDefinition } from "../../automation/types.js";
import type { InterruptedRequest, SessionView, RuntimeMessage, RuntimeToolCall } from "../../domain/runtime.js";
import type { ResourceCatalogEntry, SkillCatalogEntry, StagedResourceInspection } from "../../plugins/types.js";
import { publishedTextTruncation } from "../../protocol/limits.js";
import type { ApprovalRequest } from "../../policy/approval-service.js";
import { MAX_SESSION_CONTEXT_WINDOW, MIN_SESSION_CONTEXT_WINDOW } from "../../settings/compaction-settings.js";
import { defaultModelFor, type ProviderOption } from "../../settings/llm-settings.js";
import {
  clockTime,
  conversationIntent,
  formatBytes,
  formatTokens,
  kernelMetrics,
  listTime,
  presentSessions,
  rootSessionName,
  selectedAgent as findSelectedAgent,
  shortId,
  terminalAgentStatus,
  type SessionListItem,
} from "../../ui/shared/presentation.js";
import { readFullMessage } from "../../ui/shared/full-message.js";
import { missingHistoryPage } from "../../ui/shared/protocol-state.js";
import { notificationSession } from "../notification-model.js";
import { agentBusyForUpgrade } from "../agent-upgrade.js";
import { isScrollNearEnd, VirtualHeightIndex } from "../../ui/shared/virtual-list.js";
import {
  DAEMON_NOT_CONNECTED_MESSAGE,
} from "../ipc-contract.js";
import type {
  DesktopCommand,
  DesktopComposerDraft,
  DesktopComposerTarget,
  DesktopIndexingSettings,
  DesktopFrame,
  DesktopLlmSettings,
  DesktopLlmSettingsUpdate,
  DesktopVersions,
} from "../ipc-contract.js";
import {
  composeMessageWithFileReferences,
  composerFileReference,
  composerFileReferenceName,
  mergeComposerFileReferences,
  type ComposerFileReference,
  type ComposerFileReferenceKind,
} from "./composer-file-references.js";
import { parseArticleReceipt } from "../../articles/receipt.js";
import { ArticlePanel } from "./article-panel.js";
import { bindNavigationResize } from "./navigation-resize.js";
import { CompactionPanel, compactionNotNeeded } from "./compaction-panel.js";
import { formatElapsed, presentIndexing } from "./indexing-view.js";
import { reconcileChildren } from "./dom-reconcile.js";
import { conversationRows, conversationRowText, isToolMessage, toolCallSummary, type ChildTaskRows, type ConversationRow } from "./conversation.js";
import { appendMarkdown, createMarkdownSurface } from "./markdown-view.js";
import { uiIcon, type UiIconName } from "./icons.js";
import { createSessionSearch } from "./session-search.js";
import {
  animateMessagesIn,
  animateTranscriptHero,
  crossfadeText,
  flipStatusChip,
  hideOverlayMotion,
  introChoreography,
  nudgeElement,
  popChips,
  pulseStatus,
  revealListItems,
  revealPanel,
  setReconnectingPulse,
  showOverlayMotion,
  toggleBannerMotion,
  tweenMetric,
} from "./motion.js";
import { canRestoreComposerTarget, CONNECTION_SETTLE_MS, DesktopStore, type DesktopActivity, type DesktopStoreSnapshot } from "./store.js";
import { LANGUAGE_SWITCH, locale, saveLocalePreference, t, translateStaticDocument } from "./i18n.js";

const store = new DesktopStore();
let reportedSessionId: string | undefined;
const queuedFrames: DesktopFrame[] = [];
let initialized = false;
let changingLanguage = false;
let restoredComposerTarget: DesktopComposerTarget | undefined;
const parkedComposerDrafts = new Map<string, DesktopComposerDraft>();
let versions: DesktopVersions | undefined;
let jobs: JobDefinition[] = [];
let jobsRequest = 0;
let renderedJobs: JobDefinition[] | undefined;
let renderedJobsConnected: boolean | undefined;
let resources: ResourceCatalogEntry[] = [];
let sideDataRequest = 0;
let switchingAgent = false;
let agentUpgradeError = "";
/** The fixed tools this build ships, as reported by the daemon. */
let builtinTools: { name: string; label?: string; description?: string }[] = [];
/** Every skill new sessions are offered, and the ones found but not loaded. */
let skillCatalog: SkillCatalogEntry[] = [];
const SKILL_SOURCE_LABELS: Record<SkillCatalogEntry["source"], string> = {
  installed: t("已安装"),
  bundled: t("内置"),
  workspace: t("本地"),
};
let inspection: StagedResourceInspection | undefined;
let activeApprovalId: string | undefined;
let renderSequence = 0;
let settingsOpen = false;
let savingSettings = false;
let responsiveMode: "wide" | "compact" | "narrow" | undefined;
let introPlayed = false;
let lastConnectionPhase = "";
let settleTimer: number | undefined;
interface ScheduledGroupRowView {
  node: HTMLElement;
  toggle: HTMLButtonElement;
  count: HTMLElement;
  signature: string;
}

interface SessionRowView {
  node: HTMLElement;
  select: HTMLButtonElement;
  name: HTMLElement;
  summary: HTMLElement;
  status: HTMLElement;
  time: HTMLTimeElement;
  pinMark: HTMLElement;
  actions?: { node: HTMLElement; rename: HTMLButtonElement; pin: HTMLButtonElement; remove: HTMLButtonElement };
  agentActions?: { node: HTMLElement; trigger: HTMLButtonElement; menu: HTMLElement };
  signature: string;
}
let sessionRows = new Map<string, SessionRowView>();
/** Sessions opened by scheduled runs are folded together until the user opens the group. */
let scheduledGroupExpanded = false;
let scheduledGroupRow: ScheduledGroupRowView | undefined;
let lastSessionStatus = "";
const activityCards = new Map<string, ReturnType<typeof createActivityCard>>();
let lastReferenceCount = 0;
let indexingDirectories: string[] = [];
/** Session whose delete control is armed, so a stray click cannot destroy history. */
let armedSessionDeletion: string | undefined;
let renamingSessionId: string | undefined;
let composingParentId: string | undefined;
/**
 * The root session the context window popover is editing, the slider's stops
 * (the last one is the ceiling, which stores no cap), what that ceiling follows
 * and the stored setting it last showed.
 */
let contextWindowTarget: {
  sessionId: string;
  stops: number[];
  follows: ContextWindowCeiling["follows"];
  shown: number | undefined;
  /** A saved value whose snapshot has not arrived yet; until it does, the slider stays put. */
  awaiting?: { tokens: number | undefined };
} | undefined;
/** A slider position waiting for the drag to settle, or for the previous save. */
let contextWindowPending: { timer: number | undefined; tokens: number | null } | undefined;
let contextWindowSaving = false;
let deletingAgent: { id: string; sessionId: string } | undefined;
let armSessionDeletionTimer: number | undefined;
let renderFrame: number | undefined;
let transcriptRenderFrame: number | undefined;
let composerFileReferences: ComposerFileReference[] = [];
let submittingDraft = false;
/** Well-known directories, filled in by the Electron main process at bootstrap. */
let desktopPlaces: { desktop: string; home: string } | undefined;

/** How long a delete control stays armed before it reverts on its own. */
const SESSION_DELETE_ARM_MS = 5_000;

/**
 * The run phase currently on screen and when it began.
 *
 * Elapsed time is measured here rather than taken from the daemon because what
 * the reader is asking is "how long has this been showing me nothing", which is
 * a question about their own screen.
 */
let activityPhase: { key: string; since: number; retryAt?: number } | undefined;
let activityTicker: number | undefined;
let indexingTicker: number | undefined;

interface TranscriptRenderState {
  sessionId: string;
  /** Absolute transcript position just past the newest rendered message. */
  end: number;
  heights: VirtualHeightIndex;
  nodes: Map<string, HTMLElement>;
  measureFrame: number | undefined;
  messageSource: readonly RuntimeMessage[] | undefined;
  /** The child tasks the rows were built with; a new task or anchor rebuilds them. */
  taskSource: string;
  items: ConversationRow[];
  running: boolean;
  hasStreaming: boolean;
  followTail: boolean;
  /** Message kept rendered while session search is showing one of its hits. */
  pinnedIndex: number | undefined;
  /** True while an older history page is in flight, so scrolls do not stack. */
  loadingHistory: boolean;
  /**
   * The virtual padding elements and the streaming bubble are kept rather than
   * rebuilt, so a render that changes nothing leaves the DOM — and any selection
   * inside it — exactly as it was.
   */
  spacerStart: HTMLElement;
  spacerEnd: HTMLElement;
  stream: StreamingView | undefined;
}

const transcriptState: TranscriptRenderState = {
  sessionId: "",
  end: -1,
  loadingHistory: false,
  heights: new VirtualHeightIndex(180),
  nodes: new Map(),
  measureFrame: undefined,
  messageSource: undefined,
  taskSource: "",
  items: [],
  running: false,
  hasStreaming: false,
  followTail: true,
  pinnedIndex: undefined,
  spacerStart: virtualSpacer("start"),
  spacerEnd: virtualSpacer("end"),
  stream: undefined,
};

type Theme = "dark" | "light";
type InspectorTab = "activity" | "automation" | "integrations" | "resources";
const THEME_STORAGE_KEY = "pspore.desktop.theme";
/** Distance from the top that triggers loading the page before the tail. */
const HISTORY_BACKFILL_TRIGGER_PX = 240;
const HISTORY_PAGE_SIZE = 200;
/**
 * Pause before history is fetched again after a fetch failed. It covers scroll
 * events too: replacing the transcript moves its scroll position, and that
 * scroll would otherwise retry at once on every switch to a refusing session.
 */
const HISTORY_RETRY_MS = 4_000;
/** When the selected session may next fetch history, after a failure. */
let historyRetry: { sessionId: string; at: number; timer: ReturnType<typeof setTimeout> } | undefined;
/** How many restored full messages are kept, so scrollback cannot grow forever. */
const FULL_TEXT_CACHE_ENTRIES = 4;

/** How a message is addressed when asking the daemon for its untruncated text. */
type MessageAddress = { id: string } | { index: number };

/**
 * Full text for messages the daemon had to cut, keyed by session and message.
 * Bounded, and dropped oldest-first: restoring a few very long messages must not
 * turn the transcript into an unbounded buffer.
 */
const fullMessageTexts = new Map<string, string>();
const loadingFullText = new Set<string>();
interface ProcessView {
  node: HTMLElement;
  details: HTMLDetailsElement;
  summary: HTMLElement;
  body: HTMLElement;
  active: boolean;
  calls: Map<string, ReturnType<typeof createToolCard>>;
}
const processViews = new Map<string, ProcessView>();
interface DispatchView {
  node: HTMLElement;
  open: HTMLButtonElement;
  objective: HTMLElement;
  status: HTMLElement;
  note: HTMLElement;
  signature: string;
}
/** One record per child task in its parent's transcript, kept across renders. */
const dispatchViews = new Map<string, DispatchView>();
/** Kept separately from the DOM cache so scrolling does not reset disclosure. */
const disclosureStates = new Map<string, boolean>();

const elements = {
  appShell: byId<HTMLElement>("app-shell"),
  topbar: document.querySelector<HTMLElement>(".topbar") ?? missingElement(".topbar"),
  conversationPanel: document.querySelector<HTMLElement>(".conversation") ?? missingElement(".conversation"),
  navigationPanel: byId<HTMLElement>("navigation-panel"),
  navigationToggle: byId<HTMLButtonElement>("navigation-toggle"),
  inspectorPanel: byId<HTMLElement>("inspector-panel"),
  inspectorToggle: byId<HTMLButtonElement>("inspector-toggle"),
  inspectorClose: byId<HTMLButtonElement>("inspector-close"),
  inspectorTabs: Array.from(document.querySelectorAll<HTMLButtonElement>("[data-inspector-tab]")),
  inspectorViews: Array.from(document.querySelectorAll<HTMLElement>("[data-inspector-panel]")),
  connectionBadge: byId<HTMLSpanElement>("connection-badge"),
  daemonInstance: byId<HTMLSpanElement>("daemon-instance"),
  revision: byId<HTMLElement>("revision-value"),
  usage: byId<HTMLElement>("usage-value"),
  totalUsage: byId<HTMLElement>("total-usage-value"),
  cache: byId<HTMLElement>("cache-value"),
  languageToggle: byId<HTMLButtonElement>("language-toggle"),
  themeToggle: byId<HTMLButtonElement>("theme-toggle"),
  themeColor: byId<HTMLMetaElement>("theme-color"),
  refresh: byId<HTMLButtonElement>("refresh-button"),
  connectionBanner: byId<HTMLElement>("connection-banner"),
  agentUpgradeBanner: byId<HTMLElement>("agent-upgrade-banner"),
  agentUpgradeDetail: byId<HTMLElement>("agent-upgrade-detail"),
  agentUpgradeButton: byId<HTMLButtonElement>("agent-upgrade-button"),
  connectionMessage: byId<HTMLElement>("connection-message"),
  connectionProgress: byId<HTMLElement>("connection-progress"),
  connectionRetry: byId<HTMLButtonElement>("connection-retry-button"),
  sessionCount: byId<HTMLElement>("session-count"),
  newSession: byId<HTMLButtonElement>("new-session-button"),
  sessionList: byId<HTMLElement>("session-list"),
  runActivity: byId<HTMLElement>("run-activity"),
  runActivityMark: byId<HTMLElement>("run-activity-mark"),
  runActivityLabel: byId<HTMLElement>("run-activity-label"),
  runActivityElapsed: byId<HTMLElement>("run-activity-elapsed"),
  indexingPanel: byId<HTMLElement>("indexing-panel"),
  indexingPhase: byId<HTMLElement>("indexing-phase"),
  indexingBarFill: byId<HTMLElement>("indexing-bar-fill"),
  indexingCounts: byId<HTMLElement>("indexing-counts"),
  indexingCurrent: byId<HTMLElement>("indexing-current"),
  indexingNote: byId<HTMLElement>("indexing-note"),
  railActiveWork: byId<HTMLElement>("rail-active-work"),
  railRuns: byId<HTMLElement>("rail-runs"),
  railMcp: byId<HTMLElement>("rail-mcp"),
  railResources: byId<HTMLElement>("rail-resources"),
  railApprovals: byId<HTMLElement>("rail-approvals"),
  agentComposeDialog: byId<HTMLDialogElement>("agent-compose-dialog"),
  agentComposeParent: byId<HTMLElement>("agent-compose-parent"),
  agentComposeError: byId<HTMLElement>("agent-compose-error"),
  agentComposeCancel: byId<HTMLButtonElement>("agent-compose-cancel"),
  agentComposeSubmit: byId<HTMLButtonElement>("agent-compose-submit"),
  spawnForm: byId<HTMLFormElement>("spawn-form"),
  spawnObjective: byId<HTMLTextAreaElement>("spawn-objective"),
  childControls: byId<HTMLElement>("child-controls"),
  joinAgent: byId<HTMLButtonElement>("join-agent-button"),
  cancelAgent: byId<HTMLButtonElement>("cancel-agent-button"),
  inspectForm: byId<HTMLFormElement>("inspect-form"),
  stagingName: byId<HTMLInputElement>("staging-name"),
  inspectionResult: byId<HTMLElement>("inspection-result"),
  resourceShortcut: byId<HTMLButtonElement>("resource-shortcut"),
  versionLine: byId<HTMLElement>("version-line"),
  runtimeLine: byId<HTMLElement>("runtime-line"),
  sessionTitle: byId<HTMLElement>("session-title"),
  sessionRenameDialog: byId<HTMLDialogElement>("session-rename-dialog"),
  sessionRenameForm: byId<HTMLFormElement>("session-rename-form"),
  sessionRenameInput: byId<HTMLInputElement>("session-rename-input"),
  sessionRenameError: byId<HTMLElement>("session-rename-error"),
  sessionRenameCancel: byId<HTMLButtonElement>("session-rename-cancel"),
  sessionRenameSave: byId<HTMLButtonElement>("session-rename-save"),
  agentDeleteDialog: byId<HTMLDialogElement>("agent-delete-dialog"),
  agentDeleteForm: byId<HTMLFormElement>("agent-delete-form"),
  agentDeleteDescription: byId<HTMLElement>("agent-delete-description"),
  agentDeleteError: byId<HTMLElement>("agent-delete-error"),
  agentDeleteCancel: byId<HTMLButtonElement>("agent-delete-cancel"),
  agentDeleteConfirm: byId<HTMLButtonElement>("agent-delete-confirm"),
  sessionSearchButton: byId<HTMLButtonElement>("session-search-button"),
  sessionSearch: byId<HTMLElement>("session-search"),
  sessionSearchInput: byId<HTMLInputElement>("session-search-input"),
  sessionSearchCount: byId<HTMLElement>("session-search-count"),
  sessionSearchPrevious: byId<HTMLButtonElement>("session-search-prev"),
  sessionSearchNext: byId<HTMLButtonElement>("session-search-next"),
  sessionSearchClose: byId<HTMLButtonElement>("session-search-close"),
  sessionStatus: byId<HTMLElement>("session-status"),
  modelName: byId<HTMLElement>("model-name"),
  sessionSpawnButton: byId<HTMLButtonElement>("session-spawn-button"),
  contextWindowButton: byId<HTMLButtonElement>("context-window-button"),
  contextWindowPopover: byId<HTMLElement>("context-window-popover"),
  contextWindowSlider: byId<HTMLInputElement>("context-window-slider"),
  contextWindowTicks: byId<HTMLDataListElement>("context-window-ticks"),
  contextWindowValue: byId<HTMLOutputElement>("context-window-value"),
  contextWindowMinLabel: byId<HTMLElement>("context-window-min-label"),
  contextWindowMaxLabel: byId<HTMLElement>("context-window-max-label"),
  contextWindowHint: byId<HTMLElement>("context-window-hint"),
  contextWindowError: byId<HTMLElement>("context-window-error"),
  transcript: byId<HTMLElement>("transcript"),
  notice: byId<HTMLElement>("notice-line"),
  messageQueue: byId<HTMLElement>("message-queue"),
  composerForm: byId<HTMLFormElement>("composer-form"),
  composerInput: byId<HTMLTextAreaElement>("composer-input"),
  composerDropOverlay: byId<HTMLElement>("composer-drop-overlay"),
  composerReferences: byId<HTMLElement>("composer-references"),
  compact: byId<HTMLButtonElement>("compact-button"),
  abort: byId<HTMLButtonElement>("abort-button"),
  send: byId<HTMLButtonElement>("send-button"),
  activityCount: byId<HTMLElement>("activity-count"),
  activityList: byId<HTMLElement>("activity-list"),
  jobList: byId<HTMLElement>("job-list"),
  runList: byId<HTMLElement>("run-list"),
  integrationList: byId<HTMLElement>("integration-list"),
  notificationList: byId<HTMLElement>("notification-list"),
  settingsButton: byId<HTMLButtonElement>("settings-button"),
  settingsOverlay: byId<HTMLElement>("settings-overlay"),
  settingsDialog: document.querySelector<HTMLElement>(".settings-dialog") ?? missingElement(".settings-dialog"),
  settingsClose: byId<HTMLButtonElement>("settings-close"),
  settingsCancel: byId<HTMLButtonElement>("settings-cancel"),
  settingsForm: byId<HTMLFormElement>("settings-form"),
  settingsProvider: byId<HTMLSelectElement>("settings-provider"),
  settingsProviderHelp: byId<HTMLElement>("settings-provider-help"),
  settingsModel: byId<HTMLInputElement>("settings-model"),
  settingsBaseUrl: byId<HTMLInputElement>("settings-base-url"),
  settingsApi: byId<HTMLSelectElement>("settings-api"),
  settingsThinking: byId<HTMLSelectElement>("settings-thinking"),
  settingsPermissionMode: byId<HTMLSelectElement>("settings-permission-mode"),
  settingsPermissionHelp: byId<HTMLElement>("settings-permission-help"),
  settingsPermissionWarning: byId<HTMLElement>("settings-permission-warning"),
  settingsAutoCompaction: byId<HTMLInputElement>("settings-auto-compaction"),
  settingsCompactionTrigger: byId<HTMLInputElement>("settings-compaction-trigger"),
  settingsCompactionReserve: byId<HTMLInputElement>("settings-compaction-reserve"),
  settingsCompactionKeepRecent: byId<HTMLInputElement>("settings-compaction-keep-recent"),
  settingsApiKey: byId<HTMLInputElement>("settings-api-key"),
  settingsKeyReveal: byId<HTMLButtonElement>("settings-key-reveal"),
  settingsClearKey: byId<HTMLInputElement>("settings-clear-key"),
  settingsCookie: byId<HTMLInputElement>("settings-cookie"),
  settingsCookieReveal: byId<HTMLButtonElement>("settings-cookie-reveal"),
  settingsClearCookie: byId<HTMLInputElement>("settings-clear-cookie"),
  settingsConfigPath: byId<HTMLElement>("settings-config-path"),
  settingsModelsPath: byId<HTMLElement>("settings-models-path"),
  settingsApiKeyPath: byId<HTMLElement>("settings-api-key-path"),
  settingsApiKeyState: byId<HTMLElement>("settings-api-key-state"),
  settingsKeyCopyPath: byId<HTMLButtonElement>("settings-key-copy-path"),
  settingsCookiePath: byId<HTMLElement>("settings-cookie-path"),
  attachFile: byId<HTMLButtonElement>("attach-file-button"),
  attachDirectory: byId<HTMLButtonElement>("attach-directory-button"),
  settingsHeaderList: byId<HTMLElement>("settings-header-list"),
  settingsHeaderAdd: byId<HTMLButtonElement>("settings-header-add"),
  settingsCookieState: byId<HTMLElement>("settings-cookie-state"),
  settingsCookieCopyPath: byId<HTMLButtonElement>("settings-cookie-copy-path"),
  settingsIndexingEnabled: byId<HTMLInputElement>("settings-indexing-enabled"),
  settingsIndexingInterval: byId<HTMLInputElement>("settings-indexing-interval"),
  settingsIndexingExt: byId<HTMLInputElement>("settings-indexing-ext"),
  settingsIndexingAdd: byId<HTMLButtonElement>("settings-indexing-add"),
  settingsIndexingList: byId<HTMLElement>("settings-indexing-list"),
  settingsIndexingNote: byId<HTMLElement>("settings-indexing-note"),
  settingsStatus: byId<HTMLElement>("settings-status"),
  settingsSave: byId<HTMLButtonElement>("settings-save"),
  approvalOverlay: byId<HTMLElement>("approval-overlay"),
  approvalDialog: document.querySelector<HTMLElement>(".approval-dialog") ?? missingElement(".approval-dialog"),
  approvalTitle: byId<HTMLElement>("approval-title"),
  approvalSummary: byId<HTMLElement>("approval-summary"),
  approvalCapability: byId<HTMLElement>("approval-capability"),
  approvalTarget: byId<HTMLElement>("approval-target"),
  approvalReasons: byId<HTMLElement>("approval-reasons"),
  approvalCommand: byId<HTMLElement>("approval-command"),
  approvalActions: byId<HTMLElement>("approval-actions"),
};

const sessionSearch = createSessionSearch({
  bar: elements.sessionSearch,
  input: elements.sessionSearchInput,
  count: elements.sessionSearchCount,
  button: elements.sessionSearchButton,
  previous: elements.sessionSearchPrevious,
  next: elements.sessionSearchNext,
  close: elements.sessionSearchClose,
  transcript: elements.transcript,
  requestRender: () => scheduleTranscriptRender(),
  getTexts: () => currentSessionTexts(store.snapshot()),
  getSessionId: () => store.snapshot().selectedSessionId,
  getOffset: (index) => transcriptState.heights.offsetAt(index),
  setFollowTail: (value) => {
    transcriptState.followTail = value;
  },
  setPinnedIndex: (index) => {
    transcriptState.pinnedIndex = index;
  },
  forEachMessage: (visit) => {
    for (const node of transcriptState.nodes.values()) visit(node);
    if (transcriptState.stream) visit(transcriptState.stream.node);
  },
  isModalOpen: () => !elements.settingsOverlay.hidden || !elements.approvalOverlay.hidden,
});

translateStaticDocument(document);
applyLanguageToggle();
applyTheme(initialTheme());
syncResponsivePanels(true);

const articles = new ArticlePanel({
  sessionId: () => store.snapshot().selectedSessionId,
  dispatch: (command) => window.pspore.dispatch(command),
  exportArticle: (request) => window.pspore.exportArticle(request),
  onLayout: () => scheduleResizeReflow(),
});

const compactionPanel = new CompactionPanel(byId<HTMLElement>("compaction-panel"));
let queueSignature = "";
let pendingQueueSession: string | undefined;
let interruptedKey = "";
/** The unloaded session the desktop last asked the daemon to load, on which daemon instance. */
let openingSessionKey = "";
let interruptedRequest = 0;
let interruptedDetailsLoaded = false;
let interruptedItems: readonly InterruptedRequest[] = [];

const unsubscribe = window.pspore.subscribe((frame) => {
  if (frame.kind === "event") articles.onEvent(frame.event);
  if (!initialized) queuedFrames.push(frame);
  else {
    const previousConnection = frame.kind === "connection" ? store.snapshot().connection : undefined;
    applyDesktopFrame(frame);
    // The selection can change without anyone clicking: a restored session
    // arrives with the first snapshot, and a reconnect replaces it. The panel
    // no-ops when nothing changed.
    articles.onSessionChanged();
    scheduleRender();
    if (frame.kind === "connection" && frame.connection.phase === "connected"
      && (previousConnection?.phase !== "connected" || previousConnection.instanceId !== frame.connection.instanceId)) {
      refreshSideDataInBackground();
    } else if (frame.kind === "event" && frame.event.type === "daemon.state" && isRecord(frame.event.payload)
      && frame.event.payload["jobsChanged"] === true) {
      void refreshJobs().catch((error) => console.error("Desktop job list refresh failed", error));
    }
  }
});

function applyDesktopFrame(frame: DesktopFrame): void {
  const previous = store.snapshot().selectedSessionId;
  store.applyFrame(frame);
  if (frame.kind !== "delta") reconcileRestoredComposer(store.snapshot().selectedSessionId !== previous);
  reportSelectedSession();
  if (frame.kind === "notification.open" && !frame.sessionId) {
    setPanelState("inspector", true);
    selectInspectorTab("activity");
  }
}

function reportSelectedSession(): void {
  const { selectedSessionId } = store.snapshot();
  if (reportedSessionId === selectedSessionId) return;
  reportedSessionId = selectedSessionId;
  void window.pspore.reportSelectedSession(selectedSessionId).catch(() => {
    if (reportedSessionId === selectedSessionId) reportedSessionId = undefined;
  });
}

function selectSession(sessionId: string): void {
  store.selectSession(sessionId);
  reconcileRestoredComposer(true);
  reportSelectedSession();
  articles.onSessionChanged();
}

window.addEventListener("beforeunload", unsubscribe, { once: true });

void initialize();

async function initialize(): Promise<void> {
  bindStaticActions();
  let restoredLanguageReload = false;
  try {
    const bootstrap = await window.pspore.bootstrap(locale);
    const reload = bootstrap.languageReload;
    restoredLanguageReload = reload !== undefined;
    versions = bootstrap.versions;
    desktopPlaces = bootstrap.places;
    store.applyBootstrap(bootstrap);
    if (reload) store.restoreComposerTarget(reload.active.target);
    articles.onSessionChanged();
    initialized = true;
    for (const frame of queuedFrames.splice(0)) applyDesktopFrame(frame);
    if (reload) {
      for (const draft of [...reload.parked, reload.active]) parkComposerDraft(draft);
      reconcileRestoredComposer(true);
    }
    reportSelectedSession();
    articles.onSessionChanged();
    render();
  } catch (error) {
    initialized = true;
    store.setNotice(t("桌面初始化失败：{message}", { message: toError(error).message }));
    render();
    return;
  } finally {
    document.documentElement.dataset["ready"] = "true";
    // The intro temporarily hides the composer and blurs focus restored during a language reload.
    if (!restoredLanguageReload) playIntroOnce();
  }
  refreshSideDataInBackground();
}

function composerTarget(snapshot: DesktopStoreSnapshot): DesktopComposerTarget {
  const sessionId = snapshot.selectedSessionId;
  const upstreamSessionId = snapshot.kernel.sessions[sessionId]?.upstreamSessionId;
  return { sessionId, ...(upstreamSessionId === undefined ? {} : { upstreamSessionId }) };
}

function readComposerDraft(target: DesktopComposerTarget): DesktopComposerDraft {
  const input = elements.composerInput;
  return {
    target,
    text: input.value,
    attachments: composerFileReferences.map(({ path, kind }) => ({ path, kind })),
    selectionStart: input.selectionStart,
    selectionEnd: input.selectionEnd,
    selectionDirection: input.selectionDirection,
  };
}

function parkComposerDraft(draft: DesktopComposerDraft): void {
  if (draft.text || draft.attachments.length) parkedComposerDrafts.set(draft.target.sessionId, draft);
}

function restoreComposerDraft(draft: DesktopComposerDraft, snapshot: DesktopStoreSnapshot): void {
  restoredComposerTarget = composerTarget(snapshot);
  const input = elements.composerInput;
  input.value = draft.text;
  composerFileReferences = draft.attachments.flatMap(({ path, kind }) => {
    const reference = composerFileReference(path, kind);
    return reference ? [reference] : [];
  });
  renderComposerFileReferences();
  input.focus();
  input.setSelectionRange(draft.selectionStart, draft.selectionEnd, draft.selectionDirection);
}

function reconcileRestoredComposer(restoreSelected: boolean): void {
  if (!restoredComposerTarget && parkedComposerDrafts.size === 0) return;
  const snapshot = store.snapshot();
  const owner = restoredComposerTarget;
  if (owner) {
    const available = canRestoreComposerTarget(snapshot, owner);
    if (available && snapshot.selectedSessionId === owner.sessionId) {
      if (owner.upstreamSessionId === undefined) restoredComposerTarget = composerTarget(snapshot);
    } else {
      if (available) parkComposerDraft(readComposerDraft(owner));
      restoredComposerTarget = undefined;
      elements.composerInput.value = "";
      composerFileReferences = [];
      renderComposerFileReferences();
    }
  }
  for (const [sessionId, draft] of parkedComposerDrafts) {
    if (!canRestoreComposerTarget(snapshot, draft.target)) parkedComposerDrafts.delete(sessionId);
  }
  const selectedDraft = restoreSelected ? parkedComposerDrafts.get(snapshot.selectedSessionId) : undefined;
  if (selectedDraft && !elements.composerInput.value && !composerFileReferences.length) {
    parkedComposerDrafts.delete(snapshot.selectedSessionId);
    restoreComposerDraft(selectedDraft, snapshot);
  }
}

async function switchLanguage(): Promise<void> {
  if (!initialized || changingLanguage || submittingDraft) return;
  changingLanguage = true;
  elements.languageToggle.disabled = true;
  elements.send.disabled = true;
  const input = elements.composerInput;
  input.readOnly = true;
  try {
    saveLocalePreference(LANGUAGE_SWITCH[locale].lang);
    await window.pspore.reloadLanguage({
      active: readComposerDraft(composerTarget(store.snapshot())),
      parked: [...parkedComposerDrafts.values()],
    });
  } catch (error) {
    saveLocalePreference(locale);
    changingLanguage = false;
    input.readOnly = false;
    store.setNotice(commandErrorMessage(error));
    render();
  }
}

function playIntroOnce(): void {
  if (introPlayed) return;
  introPlayed = true;
  introChoreography(elements.topbar, [elements.navigationPanel, elements.conversationPanel, elements.inspectorPanel]);
}

function bindStaticActions(): void {
  bindNavigationResize(byId("main-workspace"), byId("navigation-resize"), () => {
    articles.relayout();
    scheduleResizeReflow();
  });
  elements.sessionSpawnButton.querySelector(".title-action-icon")?.append(uiIcon("spawn"));
  elements.sessionSpawnButton.addEventListener("click", () => openAgentCompose(contextWindowOwner(store.snapshot())));
  elements.contextWindowButton.addEventListener("click", () => {
    if (elements.contextWindowPopover.hidden) openContextWindow();
    else closeContextWindow(true);
  });
  elements.contextWindowSlider.addEventListener("input", () => showContextWindowStop());
  elements.contextWindowSlider.addEventListener("change", () => queueContextWindow());
  // Outside the popover a press closes it; inside, it keeps working.
  document.addEventListener("pointerdown", (event) => {
    if (elements.contextWindowPopover.hidden) return;
    if (event.target instanceof Node && elements.contextWindowButton.parentElement?.contains(event.target)) return;
    closeContextWindow(false);
  }, true);
  elements.contextWindowPopover.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    closeContextWindow(true);
  });
  elements.sessionRenameForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void saveSessionName();
  });
  elements.sessionRenameCancel.addEventListener("click", () => elements.sessionRenameDialog.close());
  elements.sessionRenameDialog.addEventListener("cancel", (event) => {
    if (elements.sessionRenameSave.disabled) event.preventDefault();
  });
  elements.agentDeleteForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void confirmAgentDeletion();
  });
  elements.agentDeleteCancel.addEventListener("click", () => elements.agentDeleteDialog.close());
  elements.agentDeleteDialog.addEventListener("cancel", (event) => {
    if (elements.agentDeleteConfirm.disabled) event.preventDefault();
  });
  elements.agentDeleteDialog.addEventListener("close", () => {
    const sessionId = deletingAgent?.sessionId;
    deletingAgent = undefined;
    const trigger = sessionId ? sessionRows.get(sessionId)?.agentActions?.trigger : undefined;
    (trigger ?? sessionRows.get(store.snapshot().selectedSessionId)?.select)?.focus({ preventScroll: true });
  });
  elements.connectionRetry.addEventListener("click", async () => {
    elements.connectionRetry.disabled = true;
    try {
      await window.pspore.retryStartup();
    } catch (error) {
      store.setNotice(t("重试启动失败：{message}", { message: toError(error).message }));
      render();
    } finally {
      elements.connectionRetry.disabled = false;
    }
  });
  elements.agentUpgradeButton.addEventListener("click", async () => {
    const { connection } = store.snapshot();
    if (elements.agentUpgradeButton.disabled || !connection.instanceId) return;
    switchingAgent = true;
    agentUpgradeError = "";
    render();
    try {
      await window.pspore.upgradeAgent(connection.instanceId);
    } catch (error) {
      agentUpgradeError = t("切换失败：{message}", { message: commandErrorMessage(error) });
      if (store.snapshot().stableConnection.agentUpgradeRequired !== true) store.setNotice(agentUpgradeError);
    } finally {
      switchingAgent = false;
      render();
    }
  });
  elements.navigationToggle.addEventListener("click", () => {
    setPanelState("navigation", document.documentElement.dataset["navigation"] !== "open");
  });
  elements.inspectorToggle.addEventListener("click", () => {
    if (articles.isOpen()) {
      articles.close();
      setPanelState("inspector", true);
      return;
    }
    setPanelState("inspector", document.documentElement.dataset["inspector"] !== "open");
  });
  elements.inspectorClose.addEventListener("click", () => setPanelState("inspector", false));
  for (const tab of elements.inspectorTabs) {
    tab.addEventListener("click", () => selectInspectorTab(tab.dataset["inspectorTab"] as InspectorTab));
  }
  elements.agentComposeCancel.addEventListener("click", () => elements.agentComposeDialog.close());
  elements.agentComposeDialog.addEventListener("cancel", (event) => {
    if (elements.agentComposeSubmit.disabled) event.preventDefault();
  });
  elements.resourceShortcut.addEventListener("click", () => {
    if (articles.isOpen()) articles.close();
    selectInspectorTab("resources");
    setPanelState("inspector", true);
  });
  window.addEventListener("resize", () => {
    syncResponsivePanels(false);
    scheduleResizeReflow();
  });
  elements.languageToggle.addEventListener("click", () => void switchLanguage());
  elements.themeToggle.addEventListener("click", () => {
    const theme: Theme = document.documentElement.dataset["theme"] === "light" ? "dark" : "light";
    applyTheme(theme);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Theme remains active for this session when local persistence is unavailable.
    }
  });
  elements.refresh.addEventListener("click", () => {
    interruptedKey = "";
    render();
    void refreshSideData();
  });
  elements.newSession.addEventListener("click", () => {
    void perform(t("新建会话"), { action: "session.create" }, (result) => {
      if (!isSessionView(result)) throw new Error(t("服务返回了无效的会话"));
      selectSession(result.sessionId);
      elements.composerInput.focus();
    });
  });
  elements.settingsButton.addEventListener("click", () => void openSettings());
  elements.settingsClose.addEventListener("click", () => closeSettings());
  elements.settingsCancel.addEventListener("click", () => closeSettings());
  elements.settingsForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void saveSettings();
  });
  elements.settingsProvider.addEventListener("change", () => configureProviderFields(true));
  elements.settingsPermissionMode.addEventListener("change", () => configurePermissionFields());
  bindSecretField(elements.settingsApiKey, elements.settingsKeyReveal, elements.settingsClearKey);
  bindSecretField(elements.settingsCookie, elements.settingsCookieReveal, elements.settingsClearCookie);
  bindPathCopy(elements.settingsKeyCopyPath, elements.settingsApiKeyPath);
  elements.settingsIndexingAdd.addEventListener("click", () => void addIndexingDirectory());
  bindPathCopy(elements.settingsCookieCopyPath, elements.settingsCookiePath);
  elements.settingsHeaderAdd.addEventListener("click", () => addCustomHeaderRow("", false));
  elements.attachFile.addEventListener("click", () => void chooseAttachments("file"));
  elements.attachDirectory.addEventListener("click", () => void chooseAttachments("directory"));
  elements.settingsOverlay.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !savingSettings) {
      event.preventDefault();
      closeSettings();
      return;
    }
    trapDialogFocus(event, elements.settingsDialog);
  });
  elements.composerForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void submitComposer();
  });
  elements.composerInput.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing) return;
    // Enter sends; Ctrl/Cmd+Enter, Shift+Enter and Alt+Enter insert a newline.
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    elements.composerForm.requestSubmit();
  });
  bindComposerFileDrop();
  elements.transcript.addEventListener("scroll", handleTranscriptScroll, { passive: true });
  elements.spawnForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void submitAgentCompose();
  });
  elements.abort.addEventListener("click", () => {
    const snapshot = store.snapshot();
    const child = selectedAgent(snapshot);
    const command: DesktopCommand = child
      ? { action: "agent.cancel", agentId: child.id }
      : { action: "abort", sessionId: snapshot.selectedSessionId };
    void perform(child ? t("取消 {id}", { id: child.id }) : t("中止主会话"), command);
  });
  elements.compact.addEventListener("click", () => {
    const sessionId = store.snapshot().selectedSessionId;
    const previous = store.snapshot().kernel.sessions[sessionId]?.compaction?.id;
    void perform(t("压缩会话上下文"), { action: "compact", sessionId }).then(() => {
      // Stop during the summary, or a session with nothing to summarize, rejects
      // the command; neither is an error the user has to act on.
      const compaction = store.snapshot().kernel.sessions[sessionId]?.compaction;
      if (!compaction || compaction.id === previous) return;
      if (compaction.status === "aborted") store.setNotice(t("压缩已停止"));
      else if (compactionNotNeeded(compaction)) store.setNotice(t("暂时无需压缩"));
      else return;
      render();
    });
  });
  elements.joinAgent.addEventListener("click", () => {
    const child = selectedAgent(store.snapshot());
    if (child) void perform(t("等待 {id} 完成", { id: child.id }), { action: "agent.join", agentIds: [child.id] });
  });
  elements.cancelAgent.addEventListener("click", () => {
    const child = selectedAgent(store.snapshot());
    if (child) void perform(t("取消 {id}", { id: child.id }), { action: "agent.cancel", agentId: child.id });
  });
  elements.inspectForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const stagingName = elements.stagingName.value.trim();
    if (!stagingName) return;
    void perform(t("检查暂存资源"), { action: "resources.inspect", stagingName }, (result) => {
      inspection = isInspection(result) ? result : undefined;
      renderInspection();
    });
  });
  elements.approvalOverlay.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      return;
    }
    trapDialogFocus(event, elements.approvalOverlay);
  });
}

function bindComposerFileDrop(): void {
  elements.composerForm.addEventListener("dragenter", (event) => {
    if (!hasDraggedFiles(event.dataTransfer)) return;
    event.preventDefault();
    setComposerDropActive(true);
  });
  elements.composerForm.addEventListener("dragover", (event) => {
    if (!hasDraggedFiles(event.dataTransfer)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    setComposerDropActive(true);
  });
  elements.composerForm.addEventListener("dragleave", (event) => {
    const nextTarget = event.relatedTarget;
    if (nextTarget instanceof Node && elements.composerForm.contains(nextTarget)) return;
    setComposerDropActive(false);
  });
  elements.composerForm.addEventListener("drop", (event) => {
    if (!hasDraggedFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    setComposerDropActive(false);
    addComposerFileReferences(droppedComposerFileReferences(event.dataTransfer));
  });
  window.addEventListener("dragend", () => setComposerDropActive(false));
}

/**
 * The same references a drop produces, chosen from a native dialog instead.
 * Dragging is not always possible — a folder the user reaches through a file
 * manager's tree, a window that cannot be arranged side by side — and the
 * renderer has no path of its own to offer.
 *
 * Files and directories are separate buttons because they are separate dialogs:
 * the GTK chooser answers a request for both with directories only.
 */
async function chooseAttachments(kind: "file" | "directory"): Promise<void> {
  let chosen: Array<{ path: string; kind: "file" | "directory" }>;
  try {
    chosen = await window.pspore.pickAttachments(kind);
  } catch (error) {
    store.setNotice(t("无法打开选择器：{message}", { message: toError(error).message }));
    render();
    return;
  }
  if (chosen.length === 0) return;
  addComposerFileReferences(
    chosen.flatMap((entry) => {
      const reference = composerFileReference(entry.path, entry.kind);
      return reference ? [reference] : [];
    }),
  );
}

/** Merges references into the composer and says what happened, for drops and the chooser alike. */
function addComposerFileReferences(incoming: readonly ComposerFileReference[]): void {
  const merged = mergeComposerFileReferences(composerFileReferences, incoming);
  composerFileReferences = merged.references;
  renderComposerFileReferences();
  if (merged.added > 0) {
    const ignored = merged.skipped > 0 ? t("；另有 {skipped} 个重复引用或超出上限", { skipped: merged.skipped }) : "";
    store.setNotice(t("已添加 {added} 个文件/目录引用，仅会发送路径{ignored}", { added: merged.added, ignored }));
  } else {
    store.setNotice(incoming.length > 0 ? t("这些路径已经引用，未重复添加") : t("未能获取本地文件或目录路径"));
  }
  render();
  elements.composerInput.focus();
}

function hasDraggedFiles(transfer: DataTransfer | null): boolean {
  if (!transfer) return false;
  return Array.from(transfer.types).includes("Files") || Array.from(transfer.items).some((item) => item.kind === "file");
}

function setComposerDropActive(active: boolean): void {
  elements.composerForm.dataset["dropActive"] = String(active);
  elements.composerDropOverlay.hidden = !active;
}

function droppedComposerFileReferences(transfer: DataTransfer | null): ComposerFileReference[] {
  if (!transfer) return [];
  const references = new Map<string, ComposerFileReference>();
  const add = (file: File | null, kind: ComposerFileReferenceKind): void => {
    if (!file) return;
    try {
      const reference = composerFileReference(window.pspore.getPathForFile(file), kind);
      if (reference && !references.has(reference.path)) references.set(reference.path, reference);
    } catch {
      // Browser-created Files have no operating-system path and are not valid references.
    }
  };

  for (const item of Array.from(transfer.items)) {
    if (item.kind !== "file") continue;
    let kind: ComposerFileReferenceKind = "file";
    try {
      if (item.webkitGetAsEntry()?.isDirectory) kind = "directory";
    } catch {
      // The path remains usable even when Chromium cannot expose entry metadata.
    }
    add(item.getAsFile(), kind);
  }
  for (const file of Array.from(transfer.files)) add(file, "file");
  return [...references.values()];
}

function renderComposerFileReferences(): void {
  const nodes = composerFileReferences.map((reference) => {
    const item = element("div", "composer-reference");
    item.setAttribute("role", "listitem");
    item.setAttribute("aria-label", `${reference.kind === "directory" ? t("目录") : t("文件")} ${reference.path}`);
    item.dataset["kind"] = reference.kind;
    const kind = element("span", "composer-reference-kind");
    kind.textContent = reference.kind === "directory" ? t("目录") : t("文件");
    const path = element("span", "composer-reference-path");
    path.textContent = composerFileReferenceName(reference.path);
    path.title = reference.path;
    const remove = element("button", "composer-reference-remove") as HTMLButtonElement;
    remove.type = "button";
    remove.textContent = "×";
    remove.title = t("移除引用");
    remove.setAttribute("aria-label", t("移除引用 {value}", { value: composerFileReferenceName(reference.path) }));
    remove.addEventListener("click", () => {
      composerFileReferences = composerFileReferences.filter((candidate) => candidate.path !== reference.path);
      renderComposerFileReferences();
      elements.composerInput.focus();
    });
    item.append(kind, path, remove);
    return item;
  });
  const added = nodes.length > lastReferenceCount;
  lastReferenceCount = nodes.length;
  elements.composerReferences.replaceChildren(...nodes);
  elements.composerReferences.hidden = nodes.length === 0;
  if (added) popChips(nodes);
}

/**
 * Re-lays the transcript out after the window changed size.
 *
 * The transcript is a variable-height virtual list, and every height in its index
 * was measured at the previous width. A resize invalidates all of them at once:
 * messages rewrap, so the spacers keep reserving space for a layout that no
 * longer exists and the conversation stops tracking the window. Nothing else
 * re-rendered on resize either — `syncResponsivePanels` returns early while the
 * breakpoint is unchanged, so dragging a window within one band redrew nothing.
 *
 * Debounced because a drag emits a resize per frame, and re-measuring the whole
 * transcript on each one would fight the drag.
 */
let resizeReflowTimer: number | undefined;
function scheduleResizeReflow(): void {
  if (resizeReflowTimer !== undefined) window.clearTimeout(resizeReflowTimer);
  resizeReflowTimer = window.setTimeout(() => {
    resizeReflowTimer = undefined;
    // Dropping the index rather than re-measuring what is on screen: the items
    // outside the viewport rewrapped too, and their stale heights are what put
    // the scroll extent wrong. `messageSource` is cleared with it because the
    // render only re-syncs the index when the messages themselves changed, and a
    // fresh index that is never synced holds no items at all.
    transcriptState.heights = new VirtualHeightIndex(180);
    transcriptState.messageSource = undefined;
    render();
  }, RESIZE_REFLOW_MS);
}

/** Long enough that a drag settles first, short enough to feel immediate. */
const RESIZE_REFLOW_MS = 120;

function syncResponsivePanels(force: boolean): void {
  // Start with the conversation even on a wide screen. Open the inspector on demand.
  const width = window.innerWidth;
  const nextMode = width <= 1_160 ? "narrow" : width <= 1_320 ? "compact" : "wide";
  if (!force && nextMode === responsiveMode) return;
  responsiveMode = nextMode;
  setPanelState("navigation", nextMode !== "narrow");
  setPanelState("inspector", false);
}

function setPanelState(panel: "navigation" | "inspector", open: boolean): void {
  document.documentElement.dataset[panel] = open ? "open" : "closed";
  const button = panel === "navigation" ? elements.navigationToggle : elements.inspectorToggle;
  button.setAttribute("aria-expanded", String(open));
  const label = panel === "navigation"
    ? open ? t("收起会话栏") : t("展开会话栏")
    : open ? t("收起检查器") : t("展开检查器");
  button.setAttribute("aria-label", label);
  button.title = label;
  if (initialized) scheduleResizeReflow();
}

function selectInspectorTab(selected: InspectorTab): void {
  for (const tab of elements.inspectorTabs) {
    const active = tab.dataset["inspectorTab"] === selected;
    tab.classList.toggle("selected", active);
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
  }
  for (const view of elements.inspectorViews) {
    const active = view.dataset["inspectorPanel"] === selected;
    const becameVisible = active && view.hidden;
    view.hidden = !active;
    if (becameVisible) revealPanel(view);
  }
}

/** The conversation whose context window setting applies to the selected view. */
function contextWindowOwner(snapshot: DesktopStoreSnapshot): string {
  return selectedAgent(snapshot)?.rootId ?? snapshot.selectedSessionId;
}

/** Native range ticks attract the pointer without restricting keyboard steps. */
const CONTEXT_WINDOW_STEP = 1_000;
const CONTEXT_WINDOW_TICKS = [
  50_000, 64_000, 100_000, 128_000, 160_000, 200_000, 256_000, 400_000, 500_000,
  800_000, 1_000_000, 1_500_000, 2_000_000, 3_000_000, 4_000_000, 6_000_000, 8_000_000,
];

interface ContextWindowCeiling {
  tokens: number;
  follows: "settings" | "model";
}

/**
 * The slider's far right, which stores no cap. Automatic compaction starts at
 * the trigger set in settings, so a cap above it would not compact any sooner:
 * the slider ends there, or at the model's own window when that is smaller or
 * automatic compaction is off.
 */
function contextWindowCeiling(context: NonNullable<SessionView["context"]>): ContextWindowCeiling {
  // Without modelWindow the effective window is the model's own: there is no cap, or the cap is not below it.
  const modelWindow = context.modelWindow ?? context.window;
  const trigger = context.configuredTriggerTokens;
  return trigger !== undefined && trigger < modelWindow
    ? { tokens: trigger, follows: "settings" }
    : { tokens: modelWindow, follows: "model" };
}

/**
 * Retain exact bounds and any non-round cap set elsewhere. Only the last
 * position clears the cap, even when the ceiling isn't a multiple of 1k.
 */
function contextWindowStops(ceiling: number, current: number | undefined): number[] {
  if (ceiling <= MIN_SESSION_CONTEXT_WINDOW) return [ceiling];
  const stops = [MIN_SESSION_CONTEXT_WINDOW];
  const first = Math.ceil(MIN_SESSION_CONTEXT_WINDOW / CONTEXT_WINDOW_STEP) * CONTEXT_WINDOW_STEP;
  for (let tokens = first; tokens < ceiling && tokens <= MAX_SESSION_CONTEXT_WINDOW; tokens += CONTEXT_WINDOW_STEP) {
    stops.push(tokens);
  }
  if (current !== undefined && current > MIN_SESSION_CONTEXT_WINDOW && current < ceiling && current % CONTEXT_WINDOW_STEP !== 0) {
    stops.push(current);
    stops.sort((left, right) => left - right);
  }
  stops.push(ceiling);
  return stops;
}

function formatWindow(tokens: number): string {
  if (tokens % CONTEXT_WINDOW_STEP !== 0) return tokens.toLocaleString();
  return tokens < 1_000_000 ? formatTokens(tokens) : `${tokens / 1_000_000}M`;
}

function renderContextWindowChip(snapshot: DesktopStoreSnapshot): void {
  const chip = elements.contextWindowButton;
  const spawn = elements.sessionSpawnButton;
  const ownerId = contextWindowOwner(snapshot);
  const session = snapshot.kernel.sessions[snapshot.selectedSessionId];
  const owner = snapshot.kernel.sessions[ownerId]?.rootSession;
  const connected = snapshot.stableConnection.phase === "connected";
  spawn.hidden = !owner;
  if (owner) {
    spawn.disabled = !connected;
    const name = rootSessionName(owner) ?? shortId(ownerId);
    const label = t("在「{name}」下新建子 Agent", { name });
    if (spawn.title !== label) {
      spawn.title = label;
      spawn.setAttribute("aria-label", label);
    }
  }
  const context = session?.context;
  chip.hidden = !context || !owner;
  if (!context || !owner) {
    if (!elements.contextWindowPopover.hidden) closeContextWindow(false);
    return;
  }
  const capped = owner.contextWindow !== undefined;
  const label = t("窗口 {tokens}", { tokens: formatWindow(context.window) });
  if (chip.textContent !== label) chip.textContent = label;
  chip.classList.toggle("capped", capped);
  chip.disabled = !connected;
  chip.title = capped
    ? t("上下文窗口上限 {window} tokens（模型 {model}）；点击调整", {
      window: context.window.toLocaleString(),
      model: (context.modelWindow ?? context.window).toLocaleString(),
    })
    : t("上下文窗口跟随模型：{window} tokens；点击设置本会话上限", { window: context.window.toLocaleString() });
  chip.setAttribute("aria-label", chip.title);
  const target = contextWindowTarget;
  if (elements.contextWindowPopover.hidden || !target) return;
  if (target.sessionId !== ownerId || !connected) {
    closeContextWindow(false);
  } else if (target.awaiting) {
    if (owner.contextWindow === target.awaiting.tokens) {
      target.shown = owner.contextWindow;
      delete target.awaiting;
    }
  } else if (!contextWindowSaving && !contextWindowPending
    && (owner.contextWindow !== target.shown || contextWindowCeiling(context).tokens !== target.stops.at(-1))) {
    // The cap or the compaction trigger was changed elsewhere: show what applies now.
    fillContextWindow(snapshot);
  }
}

function openContextWindow(): void {
  if (!fillContextWindow(store.snapshot())) return;
  elements.contextWindowError.hidden = true;
  elements.contextWindowPopover.hidden = false;
  elements.contextWindowButton.setAttribute("aria-expanded", "true");
  elements.contextWindowSlider.focus();
}

/** Points the popover at the selected conversation's stored setting. */
function fillContextWindow(snapshot: DesktopStoreSnapshot): boolean {
  const ownerId = contextWindowOwner(snapshot);
  const root = snapshot.kernel.sessions[ownerId]?.rootSession;
  const context = snapshot.kernel.sessions[snapshot.selectedSessionId]?.context;
  if (!root || !context) return false;
  const ceiling = contextWindowCeiling(context);
  const stops = contextWindowStops(ceiling.tokens, root.contextWindow);
  contextWindowTarget = { sessionId: ownerId, stops, follows: ceiling.follows, shown: root.contextWindow };
  const slider = elements.contextWindowSlider;
  slider.max = String(stops.length - 1);
  elements.contextWindowTicks.replaceChildren(...CONTEXT_WINDOW_TICKS
    .filter((tokens) => tokens < ceiling.tokens)
    .map((tokens) => new Option(formatWindow(tokens), String(stops.indexOf(tokens)))));
  const stored = root.contextWindow === undefined ? -1 : stops.indexOf(root.contextWindow);
  slider.value = String(stored < 0 ? stops.length - 1 : stored);
  slider.disabled = stops.length < 2;
  elements.contextWindowMinLabel.textContent = formatWindow(stops[0] ?? ceiling.tokens);
  elements.contextWindowMaxLabel.textContent = followLabel(ceiling.follows, formatWindow(ceiling.tokens));
  const name = rootSessionName(root) ?? shortId(ownerId);
  const tokens = ceiling.tokens.toLocaleString();
  const settings = ceiling.follows === "settings";
  const parts = [
    stops.length < 2
      ? settings
        ? t("设置里的自动压缩触发窗口是 {tokens} tokens，已经不能再调小。", { tokens })
        : t("模型窗口 {tokens} tokens，已经不能再调小。", { tokens })
      : settings
        ? t("松开滑块即生效，也可用方向键微调。最右端跟随设置里的自动压缩触发窗口（{tokens} tokens）。", { tokens })
        : t("松开滑块即生效，也可用方向键微调。最右端跟随模型（{tokens} tokens）。", { tokens }),
    // A cap stored above the ceiling (the CLI takes any integer) sits at the far right without being it.
    root.contextWindow !== undefined && root.contextWindow > ceiling.tokens
      ? t("当前上限 {tokens} tokens 高于这里的最大值，拖动后会被替换。", { tokens: root.contextWindow.toLocaleString() })
      : "",
    t("上限决定上下文用量显示和自动压缩时机。"),
    selectedAgent(snapshot) ? t("子任务沿用父会话「{name}」的设置。", { name }) : t("本会话的子任务也沿用此设置。"),
  ];
  elements.contextWindowHint.textContent = parts.join("");
  showContextWindowStop();
  return true;
}

/** The slider's position, as a cap or `null` for the model's own window. */
function contextWindowAtSlider(): number | null | undefined {
  const target = contextWindowTarget;
  if (!target) return undefined;
  const index = Number(elements.contextWindowSlider.value);
  const tokens = target.stops[index];
  if (tokens === undefined) return undefined;
  return index === target.stops.length - 1 ? null : tokens;
}

function showContextWindowStop(): void {
  const target = contextWindowTarget;
  const tokens = contextWindowAtSlider();
  if (!target || tokens === undefined) return;
  const shown = tokens ?? target.stops.at(-1) ?? 0;
  const text = tokens === null ? followLabel(target.follows, formatWindow(shown)) : formatWindow(shown);
  elements.contextWindowValue.textContent = text;
  elements.contextWindowValue.classList.toggle("capped", tokens !== null);
  elements.contextWindowSlider.setAttribute("aria-valuetext", tokens === null
    ? target.follows === "settings"
      ? t("跟随设置，{tokens} tokens", { tokens: shown.toLocaleString() })
      : t("跟随模型，{tokens} tokens", { tokens: shown.toLocaleString() })
    : t("{tokens} tokens", { tokens: shown.toLocaleString() }));
}

/** The far right's label: the ceiling and what it follows. */
function followLabel(follows: ContextWindowCeiling["follows"], tokens: string): string {
  return follows === "settings" ? t("{tokens} · 跟随设置", { tokens }) : t("{tokens} · 跟随模型", { tokens });
}

/**
 * A release (or a key press) settles the slider. Arrow keys fire one change per
 * step, so the save waits for the position to rest before it is sent.
 */
function queueContextWindow(): void {
  const tokens = contextWindowAtSlider();
  if (tokens === undefined) return;
  if (contextWindowPending?.timer !== undefined) window.clearTimeout(contextWindowPending.timer);
  contextWindowPending = { tokens, timer: window.setTimeout(flushContextWindow, 260) };
}

function flushContextWindow(): void {
  const pending = contextWindowPending;
  if (!pending) return;
  if (pending.timer !== undefined) window.clearTimeout(pending.timer);
  // A save already in flight sends this one when it finishes.
  if (contextWindowSaving) {
    contextWindowPending = { tokens: pending.tokens, timer: undefined };
    return;
  }
  contextWindowPending = undefined;
  void saveContextWindow(pending.tokens);
}

async function saveContextWindow(tokens: number | null): Promise<void> {
  const target = contextWindowTarget;
  if (!target || tokens === ((target.awaiting ? target.awaiting.tokens : target.shown) ?? null)) return;
  const error = elements.contextWindowError;
  error.hidden = true;
  contextWindowSaving = true;
  try {
    await dispatchAcrossReconnect({ action: "session.context-window", sessionId: target.sessionId, tokens });
    target.awaiting = { tokens: tokens ?? undefined };
  } catch (failure) {
    error.textContent = commandErrorMessage(failure);
    error.hidden = false;
    if (!elements.contextWindowPopover.hidden && !contextWindowPending) fillContextWindow(store.snapshot());
  } finally {
    contextWindowSaving = false;
    if (contextWindowPending) flushContextWindow();
    else render();
  }
}

/** Closes the popover; a position still settling is saved rather than lost. */
function closeContextWindow(restoreFocus: boolean): void {
  if (elements.contextWindowPopover.hidden) return;
  flushContextWindow();
  elements.contextWindowPopover.hidden = true;
  elements.contextWindowButton.setAttribute("aria-expanded", "false");
  if (restoreFocus) elements.contextWindowButton.focus();
}

/** Opens the new-child form for one conversation; the child is created under it. */
function openAgentCompose(sessionId: string): void {
  const root = store.snapshot().kernel.sessions[sessionId]?.rootSession;
  const dialog = elements.agentComposeDialog;
  if (!root || dialog.open) return;
  composingParentId = sessionId;
  const name = rootSessionName(root) ?? shortId(sessionId);
  elements.agentComposeParent.textContent = t("父会话：{name}", { name });
  elements.agentComposeParent.dataset["name"] = name;
  elements.agentComposeError.hidden = true;
  dialog.showModal();
  elements.spawnObjective.focus();
}

async function submitAgentCompose(): Promise<void> {
  const { agentComposeDialog: dialog, agentComposeSubmit: submit, agentComposeCancel: cancel,
    agentComposeError: error, spawnObjective: input } = elements;
  const parentId = composingParentId;
  const objective = input.value.trim();
  if (!dialog.open || !parentId || submit.disabled) return;
  if (!objective) {
    error.textContent = t("输入任务目标");
    error.hidden = false;
    input.focus();
    return;
  }
  error.hidden = true;
  submit.disabled = cancel.disabled = input.readOnly = true;
  try {
    await dispatchAcrossReconnect({ action: "agent.spawn", objective, parentId });
    input.value = "";
    dialog.close();
    // Refresh quietly so the confirmation stays the visible notice.
    await refreshSideData(false);
    store.setNotice(t("已在「{name}」下启动子 Agent", { name: elements.agentComposeParent.dataset["name"] ?? parentId }));
  } catch (failure) {
    error.textContent = commandErrorMessage(failure);
    error.hidden = false;
    input.focus();
  } finally {
    submit.disabled = cancel.disabled = input.readOnly = false;
    render();
  }
}

async function openSettings(): Promise<void> {
  if (!elements.approvalOverlay.hidden) return;
  settingsOpen = true;
  elements.settingsOverlay.hidden = false;
  showOverlayMotion(elements.settingsOverlay, elements.settingsDialog);
  elements.settingsStatus.textContent = t("读取设置中…");
  elements.settingsSave.disabled = true;
  updateAppInert();
  requestAnimationFrame(() => elements.settingsClose.focus());
  try {
    const [settings, indexing] = await Promise.all([
      window.pspore.getSettings(),
      window.pspore.getIndexing(),
    ]);
    populateSettings(settings);
    populateIndexingSettings(indexing);
    elements.settingsStatus.textContent = settingsStatus(settings);
    elements.settingsSave.disabled = false;
  } catch (error) {
    elements.settingsStatus.textContent = t("读取失败：{message}", { message: toError(error).message });
  }
}

function populateIndexingSettings(indexing: DesktopIndexingSettings): void {
  elements.settingsIndexingEnabled.checked = indexing.enabled;
  elements.settingsIndexingInterval.value = String(indexing.intervalMinutes);
  elements.settingsIndexingExt.value = indexing.extensions.join(",");
  indexingDirectories = [...indexing.directories];
  renderIndexingDirectories();
  elements.settingsIndexingNote.textContent = indexingSettingsNote(indexing);
}

/**
 * Says in the settings panel itself why a ticked checkbox may still not index
 * anything, so it agrees with what the status panel reports.
 */
function indexingSettingsNote(indexing: DesktopIndexingSettings): string {
  const notes = [
    indexing.indexerAvailable
      ? t("索引程序：{indexerPath}", { indexerPath: indexing.indexerPath })
      : t("本次发行版未包含索引程序（{indexerPath}），启用后会报告不可用。", { indexerPath: indexing.indexerPath }),
  ];
  if (indexing.enabled && indexing.directories.length === 0) {
    notes.push(t("已启用，但还没有选择目录，索引不会运行。"));
  }
  return notes.join(" ");
}

function renderIndexingDirectories(): void {
  elements.settingsIndexingList.replaceChildren(...indexingDirectories.map((directory) => {
    const row = element("div", "indexing-dir");
    row.setAttribute("role", "listitem");
    const path = element("code");
    path.textContent = directory;
    const remove = element("button", "quiet-text-button") as HTMLButtonElement;
    remove.type = "button";
    remove.textContent = t("移除");
    remove.setAttribute("aria-label", t("移除索引目录 {directory}", { directory }));
    remove.addEventListener("click", () => {
      const index = indexingDirectories.indexOf(directory);
      if (index === -1) return;
      indexingDirectories = indexingDirectories.filter((candidate) => candidate !== directory);
      renderIndexingDirectories();
      const removeButtons = elements.settingsIndexingList.querySelectorAll<HTMLButtonElement>("button");
      const focusTarget = removeButtons[index] ?? removeButtons[index - 1] ?? elements.settingsIndexingAdd;
      focusTarget.focus();
    });
    row.append(path, remove);
    return row;
  }));
}

async function addIndexingDirectory(): Promise<void> {
  // The renderer has no filesystem access, so the absolute path can only come
  // from the main process's native chooser.
  const directory = await window.pspore.pickIndexDirectory();
  if (!directory || indexingDirectories.includes(directory)) return;
  indexingDirectories = [...indexingDirectories, directory].sort();
  renderIndexingDirectories();
  popChips(Array.from(elements.settingsIndexingList.children));
}

function populateSettings(settings: DesktopLlmSettings): void {
  elements.settingsProvider.value = settings.provider;
  elements.settingsModel.value = settings.model;
  elements.settingsBaseUrl.value = settings.baseUrl;
  elements.settingsApi.value = settings.api;
  elements.settingsThinking.value = settings.thinking;
  elements.settingsPermissionMode.value = settings.permissionMode;
  elements.settingsAutoCompaction.checked = settings.autoCompactionEnabled;
  elements.settingsCompactionTrigger.value = String(settings.autoCompactionTriggerTokens);
  elements.settingsCompactionReserve.value = String(settings.autoCompactionReserveTokens);
  elements.settingsCompactionKeepRecent.value = String(settings.autoCompactionKeepRecentTokens);
  populateSettingsPaths(settings);
  configurePermissionFields();
  configureProviderFields(false);
  resetSecretField(elements.settingsApiKey, elements.settingsKeyReveal, elements.settingsClearKey, settings.hasApiKey, "API Key");
  resetSecretField(elements.settingsCookie, elements.settingsCookieReveal, elements.settingsClearCookie, settings.hasCookie, "Cookie");
  renderCustomHeaders(settings.customHeaders);
}

/**
 * One row per extra header. A stored value is never sent back here, so the row
 * says it exists and leaves the field blank: typing replaces it, leaving it
 * alone keeps it, and removing the row deletes both the header and its file.
 */
function renderCustomHeaders(headers: readonly DesktopLlmSettings["customHeaders"][number][]): void {
  elements.settingsHeaderList.replaceChildren();
  for (const header of headers) addCustomHeaderRow(header.name, header.hasValue);
}

function addCustomHeaderRow(name: string, hasValue: boolean): void {
  const row = element("div", "settings-header-row");
  const nameField = document.createElement("input");
  nameField.type = "text";
  nameField.className = "settings-header-name";
  nameField.value = name;
  nameField.maxLength = 63;
  nameField.placeholder = "X-Example";
  nameField.spellcheck = false;
  nameField.setAttribute("aria-label", t("请求头名称"));
  const valueField = document.createElement("input");
  valueField.type = "password";
  valueField.className = "settings-header-value";
  valueField.maxLength = 4_096;
  valueField.autocomplete = "new-password";
  valueField.spellcheck = false;
  valueField.placeholder = hasValue ? t("已配置，留空保留") : t("值");
  valueField.dataset["stored"] = hasValue ? "true" : "false";
  valueField.setAttribute("aria-label", t("请求头值"));
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "quiet-text-button";
  remove.textContent = t("移除");
  remove.addEventListener("click", () => row.remove());
  row.append(nameField, valueField, remove);
  elements.settingsHeaderList.append(row);
  if (!hasValue) nameField.focus();
}

function collectCustomHeaders(): Array<{ name: string; value?: string }> {
  const headers: Array<{ name: string; value?: string }> = [];
  for (const row of Array.from(elements.settingsHeaderList.querySelectorAll<HTMLElement>(".settings-header-row"))) {
    const name = row.querySelector<HTMLInputElement>(".settings-header-name")?.value.trim() ?? "";
    const field = row.querySelector<HTMLInputElement>(".settings-header-value");
    if (!name) continue;
    const value = field?.value ?? "";
    // A renamed row has no stored value under its new name, so it must carry one.
    if (value) headers.push({ name, value });
    else headers.push({ name });
  }
  return headers;
}

/**
 * Secrets stay in files outside `config.json`, so the panel shows exactly where
 * each one is read from. Only the path is ever rendered — never the value.
 */
function populateSettingsPaths(settings: DesktopLlmSettings): void {
  elements.settingsConfigPath.textContent = settings.configPath;
  elements.settingsModelsPath.textContent = settings.modelsPath;
  elements.settingsApiKeyPath.textContent = settings.apiKeyPath;
  elements.settingsCookiePath.textContent = settings.cookiePath;
  elements.settingsApiKeyState.textContent = settings.hasApiKey ? t("已配置") : t("未配置");
  elements.settingsApiKeyState.dataset["state"] = settings.hasApiKey ? "present" : "absent";
  elements.settingsCookieState.textContent = settings.hasCookie ? t("已配置") : t("未配置");
  elements.settingsCookieState.dataset["state"] = settings.hasCookie ? "present" : "absent";
}

function bindPathCopy(button: HTMLButtonElement, source: HTMLElement): void {
  button.addEventListener("click", () => {
    const path = source.textContent ?? "";
    if (!path || path === "—") return;
    void navigator.clipboard.writeText(path).then(
      () => flashButtonLabel(button, t("已复制")),
      () => flashButtonLabel(button, t("复制失败")),
    );
  });
}

function flashButtonLabel(button: HTMLButtonElement, label: string): void {
  const original = button.dataset["label"] ?? button.textContent ?? "";
  button.dataset["label"] = original;
  button.textContent = label;
  nudgeElement(button);
  window.setTimeout(() => {
    button.textContent = button.dataset["label"] ?? original;
  }, 1_400);
}

async function saveSettings(): Promise<void> {
  if (savingSettings) return;
  const update: DesktopLlmSettingsUpdate = {
    provider: elements.settingsProvider.value as ProviderOption,
    model: elements.settingsModel.value.trim(),
    baseUrl: elements.settingsBaseUrl.value.trim(),
    api: elements.settingsApi.value as DesktopLlmSettingsUpdate["api"],
    thinking: elements.settingsThinking.value as DesktopLlmSettingsUpdate["thinking"],
    customModel: elements.settingsProvider.value === "custom-openai",
    permissionMode: elements.settingsPermissionMode.value as DesktopLlmSettingsUpdate["permissionMode"],
    autoCompactionEnabled: elements.settingsAutoCompaction.checked,
    autoCompactionTriggerTokens: elements.settingsCompactionTrigger.valueAsNumber,
    autoCompactionReserveTokens: elements.settingsCompactionReserve.valueAsNumber,
    autoCompactionKeepRecentTokens: elements.settingsCompactionKeepRecent.valueAsNumber,
    ...(elements.settingsApiKey.value ? { apiKey: elements.settingsApiKey.value } : {}),
    ...(elements.settingsCookie.value ? { cookie: elements.settingsCookie.value } : {}),
    customHeaders: collectCustomHeaders(),
    clearApiKey: elements.settingsClearKey.checked,
    clearCookie: elements.settingsClearCookie.checked,
  };
  savingSettings = true;
  elements.settingsSave.disabled = true;
  elements.settingsCancel.disabled = true;
  elements.settingsClose.disabled = true;
  elements.settingsStatus.textContent = t("正在验证并保存设置…");
  try {
    const result = await window.pspore.saveSettings(update, {
      enabled: elements.settingsIndexingEnabled.checked,
      directories: [...indexingDirectories],
      intervalMinutes: elements.settingsIndexingInterval.valueAsNumber,
      extensions: elements.settingsIndexingExt.value.split(",").map((value) => value.trim()).filter(Boolean),
    });
    populateSettings(result.settings);
    if (result.indexing) populateIndexingSettings(result.indexing);
    elements.settingsStatus.textContent = result.message;
  } catch (error) {
    elements.settingsStatus.textContent = t("保存失败：{message}", { message: toError(error).message });
  } finally {
    savingSettings = false;
    elements.settingsSave.disabled = false;
    elements.settingsCancel.disabled = false;
    elements.settingsClose.disabled = false;
    // Disabling the button during a mouse submit moves focus out of the
    // dialog. Return it so Escape and the dialog's Tab handling work again.
    if (settingsOpen && !elements.settingsDialog.contains(document.activeElement)) elements.settingsSave.focus();
  }
}

const PERMISSION_MODE_HELP: Partial<Record<DesktopLlmSettingsUpdate["permissionMode"], string>> = {
  ask_risky: t("越界操作会先弹出批准请求。"),
  ask_all: t("所有写入、执行与外部副作用类工具都会先请求批准。"),
  allow_all: t("所有工具立即执行，不再产生批准请求。"),
  deny: t("所有受控工具都会被直接拒绝，只保留纯读取能力。"),
};

function configurePermissionFields(): void {
  const mode = elements.settingsPermissionMode.value as DesktopLlmSettingsUpdate["permissionMode"];
  elements.settingsPermissionWarning.hidden = mode !== "allow_all";
  elements.settingsPermissionHelp.textContent = PERMISSION_MODE_HELP[mode] ?? PERMISSION_MODE_HELP["ask_risky"] ?? "";
}

function configureProviderFields(resetModel: boolean): void {
  const provider = elements.settingsProvider.value as ProviderOption;
  const custom = provider === "custom-openai";
  if (resetModel) elements.settingsModel.value = defaultModelFor(provider);
  elements.settingsBaseUrl.disabled = !custom;
  elements.settingsBaseUrl.required = custom;
  elements.settingsApi.disabled = !custom;
  if (custom) {
    if (elements.settingsApi.value === "provider-default") elements.settingsApi.value = "openai-completions";
    elements.settingsProviderHelp.textContent = t("使用 OpenAI 兼容接口；必须填写 Base URL，并选择 Chat Completions 或 Responses。");
    elements.settingsBaseUrl.placeholder = t("例如 https://gateway.example.com/v1");
  } else {
    elements.settingsBaseUrl.value = "";
    elements.settingsApi.value = "provider-default";
    elements.settingsProviderHelp.textContent = provider === "deepseek"
      ? t("使用 DeepSeek 内置模型目录与默认接口。")
      : t("使用 OpenAI 内置模型目录与默认接口。");
    elements.settingsBaseUrl.placeholder = t("选择“自定义 OpenAI”后配置");
  }
}

function closeSettings(restoreFocus = true): void {
  if (!settingsOpen || savingSettings) return;
  settingsOpen = false;
  elements.settingsApiKey.value = "";
  elements.settingsApiKey.type = "password";
  elements.settingsCookie.value = "";
  elements.settingsCookie.type = "password";
  updateAppInert();
  hideOverlayMotion(elements.settingsOverlay, elements.settingsDialog, () => {
    if (!settingsOpen) elements.settingsOverlay.hidden = true;
  });
  if (restoreFocus) requestAnimationFrame(() => elements.settingsButton.focus());
}

function updateAppInert(): void {
  const inert = settingsOpen || !elements.approvalOverlay.hidden;
  elements.appShell.inert = inert;
  if (inert) elements.appShell.setAttribute("aria-hidden", "true");
  else elements.appShell.removeAttribute("aria-hidden");
}

function trapDialogFocus(event: KeyboardEvent, container: HTMLElement): void {
  if (event.key !== "Tab") return;
  const focusable = Array.from(container.querySelectorAll<HTMLElement>(
    "button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1'])",
  )).filter((candidate) => candidate.offsetParent !== null);
  const first = focusable[0];
  const last = focusable.at(-1);
  if (!first || !last) return;
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

async function submitComposer(): Promise<void> {
  if (submittingDraft || changingLanguage) return;
  const draft = elements.composerInput.value;
  const fileReferences = composerFileReferences;
  let text: string;
  try {
    text = composeMessageWithFileReferences(draft, fileReferences);
  } catch (error) {
    store.setNotice(toError(error).message);
    render();
    return;
  }
  if (!text) return;
  const snapshot = store.snapshot();
  const target = restoredComposerTarget ? composerTarget(snapshot) : undefined;
  const child = selectedAgent(snapshot);
  if (child && terminalAgentStatus(child.status)) {
    store.setNotice(t("子任务已结束，这里只能查看；可以回到父会话继续。"));
    render();
    return;
  }
  if (!canSendDraft(snapshot)) {
    store.setNotice(t("草稿已保留。本地助手连接后即可发送。"));
    render();
    return;
  }
  nudgeElement(elements.send);
  const intent = conversationIntent(
    snapshot.kernel,
    snapshot.selectedSessionId,
    text,
    "auto",
  );
  let command: DesktopCommand;
  if (intent.target === "agent") {
    command = {
      action: "agent.send",
      agentId: intent.agentId,
      message: intent.text,
      mode: intent.mode,
    };
  } else {
    command = { action: "prompt", text: intent.text, sessionId: intent.sessionId };
  }
  submittingDraft = true;
  try {
    await perform(t("发送到 {value}", { value: intent.target === "agent" ? intent.agentId : shortId(intent.sessionId) }), command, () => {
      if (elements.composerInput.value !== draft || composerFileReferences !== fileReferences) return;
      restoredComposerTarget = undefined;
      elements.composerInput.value = "";
      composerFileReferences = [];
      renderComposerFileReferences();
      elements.composerInput.focus();
    }, target ? () => {
      const current = store.snapshot();
      return current.selectedSessionId === target.sessionId && canRestoreComposerTarget(current, target);
    } : undefined);
  } finally {
    submittingDraft = false;
    elements.send.disabled = !canSendDraft(store.snapshot());
    elements.languageToggle.disabled = false;
  }
}

function canSendDraft(snapshot: DesktopStoreSnapshot): boolean {
  const { connection, kernel } = snapshot;
  return connection.phase === "connected" && connection.instanceId !== undefined
    && connection.instanceId === kernel.daemon.instanceId;
}

async function perform(
  pendingNotice: string,
  command: DesktopCommand,
  onSuccess?: (result: unknown) => void | Promise<void>,
  canRetry?: () => boolean,
): Promise<void> {
  store.setNotice(t("正在{pendingNotice}…", { pendingNotice }));
  render();
  try {
    const result = await dispatchAcrossReconnect(command, canRetry);
    store.setNotice(t("{pendingNotice}：完成", { pendingNotice }));
    await onSuccess?.(result);
  } catch (error) {
    store.setNotice(t("{pendingNotice}失败：{message}", { pendingNotice, message: commandErrorMessage(error) }));
  }
  render();
}

/** Electron prefixes errors thrown by an IPC handler; the user only needs the cause. */
function commandErrorMessage(error: unknown): string {
  return toError(error).message.replace(/^Error invoking remote method '[^']*': (?:[A-Za-z]*Error: )?/, "");
}

/**
 * The shell keeps its controls enabled through a short reconnect, so a command
 * issued in that window must not simply fail. Only the "not connected" error is
 * retried: the bridge raises it before writing anything to the socket, so the
 * retry cannot duplicate a command the daemon already ran.
 */
async function dispatchAcrossReconnect(command: DesktopCommand, canRetry?: () => boolean): Promise<unknown> {
  try {
    return await window.pspore.dispatch(command);
  } catch (error) {
    const message = toError(error).message;
    if (!message.includes(DAEMON_NOT_CONNECTED_MESSAGE) || !store.snapshot().reconnecting) throw error;
    store.setNotice(t("守护进程正在重连，命令将在连接恢复后发送…"));
    render();
    if (!(await waitForConnection()) || canRetry?.() === false) throw error;
    return window.pspore.dispatch(command);
  }
}

function waitForConnection(): Promise<boolean> {
  return new Promise((resolve) => {
    const deadline = Date.now() + CONNECTION_SETTLE_MS;
    const poll = (): void => {
      if (store.snapshot().connection.phase === "connected") resolve(true);
      else if (Date.now() >= deadline) resolve(false);
      else window.setTimeout(poll, 100);
    };
    poll();
  });
}

function refreshSideDataInBackground(): void {
  void refreshSideData(false).catch((error) => console.error("Desktop list refresh failed", error));
}

async function refreshJobs(): Promise<void> {
  const connection = store.snapshot().connection;
  if (connection.phase !== "connected") return;
  const request = ++jobsRequest;
  const result = await window.pspore.dispatch({ action: "jobs.list" });
  const current = store.snapshot().connection;
  if (request !== jobsRequest || current.phase !== "connected" || current.instanceId !== connection.instanceId) return;
  if (Array.isArray(result)) {
    jobs = result.filter(isJobDefinition);
    scheduleRender();
  }
}

async function refreshSideData(announce = true): Promise<void> {
  const request = ++sideDataRequest;
  const snapshot = store.snapshot();
  if (snapshot.stableConnection.phase !== "connected") {
    if (announce) {
      store.setNotice(t("守护进程离线；重连后会自动刷新列表"));
      render();
    }
    return;
  }
  const notice = announce ? t("正在刷新计划任务与受信资源…") : snapshot.notice;
  if (announce) {
    store.setNotice(notice);
    render();
  }
  const commands: DesktopCommand[] = [
    { action: "resources.list" },
    { action: "agents.list" },
    { action: "mcp.servers" },
    { action: "tools.list" },
    { action: "skills.catalog" },
  ];
  const results = await Promise.allSettled([refreshJobs(), ...commands.map(async (command) => window.pspore.dispatch(command))]);
  const current = store.snapshot();
  if (request !== sideDataRequest || current.connection.phase !== "connected"
    || current.connection.instanceId !== snapshot.stableConnection.instanceId) return;
  const toolResult = results[4];
  if (toolResult?.status === "fulfilled" && Array.isArray(toolResult.value)) {
    builtinTools = toolResult.value.filter(isBuiltinTool);
  }
  const skillResult = results[5];
  if (skillResult?.status === "fulfilled" && Array.isArray(skillResult.value)) {
    skillCatalog = skillResult.value.filter(isSkillCatalogEntry);
  }
  const resourceResult = results[1];
  if (resourceResult?.status === "fulfilled" && Array.isArray(resourceResult.value)) {
    resources = resourceResult.value.filter(isResourceEntry);
  }
  const failures = results.filter((result) => result.status === "rejected");
  if (current.notice === notice && (announce || failures.length > 0)) {
    store.setNotice(failures.length ? t("有 {length} 项列表刷新失败", { length: failures.length }) : t("列表已刷新"));
  }
  render();
}

function render(): void {
  const snapshot = store.snapshot();
  openSelectedDormantSession(snapshot);
  renderHeader(snapshot);
  renderSessions(snapshot);
  renderConversation(snapshot);
  renderActivities(snapshot.activities);
  renderRunActivity(snapshot);
  renderIndexing(snapshot);
  renderJobs(snapshot);
  renderIntegrations(snapshot);
  renderNotifications(snapshot);
  renderApproval(snapshot);
  renderInspection();
  renderVersions();
  renderSequence += 1;
  document.documentElement.dataset["renderSequence"] = String(renderSequence);
  document.documentElement.dataset["revision"] = String(snapshot.kernel.revision);
  document.documentElement.dataset["approval"] = Object.keys(snapshot.kernel.approvals).length ? "visible" : "hidden";
  document.documentElement.dataset["connection"] = snapshot.stableConnection.phase;
  document.documentElement.dataset["reconnecting"] = snapshot.reconnecting ? "true" : "false";
}

/**
 * Older sessions are listed without being loaded. Selecting one asks the daemon to
 * load it, once; a failure is shown, and selecting the session again retries.
 */
function openSelectedDormantSession(snapshot: DesktopStoreSnapshot): void {
  const session = Object.hasOwn(snapshot.kernel.sessions, snapshot.selectedSessionId)
    ? snapshot.kernel.sessions[snapshot.selectedSessionId] : undefined;
  const key = session?.dormant === true && snapshot.connection.phase === "connected"
    ? JSON.stringify([snapshot.connection.instanceId, session.sessionId]) : "";
  if (key === openingSessionKey) return;
  openingSessionKey = key;
  if (!key || !session) return;
  void dispatchAcrossReconnect({ action: "session.open", sessionId: session.sessionId }).catch((error: unknown) => {
    if (openingSessionKey !== key) return;
    store.setNotice(t("无法载入这个会话：{message}", { message: commandErrorMessage(error) }));
    render();
  });
}

/**
 * The settle window is time-based, so a run that stays disconnected without
 * emitting further frames still has to surface. One timer, re-armed only while
 * a reconnect is being masked.
 */
function scheduleConnectionSettle(snapshot: DesktopStoreSnapshot): void {
  if (!snapshot.reconnecting) {
    if (settleTimer !== undefined) {
      window.clearTimeout(settleTimer);
      settleTimer = undefined;
    }
    return;
  }
  if (settleTimer !== undefined) return;
  settleTimer = window.setTimeout(() => {
    settleTimer = undefined;
    if (store.settleConnection()) scheduleRender();
    else scheduleConnectionSettle(store.snapshot());
  }, 250);
}

function scheduleRender(): void {
  if (renderFrame !== undefined) return;
  renderFrame = requestAnimationFrame(() => {
    renderFrame = undefined;
    render();
  });
}

function scheduleTranscriptRender(): void {
  if (transcriptRenderFrame !== undefined) return;
  transcriptRenderFrame = requestAnimationFrame(() => {
    transcriptRenderFrame = undefined;
    if (initialized) renderConversation(store.snapshot());
  });
}

function handleTranscriptScroll(): void {
  transcriptState.followTail = isScrollNearEnd(
    elements.transcript.scrollHeight,
    elements.transcript.scrollTop,
    elements.transcript.clientHeight,
  );
  if (elements.transcript.scrollTop < HISTORY_BACKFILL_TRIGGER_PX) void loadOlderHistory();
  scheduleTranscriptRender();
}

/**
 * Broadcasts carry only the newest part of a conversation, so scrolling to the
 * top asks the daemon for the page before it. The viewport is pinned to the
 * message the reader was looking at rather than to a scroll offset that the
 * prepended history has just moved.
 */
async function loadOlderHistory(): Promise<void> {
  if (transcriptState.loadingHistory) return;
  const snapshot = store.snapshot();
  const sessionId = snapshot.selectedSessionId;
  if (historyRetry?.sessionId === sessionId && Date.now() < historyRetry.at) return;
  const missing = missingHistoryPage(snapshot.kernel.sessions[sessionId], HISTORY_PAGE_SIZE);
  if (!missing) return;
  transcriptState.loadingHistory = true;
  let applied = false;
  try {
    const page = await dispatchAcrossReconnect({ action: "session.transcript", sessionId, ...missing });
    if (!isTranscriptPage(page) || page.sessionId !== store.snapshot().selectedSessionId) return;
    const anchor = elements.transcript.scrollHeight - elements.transcript.scrollTop;
    if (!store.applyTranscriptPage(page)) return;
    applied = true;
    render();
    elements.transcript.scrollTop = Math.max(0, elements.transcript.scrollHeight - anchor);
  } catch {
    // A refused or disconnected backfill simply leaves the history where it is.
  } finally {
    transcriptState.loadingHistory = false;
    if (applied) {
      if (historyRetry?.sessionId === sessionId) clearHistoryRetry();
    } else if (sessionId === store.snapshot().selectedSessionId) {
      deferHistoryRetry(sessionId);
    }
  }
}

function clearHistoryRetry(): void {
  if (historyRetry) clearTimeout(historyRetry.timer);
  historyRetry = undefined;
}

/** Holds automatic fetches back for a moment, then renders so a still-short transcript asks again. */
function deferHistoryRetry(sessionId: string): void {
  clearHistoryRetry();
  const timer = setTimeout(() => {
    if (historyRetry?.timer === timer) scheduleTranscriptRender();
  }, HISTORY_RETRY_MS);
  historyRetry = { sessionId, at: Date.now() + HISTORY_RETRY_MS, timer };
}

/**
 * A conversation that does not reach above the backfill line — including one
 * that arrived with none of its messages — would otherwise wait for a scroll
 * that can never happen. Fetching here keeps filling it page by page.
 */
function fillShortTranscript(sessionId: string): void {
  if (sessionId !== store.snapshot().selectedSessionId) return;
  if (elements.transcript.scrollTop >= HISTORY_BACKFILL_TRIGGER_PX) return;
  void loadOlderHistory();
}

function isTranscriptPage(value: unknown): value is {
  sessionId: string;
  from: number;
  count: number;
  messages: Array<{ role: string; text: string }>;
} {
  if (typeof value !== "object" || value === null) return false;
  const page = value as Record<string, unknown>;
  return typeof page["sessionId"] === "string"
    && typeof page["from"] === "number"
    && typeof page["count"] === "number"
    && Array.isArray(page["messages"]);
}

function renderHeader(snapshot: DesktopStoreSnapshot): void {
  // The settled state is what the header shows: a reconnect that finishes inside
  // the settle window stays "ONLINE" so a long run does not strobe the badge.
  const connection = snapshot.stableConnection;
  elements.connectionBadge.className = `connection-badge ${connection.phase}`;
  elements.connectionBadge.dataset["reconnecting"] = snapshot.reconnecting ? "true" : "false";
  const badgeLabel = connection.phase === "connected" ? "ONLINE" : connection.phase.toUpperCase();
  if (elements.connectionBadge.textContent?.trim() !== badgeLabel) {
    elements.connectionBadge.replaceChildren(element("i"), text(badgeLabel));
  }
  if (lastConnectionPhase && connection.phase !== lastConnectionPhase) pulseStatus(elements.connectionBadge);
  lastConnectionPhase = connection.phase;
  setReconnectingPulse(elements.connectionBadge, snapshot.reconnecting);
  elements.daemonInstance.textContent = connection.instanceId ? `daemon ${shortId(connection.instanceId)}` : t("等待本地守护进程");
  toggleBannerMotion(elements.connectionBanner, connection.phase !== "connected");
  // A fatal startup error can also contain the socket path. Keep its real cause
  // visible instead of substituting the usual transient reconnect wording.
  elements.connectionMessage.textContent = connection.startupFailed && connection.message
    ? connection.message : friendlyConnectionMessage(connection.message, connection.phase);
  elements.connectionProgress.hidden = connection.phase === "connected" || connection.startupFailed === true;
  elements.connectionRetry.hidden = !connection.startupFailed && !connection.canStartAgent;
  renderAgentUpgrade(snapshot);
  const session = snapshot.kernel.sessions[snapshot.selectedSessionId];
  tweenMetric(elements.revision, snapshot.kernel.revision, String);
  if (session?.context) {
    tweenMetric(elements.usage, session.context.tokens, (value) => `≈${formatTokens(value)}`);
    const trigger = session.context.triggerTokens
      ? t("；自动压缩阈值 {tokens}", { tokens: session.context.triggerTokens.toLocaleString() })
      : "";
    elements.usage.title = t("当前上下文估算 {tokens} / {window} tokens{trigger}；累计用量 {total} tokens", {
      tokens: session.context.tokens.toLocaleString(),
      window: session.context.window.toLocaleString(),
      trigger,
      total: session.usage.total.toLocaleString(),
    });
  } else {
    elements.usage.textContent = "—";
    elements.usage.title = t("当前上下文暂不可用；累计用量 {value} tokens", { value: (session?.usage.total ?? 0).toLocaleString() });
  }
  tweenMetric(elements.totalUsage, session?.usage.total ?? 0, formatTokens);
  tweenMetric(elements.cache, (session?.usage.cacheRead ?? 0) + (session?.usage.cacheWrite ?? 0), formatTokens);
  crossfadeText(elements.notice, snapshot.notice);
  elements.refresh.disabled = connection.phase !== "connected";
  scheduleConnectionSettle(snapshot);
}

function renderAgentUpgrade({ connection, stableConnection, kernel }: DesktopStoreSnapshot): void {
  const connected = connection.phase === "connected" && connection.agentUpgradeRequired === true
    && connection.instanceId !== undefined && connection.instanceId === kernel.daemon.instanceId;
  const busy = connected && agentBusyForUpgrade(kernel);
  const visible = switchingAgent || stableConnection.agentUpgradeRequired === true;
  elements.agentUpgradeBanner.hidden = !visible;
  elements.agentUpgradeButton.disabled = !connected || busy || switchingAgent;
  if (!visible && connection.phase === "connected") agentUpgradeError = "";
  const detail = switchingAgent ? t("正在切换后台…") : busy ? t("后台正在处理任务，空闲后可切换。") : agentUpgradeError;
  if (elements.agentUpgradeDetail.textContent !== detail) elements.agentUpgradeDetail.textContent = detail;
}

function renderSessions(snapshot: DesktopStoreSnapshot): void {
  const sessions = presentSessions(snapshot.kernel, snapshot.selectedSessionId, { scheduledExpanded: scheduledGroupExpanded });
  const connected = snapshot.stableConnection.phase === "connected";
  const nextRows = new Map<string, SessionRowView>();
  const nodes: HTMLElement[] = [];
  const added: HTMLElement[] = [];
  let groupShown = false;
  for (const session of sessions) {
    if (session.kind === "group") {
      if (!scheduledGroupRow) {
        scheduledGroupRow = createScheduledGroupRow();
        added.push(scheduledGroupRow.node);
      }
      updateScheduledGroupRow(scheduledGroupRow, session);
      nodes.push(scheduledGroupRow.node);
      groupShown = true;
      continue;
    }
    let row = sessionRows.get(session.sessionId);
    if (!row) {
      row = createSessionRow(session.sessionId);
      added.push(row.node);
    }
    const canDeleteAgent = connected && session.kind === "agent" && Boolean(terminalChildForDeletion(snapshot, session.id));
    updateSessionRow(row, session, connected, Object.hasOwn(snapshot.kernel.sessions, session.sessionId), canDeleteAgent);
    nextRows.set(session.sessionId, row);
    nodes.push(row.node);
  }
  if (!groupShown) scheduledGroupRow = undefined;
  const focused = document.activeElement;
  reconcileChildren(elements.sessionList, nodes);
  if (focused instanceof HTMLButtonElement && elements.sessionList.contains(focused) && document.activeElement === document.body) {
    focused.focus({ preventScroll: true });
  }
  if (sessionRows.size && added.length) revealListItems(added, { distance: 6 });
  sessionRows = nextRows;
  // Folded sessions still count: the group only changes what is listed.
  const sessionTotal = scheduledGroupExpanded
    ? sessions.filter(({ kind }) => kind !== "group").length
    : presentSessions(snapshot.kernel, snapshot.selectedSessionId, { scheduledExpanded: true }).filter(({ kind }) => kind !== "group").length;
  tweenMetric(elements.sessionCount, sessionTotal, String);
  elements.newSession.disabled = snapshot.stableConnection.phase !== "connected";
  const child = selectedAgent(snapshot);
  elements.childControls.hidden = !child;
  elements.joinAgent.disabled = !child || terminalAgentStatus(child.status) || snapshot.stableConnection.phase !== "connected";
  elements.cancelAgent.disabled = !child || terminalAgentStatus(child.status) || snapshot.stableConnection.phase !== "connected";

  const metrics = kernelMetrics(snapshot.kernel);
  const running = String(metrics.runningTasks);
  if (elements.railActiveWork.textContent !== running) elements.railActiveWork.textContent = running;
  elements.railRuns.setAttribute("aria-label", t("自动化运行：{active} 个排队或运行，{total} 条记录", {
    active: metrics.activeRuns, total: metrics.runs,
  }));
  elements.railRuns.textContent = `${metrics.activeRuns}/${metrics.runs}`;
  elements.railMcp.textContent = `${metrics.readyMcpServers}/${metrics.mcpServers}`;
  elements.railResources.textContent = `${metrics.activeResources}/${metrics.resources}`;
  elements.railApprovals.textContent = String(metrics.pendingApprovals);
  elements.railApprovals.classList.toggle("attention", metrics.pendingApprovals > 0);
}

function createScheduledGroupRow(): ScheduledGroupRowView {
  // Not a .session-row: code that walks the list's sessions must not take the header for one.
  const node = element("div", "session-group-row");
  const toggle = element("button", "session-group") as HTMLButtonElement;
  toggle.type = "button";
  const chevron = element("span", "session-group-chevron");
  chevron.append(uiIcon("chevron"));
  const label = element("span", "session-group-label");
  label.textContent = t("定时任务");
  const count = element("span", "session-group-count");
  toggle.append(chevron, uiIcon("clock"), label, count);
  toggle.addEventListener("click", () => {
    scheduledGroupExpanded = !scheduledGroupExpanded;
    render();
  });
  node.append(toggle);
  return { node, toggle, count, signature: "" };
}

function updateScheduledGroupRow(row: ScheduledGroupRowView, group: SessionListItem): void {
  const signature = JSON.stringify([group.count, group.expanded, group.status]);
  if (row.signature === signature) return;
  row.signature = signature;
  const expanded = group.expanded === true;
  row.toggle.setAttribute("aria-expanded", String(expanded));
  row.toggle.classList.toggle("running", group.status === "running");
  row.count.textContent = String(group.count ?? 0);
  const label = expanded
    ? t("收起定时任务会话（{count} 个）", { count: group.count ?? 0 })
    : t("展开定时任务会话（{count} 个）", { count: group.count ?? 0 });
  row.toggle.title = label;
  row.toggle.setAttribute("aria-label", label);
}

const SESSION_MARKS: Readonly<Record<string, { label: string; icon?: UiIconName }>> = {
  idle: { label: t("空闲") },
  running: { label: t("运行中"), icon: "spinner" },
  queued: { label: t("排队中"), icon: "clock" },
  succeeded: { label: t("已完成"), icon: "check" },
  failed: { label: t("失败"), icon: "alert" },
  cancelled: { label: t("已取消"), icon: "close" },
  budget_exhausted: { label: t("预算已用尽"), icon: "stop" },
};

function createSessionRow(sessionId: string): SessionRowView {
  const node = element("div", "session-row");
  const select = element("button", "session-item") as HTMLButtonElement;
  select.type = "button";
  select.addEventListener("click", () => {
    try {
      selectSession(sessionId);
    } catch (error) {
      store.setNotice(toError(error).message);
    }
    render();
  });
  const copy = element("span", "session-copy");
  const primary = element("span", "session-primary");
  const name = element("strong", "session-name");
  const time = element("time", "session-time") as HTMLTimeElement;
  const pinMark = element("span", "session-pin-mark");
  pinMark.append(uiIcon("pin"));
  pinMark.title = t("已置顶");
  pinMark.hidden = true;
  const summary = element("small", "session-summary");
  const status = element("span", "session-status-mark");
  status.setAttribute("role", "img");
  primary.append(name, pinMark);
  copy.append(primary, summary);
  select.append(status, copy);
  node.append(select);
  return { node, select, name, summary, time, status, pinMark, signature: "" };
}

function updateSessionRow(row: SessionRowView, session: SessionListItem, connected: boolean, exists: boolean, canDeleteAgent: boolean): void {
  const armed = session.id === armedSessionDeletion;
  const canManage = session.kind === "main" && exists;
  const signature = JSON.stringify([session, armed, canManage, connected, canDeleteAgent]);
  if (row.signature === signature) return;
  row.signature = signature;
  row.node.classList.toggle("arming", armed);
  updateSessionButton(row, session);

  if (!canDeleteAgent) {
    row.agentActions?.node.remove();
    delete row.agentActions;
  } else {
    if (!row.agentActions) {
      row.agentActions = createAgentActions(session.id);
      row.node.append(row.agentActions.node);
    }
    const label = t("子任务「{label}」的操作", { label: session.summary ?? shortId(session.id) });
    row.agentActions.trigger.title = label;
    row.agentActions.trigger.setAttribute("aria-label", label);
    row.agentActions.menu.setAttribute("aria-label", label);
  }

  if (!canManage) {
    row.actions?.node.remove();
    delete row.actions;
    return;
  }
  if (!row.actions) {
    row.actions = createSessionActions(session.sessionId);
    row.node.append(row.actions.node);
  }
  const { rename, pin, remove } = row.actions;
  rename.disabled = pin.disabled = !connected || armed;
  pin.title = session.pinned ? t("取消置顶") : t("置顶会话");
  pin.setAttribute("aria-label", t("置顶会话"));
  pin.setAttribute("aria-pressed", String(session.pinned === true));
  remove.classList.toggle("armed", armed);
  remove.disabled = !connected;
  if (armed) {
    if (remove.textContent !== t("确认删除")) remove.textContent = t("确认删除");
  } else if (!remove.querySelector(".ui-icon-close")) {
    remove.replaceChildren(uiIcon("close"));
  }
  const label = session.name ?? shortId(session.id);
  remove.title = armed ? t("确认删除会话 {label}（包括聊天记录）", { label }) : t("删除会话 {label}", { label });
  remove.setAttribute("aria-label", remove.title);
}

function createAgentActions(agentId: string): NonNullable<SessionRowView["agentActions"]> {
  const node = element("div", "agent-row-options");
  const trigger = element("button", "agent-options-trigger") as HTMLButtonElement;
  trigger.type = "button";
  trigger.textContent = "⋯";
  trigger.setAttribute("aria-haspopup", "menu");
  trigger.setAttribute("aria-expanded", "false");
  const menu = element("div", "agent-options-menu");
  menu.popover = "auto";
  menu.setAttribute("role", "menu");
  trigger.popoverTargetElement = menu;
  const remove = element("button", "agent-options-delete") as HTMLButtonElement;
  remove.type = "button";
  remove.textContent = t("删除子任务");
  remove.setAttribute("role", "menuitem");
  menu.addEventListener("toggle", () => {
    const open = menu.matches(":popover-open");
    trigger.setAttribute("aria-expanded", String(open));
    if (open) remove.focus({ preventScroll: true });
  });
  menu.addEventListener("keydown", (event) => {
    if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      remove.focus({ preventScroll: true });
    }
  });
  remove.addEventListener("click", () => {
    const agent = terminalChildForDeletion(store.snapshot(), agentId);
    if (!agent || elements.agentDeleteDialog.open) return;
    menu.hidePopover();
    deletingAgent = { id: agent.id, sessionId: agent.sessionId };
    elements.agentDeleteDescription.textContent = t("同时删除子任务「{label}」的聊天记录？", { label: agent.objective || shortId(agent.id) });
    elements.agentDeleteError.hidden = true;
    elements.agentDeleteDialog.showModal();
  });
  menu.append(remove);
  node.append(trigger, menu);
  return { node, trigger, menu };
}

function terminalChildForDeletion(snapshot: DesktopStoreSnapshot, agentId: string) {
  const agent = snapshot.kernel.agents[agentId];
  if (!agent || snapshot.stableConnection.phase !== "connected" || !terminalAgentStatus(agent.status)) return undefined;
  return agent;
}

async function confirmAgentDeletion(): Promise<void> {
  const { agentDeleteDialog: dialog, agentDeleteConfirm: confirm, agentDeleteCancel: cancel, agentDeleteError: error } = elements;
  const target = deletingAgent;
  if (!dialog.open || !target || confirm.disabled) return;
  const agent = terminalChildForDeletion(store.snapshot(), target.id);
  if (agent?.sessionId !== target.sessionId) {
    dialog.close();
    return;
  }
  const notice = t("删除子任务 {label}", { label: agent.objective || shortId(agent.id) });
  error.hidden = true;
  confirm.disabled = cancel.disabled = true;
  try {
    await dispatchAcrossReconnect({ action: "agent.delete", agentId: target.id },
      () => terminalChildForDeletion(store.snapshot(), target.id)?.sessionId === target.sessionId);
    store.setNotice(t("{pendingNotice}：完成", { pendingNotice: notice }));
    dialog.close();
  } catch (failure) {
    error.textContent = commandErrorMessage(failure);
    error.hidden = false;
  } finally {
    confirm.disabled = cancel.disabled = false;
    if (dialog.open) confirm.focus();
    render();
  }
}

function createSessionActions(sessionId: string): NonNullable<SessionRowView["actions"]> {
  const node = element("div", "session-actions");
  const rename = element("button", "session-action session-rename") as HTMLButtonElement;
  const pin = element("button", "session-action session-pin") as HTMLButtonElement;
  const remove = element("button", "session-action session-delete") as HTMLButtonElement;
  rename.append(uiIcon("pencil"));
  pin.append(uiIcon("pin"));
  rename.type = pin.type = remove.type = "button";
  rename.title = t("重命名会话");
  rename.setAttribute("aria-label", rename.title);
  rename.addEventListener("click", () => openSessionRename(sessionId));
  pin.addEventListener("click", () => {
    const pinned = store.snapshot().kernel.sessions[sessionId]?.rootSession?.pinned !== true;
    void perform(pinned ? t("置顶会话") : t("取消置顶"), { action: "session.pin", sessionId, pinned });
  });
  remove.addEventListener("click", () => {
    if (armedSessionDeletion !== sessionId) {
      armSessionDeletion(sessionId);
      return;
    }
    disarmSessionDeletion();
    const root = store.snapshot().kernel.sessions[sessionId]?.rootSession;
    void perform(t("删除会话 {label}", { label: rootSessionName(root) ?? shortId(sessionId) }), { action: "session.delete", sessionId });
  });
  node.append(rename, pin, remove);
  return { node, rename, pin, remove };
}

function openSessionRename(sessionId: string): void {
  const root = store.snapshot().kernel.sessions[sessionId]?.rootSession;
  if (!root || elements.sessionRenameDialog.open) return;
  renamingSessionId = sessionId;
  elements.sessionRenameInput.value = rootSessionName(root) ?? "";
  elements.sessionRenameError.hidden = true;
  elements.sessionRenameDialog.showModal();
  elements.sessionRenameInput.select();
}

async function saveSessionName(): Promise<void> {
  const { sessionRenameInput: input, sessionRenameSave: save, sessionRenameCancel: cancel,
    sessionRenameError: error, sessionRenameDialog: dialog } = elements;
  const sessionId = renamingSessionId;
  if (!dialog.open || !sessionId || save.disabled) return;
  const title = input.value.trim();
  if (!title) {
    error.textContent = t("输入会话名称");
    error.hidden = false;
    input.focus();
    return;
  }
  error.hidden = true;
  save.disabled = cancel.disabled = input.readOnly = true;
  try {
    await dispatchAcrossReconnect({ action: "session.rename", sessionId, title });
    dialog.close();
  } catch (failure) {
    error.textContent = commandErrorMessage(failure);
    error.hidden = false;
    input.focus();
  } finally {
    save.disabled = cancel.disabled = input.readOnly = false;
  }
}

/** Arms one row at a time and disarms it again if the user walks away. */
function armSessionDeletion(id: string): void {
  if (armSessionDeletionTimer !== undefined) clearTimeout(armSessionDeletionTimer);
  armedSessionDeletion = id;
  armSessionDeletionTimer = window.setTimeout(() => {
    armedSessionDeletion = undefined;
    armSessionDeletionTimer = undefined;
    render();
  }, SESSION_DELETE_ARM_MS);
  render();
}

function disarmSessionDeletion(): void {
  if (armSessionDeletionTimer !== undefined) clearTimeout(armSessionDeletionTimer);
  armSessionDeletionTimer = undefined;
  armedSessionDeletion = undefined;
}

function updateSessionButton(row: SessionRowView, session: SessionListItem): void {
  const { id, name, summary, status, depth, selected, active, createdAt } = session;
  row.select.className = `session-item ${status}${selected ? " selected" : ""}`;
  row.select.disabled = !active;
  row.select.dataset["depth"] = String(depth);
  row.select.style.setProperty("--session-depth", String(depth));
  if (session.group) row.select.dataset["group"] = session.group;
  else delete row.select.dataset["group"];
  row.name.textContent = name ?? shortId(id);
  row.name.title = name ?? id;
  row.pinMark.hidden = session.pinned !== true;
  row.summary.textContent = summary ?? "";
  row.summary.title = summary ?? "";
  row.summary.hidden = !summary;
  // Keep an active spinner in place across selection changes and live updates.
  if (row.status.dataset["state"] !== status) {
    const mark = SESSION_MARKS[status];
    row.status.dataset["state"] = status;
    row.status.title = mark?.label ?? status;
    row.status.setAttribute("aria-label", row.status.title);
    row.status.replaceChildren(...(mark?.icon ? [uiIcon(mark.icon)] : []));
  }
  if (createdAt === undefined) {
    row.time.remove();
  } else {
    row.time.textContent = listTime(createdAt);
    row.time.dateTime = createdAt;
    if (!row.time.parentNode) row.summary.after(row.time);
  }
}

function renderConversation(snapshot: DesktopStoreSnapshot): void {
  const session = snapshot.kernel.sessions[snapshot.selectedSessionId];
  const child = selectedAgent(snapshot);
  const name = rootSessionName(session?.rootSession) ?? shortId(snapshot.selectedSessionId);
  elements.sessionTitle.textContent = child
    ? `${shortId(child.id)} · ${child.objective}`
    : name;
  // A long title is cut to one line; the whole of it stays a hover away.
  elements.sessionTitle.title = elements.sessionTitle.textContent ?? "";
  const status = child?.status ?? session?.status ?? "idle";
  const childEnded = child !== undefined && terminalAgentStatus(child.status);
  elements.sessionStatus.textContent = status.toUpperCase();
  elements.sessionStatus.className = `status-chip ${status}`;
  if (lastSessionStatus && status !== lastSessionStatus) flipStatusChip(elements.sessionStatus);
  lastSessionStatus = status;
  const canSend = canSendDraft(snapshot);
  elements.modelName.textContent = session?.model
    ? `${session.model.provider}/${session.model.model}` : canSend ? t("未配置模型") : "";
  renderContextWindowChip(snapshot);
  elements.composerInput.placeholder = canSend
    ? t("向 {value} 发送消息…", { value: child?.id ?? name })
    : t("可以先写草稿，连接后即可发送…");
  const connected = snapshot.stableConnection.phase === "connected";
  elements.send.disabled = !canSend || childEnded || submittingDraft || changingLanguage;
  if (childEnded) elements.composerInput.placeholder = t("子任务已结束，这里只能查看；可以回到父会话继续。");
  elements.languageToggle.disabled = submittingDraft || changingLanguage;
  elements.abort.disabled = !connected || (child ? childEnded : session?.status !== "running");
  const compaction = childEnded && session?.compaction?.status === "running" ? undefined : session?.compaction;
  const compacting = compaction?.status === "running";
  elements.compact.disabled = !connected || Boolean(child) || !session || compacting;
  elements.compact.textContent = compacting ? t("压缩中…") : t("压缩上下文");
  compactionPanel.render(snapshot.selectedSessionId, compaction);
  renderMessageQueue(snapshot, child ? undefined : session);

  const transcript = elements.transcript;
  const messages = session?.messages ?? [];
  const streaming = snapshot.streamingText[snapshot.selectedSessionId];
  const thinking = snapshot.streamingThinking[snapshot.selectedSessionId];
  const sessionChanged = transcriptState.sessionId !== snapshot.selectedSessionId;
  const offset = session?.messageOffset ?? 0;
  const previousEnd = transcriptState.end;
  if (sessionChanged) {
    if (transcriptState.measureFrame !== undefined) cancelAnimationFrame(transcriptState.measureFrame);
    transcriptState.measureFrame = undefined;
    transcriptState.heights = new VirtualHeightIndex(180);
    transcriptState.nodes.clear();
    processViews.clear();
    transcriptState.messageSource = undefined;
    transcriptState.taskSource = "";
    dispatchViews.clear();
    transcriptState.items = [];
    transcriptState.hasStreaming = false;
    transcriptState.followTail = true;
    transcriptState.pinnedIndex = undefined;
    transcriptState.stream = undefined;
  }
  transcriptState.sessionId = snapshot.selectedSessionId;
  transcriptState.end = offset + messages.length;
  if (sessionChanged && historyRetry?.sessionId !== snapshot.selectedSessionId) clearHistoryRetry();
  if (messages.length === 0 && !streaming && !thinking) {
    transcriptState.heights.sync([]);
    if (session?.dormant) {
      // Saved but not loaded yet: the daemon is loading it (openSelectedDormantSession).
      if (sessionChanged || !transcript.querySelector(":scope > .history-loading")) {
        transcript.replaceChildren(historyLoading());
      }
      sessionSearch.paint();
      return;
    }
    if (missingHistoryPage(session, HISTORY_PAGE_SIZE)) {
      // The conversation exists but none of it is held yet: say so and fetch
      // it, rather than greet the reader as if the session were new.
      if (sessionChanged || !transcript.querySelector(":scope > .history-loading")) {
        transcript.replaceChildren(historyLoading());
      }
      sessionSearch.paint();
      fillShortTranscript(snapshot.selectedSessionId);
      return;
    }
    const empty = emptyTranscript(Boolean(child), childEnded);
    transcript.replaceChildren(empty);
    if (sessionChanged) animateTranscriptHero(empty.querySelector(":scope > div"));
    sessionSearch.paint();
    return;
  }

  const hasStreaming = Boolean(streaming || thinking);
  const running = status === "running";
  const tasks = childTaskRows(snapshot);
  const taskSource = JSON.stringify(tasks);
  const messagesChanged = transcriptState.messageSource !== messages || transcriptState.running !== running
    || transcriptState.taskSource !== taskSource;
  if (messagesChanged) {
    transcriptState.messageSource = messages;
    transcriptState.running = running;
    transcriptState.taskSource = taskSource;
    // Keyed by absolute transcript position, so prepending older history keeps
    // the keys — and therefore the measured heights — of what is on screen.
    const resolvedMessages = messages.map((message, index) => {
      const address: MessageAddress = message.id === undefined ? { index: offset + index } : { id: message.id };
      // A message restored in full replaces the cut copy the daemon published.
      const restored = fullMessageTexts.get(fullTextKey(snapshot.selectedSessionId, address));
      const resolved = restored === undefined ? message : { ...message, text: restored };
      return resolved;
    });
    transcriptState.items = conversationRows(resolvedMessages, offset, running, tasks);
  }
  if (messagesChanged || transcriptState.hasStreaming !== hasStreaming) {
    transcriptState.hasStreaming = hasStreaming;
    transcriptState.heights.sync([
      ...transcriptState.items.map((item) => item.key),
      ...(hasStreaming ? ["$stream"] : []),
    ]);
  }
  const itemCount = transcriptState.items.length + (hasStreaming ? 1 : 0);
  sessionSearch.prepare(sessionChanged);
  const viewportHeight = Math.max(1, transcript.clientHeight);
  // A held selection outranks the tail: scrolling under a drag would keep
  // changing what is selected, which is what made copying mid-reply impossible.
  const heldNode = sessionChanged ? undefined : heldTranscriptNode();
  const shouldPin = transcriptState.followTail && !heldNode;
  const scrollTop = shouldPin
    ? Math.max(0, transcriptState.heights.totalSize() - viewportHeight)
    : transcript.scrollTop;
  // An item holding a selection stays rendered even when the window drifts off
  // it: dropping its element is the one way left to collapse a selection the
  // reader is still dragging.
  const heldIndex = Number(heldNode?.dataset["virtualIndex"] ?? Number.NaN);
  const range = transcriptState.heights.range(
    scrollTop,
    viewportHeight,
    undefined,
    Number.isInteger(heldIndex) ? heldIndex : transcriptState.pinnedIndex,
  );
  const content: HTMLElement[] = [sizeSpacer(transcriptState.spacerStart, range.paddingStart)];
  const visibleMessages: HTMLElement[] = [];
  const appeared: HTMLElement[] = [];
  for (let index = range.start; index < range.end; index += 1) {
    const item = transcriptState.items[index];
    const isStreaming = hasStreaming && index === transcriptState.items.length;
    if (!item && !isStreaming) continue;
    const key = isStreaming ? "$stream" : item?.key;
    if (!key) continue;
    let node: HTMLElement;
    if (isStreaming) {
      const stream = transcriptState.stream ?? createStreamingView();
      if (transcriptState.stream !== stream) {
        transcriptState.stream = stream;
        appeared.push(stream.node);
      }
      stream.update(streaming ?? "", thinking ?? "");
      node = stream.node;
    } else {
      if (!item) continue;
      const before = item.kind === "process" ? processViews.get(key)?.node
        : item.kind === "dispatch" ? dispatchViews.get(key)?.node
          : item.kind === "brief" ? transcriptState.nodes.get(briefKey(item))
            : transcriptState.nodes.get(messageVirtualKey(item.entry.message, item.entry.index));
      node = item.kind === "process" ? renderProcess(item, transcriptState.pinnedIndex === index)
        : item.kind === "dispatch" ? renderDispatch(item)
          : item.kind === "brief" ? cachedBrief(item)
            : cachedEntry(item.entry);
      if (before !== node) appeared.push(node);
    }
    node.dataset["virtualKey"] = key;
    node.dataset["virtualIndex"] = String(index);
    node.setAttribute("aria-posinset", String(index + 1));
    node.setAttribute("aria-setsize", String(itemCount));
    visibleMessages.push(node);
    content.push(node);
  }
  content.push(sizeSpacer(transcriptState.spacerEnd, range.paddingEnd));
  // The bubble is kept for the next reply, so it is emptied when this one ends
  // rather than left holding the blocks it last rendered.
  if (!hasStreaming) transcriptState.stream?.update("", "");
  transcript.setAttribute("aria-busy", String(hasStreaming));
  reconcileChildren(transcript, content);
  if (sessionChanged) {
    animateMessagesIn(visibleMessages.slice(-14), true);
  } else if (transcriptState.end > previousEnd) {
    // Compared at absolute positions: a history backfill grows the list without
    // adding anything new at the tail, and must not replay the entrance. Only
    // nodes built for this render are animated — one already on screen would be
    // faded back in from nothing every time the tail grows.
    const firstAppended = transcriptState.items.length - (transcriptState.end - previousEnd);
    animateMessagesIn(
      visibleMessages.filter((node) => appeared.includes(node) && Number(node.dataset["virtualIndex"]) >= firstAppended),
      false,
    );
  }
  if (shouldPin) transcript.scrollTo({ top: transcript.scrollHeight, behavior: "auto" });
  scheduleTranscriptMeasurement();
  sessionSearch.paint();
  fillShortTranscript(snapshot.selectedSessionId);
}

function currentSessionTexts(snapshot: DesktopStoreSnapshot): string[] {
  const texts = transcriptState.items.map(conversationRowText);
  const streaming = snapshot.streamingText[snapshot.selectedSessionId] ?? "";
  const thinking = snapshot.streamingThinking[snapshot.selectedSessionId] ?? "";
  if (streaming || thinking) texts.push(`${thinking}${thinking && streaming ? "\n" : ""}${streaming}`);
  return texts;
}

function cachedMessage(key: string, message: RuntimeMessage, address: MessageAddress): HTMLElement {
  const cached = transcriptState.nodes.get(key);
  if (cached) {
    transcriptState.nodes.delete(key);
    transcriptState.nodes.set(key, cached);
    return cached;
  }
  const node = renderMessage(message, address);
  return cacheMessageNode(key, node);
}

function cacheMessageNode(key: string, node: HTMLElement): HTMLElement {
  transcriptState.nodes.set(key, node);
  while (transcriptState.nodes.size > 128) {
    const oldest = transcriptState.nodes.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    transcriptState.nodes.delete(oldest);
  }
  return node;
}

function scheduleTranscriptMeasurement(): void {
  if (transcriptState.measureFrame !== undefined) return;
  transcriptState.measureFrame = requestAnimationFrame(() => {
    transcriptState.measureFrame = undefined;
    let changed = false;
    for (const node of Array.from(elements.transcript.querySelectorAll<HTMLElement>("[data-virtual-key]"))) {
      const key = node.dataset["virtualKey"];
      if (!key) continue;
      const margin = Number.parseFloat(getComputedStyle(node).marginBottom) || 0;
      changed = transcriptState.heights.update(key, node.offsetHeight + margin) || changed;
    }
    if (transcriptState.followTail && !heldTranscriptNode()) {
      elements.transcript.scrollTo({ top: elements.transcript.scrollHeight, behavior: "auto" });
    }
    if (changed) scheduleTranscriptRender();
  });
}

/**
 * One padding element per edge, kept for the life of the transcript and resized
 * in place. Recreating them would make every render a structural change, which
 * is what used to detach the messages between them.
 */
function virtualSpacer(edge: "start" | "end"): HTMLElement {
  const spacer = element("div", `virtual-spacer ${edge}`);
  spacer.style.height = "0px";
  spacer.setAttribute("aria-hidden", "true");
  return spacer;
}

function sizeSpacer(spacer: HTMLElement, height: number): HTMLElement {
  const next = `${Math.max(0, Math.round(height))}px`;
  if (spacer.style.height !== next) spacer.style.height = next;
  return spacer;
}

/**
 * Keep the reader's selection or focused disclosure mounted while results arrive.
 */
function heldTranscriptNode(): HTMLElement | undefined {
  const selected = selectedTranscriptNode();
  if (selected) return selected;
  const focus = document.activeElement;
  return focus && elements.transcript.contains(focus)
    ? focus.closest<HTMLElement>("[data-virtual-index]") ?? undefined : undefined;
}

function transcriptRowIsVisible(node: HTMLElement): boolean {
  if (node.parentElement !== elements.transcript) return false;
  const row = node.getBoundingClientRect();
  const viewport = elements.transcript.getBoundingClientRect();
  return row.top < viewport.bottom && row.bottom > viewport.top;
}

/** The rendered message the reader's selection starts in, if it is in the transcript. */
function selectedTranscriptNode(): HTMLElement | undefined {
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return undefined;
  for (const node of [selection.anchorNode, selection.focusNode]) {
    if (!node || !elements.transcript.contains(node)) continue;
    const element = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
    const held = element?.closest<HTMLElement>("[data-virtual-index]");
    if (held) return held;
  }
  return undefined;
}

function messageVirtualKey(message: RuntimeMessage, index: number): string {
  return `${index}:${textFingerprint(JSON.stringify(message))}`;
}

function cachedEntry(entry: { message: RuntimeMessage; index: number }): HTMLElement {
  const { message, index } = entry;
  return cachedMessage(messageVirtualKey(message, index), message, message.id === undefined ? { index } : { id: message.id });
}

function rememberDisclosure(key: string, open: boolean): void {
  disclosureStates.delete(key);
  disclosureStates.set(key, open);
  while (disclosureStates.size > 512) {
    const oldest = disclosureStates.keys().next().value;
    if (oldest === undefined) break;
    disclosureStates.delete(oldest);
  }
}

/**
 * What the selected conversation shows of child tasks: in a child, the brief
 * its parent dispatched; in a parent, one record per task it started.
 */
function childTaskRows(snapshot: DesktopStoreSnapshot): ChildTaskRows {
  const { kernel, selectedSessionId } = snapshot;
  const agents = Object.values(kernel.agents);
  const own = agents.find((agent) => agent.sessionId === selectedSessionId);
  const parentId = own?.id ?? selectedSessionId;
  // A deleted conversation's tasks keep their parent id when "main" is reused.
  const since = kernel.sessions[selectedSessionId]?.rootSession?.createdAt ?? "";
  const dispatched = agents
    .filter((agent) => agent.parentId === parentId && agent.createdAt >= since)
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
    .map((agent) => ({
      agentId: agent.id,
      objective: agent.objective,
      ...(agent.parentMessageCount === undefined ? {} : { after: agent.parentMessageCount - 1 }),
    }));
  return {
    ...(own ? { brief: { agentId: own.id, objective: own.objective } } : {}),
    ...(dispatched.length ? { dispatched } : {}),
  };
}

function renderDispatch(row: Extract<ConversationRow, { kind: "dispatch" }>): HTMLElement {
  let view = dispatchViews.get(row.key);
  if (!view) {
    const node = element("article", "message child-dispatch");
    const open = element("button", "child-dispatch-card") as HTMLButtonElement;
    open.type = "button";
    const mark = element("span", "child-dispatch-mark");
    mark.append(uiIcon("child"));
    mark.setAttribute("aria-hidden", "true");
    const copy = element("span", "child-dispatch-copy");
    const label = element("small", "child-dispatch-label");
    label.textContent = t("派发子任务");
    const objective = element("strong", "child-dispatch-objective");
    const note = element("small", "child-dispatch-note");
    copy.append(label, objective, note);
    const status = element("span", "status-chip");
    const go = element("span", "child-dispatch-go");
    go.textContent = t("打开 →");
    go.setAttribute("aria-hidden", "true");
    open.append(mark, copy, status, go);
    open.addEventListener("click", () => {
      const current = store.snapshot();
      const agent = current.kernel.agents[row.agentId];
      if (!agent || !current.kernel.sessions[agent.sessionId]) {
        store.setNotice(t("子任务 {id} 的会话已不可用", { id: shortId(row.agentId) }));
        render();
        return;
      }
      selectSession(agent.sessionId);
      render();
    });
    node.append(open);
    view = { node, open, objective, status, note, signature: "" };
    dispatchViews.set(row.key, view);
    if (dispatchViews.size > 128) {
      const oldest = dispatchViews.keys().next().value;
      if (oldest !== undefined) dispatchViews.delete(oldest);
    }
  }
  const { kernel } = store.snapshot();
  const agent = kernel.agents[row.agentId];
  const status = agent?.status ?? row.status ?? "unknown";
  const viewable = agent !== undefined && kernel.sessions[agent.sessionId] !== undefined;
  const signature = JSON.stringify([agent?.objective ?? row.text, status, viewable, agent?.origin]);
  if (view.signature !== signature) {
    view.signature = signature;
    const objective = agent?.objective || row.text || shortId(row.agentId);
    view.objective.textContent = objective;
    view.open.title = objective;
    view.status.textContent = status.toUpperCase();
    view.status.className = `status-chip ${safeAgentStatus(status)}`;
    view.note.textContent = !agent
      ? t("任务记录已不在，结果已交回")
      : terminalAgentStatus(agent.status)
        ? agent.origin === "user" ? t("已结束，打开查看结果") : t("已结束，结果已交回本会话")
        : t("在独立会话中运行");
    view.open.disabled = !viewable;
    view.open.setAttribute("aria-label", t("打开子任务「{label}」", { label: objective }));
  }
  return view.node;
}

function safeAgentStatus(status: string): string {
  return ["queued", "running", "succeeded", "failed", "cancelled", "budget_exhausted"].includes(status) ? status : "unknown";
}

function briefKey(row: Extract<ConversationRow, { kind: "brief" }>): string {
  return `brief:${row.agentId}:${textFingerprint(row.text)}`;
}

/** A child's opening message reads as what its parent asked, not as user input. */
function cachedBrief(row: Extract<ConversationRow, { kind: "brief" }>): HTMLElement {
  const key = briefKey(row);
  const cached = transcriptState.nodes.get(key);
  if (cached) return cached;
  const article = element("article", "message parent-brief");
  const meta = element("div", "message-meta");
  const label = element("span");
  label.textContent = t("父 Agent 派发");
  const back = element("button", "ghost-button parent-brief-back") as HTMLButtonElement;
  back.type = "button";
  back.append(uiIcon("back"), t("回到父会话"));
  back.addEventListener("click", () => {
    const { kernel } = store.snapshot();
    const agent = kernel.agents[row.agentId];
    const parent = agent ? kernel.agents[agent.parentId]?.sessionId ?? agent.parentId : undefined;
    if (!parent || !kernel.sessions[parent]) {
      store.setNotice(t("父会话已不可用"));
      render();
      return;
    }
    selectSession(parent);
    render();
  });
  meta.append(element("i", "role-dot"), label, back);
  const body = element("div", "message-body markdown");
  appendMarkdown(body, row.text);
  article.append(meta, body);
  return cacheMessageNode(key, article);
}

function renderProcess(row: Extract<ConversationRow, { kind: "process" }>, searchHit: boolean): HTMLElement {
  const stateKey = `${transcriptState.sessionId}:${row.key}`;
  let view = processViews.get(row.key);
  if (!view) {
    const node = element("article", "message process-message");
    const details = document.createElement("details");
    details.className = "process-details";
    const summary = element("summary", "process-summary");
    const body = element("div", "process-body");
    details.open = disclosureStates.get(`${stateKey}:${row.active}`) ?? row.active;
    details.append(summary, body);
    node.append(details);
    view = { node, details, summary, body, active: row.active, calls: new Map() };
    const current = view;
    details.addEventListener("toggle", () => {
      rememberDisclosure(`${stateKey}:${current.active}`, details.open);
      scheduleTranscriptMeasurement();
      scheduleTranscriptRender();
    });
    processViews.set(row.key, view);
    if (processViews.size > 128) {
      const oldest = processViews.keys().next().value;
      if (oldest !== undefined) processViews.delete(oldest);
    }
  }
  if (view.active !== row.active) {
    // A reader can scroll into the open process without focusing a tool card.
    const keepOpen = view.details.open && (
      heldTranscriptNode() === view.node
      || (!row.active && !transcriptState.followTail && transcriptRowIsVisible(view.node))
    );
    view.active = row.active;
    if (!keepOpen) {
      view.details.open = disclosureStates.get(`${stateKey}:${row.active}`) ?? row.active;
    }
  }
  const calls = row.entries.flatMap(({ message }) => message.toolCalls ?? []);
  const ids = new Set(calls.map((call) => call.id));
  const results = new Map(row.entries.flatMap((entry) => entry.message.toolCallId ? [[entry.message.toolCallId, entry] as const] : []));
  const orphanResults = row.entries.filter(({ message }) => isToolMessage(message) && (!message.toolCallId || !ids.has(message.toolCallId)));
  const count = calls.length + orphanResults.length;
  const names = [...new Set([...calls.map((call) => call.name), ...orphanResults.map(({ message }) => message.toolName ?? t("工具"))])];
  const failed = row.entries.some(({ message }) => message.isError);
  const label = `${row.active ? t("思考与执行中") : t("思考与执行过程")}${count ? t(" · {count} 次工具调用", { count }) : ""}${names.length ? ` · ${names.join(t("、"))}` : ""}${failed ? t(" · 含失败调用") : ""}`;
  if (view.summary.textContent !== label) view.summary.textContent = label;
  view.summary.title = label;
  view.node.dataset["active"] = String(row.active);
  if (searchHit) view.details.open = true;
  // A completed run can contain hundreds of steps; mount them only on demand.
  if (!view.details.open) {
    reconcileChildren(view.body, []);
    view.calls.clear();
    return view.node;
  }
  const children: HTMLElement[] = [];
  // A long open group can outgrow the off-screen message cache. Keep its
  // mounted text and tool controls in place while new results arrive.
  const mounted = new Map(Array.from(view.body.children, (child) => {
    const node = child as HTMLElement;
    return [node.dataset["stepKey"], node] as const;
  }));
  const addMessage = (entry: { message: RuntimeMessage; index: number }) => {
    const key = messageVirtualKey(entry.message, entry.index);
    const node = mounted.get(key) ?? cachedEntry(entry);
    node.dataset["stepKey"] = key;
    children.push(node);
  };
  for (const id of view.calls.keys()) if (!ids.has(id)) view.calls.delete(id);
  for (const entry of row.entries) {
    const message = entry.message;
    if (isToolMessage(message)) {
      if (!message.toolCallId || !ids.has(message.toolCallId)) addMessage(entry);
      continue;
    }
    if (message.thinking || message.text.trim()) addMessage({ ...entry, message: { ...message, toolCalls: [] } });
    for (const call of message.toolCalls ?? []) {
      let card = view.calls.get(call.id);
      if (!card) {
        card = createToolCard(call.id);
        view.calls.set(call.id, card);
      }
      card.update(call, results.get(call.id), row.active);
      children.push(card.node);
    }
  }
  for (const child of children) {
    delete child.dataset["virtualKey"];
    delete child.dataset["virtualIndex"];
    child.removeAttribute("aria-posinset");
    child.removeAttribute("aria-setsize");
  }
  reconcileChildren(view.body, children);
  return view.node;
}

function setTextIfChanged(node: Node, value: string): void {
  if (node.textContent !== value) node.textContent = value;
}

function createToolCard(id: string) {
  const node = element("section", "tool-call");
  const details = document.createElement("details");
  const stateKey = `${transcriptState.sessionId}:tool:${id}`;
  // Keep the live action visible in its summary without opening and closing
  // potentially very long arguments on every tool start and completion.
  details.open = disclosureStates.get(stateKey) ?? false;
  const summary = element("summary", "tool-call-summary");
  const name = element("strong", "tool-call-name");
  const target = element("span", "tool-call-target");
  const status = element("span", "tool-call-status");
  summary.append(name, target, status);
  const inputLabel = element("div", "tool-section-label");
  inputLabel.textContent = t("输入");
  const input = element("pre", "tool-call-input");
  details.append(summary, inputLabel, input);
  const outputLabel = element("div", "tool-section-label");
  outputLabel.textContent = t("输出");
  const output = element("pre", "tool-call-output");
  let resultKey: string | undefined;
  let truncation: HTMLElement | undefined;
  let receipt: HTMLElement | undefined;
  summary.addEventListener("click", () => rememberDisclosure(stateKey, !details.open));
  details.addEventListener("toggle", () => scheduleTranscriptMeasurement());
  node.append(details);
  return {
    node,
    update(call: RuntimeToolCall, entry: { message: RuntimeMessage; index: number } | undefined, active: boolean) {
      if (name.title !== call.name || input.textContent !== call.input) {
        name.title = call.name;
        setTextIfChanged(name, call.name);
        target.title = toolCallSummary(call);
        setTextIfChanged(target, target.title);
        setTextIfChanged(input, call.input);
      }
      const result = entry?.message;
      status.classList.toggle("error", Boolean(result?.isError));
      setTextIfChanged(status, result ? (result.isError ? t("失败") : t("完成")) : active ? t("执行中") : t("未完成"));
      const key = entry && messageVirtualKey(entry.message, entry.index);
      if (key === resultKey) return;
      resultKey = key;
      truncation?.remove();
      receipt?.remove();
      truncation = undefined;
      receipt = undefined;
      if (!result || !entry) {
        outputLabel.remove();
        output.remove();
        return;
      }
      setTextIfChanged(output, result.text || t("（无输出）"));
      if (!output.parentNode) details.append(outputLabel, output);
      const address = result.id ? { id: result.id } : { index: entry.index };
      const cut = publishedTextTruncation(result.text);
      if (cut) {
        truncation = truncationNotice(address, cut);
        details.append(truncation);
      }
      if (parseArticleReceipt(result.text)) {
        receipt = renderMessage(result, address);
        node.append(receipt);
      }
    },
  };
}

function textFingerprint(value: string): string {
  let hash = 2_166_136_261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16_777_619);
  }
  return (hash >>> 0).toString(36);
}

function renderMessageQueue(snapshot: DesktopStoreSnapshot, session: SessionView | undefined): void {
  const direct = session?.queue.steering ?? [];
  const queued = session?.queue.followUp ?? [];
  const knownInterruptedCount = session?.interruptedRequestCount ?? 0;
  const key = knownInterruptedCount && session && snapshot.connection.phase === "connected"
    ? JSON.stringify([snapshot.connection.instanceId, session.sessionId, knownInterruptedCount]) : "";
  if (key !== interruptedKey) {
    interruptedKey = key;
    const request = ++interruptedRequest;
    interruptedDetailsLoaded = false;
    interruptedItems = [];
    if (key && session) {
      void window.pspore.dispatch({ action: "session.interrupted", sessionId: session.sessionId }).then((result) => {
        if (request !== interruptedRequest || !isRecord(result) || !Array.isArray(result["interruptedRequests"])) return;
        interruptedDetailsLoaded = true;
        interruptedItems = result["interruptedRequests"].filter(isInterruptedRequest);
        render();
      }).catch(() => {
        // The count remains visible when the daemon disconnects mid-request.
      });
    }
  }
  const interruptedCount = interruptedDetailsLoaded ? interruptedItems.length : knownInterruptedCount;
  const signature = JSON.stringify([snapshot.selectedSessionId, direct, queued, session?.queueRevision, snapshot.stableConnection.phase,
    pendingQueueSession, interruptedCount, interruptedItems]);
  if (queueSignature === signature) return;
  queueSignature = signature;
  const hadQueueFocus = elements.messageQueue.contains(document.activeElement);
  const disabled = snapshot.stableConnection.phase !== "connected" || pendingQueueSession === snapshot.selectedSessionId;
  const cancelButton = (mode: "steering" | "followUp", index: number): HTMLButtonElement => {
    const revision = session?.queueRevision;
    const button = actionButton(t("取消"), "ghost-button queue-cancel", () => {
      if (revision === undefined || pendingQueueSession) return;
      const sessionId = snapshot.selectedSessionId;
      pendingQueueSession = sessionId;
      void perform(t("取消排队消息"), { action: "queue.cancel", sessionId, mode, index, revision }).finally(() => {
        pendingQueueSession = undefined;
        render();
      });
    });
    button.disabled = disabled || revision === undefined;
    button.title = t("取消这条尚未发送的消息");
    button.setAttribute("aria-label", t("取消第 {number} 条{kind}", { number: index + 1, kind: mode === "steering" ? t("直接发送消息") : t("排队消息") }));
    return button;
  };
  elements.messageQueue.hidden = direct.length + queued.length + interruptedCount === 0;
  if (elements.messageQueue.hidden) {
    elements.messageQueue.replaceChildren();
    if (hadQueueFocus) elements.composerInput.focus();
    return;
  }
  const directNodes = direct.map((message, index) => {
    const row = element("article", "queue-message direct");
    row.dataset["queueMode"] = "direct";
    const state = element("span");
    state.textContent = t("直接发送消息");
    state.title = t("等待当前工具步骤结束后发送");
    const copy = element("p");
    copy.textContent = message;
    copy.title = message;
    const actions = element("div", "queue-actions");
    actions.append(cancelButton("steering", index));
    row.append(state, copy, actions);
    return row;
  });
  const queuedNodes = queued.map((message, index) => {
    const row = element("article", "queue-message");
    row.dataset["queueMode"] = "follow-up";
    const state = element("span");
    state.textContent = t("继续排队");
    const copy = element("p");
    copy.textContent = message;
    copy.title = message;
    const sendNow = actionButton(t("直接发送消息"), "ghost-button", () => {
      void perform(t("直接发送消息"), {
        action: "queue.send-now",
        sessionId: snapshot.selectedSessionId,
        index,
      });
    });
    sendNow.disabled = disabled;
    const actions = element("div", "queue-actions");
    actions.append(sendNow, cancelButton("followUp", index));
    row.append(state, copy, actions);
    return row;
  });
  const interruptedNodes = interruptedItems.map(({ id, preview }) => {
    const row = element("article", "queue-message");
    row.dataset["queueMode"] = "interrupted";
    const state = element("span");
    state.textContent = t("已接收，执行未确认");
    const copy = element("p");
    copy.textContent = preview ?? t("原文不可用，需要时请重新提供请求");
    copy.title = copy.textContent;
    const dismiss = actionButton(t("撤回"), "ghost-button queue-cancel", () => {
      const sessionId = snapshot.selectedSessionId;
      if (pendingQueueSession || !sessionId) return;
      pendingQueueSession = sessionId;
      void perform(t("撤回中断的请求"), { action: "session.interrupted.dismiss", sessionId, id }).finally(() => {
        pendingQueueSession = undefined;
        render();
      });
    });
    dismiss.disabled = disabled;
    const actions = element("div", "queue-actions");
    actions.append(dismiss);
    row.append(state, copy, actions);
    return row;
  });
  if (interruptedCount && !interruptedNodes.length) {
    const item = element("article", "queue-message");
    item.textContent = t("{count} 条已接收的请求执行未确认", { count: interruptedCount });
    interruptedNodes.push(item);
  }
  elements.messageQueue.replaceChildren(...interruptedNodes, ...directNodes, ...queuedNodes);
  if (hadQueueFocus) {
    (elements.messageQueue.querySelector<HTMLButtonElement>("button:not(:disabled)") ?? elements.composerInput).focus();
  }
}

function isInterruptedRequest(value: unknown): value is InterruptedRequest {
  return isRecord(value) && typeof value["id"] === "string" && typeof value["receivedAt"] === "string"
    && (value["mode"] === "prompt" || value["mode"] === "steering" || value["mode"] === "followUp")
    && (value["preview"] === undefined || typeof value["preview"] === "string");
}

/**
 * What a first conversation should look like: each one runs real tools, comes
 * back in seconds, and needs no approval under the default policy. The first
 * ends in the document panel, because a written deliverable is the part of this
 * app nothing else on the screen explains.
 */
const MAIN_SESSION_EXAMPLES: ReadonlyArray<{ label: string; prompt: string; attach?: "desktop" }> = [
  {
    label: t("把这台机器的 CPU、内存、磁盘和系统版本整理成一份可导出的说明文档"),
    prompt: t("把这台机器的 CPU、内存、磁盘和系统版本整理成一份可导出的说明文档"),
  },
  {
    label: t("看看现在最占内存的 10 个进程，说说哪些可以关掉"),
    prompt: t("看看现在最占内存的 10 个进程，说说哪些可以关掉"),
  },
  {
    // A template rather than a prompt. Clicking it also attaches the desktop,
    // so the reference a dropped folder produces is already on screen: the way
    // to point this agent at a directory is visible before it is explained.
    label: t("分析一个目录里都有什么 —— 已附上桌面，也可以拖入别的文件夹"),
    prompt: t("分析这个目录里都有什么、哪些可以清理，把结论整理成文档："),
    attach: "desktop",
  },
];

function historyLoading(): HTMLElement {
  const loading = element("div", "empty-transcript history-loading");
  loading.setAttribute("role", "status");
  const inner = element("div");
  const heading = element("strong");
  heading.textContent = t("正在载入这段对话…");
  const body = element("span");
  body.textContent = t("历史记录在本机，按需读取；如果后台暂时没有响应，会自动重试。");
  inner.append(heading, body);
  loading.append(inner);
  return loading;
}

function emptyTranscript(isChild: boolean, childEnded = false): HTMLElement {
  const empty = element("div", "empty-transcript");
  const inner = element("div");
  const heading = element("strong");
  heading.textContent = childEnded ? t("子任务已结束，没有留下消息") : isChild ? t("子 Agent 尚未产生消息") : t("在这台机器上开始一件事");
  const body = element("span");
  body.textContent = childEnded
    ? t("它的结果记录在任务列表里；可以回到父会话继续。")
    : isChild
      ? t("可以继续发送消息推进它；运行中发送的内容会自动排队。")
      : t("pSpore 在本地运行：读写文件、执行命令、安排定时任务；越界操作会先向你请求批准。");
  inner.append(heading, body);
  if (!isChild) {
    const suggestions = element("div", "transcript-suggestions");
    for (const example of MAIN_SESSION_EXAMPLES) {
      suggestions.append(actionButton(example.label, "", () => {
        elements.composerInput.value = example.prompt;
        if (example.attach === "desktop" && desktopPlaces?.desktop) {
          const reference = composerFileReference(desktopPlaces.desktop, "directory");
          if (reference) addComposerFileReferences([reference]);
        }
        elements.composerInput.focus();
        // Leaves the caret at the end, where a dropped path is appended.
        elements.composerInput.setSelectionRange(example.prompt.length, example.prompt.length);
      }));
    }
    inner.append(suggestions);
  }
  empty.append(inner);
  return empty;
}

function renderMessage(message: RuntimeMessage, address: MessageAddress): HTMLElement {
  const role = normalizedRole(message.role);
  const article = element("article", `message ${role}`);
  const meta = element("div", "message-meta");
  const label = element("span");
  label.textContent = role === "assistant" ? "pSpore" : role;
  meta.append(element("i", "role-dot"), label);
  // The reasoning reads after the speaker's label and before the reply it led
  // to; ahead of the label it pressed the label against the box's lower edge.
  let thought: HTMLElement | undefined;
  if (message.thinking) {
    thought = element("section", "thinking-stream settled-thinking");
    const heading = element("header");
    const title = element("strong");
    title.textContent = t("思考");
    heading.append(title);
    const body = element("div", "thinking-stream-body");
    body.textContent = message.thinking;
    thought.append(heading, body);
  }
  if (role === "tool") {
    const receipt = parseArticleReceipt(message.text);
    if (receipt) {
      const card = element("div", "article-receipt");
      const heading = element("strong");
      heading.textContent = receipt.title ? t("文稿 · {title}", { title: receipt.title }) : t("文稿");
      const version = element("span");
      version.textContent = t("第 {version} 版", { version: receipt.version });
      const open = document.createElement("button");
      open.className = "ghost-button";
      open.type = "button";
      open.textContent = t("打开文稿");
      open.addEventListener("click", () => {
        void articles.open(receipt.id, receipt.version);
      });
      card.append(heading, version, open);
      article.append(meta, card);
      return article;
    }
    const details = element("details");
    const summary = element("summary");
    summary.textContent = t("{value}{value2} · {value3} · 点击展开", { value: message.toolName ?? t("工具输出"), value2: message.isError ? t(" · 失败") : "", value3: formatBytes(new TextEncoder().encode(message.text).byteLength) });
    const pre = element("pre");
    pre.textContent = message.text || t("（无输出）");
    details.append(summary, pre);
    details.addEventListener("toggle", scheduleTranscriptMeasurement);
    article.append(meta, details);
  } else if (role === "assistant" && message.text.trim() === "") {
    // A turn that only called a tool has no words of its own. The tool card
    // below already says what happened, so the empty shell is collapsed rather
    // than announced — with the article tool this is every writing turn.
    if (thought) article.append(thought);
    else article.classList.add("message-silent");
  } else {
    const body = element("div", "message-body markdown");
    appendMarkdown(body, message.text || t("（空消息）"));
    article.append(meta);
    if (thought) article.append(thought);
    article.append(body);
  }
  const truncation = publishedTextTruncation(message.text);
  if (truncation) article.append(truncationNotice(address, truncation));
  return article;
}

/**
 * Offers the rest of a message the daemon had to cut. The publishing ceiling
 * keeps one enormous message from crowding out everything else on the wire, so
 * the full text is something a reader asks for rather than something every
 * broadcast carries.
 */
function truncationNotice(address: MessageAddress, truncation: { kept: number; total: number }): HTMLElement {
  const notice = element("div", "message-truncated");
  const summary = element("span");
  summary.textContent = t("仅显示前 {value} / {value2} 个字符", { value: truncation.kept.toLocaleString("zh-CN"), value2: truncation.total.toLocaleString("zh-CN") });
  const button = element("button", "ghost-button") as HTMLButtonElement;
  button.type = "button";
  button.textContent = t("载入全文");
  button.addEventListener("click", () => {
    button.disabled = true;
    button.textContent = t("载入中…");
    void loadFullMessage(store.snapshot().selectedSessionId, address).then((loaded) => {
      // A successful load re-renders the message without this notice; a failed
      // one leaves it on screen, so the button has to become usable again.
      if (loaded) return;
      button.disabled = false;
      button.textContent = t("重试载入全文");
    });
  });
  notice.append(summary, button);
  return notice;
}

/**
 * Pulls one message's untruncated text in slices no larger than the daemon
 * publishes, then re-renders with it in place. Slices rather than one frame,
 * because raising the ceiling for a single message raises it for every one.
 */
async function loadFullMessage(sessionId: string, address: MessageAddress): Promise<boolean> {
  const key = fullTextKey(sessionId, address);
  if (loadingFullText.has(key) || fullMessageTexts.has(key)) return false;
  loadingFullText.add(key);
  try {
    const restored = await readFullMessage((offset, limit) => dispatchAcrossReconnect({
      action: "session.message",
      sessionId,
      ...address,
      offset,
      limit,
    }));
    // Slices that do not line up would splice two versions of one message
    // together, so the restore is abandoned rather than shown.
    if (restored === undefined) throw new Error(t("消息内容已变化"));
    rememberFullText(key, restored);
    // The message array is unchanged, so the cached items have to be rebuilt
    // for the restored text to reach the screen.
    transcriptState.messageSource = undefined;
    store.setNotice(t("载入全文：完成"));
    return true;
  } catch (error) {
    store.setNotice(t("载入全文失败：{message}", { message: toError(error).message }));
    return false;
  } finally {
    loadingFullText.delete(key);
    render();
  }
}

function rememberFullText(key: string, value: string): void {
  fullMessageTexts.set(key, value);
  while (fullMessageTexts.size > FULL_TEXT_CACHE_ENTRIES) {
    const oldest = fullMessageTexts.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    fullMessageTexts.delete(oldest);
  }
}

function fullTextKey(sessionId: string, address: MessageAddress): string {
  return "id" in address ? `${sessionId}\u0000id:${address.id}` : `${sessionId}\u0000at:${String(address.index)}`;
}

/**
 * The streaming bubble, built once and updated in place.
 *
 * The old version returned a fresh element on every token. That is the simplest
 * thing to write and the worst thing to read from: the reader's selection lives
 * in the nodes it threw away, so text already on screen could not be copied
 * until the reply finished. Here the article, its thinking pane and its markdown
 * body persist; the thinking text is written into the same Text node, and the
 * body only rebuilds the blocks whose parse actually changed.
 */
interface StreamingView {
  node: HTMLElement;
  update(value: string, thinking: string): void;
}

function createStreamingView(): StreamingView {
  const article = element("article", "message assistant streaming");
  const meta = element("div", "message-meta");
  const label = element("span");
  meta.append(element("i", "role-dot"), label);
  const reasoning = element("section", "thinking-stream");
  reasoning.setAttribute("aria-label", t("思考过程"));
  const heading = element("header");
  const title = element("strong");
  title.textContent = t("思考中");
  const hint = element("span");
  hint.textContent = t("回复完成后自动隐藏");
  heading.append(title, hint);
  const thinkingBody = element("div", "thinking-stream-body");
  const thinkingText = document.createTextNode("");
  thinkingBody.append(thinkingText);
  reasoning.append(heading, thinkingBody);
  const body = element("div", "message-body markdown");
  const surface = createMarkdownSurface(body);
  const cursor = element("i", "stream-cursor");
  article.append(meta, reasoning, body);
  let labelText = "";
  return {
    node: article,
    update(value: string, thinking: string): void {
      const nextLabel = value ? "pSpore · streaming" : "pSpore · thinking";
      if (labelText !== nextLabel) {
        label.textContent = nextLabel;
        labelText = nextLabel;
      }
      reasoning.hidden = thinking === "";
      // Written into the same Text node: replacing it would move the selection
      // out from under a reader holding one, and the value only ever grows.
      if (thinkingText.nodeValue !== thinking) thinkingText.nodeValue = thinking;
      body.hidden = value === "";
      if (value) {
        surface.update(value, cursor);
      } else {
        surface.update("");
        if (thinking) thinkingBody.append(cursor);
        else cursor.remove();
      }
    },
  };
}

function createActivityCard() {
  const node = element("article", "activity-card");
  const header = element("header");
  const title = element("b");
  const dot = element("span", "state-dot");
  const label = document.createTextNode("");
  title.append(dot, label);
  const time = document.createElement("time");
  header.append(title, time);
  const summary = element("p");
  const details = document.createElement("details");
  const toggle = element("summary");
  toggle.textContent = t("查看已折叠详情");
  const pre = element("pre", "activity-detail");
  details.append(toggle, pre);
  node.append(header, summary, details);
  return { node, dot, label, time, summary, details, pre };
}

function renderActivities(activities: readonly DesktopActivity[]): void {
  tweenMetric(elements.activityCount, activities.length, String);
  const recent = activities.slice(-12).reverse();
  const visible = new Set(recent.map((activity) => activity.id));
  for (const id of activityCards.keys()) if (!visible.has(id)) activityCards.delete(id);
  const nodes = recent.map((activity) => {
    let view = activityCards.get(activity.id);
    if (!view) {
      view = createActivityCard();
      activityCards.set(activity.id, view);
    }
    view.node.dataset["status"] = activity.status;
    view.dot.className = `state-dot ${activity.status}`;
    view.dot.setAttribute("aria-label", activity.status);
    setTextIfChanged(view.label, activity.type.startsWith("tool.") && activity.toolName ? `${activity.toolName} · ${activity.label}` : activity.label);
    setTextIfChanged(view.time, clockTime(activity.ts));
    view.time.dateTime = activity.ts;
    setTextIfChanged(view.summary, `${activity.summary}${activity.resultSummary ? ` · ${activity.resultSummary}` : ""}${activity.sessionId ? t(" · 会话 {id}", { id: shortId(activity.sessionId) }) : ""}`);
    view.details.hidden = !activity.detail;
    setTextIfChanged(view.pre, activity.detail ?? "");
    return view.node;
  });
  if (!nodes.length && elements.activityList.firstElementChild?.classList.contains("empty-list")) return;
  reconcileChildren(elements.activityList, nodes.length ? nodes : [emptyList(t("暂无活动事件"))]);
}

/**
 * What the agent is doing right now, so a run that produces no text for a while
 * is visibly working rather than indistinguishable from a hang.
 *
 * The phases are separated because they fail differently: a tool that never
 * returns is a stuck command, a model that never answers is a stalled request,
 * and an unanswered approval is waiting on the reader. Each gets its own mark
 * and its own elapsed clock.
 */
function renderRunActivity(snapshot: DesktopStoreSnapshot): void {
  const phase = currentRunPhase(snapshot);
  if (!phase) {
    activityPhase = undefined;
    stopActivityTicker();
    elements.runActivity.hidden = true;
    return;
  }
  if (activityPhase?.key !== phase.key) {
    activityPhase = { key: phase.key, since: Date.now(), ...(phase.retryAt === undefined ? {} : { retryAt: phase.retryAt }) };
  }
  elements.runActivity.hidden = false;
  elements.runActivity.dataset["phase"] = phase.kind;
  elements.runActivityMark.dataset["phase"] = phase.kind;
  elements.runActivityLabel.textContent = phase.label;
  if (phase.kind === "model-error") {
    elements.runActivityElapsed.textContent = "";
    stopActivityTicker();
  } else {
    renderActivityTime();
    startActivityTicker();
  }
}

interface RunPhase {
  /** Identity of the phase; a change restarts the elapsed clock. */
  key: string;
  kind: "approval" | "tool" | "streaming" | "thinking" | "waiting" | "retry" | "model-error";
  label: string;
  retryAt?: number;
}

function currentRunPhase(snapshot: DesktopStoreSnapshot): RunPhase | undefined {
  const sessionId = snapshot.selectedSessionId;
  const session = snapshot.kernel.sessions[sessionId];
  const child = selectedAgent(snapshot);
  const retry = session?.modelRetry;
  if (retry?.status === "failed") {
    return { key: `model-error:${sessionId}`, kind: "model-error", label: t("LLM 报错 · 已重试 {value} 次", { value: retry.attempt }) };
  }
  if (child && terminalAgentStatus(child.status)) return undefined;
  if (retry?.status === "retrying") {
    return {
      key: `retry:${sessionId}:${retry.attempt}:${retry.retryAt}`, kind: "retry", retryAt: retry.retryAt,
      label: t("LLM 请求失败 · 重试 {attempt}/{total}", { attempt: retry.attempt, total: retry.maxAttempts }),
    };
  }
  if (session?.compaction?.status === "running") return undefined;
  // An approval blocks the run until the reader acts, so it outranks everything
  // else: nothing will move until it is answered.
  const approval = Object.values(snapshot.kernel.approvals)
    .find((request) => request.sessionId === sessionId);
  if (approval) {
    return { key: `approval:${approval.id}`, kind: "approval", label: t("等待你批准 {capability}", { capability: approval.capability }) };
  }

  const running = (child?.status ?? session?.status) === "running";
  if (!running) return undefined;

  // The run itself is an activity too, but it is what the line describes, not a
  // step inside it: counting it read "执行 run" for every reply.
  const tool = snapshot.activities
    .filter((activity) => activity.status === "running" && !activity.type.startsWith("run.") && (activity.sessionId ?? sessionId) === sessionId)
    .at(-1);
  if (tool) {
    const label = tool.toolName === "article" ? t("撰写文稿") : tool.toolName === "compaction" ? t("正在压缩上下文，完成后继续") : t("执行 {value}", { value: tool.toolName ?? tool.label });
    return { key: `tool:${tool.id}`, kind: "tool", label };
  }
  if (articles.isWriting()) return { key: `article:${articles.writingKey()}`, kind: "tool", label: t("撰写文稿") };

  if (snapshot.streamingText[sessionId]) return { key: `stream:${sessionId}`, kind: "streaming", label: t("生成回复中") };
  if (snapshot.streamingThinking[sessionId]) return { key: `think:${sessionId}`, kind: "thinking", label: t("思考中") };
  return { key: `wait:${sessionId}`, kind: "waiting", label: t("等待模型响应") };
}

/** The elapsed count has to advance without new frames, so it drives itself. */
function startActivityTicker(): void {
  if (activityTicker !== undefined) return;
  activityTicker = window.setInterval(renderActivityTime, 1_000);
}

function renderActivityTime(): void {
  if (elements.runActivity.hidden || !activityPhase) return;
  if (activityPhase.retryAt !== undefined) {
    const remaining = Math.ceil((activityPhase.retryAt - Date.now()) / 1_000);
    elements.runActivityElapsed.textContent = remaining > 0 ? t("{value} 秒后重试", { value: remaining }) : t("正在重试…");
    return;
  }
  const seconds = Math.floor((Date.now() - activityPhase.since) / 1000);
  elements.runActivityElapsed.textContent = seconds >= 2 ? t("已 {value}", { value: formatElapsed(seconds) }) : "";
}

function stopActivityTicker(): void {
  if (activityTicker === undefined) return;
  window.clearInterval(activityTicker);
  activityTicker = undefined;
}

/**
 * Continuous indexing status. The daemon owns the work; this is a read-only
 * view so the user can tell whether a search is running against a current index.
 */
function renderIndexing(snapshot: DesktopStoreSnapshot): void {
  const view = presentIndexing(snapshot.kernel.indexing, Date.now());
  elements.indexingPanel.dataset["phase"] = view.phase;
  elements.indexingPanel.dataset["progress"] = view.percent === undefined ? "indeterminate" : "determinate";
  elements.indexingPhase.textContent = view.phaseLabel;
  const bar = elements.indexingBarFill.parentElement;
  if (view.percent === undefined) {
    // An indeterminate bar has no value; the stylesheet animates the fill instead.
    elements.indexingBarFill.style.width = "";
    bar?.removeAttribute("aria-valuenow");
  } else {
    elements.indexingBarFill.style.width = `${view.percent}%`;
    bar?.setAttribute("aria-valuenow", String(view.percent));
  }
  elements.indexingCounts.textContent = view.counts;
  elements.indexingCurrent.textContent = view.current;
  elements.indexingNote.textContent = view.note;
  if (view.ticking) startIndexingTicker();
  else stopIndexingTicker();
}

/** A walk that reports nothing still has to show the clock moving. */
function startIndexingTicker(): void {
  if (indexingTicker !== undefined) return;
  indexingTicker = window.setInterval(() => renderIndexing(store.snapshot()), 1_000);
}

function stopIndexingTicker(): void {
  if (indexingTicker === undefined) return;
  window.clearInterval(indexingTicker);
  indexingTicker = undefined;
}

function renderJobs(snapshot: DesktopStoreSnapshot): void {
  const connected = snapshot.stableConnection.phase === "connected";
  if (jobs !== renderedJobs || connected !== renderedJobsConnected) {
    const jobNodes = jobs.map((job) => {
      const item = denseItem(job.id, job.enabled ? `${job.schedule.cron} · ${job.schedule.timezone}` : "disabled", job.enabled ? "ready" : "disabled");
      const actions = element("div", "item-actions");
      const run = actionButton(t("立即运行"), "ghost-button", () => void perform(t("运行 {id}", { id: job.id }), { action: "job.run", jobId: job.id }));
      run.disabled = !connected || !job.enabled;
      actions.append(run);
      item.append(actions);
      return item;
    });
    elements.jobList.replaceChildren(...(jobNodes.length ? jobNodes : [emptyList(t("没有已加载的 cron job"))]));
    renderedJobs = jobs;
    renderedJobsConnected = connected;
  }

  const runs = Object.values(snapshot.kernel.runs)
    .sort((left, right) => right.receivedAt.localeCompare(left.receivedAt))
    .slice(0, 5);
  const runNodes = runs.map((run) => {
    const item = denseItem(run.jobId ?? shortId(run.id), `${run.status} · ${clockTime(run.receivedAt)}`, run.status);
    if (run.status === "queued" || run.status === "running") {
      const actions = element("div", "item-actions");
      const cancel = actionButton(t("取消运行"), "danger-ghost-button", () => void perform(t("取消运行 {id}", { id: run.id }), { action: "run.cancel", runId: run.id }));
      cancel.disabled = !connected;
      actions.append(cancel);
      item.append(actions);
    }
    return item;
  });
  elements.runList.replaceChildren(...(runNodes.length ? runNodes : [emptyList(t("暂无运行记录"))]));
}

function isBuiltinTool(value: unknown): value is { name: string; label?: string; description?: string } {
  return typeof value === "object" && value !== null && typeof (value as { name?: unknown }).name === "string";
}

function renderIntegrations(snapshot: DesktopStoreSnapshot): void {
  const connected = snapshot.stableConnection.phase === "connected";
  const nodes: HTMLElement[] = [];
  // The fixed tools come first: they are what the agent can always do, and
  // without them the panel only ever answered "what has been added".
  if (builtinTools.length > 0) {
    const tools = element("div", "tool-chips");
    tools.setAttribute("role", "list");
    for (const tool of builtinTools) {
      const chip = element("span", "tool-chip");
      chip.setAttribute("role", "listitem");
      chip.textContent = tool.name;
      if (tool.description) chip.title = `${tool.label ?? tool.name} — ${tool.description}`;
      tools.append(chip);
    }
    const item = denseItem(t("内置工具 · {length}", { length: builtinTools.length }), t("每个会话都具备"), "ready");
    item.append(tools);
    nodes.push(item);
  }
  // Skills next, from every source a session loads them from — not only the
  // trusted installs below — so a skill the user dropped into the workspace is
  // either visible here or listed with the reason it was not loaded.
  const activeSkills = skillCatalog.filter((skill) => skill.status === "active");
  if (activeSkills.length > 0) {
    const chips = element("div", "tool-chips skill-chips");
    chips.setAttribute("role", "list");
    for (const skill of activeSkills) {
      const chip = element("span", "tool-chip");
      chip.setAttribute("role", "listitem");
      chip.textContent = skill.name;
      chip.title = [`${skill.name} · ${SKILL_SOURCE_LABELS[skill.source]}`, skill.description, skill.path, skill.message]
        .filter(Boolean)
        .join("\n");
      chips.append(chip);
    }
    const item = denseItem(`Skills · ${activeSkills.length}`, t("新会话可用"), "ready");
    item.append(chips);
    nodes.push(item);
  }
  for (const skill of skillCatalog.filter((candidate) => candidate.status !== "active")) {
    const item = denseItem(
      t("未加载 Skill · {name}", { name: skill.name }),
      `${SKILL_SOURCE_LABELS[skill.source]} · ${skill.status === "shadowed" ? t("同名被覆盖") : t("已跳过")}`,
      "degraded",
    );
    const reason = element("p");
    reason.textContent = skill.message ? t("{message}（{path}）", { message: skill.message, path: skill.path }) : skill.path;
    item.append(reason);
    nodes.push(item);
  }
  for (const health of Object.values(snapshot.kernel.mcpServers)) {
    const item = denseItem(`MCP · ${health.serverId}`, `${health.status} · ${health.toolCount} tools`, health.status);
    const actions = element("div", "item-actions");
    const discover = actionButton(t("发现工具"), "ghost-button", () => void perform(t("发现 {serverId} 工具", { serverId: health.serverId }), { action: "mcp.discover", serverId: health.serverId }));
    const ping = actionButton("Ping", "ghost-button", () => void perform(`Ping ${health.serverId}`, { action: "mcp.ping", serverId: health.serverId }));
    discover.disabled = !connected || health.status === "disabled" || health.status === "untrusted";
    ping.disabled = discover.disabled;
    actions.append(discover, ping);
    item.append(actions);
    nodes.push(item);
  }
  const catalogByKey = new Map(resources.map((entry) => [`${entry.record.kind}:${entry.record.name}`, entry]));
  for (const health of Object.values(snapshot.kernel.resources)) {
    const item = denseItem(`${health.kind === "skill" ? "Skill" : "Plugin"} · ${health.name}`, `${health.status}${health.restartRequired ? " · restart required" : ""}`, health.status);
    const catalog = catalogByKey.get(`${health.kind}:${health.name}`);
    if (catalog?.record.trusted) {
      const actions = element("div", "item-actions");
      const disable = actionButton(t("撤销信任"), "danger-ghost-button", () => void perform(t("撤销 {name} 信任", { name: health.name }), {
        action: "resources.disable",
        kind: health.kind,
        name: health.name,
        expectedDigest: health.digest,
      }, () => refreshSideData()));
      disable.disabled = !connected;
      actions.append(disable);
      item.append(actions);
    }
    nodes.push(item);
  }
  elements.integrationList.replaceChildren(...(nodes.length ? nodes : [emptyList(t("未配置 MCP 或受信资源"))]));
}

function renderNotifications(snapshot: DesktopStoreSnapshot): void {
  const nodes = snapshot.kernel.notifications.slice(-5).reverse().map((notification) => {
    const item = denseItem(notification.title, clockTime(notification.ts), notification.level === "error" ? "failed" : notification.level === "warning" ? "running" : "ready");
    const body = element("p");
    body.textContent = notification.body;
    item.append(body);
    const sessionId = notificationSession(notification, snapshot.kernel);
    if (sessionId) {
      const actions = element("div", "item-actions notification-actions");
      const open = actionButton(t("进入会话"), "ghost-button notification-open", () => {
        selectSession(sessionId);
        render();
      });
      const arrow = element("span", "notification-open-arrow");
      arrow.setAttribute("aria-hidden", "true");
      arrow.textContent = "→";
      open.append(arrow);
      actions.append(open);
      item.append(actions);
    }
    return item;
  });
  elements.notificationList.replaceChildren(...(nodes.length ? nodes : [emptyList(t("暂无通知"))]));
}

function renderApproval(snapshot: DesktopStoreSnapshot): void {
  const request = Object.values(snapshot.kernel.approvals).sort((left, right) => left.requestedAt.localeCompare(right.requestedAt))[0];
  if (!request) {
    const previousApproval = activeApprovalId;
    activeApprovalId = undefined;
    if (elements.approvalOverlay.hidden) return;
    updateAppInert();
    const finishHide = (): void => {
      if (activeApprovalId !== undefined) return;
      elements.approvalOverlay.hidden = true;
      updateAppInert();
      requestAnimationFrame(() => elements.composerInput.focus());
    };
    if (previousApproval) hideOverlayMotion(elements.approvalOverlay, elements.approvalDialog, finishHide);
    else elements.approvalOverlay.hidden = true;
    return;
  }
  if (settingsOpen && !savingSettings) closeSettings(false);
  const firstPaint = elements.approvalOverlay.hidden || activeApprovalId !== request.id;
  elements.approvalOverlay.hidden = false;
  updateAppInert();
  elements.approvalTitle.textContent = request.display.summary;
  elements.approvalSummary.textContent = t("Agent {value} 请求执行受保护操作。批准范围会被守护进程记录并强制执行。", { value: request.agentPath.join(" → ") });
  elements.approvalCapability.textContent = request.capability;
  elements.approvalTarget.textContent = request.canonicalTarget ?? request.display.cwd ?? t("未指定");
  elements.approvalReasons.textContent = request.riskReasons.join(t("；")) || t("策略要求确认");
  elements.approvalCommand.hidden = !request.display.command;
  elements.approvalCommand.textContent = request.display.command ?? "";
  // The buttons are rebuilt only for a different request. Replacing them on every
  // render destroys whichever one holds focus, which silently moved focus back to
  // the document whenever anything else re-rendered while the modal was open.
  if (activeApprovalId !== request.id) {
    const actions: HTMLButtonElement[] = [];
    const denialScope = request.allowedScopes[0] ?? "once";
    actions.push(approvalButton(t("拒绝"), "danger-ghost-button", request, false, denialScope));
    for (const scope of request.allowedScopes) {
      const label = scope === "once" ? t("仅此一次") : scope === "session" ? t("本会话允许") : t("此任务允许");
      actions.push(approvalButton(label, scope === "once" ? "primary-button" : "secondary-button", request, true, scope));
    }
    elements.approvalActions.replaceChildren(...actions);
    activeApprovalId = request.id;
    if (firstPaint) showOverlayMotion(elements.approvalOverlay, elements.approvalDialog);
    requestAnimationFrame(() => actions[0]?.focus());
  }
}

function approvalButton(
  label: string,
  className: string,
  request: ApprovalRequest,
  approved: boolean,
  scope: "once" | "session" | "job",
): HTMLButtonElement {
  return actionButton(label, className, () => void perform(`${approved ? t("批准") : t("拒绝")} ${request.id}`, {
    action: "approval.resolve",
    approvalId: request.id,
    approved,
    scope,
  }));
}

function renderInspection(): void {
  const result = inspection;
  elements.inspectionResult.hidden = !result;
  if (!result) {
    elements.inspectionResult.replaceChildren();
    return;
  }
  const title = element("b");
  title.textContent = `${result.kind} · ${result.name}@${result.resourceVersion}`;
  const digest = element("code");
  digest.textContent = result.digest;
  const summary = element("p");
  summary.textContent = `${t("{count} 个文件", { count: result.files.length })} · ${formatBytes(result.totalBytes)}${result.diagnostics.length ? ` · ${result.diagnostics.join(t("；"))}` : ""}`;
  const install = actionButton(result.installable ? t("信任并安装精确内容") : t("不可安装"), "secondary-button", () => {
    const stagingName = elements.stagingName.value.trim();
    if (stagingName) void perform(t("安装 {name}", { name: result.name }), { action: "resources.install", stagingName, expectedDigest: result.digest }, async () => {
      inspection = undefined;
      await refreshSideData();
    });
  });
  install.disabled = !result.installable || store.snapshot().stableConnection.phase !== "connected";
  elements.inspectionResult.replaceChildren(title, digest, summary, install);
}

function renderVersions(): void {
  if (!versions) return;
  elements.versionLine.textContent = `pSpore ${versions.pspore} · Pi ${versions.pi}`;
  elements.runtimeLine.textContent = `Electron ${versions.electron} · Node ${versions.node}`;
}

function selectedAgent(snapshot: DesktopStoreSnapshot): DesktopStoreSnapshot["kernel"]["agents"][string] | undefined {
  return findSelectedAgent(snapshot.kernel, snapshot.selectedSessionId);
}

function denseItem(titleValue: string, subtitleValue: string, status: string): HTMLElement {
  const item = element("article", "dense-item");
  const header = element("header");
  const title = element("b");
  const dot = element("i", `state-dot ${safeStatus(status)}`);
  title.append(dot, text(titleValue));
  const small = element("small");
  small.textContent = subtitleValue;
  header.append(title, small);
  item.append(header);
  return item;
}

function actionButton(label: string, className: string, listener: () => void): HTMLButtonElement {
  const button = element("button", className) as HTMLButtonElement;
  button.type = "button";
  button.textContent = label;
  button.addEventListener("click", listener);
  return button;
}

function emptyList(label: string): HTMLElement {
  const empty = element("div", "empty-list");
  empty.textContent = label;
  return empty;
}

function element(tag: string, className?: string): HTMLElement {
  const result = document.createElement(tag);
  if (className) result.className = className;
  return result;
}

function text(value: string): Text {
  return document.createTextNode(value);
}

function byId<T extends HTMLElement>(id: string): T {
  const value = document.getElementById(id);
  if (!value) throw new Error(`Missing desktop element #${id}`);
  return value as T;
}

function bindSecretField(
  input: HTMLInputElement,
  reveal: HTMLButtonElement,
  clear: HTMLInputElement,
): void {
  reveal.addEventListener("click", () => {
    const revealing = input.type === "password";
    input.type = revealing ? "text" : "password";
    reveal.textContent = revealing ? t("隐藏") : t("显示");
  });
  input.addEventListener("input", () => {
    if (input.value) clear.checked = false;
  });
  clear.addEventListener("change", () => {
    if (clear.checked) input.value = "";
  });
}

function resetSecretField(
  input: HTMLInputElement,
  reveal: HTMLButtonElement,
  clear: HTMLInputElement,
  configured: boolean,
  label: string,
): void {
  input.value = "";
  input.type = "password";
  input.placeholder = configured ? t("已配置；留空将保留") : t("输入 {label}", { label });
  reveal.textContent = t("显示");
  clear.checked = false;
}

function settingsStatus(settings: DesktopLlmSettings): string {
  const key = settings.hasApiKey ? t("已检测到私有 Key") : t("尚未保存 API Key");
  const cookie = settings.hasCookie ? t("已检测到 Cookie") : t("尚未保存 Cookie");
  return t("{key}；{cookie}。留空会保留当前值。", { key, cookie });
}

function missingElement(selector: string): never {
  throw new Error(`Missing desktop element ${selector}`);
}

function normalizedRole(role: string): "user" | "assistant" | "tool" | "runtime" {
  const normalized = role.toLowerCase();
  if (normalized.includes("tool")) return "tool";
  return normalized === "user" || normalized === "runtime" ? normalized : "assistant";
}

function safeStatus(value: string): string {
  const allowed = new Set(["ready", "active", "succeeded", "running", "connecting", "starting", "failed", "degraded", "blocked"]);
  return allowed.has(value) ? value : "unknown";
}

function initialTheme(): Theme {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === "dark" || stored === "light") return stored;
  } catch {
    // Fall through to the daylight default.
  }
  // The product default is the daylight (white & cobalt) theme.
  return "light";
}

/** Names the other language in that language, so it can be found without reading this one. */
function applyLanguageToggle(): void {
  const target = LANGUAGE_SWITCH[locale];
  elements.languageToggle.textContent = target.text;
  elements.languageToggle.lang = target.lang;
  elements.languageToggle.title = target.label;
  elements.languageToggle.setAttribute("aria-label", target.label);
}

function applyTheme(theme: Theme): void {
  document.documentElement.dataset["theme"] = theme;
  const nextLabel = theme === "dark" ? t("切换到浅色模式") : t("切换到深色模式");
  elements.themeToggle.setAttribute("aria-label", nextLabel);
  elements.themeToggle.title = nextLabel;
  elements.themeColor.content = theme === "dark" ? "#0c121b" : "#f4f7fb";
}

function friendlyConnectionMessage(message: string | undefined, phase: string): string {
  if (message?.includes("ENOENT") || message?.includes("daemon.sock")) {
    return t("本地守护进程正在启动，连接就绪后会自动恢复…");
  }
  return message ?? (phase === "connecting" ? t("正在连接本地守护进程…") : t("守护进程已断开，正在重试…"));
}

function isJobDefinition(value: unknown): value is JobDefinition {
  if (!isRecord(value) || value["version"] !== 1 || typeof value["id"] !== "string" || typeof value["enabled"] !== "boolean") return false;
  const schedule = value["schedule"];
  return isRecord(schedule) && typeof schedule["cron"] === "string" && typeof schedule["timezone"] === "string";
}

function isResourceEntry(value: unknown): value is ResourceCatalogEntry {
  if (!isRecord(value) || !isRecord(value["record"]) || !isRecord(value["health"])) return false;
  return typeof value["record"]["name"] === "string" && typeof value["record"]["digest"] === "string";
}

function isSkillCatalogEntry(value: unknown): value is SkillCatalogEntry {
  return isRecord(value)
    && typeof value["name"] === "string"
    && typeof value["path"] === "string"
    && (value["source"] === "installed" || value["source"] === "bundled" || value["source"] === "workspace")
    && (value["status"] === "active" || value["status"] === "skipped" || value["status"] === "shadowed");
}

function isInspection(value: unknown): value is StagedResourceInspection {
  return isRecord(value) && value["version"] === 1 && typeof value["name"] === "string" && typeof value["digest"] === "string" && Array.isArray(value["files"]);
}

function isSessionView(value: unknown): value is SessionView {
  return isRecord(value)
    && typeof value["sessionId"] === "string"
    && typeof value["upstreamSessionId"] === "string"
    && Array.isArray(value["messages"]);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
