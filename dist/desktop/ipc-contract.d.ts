import type { KernelState } from "../kernel/state.js";
import type { EventEnvelope } from "../protocol/schema.js";
import { type IndexingSettings, type IndexingSettingsUpdate } from "../settings/indexing-settings.js";
import { type LlmSettings, type LlmSettingsUpdate, type ModelApi, type ThinkingLevel } from "../settings/llm-settings.js";
import type { DesktopLocale } from "./i18n.js";
export declare const DESKTOP_BOOTSTRAP_CHANNEL = "pspore:desktop:bootstrap";
export declare const DESKTOP_LANGUAGE_RELOAD_CHANNEL = "pspore:desktop:language:reload";
export declare const DESKTOP_SESSION_SELECTED_CHANNEL = "pspore:desktop:session:selected";
export declare const DESKTOP_RETRY_STARTUP_CHANNEL = "pspore:desktop:startup:retry";
export declare const DESKTOP_AGENT_UPGRADE_CHANNEL = "pspore:desktop:agent:upgrade";
export declare const DESKTOP_DISPATCH_CHANNEL = "pspore:desktop:dispatch";
export declare const DESKTOP_FRAME_CHANNEL = "pspore:desktop:frame";
export declare const DESKTOP_SETTINGS_GET_CHANNEL = "pspore:desktop:settings:get";
export declare const DESKTOP_SETTINGS_SAVE_CHANNEL = "pspore:desktop:settings:save";
export declare const DESKTOP_INDEXING_GET_CHANNEL = "pspore:desktop:indexing:get";
export declare const DESKTOP_INDEXING_SAVE_CHANNEL = "pspore:desktop:indexing:save";
export declare const DESKTOP_INDEXING_PICK_CHANNEL = "pspore:desktop:indexing:pick";
export declare const DESKTOP_ATTACH_CHANNEL = "pspore:desktop:composer:attach";
export declare const DESKTOP_ARTICLE_EXPORT_CHANNEL = "pspore:desktop:article:export";
export declare const DESKTOP_OPEN_LOCAL_PATH_CHANNEL = "pspore:desktop:open-local-path";
export type ArticleExportFormat = "txt" | "md" | "docx" | "pdf";
export interface ArticleExportRequest {
    id: string;
    version: number;
    format: ArticleExportFormat;
}
export interface ArticleExportResult {
    saved: boolean;
    path?: string;
    message: string;
}
/**
 * Thrown before a command is written to the socket, so a caller may safely retry
 * it once the bridge reconnects. Never used for a command that was already sent.
 */
