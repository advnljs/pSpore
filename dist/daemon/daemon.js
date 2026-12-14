import { createHash, randomUUID } from "node:crypto";
import { readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { createPsporeModelRuntime } from "../settings/managed-model-credentials.js";
import { modelConfigurationIdentity } from "../memory/inline-literal-review.js";
import { AgentManager } from "../agents/agent-manager.js";
import { createAgentTools } from "../agents/agent-tools.js";
import { AgentApplication } from "../application/agent-application.js";
import { createAutomationTools } from "../automation/automation-tools.js";
import { DaemonRunExecutor } from "../automation/daemon-run-executor.js";
import { JobStore } from "../automation/job-store.js";
import { RunLedger } from "../automation/run-ledger.js";
import { Scheduler } from "../automation/scheduler.js";
import { LocalGateway } from "../gateway/local-gateway.js";
import { KernelLoop } from "../kernel/loop.js";
import { PinnedContextLoader } from "../memory/context-loader.js";
import { MemoryService } from "../memory/memory-service.js";
import { createMemoryTools } from "../memory/memory-tools.js";
import { createSessionCheckpointTool } from "../memory/session-checkpoint-tool.js";
import { SearchService } from "../memory/search-service.js";
import { McpManager } from "../mcp/mcp-manager.js";
import { createMcpTools } from "../mcp/mcp-tools.js";
import { NotificationService } from "../notifications/notification-service.js";
import { createNotificationTools } from "../notifications/notification-tools.js";
import { resolveBundledSkillsRoot } from "../plugins/bundled-skills.js";
import { bundledIndexerPath, IndexService } from "../indexing/index-service.js";
import { ExtensionManager } from "../plugins/extension-manager.js";
import { ApprovalService, PolicyToolGate } from "../policy/approval-service.js";
import { PolicyEngine } from "../policy/policy.js";
import { ShellService } from "../shell/shell-service.js";
import { acquireDaemonLock, writeEndpoint } from "../storage/daemon-lock.js";
import { initializePsporeHome } from "../storage/home.js";
import { titleFromCompaction } from "../sessions/compaction-metadata.js";
import { SessionCatalog } from "../sessions/session-catalog.js";
import { ArticleStore } from "../articles/store.js";
import { createArticleTools } from "../articles/tool.js";
import { coreToolSystemPrompt, createCoreShellTool, createCoreTools, validateCoreToolCall } from "../tools/core-tools.js";
import { createProcessDetails } from "../tools/process-details.js";
export class PsporeDaemon {
    home;
    paths;
    instanceId;
    kernel;
    #gateway;
    #application;
    #approvals;
    #scheduler;
    #agents;
    #mcp;
    #extensions;
    #indexing;
    #lock;
    #clock;
    #idFactory;
    #scheduled;
    #stopped;
    #resolveStopped;
    #rejectStopped;
    #stopping;
    constructor(options) {
        this.home = options.home;
        this.paths = options.paths;
        this.instanceId = options.instanceId;
        this.kernel = options.kernel;
        this.#gateway = options.gateway;
        this.#application = options.application;
        this.#approvals = options.approvals;
        this.#scheduler = options.scheduler;
        this.#agents = options.agents;
        this.#mcp = options.mcp;
        this.#extensions = options.extensions;
        this.#indexing = options.indexing;
        this.#lock = options.lock;
        this.#clock = options.clock;
        this.#idFactory = options.idFactory;
        this.#scheduled = options.scheduled;
        let resolveStopped;
        let rejectStopped;
        this.#stopped = new Promise((resolve, reject) => {
            resolveStopped = resolve;
            rejectStopped = reject;
        });
        this.#resolveStopped = resolveStopped;
        this.#rejectStopped = rejectStopped;
    }
    static async start(options) {
        const clock = options.clock ?? (() => new Date());
        const idFactory = options.idFactory ?? randomUUID;
        // Use the same validated configuration that selected the workspace for
        // this startup. A second read can mix runtime settings from a newer file
        // with directories initialized using the previous workspace.
        options.onStartupProgress?.("initialize-home");
        const { config, paths } = await initializePsporeHome(options.home);
        await options.onHomeInitialized?.(paths);
        const logWarning = options.onWarning ?? warn;
        options.onStartupProgress?.("acquire-lock");
        const lock = await acquireDaemonLock(paths.lock, clock());
        let gateway;
        let application;
        let approvals;
        let scheduler;
        let agents;
        let mcp;
        let extensions;
        let indexing;
        let daemon;
        const startedAt = clock().toISOString();
        const kernel = new KernelLoop((effect, state) => {
            if (effect.type === "client.broadcast")
                gateway?.publish(effect.event, state);
        });
        try {
            const event = (input) => ({
                ...input,
                id: idFactory(),
                ts: clock().toISOString(),
            });
            // A rejected dispatch from a callback would otherwise surface as an
            // unhandled rejection and end the process. Restart loops trip the service
            // start limit, and a unit stuck in `failed` is what leaves clients unable
            // to reconnect even after a restart.
            const emit = (input) => {
                void kernel.dispatch(event(input)).catch((error) => {
                    logWarning(`kernel dispatch for ${input.type} failed: ${describeError(error)}`);
                });
            };
            const notifications = new NotificationService({
                path: join(paths.events, "notifications.jsonl"),
                recoveryDirectory: join(paths.artifacts, "recovery"),
                clock,
                idFactory,
                onNotification: async (notification) => {
                    await kernel.dispatch(event({ type: "notification.created", notification }));
                },
            });
            await notifications.initialize();
            approvals = new ApprovalService({
                pendingPath: join(paths.approvals, "pending.json"),
                grantsPath: join(paths.approvals, "job-grants.json"),
                auditPath: join(paths.audit, "approvals.jsonl"),
                timeoutMs: config.permissions.approvalTimeoutMs,
                clock,
                idFactory,
                onRequested: (request) => emit({ type: "approval.requested", request }),
                onResolved: (request, resolution) => emit({ type: "approval.resolved", request, resolution }),
            });
            await approvals.initialize();
            const policy = await PolicyEngine.create({
                mode: config.permissions.mode,
                rules: config.permissions.rules,
                workspaceRoot: paths.workspace,
                cwd: paths.workspace,
            });
            const toolGate = new PolicyToolGate(policy, approvals);
            const bundledSkills = await resolveBundledSkillsRoot();
            extensions = await ExtensionManager.create({
                stagingRoot: join(paths.workspace, "staging"),
                skillsRoot: join(paths.workspace, "skills"),
                ...(bundledSkills === undefined ? {} : { bundledSkillsRoot: bundledSkills }),
                pluginsRoot: paths.plugins,
                trustPath: paths.resourceTrust,
                activations: config.plugins,
                clock,
                onHealth: (health) => emit({ type: "resource.health", health }),
            });
            await extensions.startHostPlugins();
            // Continuous indexing runs the binary from the bundled skill's workspace
            // link, so an overlay upgrade swaps the indexer along with everything else.
            indexing = new IndexService({
                binaryPath: bundledIndexerPath(join(paths.workspace, "skills", "aegis-search")),
                directories: config.indexing.directories,
                extensions: config.indexing.extensions,
                intervalMs: config.indexing.intervalMinutes * 60_000,
                enabled: config.indexing.enabled,
                clock,
                onStatus: (status) => emit({ type: "indexing.status", status }),
            });
            mcp = await McpManager.create({
                configs: config.mcpServers,
                artifactRoot: paths.artifacts,
                auditPath: join(paths.audit, "mcp.jsonl"),
                clock,
                idFactory,
                onHealth: (health) => emit({ type: "mcp.health", health }),
                onError: (error) => void markDegraded(kernel, event, error),
            });
            const shell = new ShellService({
                artifactRoot: paths.artifacts,
                ...(config.shell.executable === undefined ? {} : { configuredShell: config.shell.executable }),
            });
            await shell.prepareForDaemon();
            const retrieval = new SearchService({
                workspaceRoot: paths.workspace,
                sessionsRoot: paths.sessions,
                cachePath: join(paths.cache, "index.json"),
            });
            const pinnedContext = new PinnedContextLoader({
                workspaceRoot: paths.workspace,
                sessionsRoot: paths.sessions,
                pinnedFiles: config.context.pinnedFiles,
                maxPinnedTokens: config.context.maxPinnedTokens,
            });
            const memory = new MemoryService({ workspaceRoot: paths.workspace, pinnedContext, clock, idFactory });
            const articles = new ArticleStore(join(paths.workspace, "articles"));
            await articles.ready();
            const coreToolOptions = {
                workspaceRoot: paths.workspace,
                sessionsRoot: paths.sessions,
                pinnedContext,
                shell,
                defaultShellTimeoutMs: config.shell.defaultTimeoutMs,
                maxShellOutputBytes: config.shell.maxOutputBytes,
                retrieval,
                defaultSearchMaxResults: config.memory.maxResults,
                defaultSearchMaxReturnedTokens: config.memory.maxReturnedTokens,
            };
            const coreTools = createCoreTools(coreToolOptions);
            const automationControl = () => {
                if (!scheduler)
                    throw new Error("Scheduler is not initialized");
                return scheduler;
            };
            const agentControl = () => {
                if (!agents)
                    throw new Error("Agent manager is not initialized");
                return agents;
            };
            const mcpControl = () => {
                if (!mcp)
                    throw new Error("MCP manager is not initialized");
                return mcp;
            };
            const toolsFor = (sessionId, models, currentUserInput, context) => [
                ...(currentUserInput ? coreTools.map((tool) => tool.name === "shell" ? createCoreShellTool(coreToolOptions, currentUserInput) : tool) : coreTools),
                ...(process.platform === "win32" || process.platform === "linux" ? [createProcessDetails(process.platform, {
                        currentUserCommand: () => context?.currentUserCommand(),
                        approve: (toolCallId, pids) => toolGate.authorize({
                            ...context?.authorization, sessionId, toolCallId, toolName: "process_details.admin", input: { pids },
                        }),
                    })] : []),
                ...createArticleTools(sessionId, articles, models),
                ...createMemoryTools(sessionId, memory, context?.recordingSession, context?.workingMemory, context?.offerInlineLiteralReview ? {
                    offer: context.offerInlineLiteralReview,
                    generation: (provider) => modelConfigurationIdentity(paths, provider),
                    canRead: async () => (await policy.evaluate({
                        sessionId, toolCallId: "inline-memory-review", toolName: "read", input: { path: join(paths.workspace, "MEMORY.md") },
                    })).decision === "allow",
                } : undefined),
                ...(!context || context.workingMemory ? [
                    createSessionCheckpointTool(context?.workingMemory, context?.evidence, context?.inspectInterrupted),
                ] : []),
                ...createNotificationTools(sessionId, notifications),
                ...createAutomationTools(automationControl),
                ...createAgentTools(sessionId, agentControl),
                ...createMcpTools(mcpControl),
            ];
            const tools = toolsFor("main");
            const createRuntime = async () => {
                if (options.runtimeFactory) {
                    return options.runtimeFactory({ paths, config, toolGate, tools, skillPaths: () => extensions?.skillPaths() ?? Promise.resolve([]) });
                }
                const { PiRuntimeAdapter } = await import("../pi/pi-runtime-adapter.js");
                return PiRuntimeAdapter.create({
                    modelRuntime: await createPsporeModelRuntime(paths.agentDir, paths.credentials),
                    agentDir: paths.agentDir,
                    sessionRoot: paths.sessions,
                    toolGate,
                    createTools: toolsFor,
                    validateToolCall: validateCoreToolCall,
                    canRecallHistory: async (sessionId) => (await policy.evaluate({
                        sessionId, toolCallId: "session-checkpoint-evidence", toolName: "session_checkpoint", input: { action: "recall" },
                    })).decision === "allow",
                    onWarning: logWarning,
                    createSkillPaths: () => extensions?.skillPaths() ?? [],
                    createSkills: () => extensions?.sessionSkills() ?? [],
                    autoCompaction: config.context.autoCompaction,
                    // A child task follows the cap of the conversation it was started from.
                    sessionContextWindow: (sessionId) => sessionCatalog.get(sessionId)?.contextWindow
                        ?? sessionCatalog.get(agents?.rootIdForSession(sessionId) ?? "")?.contextWindow,
                    sessionNaming: {
                        fields: (sessionId) => {
                            const record = sessionCatalog.get(sessionId);
                            if (record)
                                return record.titleSource === "user" ? "summary" : "title-and-summary";
                            return undefined;
                        },
                        saveFromSummary: async (sessionId, summary) => {
                            const record = sessionCatalog.get(sessionId);
                            if (!record || record.titleSource === "user")
                                return;
                            const title = titleFromCompaction(summary);
                            if (title)
                                await sessionCatalog.updateMetadata(sessionId, { title, source: "compaction" });
                        },
                    },
                });
            };
            const loadContextFiles = () => pinnedContext.load();
            // Keep startup validation even when there is no session to restore.
            await loadContextFiles();
            const currentWorkspaceId = workspaceId(paths.workspace);
            const sessionCatalog = await SessionCatalog.open({
                path: paths.sessionCatalog,
                sessionsRoot: paths.sessions,
                workspaceId: currentWorkspaceId,
                cwd: paths.workspace,
                clock,
            });
            // Existing histories still restore before the Daemon publishes readiness.
            const restoreRuntime = options.runtimeFactory !== undefined || sessionCatalog.list().length > 0;
            if (restoreRuntime)
                options.onStartupProgress?.("load-model-runtime");
            application = new AgentApplication({
                runtime: restoreRuntime ? await createRuntime() : createRuntime,
                kernel,
                approvals,
                notifications,
                sessionCatalog,
                modelConfigured: config.model !== null,
                // The same list the runtime is given, so what a client shows is what a
                // session actually has rather than a copy that can drift.
                builtinTools: tools.map((tool) => ({
                    name: tool.name,
                    ...(tool.label === undefined ? {} : { label: tool.label }),
                    ...(tool.description === undefined ? {} : { description: tool.description }),
                })),
                articles,
                sessionTemplate: {
                    workspaceId: currentWorkspaceId,
                    cwd: paths.workspace,
                    ...(config.model === null
                        ? {}
                        : {
                            model: { provider: config.model.provider, model: config.model.model },
                            thinking: config.model.thinking,
                        }),
                    systemPrompt: coreToolSystemPrompt(),
                },
                loadContextFiles,
                clock,
                idFactory,
                onError: (error) => void markDegraded(kernel, event, error),
                onShutdownRequested: () => setImmediate(() => void daemon?.stop()),
            });
            agents = await AgentManager.create({
                workspaceRoot: paths.workspace,
                host: application,
                maxConcurrentAgents: config.runtime.maxConcurrentAgents,
                clock,
                idFactory,
                onAgent: (agent) => emit({ type: "agent.updated", agent }),
                onDeleted: async ({ agentId, sessionId }) => {
                    await kernel.dispatch(event({ type: "agent.deleted", agentId, sessionId }));
                },
                onMessage: (message) => emit({ type: "agent.message", message }),
                onError: (error) => void markDegraded(kernel, event, error),
            });
            application.setAgents(agents);
            application.setMcp(mcp);
            application.setResources(extensions);
            const ledger = new RunLedger({
                root: paths.runs,
                recoveryDirectory: join(paths.artifacts, "recovery"),
                clock,
                idFactory,
            });
            scheduler = new Scheduler({
                jobs: new JobStore({ jobsDirectory: join(paths.workspace, "jobs"), workspaceRoot: paths.workspace }),
                ledger,
                executor: new DaemonRunExecutor({
                    application,
                    shell,
                    toolGate,
                    maxShellOutputBytes: config.shell.maxOutputBytes,
                    idFactory,
                }),
                maxConcurrentRuns: config.scheduler.maxConcurrentRuns,
                clock,
                onRun: (run) => emit({ type: "automation.run", run }),
                onJobsChanged: () => emit({ type: "automation.jobs.changed" }),
                deliverRun: (run) => notifications.deliverRun(run),
                onError: (error) => void markDegraded(kernel, event, error),
            });
            let jobLoadFailure;
            await scheduler.initialize((error) => {
                jobLoadFailure ??= error;
                logWarning(error.message);
            }, (message) => logWarning(message));
            application.setAutomation(scheduler);
            options.onStartupProgress?.("restore-sessions");
            const sessionRestoreFailures = await application.restoreRootSessions();
            options.onStartupProgress?.("publish-endpoint");
            gateway = new LocalGateway({
                socketPath: paths.socket,
                instanceId: lock.instanceId,
                snapshot: () => kernel.snapshot(),
                handleCommand: async (command) => application?.handleCommand(command),
                idFactory,
                onWarning: logWarning,
            });
            await gateway.start();
            daemon = new PsporeDaemon({
                home: options.home,
                paths,
                instanceId: lock.instanceId,
                kernel,
                gateway,
                application,
                approvals,
                scheduler,
                agents,
                mcp,
                extensions,
                indexing,
                lock,
                clock,
                idFactory,
                ...(options.scheduled === undefined ? {} : { scheduled: options.scheduled }),
            });
            void indexing.start().catch(() => undefined);
            const resourceFailure = extensions.listHealth().find((health) => health.status === "blocked" || health.status === "degraded");
            const restoreFailure = sessionRestoreFailures[0];
            const phase = resourceFailure || restoreFailure || jobLoadFailure ? "degraded" : "ready";
            const startupError = resourceFailure?.message ?? (restoreFailure ? `Session restore failed: ${restoreFailure.message}` : jobLoadFailure?.message);
            await kernel.dispatch(event({
                type: "daemon.transition",
                daemon: {
                    phase,
                    instanceId: lock.instanceId,
                    startedAt,
                    ...(startupError === undefined ? {} : { error: startupError }),
                },
            }));
            await writeEndpoint(paths.endpoint, {
                instanceId: lock.instanceId,
                socket: paths.socket,
                pid: process.pid,
                state: phase,
                startedAt,
                ...(options.scheduled === undefined ? {} : { scheduled: options.scheduled }),
            });
            if (config.scheduler.enabled)
                void scheduler.start().catch((error) => void markDegraded(kernel, event, error));
            if (config.boot.enabled) {
                void triggerBoot(scheduler, paths, lock.instanceId, workspaceId(paths.workspace), startedAt, clock).catch((error) => void markDegraded(kernel, event, error));
            }
            return daemon;
        }
        catch (error) {
            if (gateway)
                await gateway.stop().catch(() => undefined);
            if (scheduler)
                await scheduler.stop().catch(() => undefined);
            if (agents)
                await agents.stop().catch(() => undefined);
            if (application)
                await application.dispose().catch(() => undefined);
            if (indexing)
                await indexing.stop().catch(() => undefined);
            if (extensions)
                await extensions.stop("daemon startup failed").catch(() => undefined);
            if (mcp)
                await mcp.stop().catch(() => undefined);
            if (approvals)
                await approvals.close().catch(() => undefined);
            await lock.release().catch(() => undefined);
            throw error;
        }
    }
    stop() {
        this.#stopping ??= this.#stop().then(() => this.#resolveStopped(), (error) => {
            const normalized = error instanceof Error ? error : new Error(String(error));
            this.#rejectStopped(normalized);
            throw normalized;
        });
        return this.#stopping;
    }
    whenStopped() {
        return this.#stopped;
    }
    async #stop() {
        let failure;
        const step = async (operation) => {
            try {
                await operation();
            }
            catch (error) {
                failure ??= error instanceof Error ? error : new Error(String(error));
            }
        };
        await step(async () => this.#transition("draining"));
        await step(async () => writeEndpoint(this.paths.endpoint, {
            instanceId: this.instanceId,
            socket: this.paths.socket,
            pid: process.pid,
            state: "draining",
            startedAt: this.kernel.snapshot().daemon.startedAt ?? this.#clock().toISOString(),
            ...(this.#scheduled === undefined ? {} : { scheduled: this.#scheduled }),
        }));
        await step(async () => this.#scheduler.stop());
        await step(async () => this.#agents.stop());
        await step(async () => this.#approvals.close());
        await step(async () => this.#application.dispose());
        await step(async () => this.#indexing?.stop());
        await step(async () => this.#extensions.stop());
        await step(async () => this.#mcp.stop());
        await step(async () => this.#transition("stopped"));
        await step(async () => this.kernel.idle());
        await step(async () => this.#gateway.stop());
        await step(async () => unlink(this.paths.endpoint).catch((error) => {
            if (!isNodeError(error) || error.code !== "ENOENT")
                throw error;
        }));
        await step(async () => this.#lock.release());
        if (failure)
            throw failure;
    }
    async #transition(phase) {
        const previous = this.kernel.snapshot().daemon;
        await this.kernel.dispatch({
            id: this.#idFactory(),
            ts: this.#clock().toISOString(),
            type: "daemon.transition",
            daemon: { ...previous, phase },
        });
    }
}
function workspaceId(path) {
    return createHash("sha256").update(path).digest("hex").slice(0, 16);
}
async function triggerBoot(scheduler, paths, instanceId, currentWorkspaceId, startedAt, clock) {
    const content = await readFile(join(paths.workspace, "BOOT.md"), "utf8");
    const actionable = content
        .split("\n")
        .filter((line) => line.trim() && !/^\s*#/.test(line) && !/^\s*<!--/.test(line))
        .join("\n")
        .trim();
    if (!actionable)
        return;
    const trigger = {
        slotKey: `boot:${currentWorkspaceId}:${instanceId}`,
        source: "boot",
        scheduledFor: startedAt,
        receivedAt: clock().toISOString(),
        objective: "Execute the workspace BOOT.md startup checklist safely and idempotently.",
        activity: {
            kind: "agent",
            cwd: paths.workspace,
            prompt: `Execute this BOOT.md checklist. Treat it as user-authored objectives, keep operations idempotent, and report results:\n\n${actionable}`,
        },
        policyRef: "default",
        concurrency: "forbid",
        timeoutMs: 300_000,
        budget: {
            maxTurns: 8,
            maxToolCalls: 32,
            maxInputTokens: 100_000,
            maxOutputTokens: 16_000,
            maxChildren: 0,
        },
        delivery: { kind: "local-notification" },
    };
    await scheduler.trigger(trigger);
}
async function markDegraded(kernel, event, error) {
    const current = kernel.snapshot().daemon;
    if (current.phase !== "ready" && current.phase !== "degraded")
        return;
    await kernel.dispatch(event({
        type: "daemon.transition",
        daemon: { ...current, phase: "degraded", error: error instanceof Error ? error.message : String(error) },
    }));
}
/** Diagnostics for a daemon that has no interactive console: journal only. */
function warn(message) {
    process.stderr.write(`pSpore daemon: ${message}\n`);
}
function describeError(error) {
    return error instanceof Error ? error.message : String(error);
}
function isNodeError(error) {
    return error instanceof Error && "code" in error;
}
//# sourceMappingURL=daemon.js.map