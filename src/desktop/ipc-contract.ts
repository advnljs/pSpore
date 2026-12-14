import type { KernelState } from "../kernel/state.js";
import { MAX_PUBLISHED_STRING_CHARS } from "../protocol/limits.js";
import type { EventEnvelope } from "../protocol/schema.js";
import {
  decodeIndexingSettingsUpdate,
  type IndexingSettings,
  type IndexingSettingsUpdate,
} from "../settings/indexing-settings.js";
import {
  decodeLlmSettingsUpdate,
  type LlmSettings,
  type LlmSettingsUpdate,
  type ModelApi,
  type ThinkingLevel,
} from "../settings/llm-settings.js";
import { MAX_SESSION_CONTEXT_WINDOW, MIN_SESSION_CONTEXT_WINDOW } from "../settings/compaction-settings.js";
import type { DesktopLocale } from "./i18n.js";

export const DESKTOP_BOOTSTRAP_CHANNEL = "pspore:desktop:bootstrap";
export const DESKTOP_LANGUAGE_RELOAD_CHANNEL = "pspore:desktop:language:reload";
export const DESKTOP_SESSION_SELECTED_CHANNEL = "pspore:desktop:session:selected";
export const DESKTOP_RETRY_STARTUP_CHANNEL = "pspore:desktop:startup:retry";
export const DESKTOP_AGENT_UPGRADE_CHANNEL = "pspore:desktop:agent:upgrade";
export const DESKTOP_DISPATCH_CHANNEL = "pspore:desktop:dispatch";
export const DESKTOP_FRAME_CHANNEL = "pspore:desktop:frame";
export const DESKTOP_SETTINGS_GET_CHANNEL = "pspore:desktop:settings:get";
export const DESKTOP_SETTINGS_SAVE_CHANNEL = "pspore:desktop:settings:save";
export const DESKTOP_INDEXING_GET_CHANNEL = "pspore:desktop:indexing:get";
export const DESKTOP_INDEXING_SAVE_CHANNEL = "pspore:desktop:indexing:save";
export const DESKTOP_INDEXING_PICK_CHANNEL = "pspore:desktop:indexing:pick";
export const DESKTOP_ATTACH_CHANNEL = "pspore:desktop:composer:attach";
export const DESKTOP_ARTICLE_EXPORT_CHANNEL = "pspore:desktop:article:export";
export const DESKTOP_OPEN_LOCAL_PATH_CHANNEL = "pspore:desktop:open-local-path";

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
export const DAEMON_NOT_CONNECTED_MESSAGE = "pSpore daemon is not connected";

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

export function decodeAttachmentKind(value: unknown): DesktopAttachment["kind"] {
  if (value !== "file" && value !== "directory") throw new Error("Attachment kind must be file or directory");
  return value;
}