export declare const DAEMON_NOT_CONNECTED_MESSAGE = "pSpore daemon is not connected";
export type DesktopConnectionPhase = "connecting" | "connected" | "disconnected";
export interface DesktopConnectionState {
    phase: DesktopConnectionPhase;
    attempt: number;
    message?: string;
    instanceId?: string;
    startupFailed?: true;
    canStartAgent?: true;
    agentUpgradeRequired?: true;
}
export interface DesktopVersions {
    pspore: string;
    pi: string;
    electron: string;
    node: string;
}
export interface DesktopBootstrap {
    version: 1;
    connection: DesktopConnectionState;
    snapshot: KernelState | null;
    cursors: Record<string, number>;
    versions: DesktopVersions;
    /**
     * Well-known directories the renderer can offer without asking the user to
     * find them. Added by the Electron main process, which is the only side that
     * can resolve them, so the daemon bridge leaves it out.
     */
    places?: DesktopPlaces;
    languageReload?: DesktopLanguageReload;
}
export interface DesktopPlaces {
    /** The user's desktop directory, wherever this system keeps it. */
    desktop: string;
    home: string;
}
/** One file or directory the composer will reference by path. */
export interface DesktopAttachment {
    path: string;
    kind: "file" | "directory";
}
export interface DesktopComposerTarget {
    sessionId: string;
    upstreamSessionId?: string;
}
export interface DesktopComposerDraft {
    target: DesktopComposerTarget;
    text: string;
    attachments: DesktopAttachment[];
    selectionStart: number;
    selectionEnd: number;
    selectionDirection: "forward" | "backward" | "none";
}
/** Transient composer state for the one reload triggered by a language switch. */
export interface DesktopLanguageReload {
    active: DesktopComposerDraft;
    parked: DesktopComposerDraft[];
}
export declare function decodeAttachmentKind(value: unknown): DesktopAttachment["kind"];
export type DesktopFrame = {
    version: 1;
    kind: "notification.open";
    sessionId?: string;
} | {
    version: 1;
    kind: "connection";
    connection: DesktopConnectionState;
} | {
    version: 1;
    kind: "snapshot";
    snapshot: KernelState;
    cursors: Record<string, number>;
} | {
    version: 1;
    kind: "event";
    event: EventEnvelope;
} | {
    version: 1;
    kind: "delta";
    streamId: string;
    fromSeq: number;
    seq: number;
    /** Transient events the daemon shed for this client just before `fromSeq`. */
    skipped?: number;
    sessionId: string;
    /** Transcript item this coalesced run of deltas belongs to. */
    itemId: string;
    channel: "text" | "thinking";
    text: string;
};
export type DesktopCommand = {
    action: "prompt";
    text: string;
    sessionId: string;
} | {
    action: "steer";
    text: string;
    sessionId: string;
} | {
    action: "follow_up";
    text: string;
    sessionId: string;
} | {
    action: "abort";
    sessionId: string;
} | {
    action: "compact";
    sessionId: string;
} | {
    action: "session.create";
    title?: string;
} | {
    action: "session.rename";
    sessionId: string;
    title: string;
} | {
    action: "session.pin";
    sessionId: string;
    pinned: boolean;
}
/** `tokens: null` clears the cap so the session follows the model again. */
 | {
    action: "session.context-window";
    sessionId: string;
    tokens: number | null;
} | {
    action: "session.delete";
    sessionId: string;
}
/** Loads a listed session that is not loaded yet. */
 | {
    action: "session.open";
    sessionId: string;
} | {
    action: "session.transcript";
    sessionId: string;
    from?: number;
    limit?: number;
} | {
    action: "session.interrupted";
    sessionId: string;
} | {
    action: "session.interrupted.dismiss";
    sessionId: string;
    id: string;
} | {
    action: "session.message";
    sessionId: string;
    id?: string;
    index?: number;
    offset?: number;
    limit?: number;
} | {
    action: "queue.send-now";
    sessionId: string;
    index: number;
} | {
    action: "queue.cancel";
    sessionId: string;
    mode: "steering" | "followUp";
    index: number;
    revision: number;
} | {
    action: "approval.resolve";
    approvalId: string;
    approved: boolean;
    scope: "once" | "session" | "job";
} | {
    action: "jobs.list";
} | {
    action: "runs.list";
} | {
    action: "notifications.list";
} | {
    action: "job.run";
    jobId: string;
} | {
    action: "run.cancel";
    runId: string;
} | {
    action: "agents.list";
} | {
    action: "agent.spawn";
    objective: string;
    parentId: string;
} | {
    action: "agent.send";
    agentId: string;
    message: string;
    mode: "steer" | "follow_up" | "next";
} | {
    action: "agent.join";
    agentIds: string[];
} | {
    action: "agent.cancel";
    agentId: string;
} | {
    action: "agent.delete";
    agentId: string;
} | {
    action: "mcp.servers";
} | {
    action: "mcp.tools";
} | {
    action: "tools.list";
} | {
    action: "mcp.discover";
    serverId: string;
} | {
    action: "mcp.ping";
    serverId: string;
} | {
    action: "resources.list";
} | {
    action: "skills.list";
} | {
    action: "skills.catalog";
} | {
    action: "plugins.list";
} | {
    action: "resources.inspect";
    stagingName: string;
} | {
    action: "resources.install";
    stagingName: string;
    expectedDigest: string;
} | {
    action: "resources.disable";
    kind: "skill" | "host-plugin";
    name: string;
    expectedDigest: string;
} | {
    action: "article.list";
    sessionId: string;
} | {
    action: "article.get";
    sessionId: string;
    id: string;
    version?: number;
    offset?: number;
    limit?: number;
} | {
    action: "article.preview";
    sessionId: string;
    toolCallId: string;
    offset?: number;
    limit?: number;
};
export interface DesktopProtocolInvocation {
    type: string;
    payload: Record<string, unknown>;
    sessionId?: string;
}
export interface DesktopApi {
    /** Reports the window's interface language, which main-process dialogs follow. */
    bootstrap(locale?: DesktopLocale): Promise<DesktopBootstrap>;
    reloadLanguage(state: DesktopLanguageReload): Promise<void>;
    reportSelectedSession(sessionId: string): Promise<void>;
    retryStartup(): Promise<void>;
    upgradeAgent(instanceId: string): Promise<void>;
    dispatch(command: DesktopCommand): Promise<unknown>;
    getSettings(): Promise<DesktopLlmSettings>;
    saveSettings(settings: DesktopLlmSettingsUpdate, indexing?: DesktopIndexingSettingsUpdate): Promise<DesktopSettingsSaveResult>;
    getIndexing(): Promise<DesktopIndexingSettings>;
    saveIndexing(settings: DesktopIndexingSettingsUpdate): Promise<DesktopIndexingSaveResult>;
    /** Opens a native directory chooser; resolves to undefined when cancelled. */
    pickIndexDirectory(): Promise<string | undefined>;
    /**
     * Opens a native chooser; the renderer has no path of its own. Files and
     * directories are separate calls because the GTK chooser on Linux honours
     * only one of the two, and silently answers with directories when asked for
     * both — so "attach a file" would never reach a file.
     */
    pickAttachments(kind: DesktopAttachment["kind"]): Promise<DesktopAttachment[]>;
    /** Resolve only an operating-system-backed File supplied by a user drag. */
    getPathForFile(file: unknown): string;
    exportArticle(request: ArticleExportRequest): Promise<ArticleExportResult>;
    /**
     * Open a local file or directory, or reveal it in its parent folder.
     * A bare string is treated as "open" by the main process.
     */
    openLocalPath(request: {
        path: string;
        action: "open" | "reveal";
    } | string): Promise<void>;
    subscribe(listener: (frame: DesktopFrame) => void): () => void;
}
export type DesktopModelApi = ModelApi;
export type DesktopThinkingLevel = ThinkingLevel;
export type DesktopIndexingSettings = IndexingSettings;
export type DesktopIndexingSettingsUpdate = IndexingSettingsUpdate;
export interface DesktopIndexingSaveResult {
    settings: DesktopIndexingSettings;
    applied: boolean;
    message: string;
}
export declare function decodeDesktopIndexingSettingsUpdate(value: unknown): DesktopIndexingSettingsUpdate;
export type DesktopLlmSettings = LlmSettings;
export type DesktopLlmSettingsUpdate = LlmSettingsUpdate;
export interface DesktopSettingsSaveResult {
    settings: DesktopLlmSettings;
    indexing?: DesktopIndexingSettings;
    applied: boolean;
    restartRequired: boolean;
    message: string;
}
export declare function decodeDesktopLlmSettingsUpdate(value: unknown): DesktopLlmSettingsUpdate;
export declare function decodeDesktopCommand(value: unknown): DesktopCommand;
export declare function toProtocolInvocation(command: DesktopCommand, paths: {
    stagingPath(name: string): string;
}): DesktopProtocolInvocation;
export declare function decodeArticleExportRequest(value: unknown): ArticleExportRequest;
export declare function decodeSelectedSession(value: unknown): string;
export declare function decodeDesktopLanguageReload(value: unknown): DesktopLanguageReload;
export declare function decodeAgentInstanceId(value: unknown): string;
//# sourceMappingURL=ipc-contract.d.ts.map