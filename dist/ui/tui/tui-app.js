import { randomUUID } from "node:crypto";
import { getKeybindings, ProcessTerminal, TuiAltScreen } from "@earendil-works/pi-tui";
import { ProtocolClient } from "../../protocol/client.js";
import { ACTIVE_TRANSCRIPTS_CAPABILITY } from "../../protocol/active-transcripts.js";
import { BYPASS_PERMISSION_MODE, decodeLlmSettingsUpdate, defaultModelFor, MODEL_APIS, PERMISSION_MODES, permissionModeSummary, PROVIDER_OPTIONS, THINKING_LEVELS, } from "../../settings/llm-settings.js";
import { canSubmitTuiInput, TuiStore } from "./store.js";
import { TUI_HELP_LINES } from "./commands.js";
import { PsporeTuiView } from "./view.js";
import { activityDetailLines } from "../shared/activity.js";
import { conversationIntent, selectedAgent } from "../shared/presentation.js";
import { missingHistoryPage } from "../shared/protocol-state.js";
export const MODEL_SETUP_OFFER_PROMPT = "Run the model setup wizard now? [Y/n]";
export const MODEL_SETUP_OFFER_LINES = [
    "No model is configured yet, so prompts would fail with model_not_configured.",
    "",
    "The wizard walks through provider, model, thinking, API key and optional proxy cookie.",
    "The TUI hides the key and cookie and stores them in your private credential directory.",
    "",
    "Answer n to skip; you can run /config wizard at any time.",
];
/** Empty input accepts the recommendation; only an explicit no declines. */
export function acceptsModelSetupOffer(answer) {
    if (answer === undefined)
        return false;
    const normalized = answer.trim().toLowerCase();
    return normalized === "" || normalized === "y" || normalized === "yes";
}
/** How many older messages one scrollback request asks for. */
const HISTORY_PAGE_SIZE = 200;
const MAX_CONNECT_EVENTS = 2_048;
function letFocusedComponentPage() {
    const keybindings = getKeybindings();
    const previous = keybindings.getUserBindings();
    // The viewport listener consumes these keys before Pi TUI can route them to the focused component.
    const overrides = {
        "tui.altScreen.pageUp": keybindings.getKeys("tui.altScreen.pageUp").filter((key) => key !== "pageUp"),
        "tui.altScreen.pageDown": keybindings.getKeys("tui.altScreen.pageDown").filter((key) => key !== "pageDown"),
    };
    keybindings.setUserBindings({ ...previous, ...overrides });
    return () => {
        const current = keybindings.getUserBindings();
        for (const [action, keys] of Object.entries(overrides)) {
            // A replacement made while the TUI was running belongs to its caller.
            if (current[action] !== keys)
                continue;
            if (Object.hasOwn(previous, action))
                current[action] = previous[action];
            else
                delete current[action];
        }
        keybindings.setUserBindings(current);
    };
}
export class PsporeTuiApp {
    #options;
    #store = new TuiStore();
    #terminal = new ProcessTerminal();
    #tui = new TuiAltScreen(this.#terminal, true);
    #clientId;
    #client;
    #stopping = false;
    #retryTimer;
    #settleTimer;
    #retryMs = 250;
    #lastInterruptAt = 0;
    #loadingHistory = false;
    #resolveExit;
    #view;
    constructor(options) {
        this.#options = options;
        this.#clientId = options.clientId ?? `tui-${randomUUID()}`;
    }
    async run() {
        const view = new PsporeTuiView({
            state: () => this.#store.snapshot(),
            height: () => this.#terminal.rows,
            requestRender: () => this.#tui.requestRender(),
            onSubmit: (input, sessionId) => {
                const snapshot = this.#store.snapshot();
                if (snapshot.selectedSessionId !== sessionId)
                    return false;
                if (!canSubmitTuiInput(snapshot) && !/^(?:\/(?:quit|help|back)$|\/(?:work|config)(?: |$)|\/select )/.test(input)) {
                    this.#store.setNotice("Daemon is unavailable. Your input is kept.");
                    return false;
                }
                void this.#submit(input);
                return true;
            },
            onInterrupt: () => void this.#interrupt(),
            onBack: () => this.#store.clearPanel(),
            onScrollBack: () => void this.#loadOlderHistory(),
        });
        this.#view = view;
        this.#tui.setLayoutRoot(view);
        this.#tui.setFocus(view);
        const restorePageBindings = letFocusedComponentPage();
        try {
            this.#tui.start();
            void this.#connect();
            void this.#refreshConfiguredModel();
            void this.#offerModelSetup();
            await new Promise((resolve) => {
                this.#resolveExit = resolve;
            });
        }
        finally {
            restorePageBindings();
            this.#stopping = true;
            if (this.#retryTimer)
                clearTimeout(this.#retryTimer);
            if (this.#settleTimer)
                clearTimeout(this.#settleTimer);
            await this.#client?.close().catch(() => undefined);
            this.#view?.dispose();
            this.#tui.stop();
            this.#view = undefined;
            await this.#terminal.drainInput(250, 25);
        }
    }
    async #connect() {
        if (this.#stopping)
            return;
        const client = new ProtocolClient({
            socketPath: this.#options.socketPath,
            clientId: this.#clientId,
            capabilities: ["tui", "approval", ACTIVE_TRANSCRIPTS_CAPABILITY],
            cursors: { ...this.#store.snapshot().cursors },
        });
        this.#client = client;
        const bufferedEvents = [];
        let helloApplied = false;
        const applyEvent = (event) => {
            this.#store.applyEvent(event);
            if (this.#store.snapshot().gap) {
                void client.close();
            }
            this.#tui.requestRender();
        };
        client.subscribe((event) => {
            if (this.#client !== client)
                return;
            // The transport can decode hello and the first live event from the same
            // read, before this method resumes and installs the snapshot's cursor.
            if (helloApplied)
                applyEvent(event);
            else if (bufferedEvents.length < MAX_CONNECT_EVENTS)
                bufferedEvents.push(event);
            else
                void client.close();
        });
        client.subscribeConnection((connected, error) => {
            if (connected || this.#client !== client)
                return;
            this.#store.disconnected(error?.message ?? "Disconnected");
            this.#scheduleSettle();
            this.#tui.requestRender();
            this.#scheduleReconnect();
        });
        try {
            const hello = await client.connect();
            if (this.#client !== client) {
                await client.close();
                return;
            }
            const previousInstance = this.#store.snapshot().instanceId;
            this.#store.applyHello(hello);
            helloApplied = true;
            for (const event of bufferedEvents)
                applyEvent(event);
            bufferedEvents.length = 0;
            this.#retryMs = 250;
            this.#tui.requestRender(true);
            if (previousInstance && previousInstance !== hello.instanceId)
                void this.#refreshConfiguredModel();
        }
        catch (error) {
            this.#store.disconnected(`Daemon unavailable: ${toError(error).message}`);
            this.#scheduleSettle();
            this.#tui.requestRender();
            this.#scheduleReconnect();
        }
    }
    /**
     * Fetches the page of history before the oldest message this client holds.
     * The daemon broadcasts only a bounded tail, so scrollback is a request.
     */
    async #loadOlderHistory() {
        if (this.#loadingHistory)
            return;
        const state = this.#store.snapshot();
        const sessionId = state.selectedSessionId;
        const session = state.kernel.sessions[sessionId];
        const missing = missingHistoryPage(session, HISTORY_PAGE_SIZE);
        if (!missing)
            return;
        this.#loadingHistory = true;
        try {
            const page = await this.#command("session.transcript", missing, sessionId);
            if (this.#store.applyTranscriptPage(page))
                this.#tui.requestRender();
        }
        catch (error) {
            this.#store.setNotice(`Could not load older history: ${toError(error).message}`);
        }
        finally {
            this.#loadingHistory = false;
        }
    }
    /** Surfaces a genuine outage once the store's masking window expires. */
    #scheduleSettle() {
        if (this.#stopping || this.#settleTimer)
            return;
        this.#settleTimer = setTimeout(() => {
            this.#settleTimer = undefined;
            if (this.#store.settleConnection())
                this.#tui.requestRender();
            else if (this.#store.snapshot().reconnecting)
                this.#scheduleSettle();
        }, 250);
        this.#settleTimer.unref();
    }
    #scheduleReconnect() {
        if (this.#stopping || this.#retryTimer)
            return;
        const delay = this.#retryMs;
        this.#retryMs = Math.min(this.#retryMs * 2, 5_000);
        this.#retryTimer = setTimeout(() => {
            this.#retryTimer = undefined;
            void this.#connect();
        }, delay);
        this.#retryTimer.unref();
    }
    async #submit(input) {
        try {
            if (input === "/quit") {
                this.#exit();
                return;
            }
            if (input === "/help") {
                this.#store.setPanel("Command palette", TUI_HELP_LINES);
                return;
            }
            if (input === "/work" || input.startsWith("/work ")) {
                this.#showWork(input.slice(5).trim());
                return;
            }
            if (input === "/back") {
                this.#store.clearPanel();
                return;
            }
            if (input === "/config" || input.startsWith("/config ")) {
                await this.#config(input);
                return;
            }
            if (input === "/new" || input.startsWith("/new ")) {
                const title = input.slice(4).trim();
                const session = await this.#command("session.create", title ? { title } : {});
                this.#store.selectSession(session.sessionId);
                this.#store.setNotice(`New session ${session.sessionId}`);
                return;
            }
            if (input === "/rename" || input.startsWith("/rename ")) {
                const title = input.slice(7).trim();
                if (!title)
                    throw new Error("Usage: /rename TITLE");
                await this.#command("session.rename", { title }, this.#store.snapshot().selectedSessionId);
                this.#store.setNotice("Session renamed");
                return;
            }
            const windowCommand = /^\/window(?:\s+(\S+))?$/.exec(input);
            if (windowCommand) {
                const value = windowCommand[1];
                if (!value)
                    throw new Error("Usage: /window TOKENS|model");
                const tokens = value === "model" ? null : Number(value);
                // NaN would reach the daemon as JSON null and silently remove the cap.
                if (tokens !== null && !Number.isSafeInteger(tokens))
                    throw new Error("Usage: /window TOKENS|model");
                await this.#command("session.context-window", { tokens }, this.#store.snapshot().selectedSessionId);
                this.#store.setNotice(tokens === null ? "Context window follows the model" : `Context window capped at ${tokens} tokens`);
                return;
            }
            const pinCommand = /^\/(pin|unpin)(?:\s+(\S+))?$/.exec(input);
            if (pinCommand) {
                const pinned = pinCommand[1] === "pin";
                await this.#command("session.pin", { pinned }, pinCommand[2] ?? this.#store.snapshot().selectedSessionId);
                this.#store.setNotice(pinned ? "Session pinned" : "Session unpinned");
                return;
            }
            if (input === "/delete" || input.startsWith("/delete ")) {
                const requested = input.slice(7).trim();
                const sessionId = requested || this.#store.snapshot().selectedSessionId;
                if (this.#selectedAgent() && !requested) {
                    throw new Error("Only a root session can be deleted; use /agent-cancel for a child agent");
                }
                // Deleting also removes the transcript, so the id is echoed back rather
                // than silently acting on whatever happened to be selected.
                const deleted = await this.#command("session.delete", {}, sessionId);
                this.#store.setNotice(`Deleted session ${deleted.sessionId}${deleted.title ? ` (${deleted.title})` : ""}`
                    + `${deleted.transcriptRemoved ? " and its transcript" : ""}`);
                return;
            }
            if (input === "/abort") {
                const selectedSessionId = this.#store.snapshot().selectedSessionId;
                const child = this.#selectedAgent();
                if (child)
                    await this.#command("agent.cancel", { agentId: child.id, reason: "cancelled from TUI" });
                else
                    await this.#command("session.abort", { reason: "TUI user requested abort" }, selectedSessionId);
                this.#store.setNotice(child ? `Agent ${child.id} cancelled` : "Abort requested");
                return;
            }
            if (input === "/compact") {
                if (this.#selectedAgent())
                    throw new Error("Compaction is available only for a root session");
                await this.#command("session.compact", {}, this.#store.snapshot().selectedSessionId);
                this.#store.setNotice("Compaction requested");
                return;
            }
            if (input.startsWith("/send-now ")) {
                if (this.#selectedAgent())
                    throw new Error("Queued root-session messages are unavailable for a child agent");
                const displayIndex = Number(input.slice(10).trim());
                if (!Number.isSafeInteger(displayIndex) || displayIndex < 1)
                    throw new Error("Usage: /send-now QUEUE_NUMBER");
                const sessionId = this.#store.snapshot().selectedSessionId;
                await this.#command("session.queue.send-now", { index: displayIndex - 1 }, sessionId);
                this.#store.setNotice("直接发送消息");
                return;
            }
            if (input.startsWith("/cancel-queued")) {
                if (this.#selectedAgent())
                    throw new Error("Queued root-session messages are unavailable for a child agent");
                const match = /^\/cancel-queued\s+([1-9]\d*)(?:\s+(direct))?$/.exec(input);
                if (!match)
                    throw new Error("Usage: /cancel-queued QUEUE_NUMBER [direct]");
                const snapshot = this.#store.snapshot();
                const sessionId = snapshot.selectedSessionId;
                const revision = snapshot.kernel.sessions[sessionId]?.queueRevision;
                if (revision === undefined)
                    throw new Error("Reconnect to an updated daemon to cancel queued messages");
                await this.#command("session.queue.cancel", { mode: match[2] ? "steering" : "followUp", index: Number(match[1]) - 1, revision }, sessionId);
                this.#store.setNotice("Queued message cancelled");
                return;
            }
            if (input === "/jobs") {
                const jobs = await this.#command("jobs.list", {});
                this.#store.setPanel("Automation jobs", jobs.map((job) => (`• ${job.id} · ${job.enabled ? "enabled" : "disabled"}${job.schedule?.cron ? ` · ${job.schedule.cron} ${job.schedule.timezone ?? ""}` : ""}`)));
                return;
            }
            if (input === "/runs") {
                const runs = await this.#command("runs.list", {});
                this.#store.setPanel("Automation runs", runs.slice().reverse().map((run) => (`• ${run.id} · ${run.jobId ?? "manual"} · ${run.status}${run.reason ? ` · ${run.reason}` : run.error ? ` · ${run.error}` : ""}`)));
                return;
            }
            if (input === "/notifications") {
                const notifications = await this.#command("notifications.list", {});
                this.#store.setPanel("Notifications", notifications.slice().reverse().map((notification) => (`• ${notification.level.toUpperCase()} · ${notification.title}${notification.body ? ` — ${notification.body}` : ""}`)));
                return;
            }
            if (input === "/agents") {
                const agents = await this.#command("agents.list", {});
                this.#store.setPanel("Agent tree", agents.map((agent) => (`${"  ".repeat(agent.depth)}${agent.depth > 0 ? "↳" : "•"} ${agent.id} · ${agent.status}${agent.objective ? ` · ${agent.objective}` : ""}`)));
                return;
            }
            if (input === "/mcp") {
                const servers = await this.#command("mcp.servers", {});
                this.#store.setPanel("MCP servers", servers.map((server) => (`• ${server.serverId} · ${server.status} · ${server.toolCount} tools`)));
                return;
            }
            if (input === "/mcp-tools") {
                const tools = await this.#command("mcp.tools", {});
                this.#store.setPanel("MCP tools", tools.map((tool) => `• ${tool.normalizedName}${tool.description ? ` — ${tool.description}` : ""}`));
                return;
            }
            if (input.startsWith("/mcp-discover ")) {
                const serverId = input.slice(14).trim();
                if (!serverId)
                    throw new Error("Usage: /mcp-discover SERVER_ID");
                const tools = await this.#command("mcp.discover", { serverId });
                this.#store.setPanel(`MCP tools · ${serverId}`, tools.map((tool) => `• ${tool.normalizedName}`));
                return;
            }
            if (input.startsWith("/mcp-ping ")) {
                const serverId = input.slice(10).trim();
                if (!serverId)
                    throw new Error("Usage: /mcp-ping SERVER_ID");
                const server = await this.#command("mcp.ping", { serverId });
                this.#store.setPanel(`MCP ping · ${serverId}`, [
                    `status  ${server.status}`,
                    `tools   ${server.toolCount}`,
                    ...(server.error ? [`error   ${server.error}`] : []),
                ]);
                return;
            }
            if (input === "/skills") {
                const skills = await this.#command("skills.catalog", {});
                this.#store.setPanel("Skills", skills.length === 0 ? ["No skills found"] : skills.flatMap((skill) => [
                    `• ${skill.name} · ${skill.source} · ${skill.status}`,
                    ...(skill.message ? [`    ${skill.message}`] : []),
                ]));
                return;
            }
            if (input === "/resources" || input === "/plugins") {
                const command = input === "/plugins" ? "plugins.list" : "resources.list";
                const resources = await this.#command(command, {});
                this.#store.setPanel(input === "/plugins" ? "Host plugins" : "Trusted resources", resources.map((resource) => (`• ${resource.record.kind} · ${resource.record.name} · ${resource.health.status}`)));
                return;
            }
            if (input.startsWith("/resource-inspect ")) {
                const stagingPath = input.slice(18).trim();
                if (!stagingPath)
                    throw new Error("Usage: /resource-inspect STAGING_PATH");
                const inspected = await this.#command("resources.inspect", { stagingPath });
                this.#store.setNotice(`${inspected.kind}:${inspected.name} ${inspected.installable ? "installable" : "blocked"} sha256:${inspected.digest}`);
                return;
            }
            if (input.startsWith("/resource-install ")) {
                const parts = input.slice(18).trim().split(/\s+/);
                if (parts.length !== 2 || !parts[0] || !parts[1]) {
                    throw new Error("Usage: /resource-install STAGING_PATH SHA256");
                }
                const installed = await this.#command("resources.install", {
                    stagingPath: parts[0],
                    expectedDigest: parts[1],
                });
                this.#store.setNotice(`Installed ${installed.record.kind}:${installed.record.name} (${installed.health.status})`);
                return;
            }
            if (input.startsWith("/resource-disable ")) {
                const parts = input.slice(18).trim().split(/\s+/);
                if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
                    throw new Error("Usage: /resource-disable KIND NAME SHA256");
                }
                const disabled = await this.#command("resources.disable", {
                    kind: parts[0],
                    name: parts[1],
                    expectedDigest: parts[2],
                });
                this.#store.setNotice(`Disabled ${disabled.record.kind}:${disabled.record.name} (${disabled.health.status})`);
                return;
            }
            if (input.startsWith("/select ")) {
                const selected = this.#store.selectSession(input.slice(8).trim());
                this.#store.setNotice(`Selected session ${selected}`);
                // An older session is listed without being loaded; load it now.
                if (this.#store.snapshot().kernel.sessions[selected]?.dormant) {
                    await this.#command("session.open", {}, selected);
                    return;
                }
                // A session can arrive with its history held back; fetch its tail now
                // rather than show an empty conversation until the reader scrolls.
                if (this.#store.snapshot().kernel.sessions[selected]?.messages.length === 0)
                    void this.#loadOlderHistory();
                return;
            }
            if (input.startsWith("/agent-spawn ")) {
                const objective = input.slice(13).trim();
                if (!objective)
                    throw new Error("Usage: /agent-spawn OBJECTIVE");
                const snapshot = this.#store.snapshot();
                const parentId = selectedAgent(snapshot.kernel, snapshot.selectedSessionId)?.rootId ?? snapshot.selectedSessionId;
                const agent = await this.#command("agent.spawn", {
                    parentId,
                    objective,
                    workspaceMode: "shared-read",
                    budget: {
                        maxTurns: 8,
                        maxToolCalls: 24,
                        maxInputTokens: 50_000,
                        maxOutputTokens: 8_000,
                        maxChildren: 0,
                    },
                });
                this.#store.setNotice(`Agent ${agent.id}: ${agent.status}`);
                return;
            }
            if (input.startsWith("/agent-join ")) {
                const agentIds = input.slice(12).trim().split(/\s+/).filter(Boolean);
                if (agentIds.length === 0)
                    throw new Error("Usage: /agent-join AGENT_ID...");
                const agents = await this.#command("agent.join", { agentIds, timeoutMs: 300_000 });
                this.#store.setNotice(agents.map((agent) => `${agent.id}:${agent.status}`).join("  "));
                return;
            }
            if (input.startsWith("/agent-cancel ")) {
                const agent = await this.#command("agent.cancel", { agentId: input.slice(14).trim() });
                this.#store.setNotice(`Agent ${agent.id}: ${agent.status}`);
                return;
            }
            if (input.startsWith("/agent ")) {
                const separator = input.indexOf(" ", 7);
                if (separator < 0)
                    throw new Error("Usage: /agent AGENT_ID MESSAGE");
                const agentId = input.slice(7, separator).trim();
                const message = input.slice(separator + 1).trim();
                if (!agentId || !message)
                    throw new Error("Usage: /agent AGENT_ID MESSAGE");
                await this.#command("agent.send", { agentId, message, mode: "next" });
                this.#store.setNotice(`Message queued for ${agentId}`);
                return;
            }
            if (input.startsWith("/run ")) {
                const run = await this.#command("job.run", { jobId: input.slice(5).trim() });
                this.#store.setNotice(`Run ${run.id}: ${run.status}`);
                return;
            }
            if (input.startsWith("/cancel ")) {
                const run = await this.#command("run.cancel", { runId: input.slice(8).trim() });
                this.#store.setNotice(`Run ${run.id}: ${run.status}`);
                return;
            }
            if (input.startsWith("/steer ")) {
                await this.#prompt(input.slice(7), "steer");
                return;
            }
            if (input.startsWith("/follow ")) {
                await this.#prompt(input.slice(8), "follow_up");
                return;
            }
            if (input.startsWith("/approve") || input.startsWith("/deny")) {
                await this.#approval(input);
                return;
            }
            await this.#prompt(input, "auto");
        }
        catch (error) {
            this.#store.setNotice(`Error: ${toError(error).message}`);
        }
        finally {
            this.#tui.requestRender();
        }
    }
    async #prompt(text, mode) {
        const snapshot = this.#store.snapshot();
        const intent = conversationIntent(snapshot.kernel, snapshot.selectedSessionId, text, mode);
        if (intent.target === "agent") {
            await this.#command("agent.send", {
                agentId: intent.agentId,
                message: intent.text,
                mode: intent.mode,
            });
            this.#store.setNotice(`${intent.mode} queued for ${intent.agentId}`);
            return;
        }
        // Whether the message waits is decided by the session as it was when sent:
        // once accepted, the session is running because of this very message.
        const queued = mode === "auto" && snapshot.kernel.sessions[intent.sessionId]?.status === "running";
        await this.#command("session.prompt", { text: intent.text, mode: intent.mode }, intent.sessionId);
        this.#store.setNotice(queued ? "继续排队" : `Message accepted for ${intent.sessionId}`);
    }
    async #approval(input) {
        const parts = input.split(/\s+/);
        const approved = parts[0] === "/approve";
        const pending = Object.values(this.#store.snapshot().kernel.approvals);
        const approvalId = parts[1] ?? (pending.length === 1 ? pending[0]?.id : undefined);
        if (!approvalId)
            throw new Error("Specify an approval ID");
        const scope = (parts[2] ?? "once");
        if (!["once", "session", "job"].includes(scope))
            throw new Error("Approval scope must be once, session, or job");
        const result = await this.#command("approval.resolve", { approvalId, approved, scope });
        if (result.status !== "resolved")
            throw new Error(`Approval was not resolved: ${result.status}`);
        this.#store.setNotice(approved ? "Approval granted" : "Approval denied");
    }
    async #config(input) {
        const settings = this.#options.settings;
        if (!settings)
            throw new Error("Model settings are unavailable in this TUI session");
        const parts = input.trim().split(/\s+/);
        const action = parts[1] ?? "show";
        if (action === "show") {
            if (parts.length > 2)
                throw new Error("Usage: /config show");
            this.#showSettings(await settings.get());
            return;
        }
        if (action === "wizard") {
            if (parts.length > 2)
                throw new Error("Usage: /config wizard");
            await this.#settingsWizard();
            return;
        }
        const current = await settings.get();
        if (action === "set") {
            const provider = parseProvider(parts[2]);
            if (provider === "custom-openai") {
                const model = parts[3];
                const baseUrl = parts[4];
                if (!model || !baseUrl) {
                    throw new Error("Usage: /config set custom-openai MODEL BASE_URL [chat|responses] [THINKING]");
                }
                const api = parseOpenAiApi(parts[5] ?? "chat");
                const thinking = parseThinking(parts[6] ?? current.thinking);
                await this.#saveSettings(updateFrom(current, { provider, model, baseUrl, api, thinking, customModel: true }));
                return;
            }
            const model = parts[3] ?? defaultModelFor(provider);
            const thinking = parseThinking(parts[4] ?? current.thinking);
            if (parts.length > 5)
                throw new Error("Usage: /config set PROVIDER [MODEL] [THINKING]");
            await this.#saveSettings(updateFrom(current, {
                provider,
                model,
                thinking,
                baseUrl: "",
                api: "provider-default",
                customModel: false,
            }));
            return;
        }
        if (action === "provider") {
            const provider = parseProvider(parts[2]);
            if (provider === "custom-openai")
                throw new Error("Use /config endpoint BASE_URL [chat|responses] for custom-openai");
            if (parts.length !== 3)
                throw new Error("Usage: /config provider deepseek|openai");
            await this.#saveSettings(updateFrom(current, {
                provider,
                model: defaultModelFor(provider),
                baseUrl: "",
                api: "provider-default",
                customModel: false,
            }));
            return;
        }
        if (action === "model") {
            const model = parts[2];
            if (!model || parts.length !== 3)
                throw new Error("Usage: /config model MODEL");
            await this.#saveSettings(updateFrom(current, { model }));
            return;
        }
        if (action === "endpoint") {
            const baseUrl = parts[2];
            if (!baseUrl || parts.length > 4)
                throw new Error("Usage: /config endpoint BASE_URL [chat|responses]");
            await this.#saveSettings(updateFrom(current, {
                provider: "custom-openai",
                model: current.provider === "custom-openai" ? current.model : defaultModelFor("custom-openai"),
                baseUrl,
                api: parseOpenAiApi(parts[3] ?? "chat"),
                customModel: true,
            }));
            return;
        }
        if (action === "thinking") {
            if (parts.length !== 3)
                throw new Error(`Usage: /config thinking ${THINKING_LEVELS.join("|")}`);
            await this.#saveSettings(updateFrom(current, { thinking: parseThinking(parts[2]) }));
            return;
        }
        if (action === "permissions") {
            if (parts.length !== 3)
                throw new Error(`Usage: /config permissions ${PERMISSION_MODES.join("|")}|bypass`);
            const permissionMode = parsePermissionMode(parts[2]);
            await this.#saveSettings(updateFrom(current, { permissionMode }));
            if (permissionMode === BYPASS_PERMISSION_MODE) {
                this.#store.setNotice("Permissions bypassed: tools now run with your own privileges and no confirmation");
            }
            return;
        }
        if (action === "compact") {
            if (parts.length < 3 || parts.length > 6) {
                throw new Error("Usage: /config compact on|off [RESERVE_TOKENS] [KEEP_RECENT_TOKENS] [TRIGGER_TOKENS]");
            }
            const enabled = parseOnOff(parts[2], "/config compact");
            const reserveTokens = parts[3] === undefined
                ? current.autoCompactionReserveTokens
                : parseCompactionTokens(parts[3], "reserve tokens");
            const keepRecentTokens = parts[4] === undefined
                ? current.autoCompactionKeepRecentTokens
                : parseCompactionTokens(parts[4], "keep recent tokens");
            const triggerTokens = parts[5] === undefined
                ? current.autoCompactionTriggerTokens
                : parseCompactionTokens(parts[5], "trigger tokens");
            await this.#saveSettings(updateFrom(current, {
                autoCompactionEnabled: enabled,
                autoCompactionTriggerTokens: triggerTokens,
                autoCompactionReserveTokens: reserveTokens,
                autoCompactionKeepRecentTokens: keepRecentTokens,
            }));
            return;
        }
        if (action === "key") {
            if (parts.length !== 2)
                throw new Error("API keys are never accepted as command arguments; use /config key");
            const apiKey = await this.#view?.requestValue("API key (hidden; Esc cancels)", { secret: true });
            if (apiKey === undefined) {
                this.#store.setNotice("API key update cancelled");
                return;
            }
            if (!apiKey)
                throw new Error("API key cannot be empty");
            await this.#saveSettings(updateFrom(current, { apiKey }));
            return;
        }
        if (action === "clear-key") {
            if (parts.length !== 2)
                throw new Error("Usage: /config clear-key");
            await this.#saveSettings(updateFrom(current, { clearApiKey: true }));
            return;
        }
        if (action === "cookie") {
            if (parts.length !== 2)
                throw new Error("Cookies are never accepted as command arguments; use /config cookie");
            const cookie = await this.#view?.requestValue("Cookie (hidden; Esc cancels)", { secret: true });
            if (cookie === undefined) {
                this.#store.setNotice("Cookie update cancelled");
                return;
            }
            if (!cookie)
                throw new Error("Cookie cannot be empty");
            await this.#saveSettings(updateFrom(current, { cookie }));
            return;
        }
        if (action === "clear-cookie") {
            if (parts.length !== 2)
                throw new Error("Usage: /config clear-cookie");
            await this.#saveSettings(updateFrom(current, { clearCookie: true }));
            return;
        }
        throw new Error("Unknown config action; use /config, /config wizard, or /help");
    }
    /**
     * First-run recommendation: offer the wizard when no model is configured, but never
     * force it — declining leaves the session usable for status, jobs and resource commands.
     */
    async #offerModelSetup() {
        const settingsPort = this.#options.settings;
        const view = this.#view;
        if (!settingsPort?.isModelConfigured || !view)
            return;
        try {
            if (await settingsPort.isModelConfigured())
                return;
            if (this.#stopping)
                return;
            this.#store.setPanel("Model setup recommended", [...MODEL_SETUP_OFFER_LINES]);
            const answer = await view.requestValue(MODEL_SETUP_OFFER_PROMPT);
            if (!acceptsModelSetupOffer(answer)) {
                this.#store.clearPanel();
                this.#store.setNotice("Skipped model setup; run /config wizard when you are ready");
                return;
            }
            await this.#settingsWizard();
        }
        catch (error) {
            this.#store.clearPanel();
            this.#store.setNotice(`Model setup unavailable: ${toError(error).message}`);
        }
        finally {
            // Nothing else drives a repaint here: this runs from run(), not from #submit.
            this.#tui.requestRender();
        }
    }
    async #settingsWizard() {
        const settingsPort = this.#options.settings;
        const view = this.#view;
        if (!settingsPort || !view)
            throw new Error("Settings wizard is unavailable");
        const current = await settingsPort.get();
        this.#showWizardStep(1, "Choose a provider", [
            `1  DeepSeek      ${current.provider === "deepseek" ? "← current" : ""}`,
            `2  OpenAI        ${current.provider === "openai" ? "← current" : ""}`,
            `3  Custom OpenAI ${current.provider === "custom-openai" ? "← current" : ""}`,
        ]);
        const providerValue = await view.requestValue(`1/7 provider [${current.provider}] (1 deepseek · 2 openai · 3 custom)`);
        if (providerValue === undefined)
            return this.#cancelWizard();
        const provider = providerValue.trim() ? parseProvider(providerValue) : current.provider;
        const suggestedModel = provider === current.provider ? current.model : defaultModelFor(provider);
        this.#showWizardStep(2, "Choose a model", [
            `Provider   ${provider}`,
            `Suggested  ${suggestedModel}`,
            "Press Enter to accept the suggestion, or type another model ID.",
        ]);
        const modelValue = await view.requestValue(`2/7 model [${suggestedModel}]`);
        if (modelValue === undefined)
            return this.#cancelWizard();
        const model = modelValue.trim() || suggestedModel;
        let baseUrl = "";
        let api = "provider-default";
        if (provider === "custom-openai") {
            this.#showWizardStep(3, "Connect an OpenAI-compatible endpoint", [
                `Current URL  ${current.provider === provider ? current.baseUrl || "not set" : "not set"}`,
                "The URL must use HTTP(S) and cannot contain credentials.",
                "API compatibility can be Chat Completions or Responses.",
            ]);
            const baseUrlValue = await view.requestValue(`3/7 Base URL [${current.provider === provider ? current.baseUrl : "required"}]`);
            if (baseUrlValue === undefined)
                return this.#cancelWizard();
            baseUrl = baseUrlValue.trim() || (current.provider === provider ? current.baseUrl : "");
            if (!baseUrl)
                throw new Error("A Base URL is required for custom OpenAI");
            const apiValue = await view.requestValue("3/7 API [chat] (chat · responses)");
            if (apiValue === undefined)
                return this.#cancelWizard();
            api = parseOpenAiApi(apiValue.trim() || (current.provider === provider ? current.api : "chat"));
        }
        this.#showWizardStep(4, "Choose thinking effort", [
            `Current   ${current.thinking}`,
            `Options   ${THINKING_LEVELS.join(" · ")}`,
            "Higher effort can increase latency and token use when the provider supports it.",
        ]);
        const thinkingValue = await view.requestValue(`4/7 thinking [${current.thinking}] (${THINKING_LEVELS.join(" · ")})`);
        if (thinkingValue === undefined)
            return this.#cancelWizard();
        const thinking = parseThinking(thinkingValue.trim() || current.thinking);
        this.#showWizardStep(5, "Manage the API key", [
            `Status   ${current.hasApiKey ? "configured (hidden)" : "not configured"}`,
            `File     ${current.apiKeyPath}`,
            "keep    Leave the managed key unchanged",
            "set     Enter a new key through hidden input",
            "clear   Remove the managed key",
        ]);
        const keyActionValue = await view.requestValue(`5/7 key [keep] (keep · set · clear)`);
        if (keyActionValue === undefined)
            return this.#cancelWizard();
        const keyAction = keyActionValue.trim().toLowerCase() || "keep";
        if (!["keep", "set", "clear"].includes(keyAction)) {
            throw new Error("Key action must be keep, set, or clear");
        }
        let apiKey;
        if (keyAction === "set") {
            apiKey = await view.requestValue("5/7 API key (hidden; Esc cancels)", { secret: true });
            if (apiKey === undefined)
                return this.#cancelWizard();
            if (!apiKey)
                throw new Error("API key cannot be empty");
        }
        this.#showWizardStep(6, "Optional LLM proxy cookie", [
            `Status   ${current.hasCookie ? "configured (hidden)" : "not configured"}`,
            `File     ${current.cookiePath}`,
            "keep    Leave the managed cookie unchanged",
            "set     Enter a Cookie header through hidden input",
            "clear   Remove the managed cookie",
        ]);
        const cookieActionValue = await view.requestValue(`6/7 cookie [keep] (keep · set · clear)`);
        if (cookieActionValue === undefined)
            return this.#cancelWizard();
        const cookieAction = cookieActionValue.trim().toLowerCase() || "keep";
        if (!["keep", "set", "clear"].includes(cookieAction)) {
            throw new Error("Cookie action must be keep, set, or clear");
        }
        let cookie;
        if (cookieAction === "set") {
            cookie = await view.requestValue("6/7 Cookie (hidden; Esc cancels)", { secret: true });
            if (cookie === undefined)
                return this.#cancelWizard();
            if (!cookie)
                throw new Error("Cookie cannot be empty");
        }
        this.#showWizardStep(7, "Review and apply", [
            `Provider   ${provider}`,
            `Model      ${model}`,
            `Base URL   ${baseUrl || "provider default"}`,
            `API        ${api}`,
            `Thinking   ${thinking}`,
            `API key    ${keyAction === "keep" ? current.hasApiKey ? "keep configured key" : "not configured" : keyAction}`,
            `Cookie     ${cookieAction === "keep" ? current.hasCookie ? "keep configured cookie" : "not configured" : cookieAction}`,
            "",
            "The key and cookie values are never displayed or stored in the TUI state.",
        ]);
        const confirmation = await view.requestValue("7/7 save and apply? [y/N]");
        if (confirmation === undefined || !/^(y|yes)$/i.test(confirmation.trim()))
            return this.#cancelWizard();
        await this.#saveSettings(updateFrom(current, {
            provider,
            model,
            baseUrl,
            api,
            thinking,
            customModel: provider === "custom-openai",
            ...(apiKey ? { apiKey } : {}),
            ...(cookie ? { cookie } : {}),
            clearApiKey: keyAction === "clear",
            clearCookie: cookieAction === "clear",
        }));
    }
    async #saveSettings(update) {
        const settingsPort = this.#options.settings;
        if (!settingsPort)
            throw new Error("Model settings are unavailable");
        this.#store.setNotice("Validating model settings…");
        const saved = await settingsPort.save(decodeLlmSettingsUpdate(update, "TUI LLM settings"));
        this.#store.setConfiguredModel({ provider: saved.provider, model: saved.model });
        try {
            const applied = await this.#options.onSettingsSaved?.();
            this.#showSettings(saved, applied?.message ?? "Settings saved. Restart the background Agent to apply them.");
        }
        catch (error) {
            this.#showSettings(saved, `Settings saved. The background Agent could not restart. ${toError(error).message}`);
        }
    }
    #showSettings(settings, message = "Model settings") {
        this.#store.setPanel("Model settings", settingsLines(settings));
        this.#store.setNotice(message);
    }
    #showWizardStep(step, title, lines) {
        const progress = Array.from({ length: 7 }, (_, index) => index + 1 < step ? "●" : index + 1 === step ? "◉" : "○").join("─");
        this.#store.setPanel(`Model setup · ${step}/7`, [
            `${progress}  ${title}`,
            "",
            ...lines,
            "",
            "Esc cancels without saving.",
        ]);
    }
    #showWork(query) {
        const activities = this.#store.snapshot().activities;
        if (!query) {
            this.#store.setPanel("Work history", activities.length === 0
                ? ["No work steps have been recorded in this daemon session yet."]
                : activities.slice(-30).map((activity) => {
                    const status = activity.status === "running" ? "RUN" : activity.status === "failed" ? "FAIL" : "DONE";
                    const result = activity.resultSummary ? ` · ${activity.resultSummary}` : "";
                    return `${status.padEnd(4)} ${activity.id.slice(0, 8)} · ${activity.label} · ${activity.summary}${result}`;
                }));
            return;
        }
        const matches = activities.filter((activity) => activity.id === query || activity.id.startsWith(query));
        if (matches.length === 0)
            throw new Error(`No work step matches ${query}`);
        if (matches.length > 1)
            throw new Error(`Work step ID is ambiguous: ${query}`);
        const activity = matches[0];
        if (!activity)
            throw new Error(`No work step matches ${query}`);
        this.#store.setPanel(`Work step ${activity.id.slice(0, 8)}`, activityDetailLines(activity));
    }
    async #refreshConfiguredModel() {
        const settings = this.#options.settings;
        if (!settings)
            return;
        try {
            const configured = settings.isModelConfigured ? await settings.isModelConfigured() : true;
            if (!configured || this.#stopping) {
                this.#store.setConfiguredModel(undefined);
                return;
            }
            const value = await settings.get();
            if (!this.#stopping)
                this.#store.setConfiguredModel({ provider: value.provider, model: value.model });
        }
        catch {
            // The settings panel reports actionable errors on demand; header refresh stays non-blocking.
        }
        finally {
            if (!this.#stopping)
                this.#tui.requestRender();
        }
    }
    #cancelWizard() {
        this.#store.clearPanel();
        this.#store.setNotice("Settings wizard cancelled; nothing was changed");
    }
    #selectedAgent() {
        const snapshot = this.#store.snapshot();
        return selectedAgent(snapshot.kernel, snapshot.selectedSessionId);
    }
    async #command(type, payload, sessionId) {
        const client = this.#client;
        if (!client?.hello)
            throw new Error("Daemon is not connected");
        return client.command(type, payload, sessionId === undefined ? {} : { sessionId });
    }
    async #interrupt() {
        const snapshot = this.#store.snapshot();
        const running = snapshot.kernel.sessions[snapshot.selectedSessionId]?.status === "running";
        if (running) {
            await this.#submit("/abort");
            this.#lastInterruptAt = Date.now();
            return;
        }
        const now = Date.now();
        if (now - this.#lastInterruptAt < 1_500) {
            this.#exit();
        }
        else {
            this.#lastInterruptAt = now;
            this.#store.setNotice("Press Ctrl+C again to exit cleanly");
            this.#tui.requestRender();
        }
    }
    #exit() {
        this.#stopping = true;
        this.#resolveExit?.();
    }
}
function toError(error) {
    return error instanceof Error ? error : new Error(String(error));
}
function parseProvider(value) {
    const normalized = value?.trim().toLowerCase();
    const aliases = {
        "1": "deepseek",
        deepseek: "deepseek",
        "2": "openai",
        openai: "openai",
        "3": "custom-openai",
        custom: "custom-openai",
        "custom-openai": "custom-openai",
    };
    const provider = normalized ? aliases[normalized] : undefined;
    if (!provider || !PROVIDER_OPTIONS.includes(provider)) {
        throw new Error("Provider must be deepseek, openai, or custom-openai");
    }
    return provider;
}
function parsePermissionMode(value) {
    const normalized = value?.trim().toLowerCase();
    // `bypass` is the name users reach for; it maps onto the existing allow_all policy.
    const mode = normalized === "bypass" ? "allow_all" : normalized;
    if (!mode || !PERMISSION_MODES.includes(mode)) {
        throw new Error(`Permission mode must be one of: ${PERMISSION_MODES.join(", ")} (or bypass)`);
    }
    return mode;
}
function parseThinking(value) {
    const normalized = value?.trim().toLowerCase();
    if (!normalized || !THINKING_LEVELS.includes(normalized)) {
        throw new Error(`Thinking must be one of: ${THINKING_LEVELS.join(", ")}`);
    }
    return normalized;
}
function parseOpenAiApi(value) {
    const normalized = value.trim().toLowerCase();
    const api = normalized === "chat" ? "openai-completions" : normalized === "responses" ? "openai-responses" : normalized;
    if (!MODEL_APIS.includes(api) || (api !== "openai-completions" && api !== "openai-responses")) {
        throw new Error("Custom OpenAI API must be chat/openai-completions or responses/openai-responses");
    }
    return api;
}
function updateFrom(settings, changes) {
    return {
        provider: changes.provider ?? settings.provider,
        model: changes.model ?? settings.model,
        baseUrl: changes.baseUrl ?? settings.baseUrl,
        api: changes.api ?? settings.api,
        thinking: changes.thinking ?? settings.thinking,
        customModel: changes.customModel ?? settings.customModel,
        permissionMode: changes.permissionMode ?? settings.permissionMode,
        autoCompactionEnabled: changes.autoCompactionEnabled ?? settings.autoCompactionEnabled,
        autoCompactionTriggerTokens: changes.autoCompactionTriggerTokens ?? settings.autoCompactionTriggerTokens,
        autoCompactionReserveTokens: changes.autoCompactionReserveTokens ?? settings.autoCompactionReserveTokens,
        autoCompactionKeepRecentTokens: changes.autoCompactionKeepRecentTokens ?? settings.autoCompactionKeepRecentTokens,
        ...(changes.apiKey ? { apiKey: changes.apiKey } : {}),
        ...(changes.cookie ? { cookie: changes.cookie } : {}),
        clearApiKey: changes.clearApiKey ?? false,
        clearCookie: changes.clearCookie ?? false,
    };
}
function settingsLines(settings) {
    return [
        `Provider   ${settings.provider}`,
        `Model      ${settings.model}`,
        `Base URL   ${settings.baseUrl || "provider default"}`,
        `API        ${settings.api}`,
        `Thinking   ${settings.thinking}`,
        `Approvals  ${settings.permissionMode} — ${permissionModeSummary(settings.permissionMode)}`,
        `Compact    ${settings.autoCompactionEnabled ? "on" : "off"} · trigger ${settings.autoCompactionTriggerTokens} · reserve ${settings.autoCompactionReserveTokens} · keep ${settings.autoCompactionKeepRecentTokens}`,
        `API key    ${settings.hasApiKey ? "configured (hidden)" : "not configured"}`,
        `  file     ${settings.apiKeyPath}`,
        `Cookie     ${settings.hasCookie ? "configured (hidden)" : "not configured"}`,
        `  file     ${settings.cookiePath}`,
        `Config     ${settings.configPath}`,
        `Catalog    ${settings.modelsPath}`,
        "",
        "Use /config wizard for guided setup, or /help for direct commands.",
    ];
}
function parseOnOff(value, label) {
    if (value === "on")
        return true;
    if (value === "off")
        return false;
    throw new Error(`${label} expects on or off`);
}
function parseCompactionTokens(value, label) {
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > 1_000_000) {
        throw new Error(`${label} must be an integer from 1 to 1000000`);
    }
    return parsed;
}
//# sourceMappingURL=tui-app.js.map