export type DesktopFrame =
  | { version: 1; kind: "notification.open"; sessionId?: string }
  | { version: 1; kind: "connection"; connection: DesktopConnectionState }
  | { version: 1; kind: "snapshot"; snapshot: KernelState; cursors: Record<string, number> }
  | { version: 1; kind: "event"; event: EventEnvelope }
  | {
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

export type DesktopCommand =
  | { action: "prompt"; text: string; sessionId: string }
  | { action: "steer"; text: string; sessionId: string }
  | { action: "follow_up"; text: string; sessionId: string }
  | { action: "abort"; sessionId: string }
  | { action: "compact"; sessionId: string }
  | { action: "session.create"; title?: string }
  | { action: "session.rename"; sessionId: string; title: string }
  | { action: "session.pin"; sessionId: string; pinned: boolean }
  /** `tokens: null` clears the cap so the session follows the model again. */
  | { action: "session.context-window"; sessionId: string; tokens: number | null }
  | { action: "session.delete"; sessionId: string }
  /** Loads a listed session that is not loaded yet. */
  | { action: "session.open"; sessionId: string }
  | { action: "session.transcript"; sessionId: string; from?: number; limit?: number }
  | { action: "session.interrupted"; sessionId: string }
  | { action: "session.interrupted.dismiss"; sessionId: string; id: string }
  | { action: "session.message"; sessionId: string; id?: string; index?: number; offset?: number; limit?: number }
  | { action: "queue.send-now"; sessionId: string; index: number }
  | { action: "queue.cancel"; sessionId: string; mode: "steering" | "followUp"; index: number; revision: number }
  | { action: "approval.resolve"; approvalId: string; approved: boolean; scope: "once" | "session" | "job" }
  | { action: "jobs.list" }
  | { action: "runs.list" }
  | { action: "notifications.list" }
  | { action: "job.run"; jobId: string }
  | { action: "run.cancel"; runId: string }
  | { action: "agents.list" }
  | { action: "agent.spawn"; objective: string; parentId: string }
  | { action: "agent.send"; agentId: string; message: string; mode: "steer" | "follow_up" | "next" }
  | { action: "agent.join"; agentIds: string[] }
  | { action: "agent.cancel"; agentId: string }
  | { action: "agent.delete"; agentId: string }
  | { action: "mcp.servers" }
  | { action: "mcp.tools" }
  | { action: "tools.list" }
  | { action: "mcp.discover"; serverId: string }
  | { action: "mcp.ping"; serverId: string }
  | { action: "resources.list" }
  | { action: "skills.list" }
  | { action: "skills.catalog" }
  | { action: "plugins.list" }
  | { action: "resources.inspect"; stagingName: string }
  | { action: "resources.install"; stagingName: string; expectedDigest: string }
  | { action: "resources.disable"; kind: "skill" | "host-plugin"; name: string; expectedDigest: string }
  | { action: "article.list"; sessionId: string }
  | { action: "article.get"; sessionId: string; id: string; version?: number; offset?: number; limit?: number }
  | { action: "article.preview"; sessionId: string; toolCallId: string; offset?: number; limit?: number };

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
  openLocalPath(request: { path: string; action: "open" | "reveal" } | string): Promise<void>;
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

export function decodeDesktopIndexingSettingsUpdate(value: unknown): DesktopIndexingSettingsUpdate {
  return decodeIndexingSettingsUpdate(value, "desktop indexing settings");
}

export type DesktopLlmSettings = LlmSettings;
export type DesktopLlmSettingsUpdate = LlmSettingsUpdate;

export interface DesktopSettingsSaveResult {
  settings: DesktopLlmSettings;
  indexing?: DesktopIndexingSettings;
  applied: boolean;
  restartRequired: boolean;
  message: string;
}

export function decodeDesktopLlmSettingsUpdate(value: unknown): DesktopLlmSettingsUpdate {
  return decodeLlmSettingsUpdate(value, "desktop LLM settings");
}

export function decodeDesktopCommand(value: unknown): DesktopCommand {
  const input = object(value, "desktop command");
  const action = boundedString(input["action"], "desktop command.action", 64);
  switch (action) {
    case "prompt":
    case "steer":
    case "follow_up":
      exactKeys(input, ["action", "text", "sessionId"], action);
      return {
        action,
        text: boundedString(input["text"], `${action}.text`, 65_536),
        sessionId: identifier(input["sessionId"], `${action}.sessionId`),
      };
    case "abort":
    case "compact":
    case "session.delete":
    case "session.open":
    case "session.interrupted":
      exactKeys(input, ["action", "sessionId"], action);
      return { action, sessionId: identifier(input["sessionId"], `${action}.sessionId`) };
    case "session.interrupted.dismiss":
      exactKeys(input, ["action", "sessionId", "id"], action);
      return { action, sessionId: identifier(input["sessionId"], `${action}.sessionId`), id: identifier(input["id"], `${action}.id`) };
    case "session.create": {
      exactKeys(input, ["action", "title"], action, ["title"]);
      const title = input["title"];
      return {
        action,
        ...(title === undefined ? {} : { title: boundedString(title, "session.create.title", 120) }),
      };
    }
    case "session.rename":
      exactKeys(input, ["action", "sessionId", "title"], action);
      return {
        action,
        sessionId: identifier(input["sessionId"], "session.rename.sessionId"),
        title: boundedString(input["title"], "session.rename.title", 120),
      };
    case "session.pin":
      exactKeys(input, ["action", "sessionId", "pinned"], action);
      if (typeof input["pinned"] !== "boolean") throw new Error("session.pin.pinned must be boolean");
      return { action, sessionId: identifier(input["sessionId"], "session.pin.sessionId"), pinned: input["pinned"] };
    case "session.context-window": {
      exactKeys(input, ["action", "sessionId", "tokens"], action);
      const tokens = input["tokens"];
      if (tokens !== null && (!Number.isSafeInteger(tokens) || Number(tokens) < MIN_SESSION_CONTEXT_WINDOW
        || Number(tokens) > MAX_SESSION_CONTEXT_WINDOW)) {
        throw new Error(`session.context-window.tokens must be null or an integer from ${MIN_SESSION_CONTEXT_WINDOW} to ${MAX_SESSION_CONTEXT_WINDOW}`);
      }
      return { action, sessionId: identifier(input["sessionId"], "session.context-window.sessionId"), tokens: tokens as number | null };
    }
    case "session.transcript": {
      exactKeys(input, ["action", "sessionId", "from", "limit"], action, ["from", "limit"]);
      const from = input["from"];
      const limit = input["limit"];
      return {
        action,
        sessionId: identifier(input["sessionId"], "session.transcript.sessionId"),
        ...(from === undefined ? {} : { from: nonNegativeInteger(from, "session.transcript.from", Number.MAX_SAFE_INTEGER) }),
        ...(limit === undefined ? {} : { limit: nonNegativeInteger(limit, "session.transcript.limit", 500) }),
      };
    }
    case "session.message": {
      exactKeys(input, ["action", "sessionId", "id", "index", "offset", "limit"], action, ["id", "index", "offset", "limit"]);
      const id = input["id"];
      const index = input["index"];
      const offset = input["offset"];
      const limit = input["limit"];
      if (id === undefined && index === undefined) throw new Error("session.message needs id or index");
      return {
        action,
        sessionId: identifier(input["sessionId"], "session.message.sessionId"),
        ...(id === undefined ? {} : { id: boundedString(id, "session.message.id", 200) }),
        ...(index === undefined ? {} : { index: nonNegativeInteger(index, "session.message.index", Number.MAX_SAFE_INTEGER) }),
        ...(offset === undefined ? {} : { offset: nonNegativeInteger(offset, "session.message.offset", Number.MAX_SAFE_INTEGER) }),
        ...(limit === undefined ? {} : { limit: nonNegativeInteger(limit, "session.message.limit", MAX_PUBLISHED_STRING_CHARS) }),
      };
    }
    case "queue.send-now":
      exactKeys(input, ["action", "sessionId", "index"], action);
      return {
        action,
        sessionId: identifier(input["sessionId"], "queue.send-now.sessionId"),
        index: nonNegativeInteger(input["index"], "queue.send-now.index", 10_000),
      };
    case "queue.cancel":
      exactKeys(input, ["action", "sessionId", "mode", "index", "revision"], "command");
      if (input["mode"] !== "steering" && input["mode"] !== "followUp") throw new Error("queue.cancel.mode is invalid");
      return {
        action,
        sessionId: identifier(input["sessionId"], "queue.cancel.sessionId"),
        mode: input["mode"],
        index: nonNegativeInteger(input["index"], "queue.cancel.index", 10_000),
        revision: nonNegativeInteger(input["revision"], "queue.cancel.revision", Number.MAX_SAFE_INTEGER),
      };
    case "tools.list":
    case "jobs.list":
    case "runs.list":
    case "notifications.list":
    case "agents.list":
    case "mcp.servers":
    case "mcp.tools":
    case "resources.list":
    case "skills.list":
    case "skills.catalog":
    case "plugins.list":
      exactKeys(input, ["action"], action);
      return { action };
    case "approval.resolve": {
      exactKeys(input, ["action", "approvalId", "approved", "scope"], action);
      const approved = input["approved"];
      if (typeof approved !== "boolean") throw new Error("approval.resolve.approved must be boolean");
      return {
        action,
        approvalId: identifier(input["approvalId"], "approval.resolve.approvalId"),
        approved,
        scope: enumeration(input["scope"], ["once", "session", "job"], "approval.resolve.scope"),
      };
    }
    case "job.run":
      exactKeys(input, ["action", "jobId"], action);
      return { action, jobId: identifier(input["jobId"], "job.run.jobId") };
    case "run.cancel":
      exactKeys(input, ["action", "runId"], action);
      return { action, runId: identifier(input["runId"], "run.cancel.runId") };
    case "agent.spawn":
      exactKeys(input, ["action", "objective", "parentId"], action);
      return {
        action,
        objective: boundedString(input["objective"], "agent.spawn.objective", 16_384),
        parentId: identifier(input["parentId"], "agent.spawn.parentId"),
      };
    case "agent.send":
      exactKeys(input, ["action", "agentId", "message", "mode"], action);
      return {
        action,
        agentId: identifier(input["agentId"], "agent.send.agentId"),
        message: boundedString(input["message"], "agent.send.message", 65_536),
        mode: enumeration(input["mode"], ["steer", "follow_up", "next"], "agent.send.mode"),
      };
    case "agent.join":
      exactKeys(input, ["action", "agentIds"], action);
      return { action, agentIds: identifierArray(input["agentIds"], "agent.join.agentIds", 32) };
    case "agent.cancel":
    case "agent.delete":
      exactKeys(input, ["action", "agentId"], action);
      return { action, agentId: identifier(input["agentId"], `${action}.agentId`) };
    case "mcp.discover":
    case "mcp.ping":
      exactKeys(input, ["action", "serverId"], action);
      return { action, serverId: identifier(input["serverId"], `${action}.serverId`) };
    case "resources.inspect":
      exactKeys(input, ["action", "stagingName"], action);
      return { action, stagingName: resourceName(input["stagingName"], "resources.inspect.stagingName") };
    case "resources.install":
      exactKeys(input, ["action", "stagingName", "expectedDigest"], action);
      return {
        action,
        stagingName: resourceName(input["stagingName"], "resources.install.stagingName"),
        expectedDigest: digest(input["expectedDigest"], "resources.install.expectedDigest"),
      };
    case "resources.disable":
      exactKeys(input, ["action", "kind", "name", "expectedDigest"], action);
      return {
        action,
        kind: enumeration(input["kind"], ["skill", "host-plugin"], "resources.disable.kind"),
        name: identifier(input["name"], "resources.disable.name"),
        expectedDigest: digest(input["expectedDigest"], "resources.disable.expectedDigest"),
      };
    case "article.list":
      exactKeys(input, ["action", "sessionId"], action);
      return { action, sessionId: identifier(input["sessionId"], "article.list.sessionId") };
    case "article.get": {
      exactKeys(input, ["action", "sessionId", "id", "version", "offset", "limit"], action, ["version", "offset", "limit"]);
      const version = input["version"];
      const offset = input["offset"];
      const limit = input["limit"];
      return {
        action,
        sessionId: identifier(input["sessionId"], "article.get.sessionId"),
        id: articleId(input["id"], "article.get.id"),
        ...(version === undefined ? {} : { version: nonNegativeInteger(version, "article.get.version", 100) }),
        ...(offset === undefined ? {} : { offset: nonNegativeInteger(offset, "article.get.offset", Number.MAX_SAFE_INTEGER) }),
        ...(limit === undefined ? {} : { limit: nonNegativeInteger(limit, "article.get.limit", MAX_PUBLISHED_STRING_CHARS) }),
      };
    }
    case "article.preview": {
      exactKeys(input, ["action", "sessionId", "toolCallId", "offset", "limit"], action, ["offset", "limit"]);
      const offset = input["offset"];
      const limit = input["limit"];
      return {
        action,
        sessionId: identifier(input["sessionId"], "article.preview.sessionId"),
        toolCallId: identifier(input["toolCallId"], "article.preview.toolCallId"),
        ...(offset === undefined ? {} : { offset: nonNegativeInteger(offset, "article.preview.offset", Number.MAX_SAFE_INTEGER) }),
        ...(limit === undefined ? {} : { limit: nonNegativeInteger(limit, "article.preview.limit", MAX_PUBLISHED_STRING_CHARS) }),
      };
    }
    default:
      throw new Error(`Desktop action is not allowlisted: ${action}`);
  }
}

export function toProtocolInvocation(
  command: DesktopCommand,
  paths: { stagingPath(name: string): string },
): DesktopProtocolInvocation {
  switch (command.action) {
    case "prompt":
      return { type: "session.prompt", payload: { text: command.text, mode: "auto" }, sessionId: command.sessionId };
    case "steer":
      return { type: "session.prompt", payload: { text: command.text, mode: "steer" }, sessionId: command.sessionId };
    case "follow_up":
      return { type: "session.prompt", payload: { text: command.text, mode: "follow_up" }, sessionId: command.sessionId };
    case "abort":
      return { type: "session.abort", payload: { reason: "Electron user requested abort" }, sessionId: command.sessionId };
    case "compact":
      return { type: "session.compact", payload: {}, sessionId: command.sessionId };
    case "session.create":
      return { type: "session.create", payload: command.title === undefined ? {} : { title: command.title } };
    case "session.rename":
      return { type: command.action, payload: { title: command.title }, sessionId: command.sessionId };
    case "session.pin":
      return { type: command.action, payload: { pinned: command.pinned }, sessionId: command.sessionId };
    case "session.context-window":
      return { type: command.action, payload: { tokens: command.tokens }, sessionId: command.sessionId };
    case "session.delete":
      return { type: "session.delete", payload: {}, sessionId: command.sessionId };
    case "session.open":
      return { type: "session.open", payload: {}, sessionId: command.sessionId };
    case "session.transcript":
      return {
        type: "session.transcript",
        payload: {
          ...(command.from === undefined ? {} : { from: command.from }),
          ...(command.limit === undefined ? {} : { limit: command.limit }),
        },
        sessionId: command.sessionId,
      };
    case "session.interrupted":
      return { type: "session.snapshot", payload: { interruptedOnly: true }, sessionId: command.sessionId };
    case "session.interrupted.dismiss":
      return { type: command.action, payload: { id: command.id }, sessionId: command.sessionId };
    case "session.message":
      return {
        type: "session.message",
        payload: {
          ...(command.id === undefined ? {} : { id: command.id }),
          ...(command.index === undefined ? {} : { index: command.index }),
          ...(command.offset === undefined ? {} : { offset: command.offset }),
          ...(command.limit === undefined ? {} : { limit: command.limit }),
        },
        sessionId: command.sessionId,
      };
    case "queue.send-now":
      return { type: "session.queue.send-now", payload: { index: command.index }, sessionId: command.sessionId };
    case "queue.cancel":
      return { type: "session.queue.cancel", payload: { mode: command.mode, index: command.index, revision: command.revision }, sessionId: command.sessionId };
    case "approval.resolve":
      return {
        type: "approval.resolve",
        payload: { approvalId: command.approvalId, approved: command.approved, scope: command.scope },
      };
    case "tools.list":
    case "jobs.list":
    case "runs.list":
    case "notifications.list":
    case "agents.list":
    case "mcp.servers":
    case "mcp.tools":
    case "resources.list":
    case "skills.list":
    case "skills.catalog":
    case "plugins.list":
      return { type: command.action, payload: {} };
    case "job.run":
      return { type: "job.run", payload: { jobId: command.jobId } };
    case "run.cancel":
      return { type: "run.cancel", payload: { runId: command.runId, reason: "cancelled from Electron" } };
    case "agent.spawn":
      return {
        type: "agent.spawn",
        payload: {
          parentId: command.parentId,
          objective: command.objective,
          workspaceMode: "shared-read",
          budget: {
            maxTurns: 8,
            maxToolCalls: 24,
            maxInputTokens: 50_000,
            maxOutputTokens: 8_000,
            maxChildren: 0,
          },
        },
      };
    case "agent.send":
      return {
        type: "agent.send",
        payload: { agentId: command.agentId, message: command.message, mode: command.mode },
      };
    case "agent.join":
      return { type: "agent.join", payload: { agentIds: command.agentIds, timeoutMs: 300_000 } };
    case "agent.cancel":
      return { type: "agent.cancel", payload: { agentId: command.agentId, reason: "cancelled from Electron" } };
    case "agent.delete":
      return { type: "agent.delete", payload: { agentId: command.agentId } };
    case "mcp.discover":
      return { type: "mcp.discover", payload: { serverId: command.serverId } };
    case "mcp.ping":
      return { type: "mcp.ping", payload: { serverId: command.serverId } };
    case "resources.inspect":
      return { type: "resources.inspect", payload: { stagingPath: paths.stagingPath(command.stagingName) } };
    case "resources.install":
      return {
        type: "resources.install",
        payload: { stagingPath: paths.stagingPath(command.stagingName), expectedDigest: command.expectedDigest },
      };
    case "resources.disable":
      return {
        type: "resources.disable",
        payload: { kind: command.kind, name: command.name, expectedDigest: command.expectedDigest },
      };
    case "article.list":
      return { type: "article.list", payload: {}, sessionId: command.sessionId };
    case "article.get":
      return {
        type: "article.get",
        payload: {
          id: command.id,
          ...(command.version === undefined ? {} : { version: command.version }),
          ...(command.offset === undefined ? {} : { offset: command.offset }),
          ...(command.limit === undefined ? {} : { limit: command.limit }),
        },
        sessionId: command.sessionId,
      };
    case "article.preview":
      return {
        type: "article.preview",
        payload: {
          toolCallId: command.toolCallId,
          ...(command.offset === undefined ? {} : { offset: command.offset }),
          ...(command.limit === undefined ? {} : { limit: command.limit }),
        },
        sessionId: command.sessionId,
      };
  }
}

function object(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${path} must be an object`);
  return value as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[], path: string, optional: readonly string[] = []): void {
  const expected = new Set(keys);
  const optionalKeys = new Set(optional);
  const unknown = Object.keys(value).filter((key) => !expected.has(key));
  if (unknown.length > 0) throw new Error(`${path} contains unknown fields: ${unknown.join(", ")}`);
  for (const key of keys) if (!optionalKeys.has(key) && !(key in value)) throw new Error(`${path}.${key} is required`);
}

function boundedString(value: unknown, path: string, maximum: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > maximum || /[\u0000]/.test(value)) {
    throw new Error(`${path} must be a non-empty string of at most ${maximum} characters`);
  }
  return value;
}

function articleId(value: unknown, path: string): string {
  const id = identifier(value, path);
  if (!/^art_[a-f0-9]{12}$/.test(id)) throw new Error(`${path} is not an article id`);
  return id;
}

export function decodeArticleExportRequest(value: unknown): ArticleExportRequest {
  const input = object(value, "article export");
  exactKeys(input, ["id", "version", "format"], "article export");
  return {
    id: articleId(input["id"], "article export.id"),
    version: nonNegativeInteger(input["version"], "article export.version", 100),
    format: enumeration(input["format"], ["txt", "md", "docx", "pdf"], "article export.format"),
  };
}

export function decodeSelectedSession(value: unknown): string {
  return identifier(value, "selected session");
}

export function decodeDesktopLanguageReload(value: unknown): DesktopLanguageReload {
  const input = object(value, "language reload");
  exactKeys(input, ["active", "parked"], "language reload");
  const parked = input["parked"];
  if (!Array.isArray(parked) || parked.length > 32) throw new Error("Invalid parked language reload drafts");
  return { active: decodeDesktopComposerDraft(input["active"]), parked: parked.map(decodeDesktopComposerDraft) };
}

function decodeDesktopComposerDraft(value: unknown): DesktopComposerDraft {
  const input = object(value, "composer draft");
  exactKeys(input, ["target", "text", "attachments", "selectionStart", "selectionEnd", "selectionDirection"], "composer draft");
  const target = object(input["target"], "language reload target");
  exactKeys(target, ["sessionId", "upstreamSessionId"], "language reload target", ["upstreamSessionId"]);
  const text = input["text"];
  if (typeof text !== "string" || text.length > 65_536) throw new Error("Invalid language reload draft text");
  const selectionStart = nonNegativeInteger(input["selectionStart"], "language reload selection start", text.length);
  const selectionEnd = nonNegativeInteger(input["selectionEnd"], "language reload selection end", text.length);
  if (selectionStart > selectionEnd) throw new Error("Invalid language reload selection range");
  const attachments = input["attachments"];
  if (!Array.isArray(attachments) || attachments.length > 32) throw new Error("Invalid language reload attachments");
  return {
    target: {
      sessionId: decodeSelectedSession(target["sessionId"]),
      ...(target["upstreamSessionId"] === undefined ? {} : { upstreamSessionId: identifier(target["upstreamSessionId"], "transcript ID") }),
    },
    text,
    attachments: attachments.map((value) => {
      const entry = object(value, "language reload attachment");
      exactKeys(entry, ["path", "kind"], "language reload attachment");
      return {
        path: boundedString(entry["path"], "language reload attachment path", 4_096),
        kind: decodeAttachmentKind(entry["kind"]),
      };
    }),
    selectionStart,
    selectionEnd,
    selectionDirection: enumeration(input["selectionDirection"], ["forward", "backward", "none"], "language reload selection direction"),
  };
}

export function decodeAgentInstanceId(value: unknown): string {
  return identifier(value, "Agent instance");
}

function identifier(value: unknown, path: string): string {
  const text = boundedString(value, path, 128);
  if (/[\u0000-\u001f]/.test(text)) throw new Error(`${path} contains control characters`);
  return text;
}

function identifierArray(value: unknown, path: string, maximum: number): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > maximum) {
    throw new Error(`${path} must contain 1-${maximum} identifiers`);
  }
  const result = value.map((item, index) => identifier(item, `${path}[${index}]`));
  if (new Set(result).size !== result.length) throw new Error(`${path} must not contain duplicates`);
  return result;
}

function nonNegativeInteger(value: unknown, path: string, maximum: number): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0 || Number(value) > maximum) {
    throw new Error(`${path} must be an integer between 0 and ${maximum}`);
  }
  return Number(value);
}

function resourceName(value: unknown, path: string): string {
  const text = boundedString(value, path, 128);
  if (text === "." || text === ".." || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(text)) {
    throw new Error(`${path} must be one top-level staging resource name`);
  }
  return text;
}

function digest(value: unknown, path: string): string {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) throw new Error(`${path} must be a lowercase SHA-256`);
  return value;
}

function enumeration<const T extends string>(value: unknown, allowed: readonly T[], path: string): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) throw new Error(`${path} must be one of: ${allowed.join(", ")}`);
  return value as T;
}
