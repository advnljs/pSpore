#!/usr/bin/env node
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { access, open, readFile, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, isAbsolute, join, normalize, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { parseConfig } from "../config/config.js";
import { ProtocolClient } from "../protocol/client.js";
import { PROMPT_CORRELATION_CAPABILITY } from "../protocol/schema.js";
import { resolvePsporeHome } from "../config/config.js";
import { portableWindowsDesktop, serviceLaunchSpec } from "../service/service-launch.js";
import { createUserService, runUserDaemon } from "../service/user-service.js";
import { locateSessionMemorySource } from "../sessions/memory-source.js";
import { SessionWorkingMemory } from "../sessions/working-memory.js";
import {} from "../config/config.js";
import { defaultModelFor, MODEL_APIS, PERMISSION_MODES, permissionModeSummary, PROVIDER_OPTIONS, THINKING_LEVELS, } from "../settings/llm-settings.js";
import { MAX_SESSION_CONTEXT_WINDOW, MIN_SESSION_CONTEXT_WINDOW } from "../settings/compaction-settings.js";
import { atomicWriteJson } from "../storage/atomic.js";
import { readEndpoint } from "../storage/daemon-lock.js";
import { initializePsporeHome, loadConfig, psporePaths } from "../storage/home.js";
import { PI_VERSION, PSPORE_VERSION } from "../version.js";
const execFileAsync = promisify(execFile);
/**
 * Both npm bin aliases point at this file; echo back whichever one the user typed.
 * Declared above the top-level entrypoint call so it is initialized before `runCli` runs.
 */
const BIN_ALIASES = new Set(["pspore", "p-spore"]);
const DEFAULT_BIN_ALIAS = "pspore";
export async function runCli(argv = process.argv.slice(2)) {
    const parsed = parseGlobalOptions(argv);
    const home = resolvePsporeHome(parsed.home);
    const command = parsed.args[0] ?? "help";
    const args = parsed.args.slice(1);
    switch (command) {
        case "help":
        case "--help":
        case "-h":
            // A bare invocation is the first thing a new user runs, so offer setup there.
            return runHelp(home, parsed.args.length === 0);
        case "setup":
            requireNoArgs(args, "setup");
            return runSetupWizard(home);
        case "version":
        case "--version":
        case "-v":
            process.stdout.write(`pSpore ${PSPORE_VERSION} (Pi ${PI_VERSION}, Node ${process.versions.node})\n`);
            return 0;
        case "init": {
            requireNoArgs(args, "init");
            const result = await initializePsporeHome(home);
            process.stdout.write(result.created.length > 0
                ? `Initialized pSpore home at ${home}\nCreated ${result.created.length} files.\n`
                : `pSpore home is already initialized at ${home}; no files overwritten.\n`);
            return 0;
        }
        case "daemon":
            return runUserDaemon(home, args, runDaemon);
        case "service":
            return runServiceCommand(home, args);
        case "status":
            requireNoArgs(args, "status");
            return printStatus(home);
        case "doctor":
            requireNoArgs(args, "doctor");
            return doctor(home);
        case "tui":
            requireNoArgs(args, "tui");
            return runTui(home);
        case "desktop":
            requireNoArgs(args, "desktop");
            return runDesktop(home);
        case "config":
            return runConfigCommand(home, args);
        case "jobs":
            requireNoArgs(args, "jobs");
            return printProtocolList(home, "jobs.list");
        case "runs":
            requireNoArgs(args, "runs");
            return printProtocolList(home, "runs.list");
        case "notifications":
            requireNoArgs(args, "notifications");
            return printProtocolList(home, "notifications.list");
        case "agents":
            requireNoArgs(args, "agents");
            return printProtocolList(home, "agents.list");
        case "sessions":
            requireNoArgs(args, "sessions");
            return printSessions(home);
        case "session":
            return runSessionCommand(home, args);
        case "agent":
            return runAgentCommand(home, args);
        case "mcp":
            return runMcpCommand(home, args);
        case "resources":
            requireNoArgs(args, "resources");
            return printResourceList(home, "resources.list");
        case "skills":
            requireNoArgs(args, "skills");
            return printResourceList(home, "skills.catalog");
        case "plugins":
            requireNoArgs(args, "plugins");
            return printResourceList(home, "plugins.list");
        case "resource":
            return runResourceCommand(home, args);
        case "schedule":
            if (args.length !== 2 || args[0] !== "put")
                throw new CliError("schedule usage: schedule put JOB.json");
            return putJobFile(home, args[1]);
        case "run":
            if (args.length !== 1)
                throw new CliError("run requires exactly one job ID");
            return runJob(home, args[0]);
        case "cancel":
            if (args.length !== 1)
                throw new CliError("cancel requires exactly one run ID");
            return cancelRun(home, args[0]);
        case "prompt":
            return runPromptCommand(home, args);
        default:
            throw new CliError(`Unknown command: ${command}\n\n${helpText()}`);
    }
}
async function runDaemon(home, scheduled = false, report) {
    const { PsporeDaemon } = await import("../daemon/daemon.js");
    let logFile;
    let pendingLog = Promise.resolve();
    const writeLog = (line, stream = process.stderr) => {
        const log = logFile;
        if (!log) {
            stream.write(line);
            return;
        }
        pendingLog = pendingLog.then(() => log.appendFile(line)).catch((error) => {
            process.stderr.write(`pSpore daemon log: ${toError(error).message}\n`);
        });
    };
    // The service holds every live session. Ending the process over a stray
    // rejection loses them all and, once systemd's start limit is reached, leaves
    // clients unable to reconnect at all; a journal entry is the better trade.
    const reportRejection = (reason) => {
        writeLog(`pSpore daemon: unhandled rejection: ${describeUnknownError(reason)}\n`);
    };
    try {
        const daemon = await PsporeDaemon.start({
            home,
            ...(report === undefined ? {} : { onStartupProgress: report }),
            ...(scheduled ? {
                scheduled: true,
                onHomeInitialized: async (paths) => {
                    // Home initialization validates the private run directory and any
                    // pre-existing log. A scheduled Node process has no redirected stdio.
                    logFile = await open(paths.daemonLog, "a", 0o600);
                },
                onWarning: (message) => writeLog(`pSpore daemon: ${message}\n`),
            } : {}),
        });
        writeLog(`pSpore service process ${daemon.kernel.snapshot().daemon.phase} (PID ${process.pid})\nSocket: ${daemon.paths.socket}\n`, process.stdout);
        const stop = () => { void daemon.stop().catch(() => undefined); };
        process.on("unhandledRejection", reportRejection);
        // Lazily loaded dependencies may re-raise an otherwise unhandled signal.
        // Keep the daemon handlers registered until asynchronous shutdown completes.
        process.on("SIGINT", stop);
        process.on("SIGTERM", stop);
        try {
            await daemon.whenStopped();
            return 0;
        }
        finally {
            process.off("unhandledRejection", reportRejection);
            process.off("SIGINT", stop);
            process.off("SIGTERM", stop);
        }
    }
    catch (error) {
        if (logFile)
            writeLog(`pSpore daemon: ${toError(error).message}\n`);
        throw error;
    }
    finally {
        await pendingLog;
        await logFile?.close();
    }
}
function describeUnknownError(reason) {
    if (reason instanceof Error)
        return reason.stack ?? reason.message;
    return String(reason);
}
async function printStatus(home) {
    const client = await connectFromEndpoint(home, "status");
    try {
        const status = await client.command("status.get", {});
        const sessionCount = Object.keys(status.sessions).length;
        const active = Object.values(status.sessions).filter((session) => session.status === "running").length;
        process.stdout.write([
            `Daemon: ${status.daemon.phase}`,
            `Instance: ${status.daemon.instanceId ?? "unknown"}`,
            `Revision: ${status.revision}`,
            `Sessions: ${sessionCount} (${active} running)`,
            `Pending approvals: ${Object.keys(status.approvals).length}`,
            `Runs: ${Object.keys(status.runs).length} (${Object.values(status.runs).filter((run) => run.status === "running").length} running)`,
            `MCP servers: ${Object.keys(status.mcpServers).length} (${Object.values(status.mcpServers).filter((server) => server.status === "ready").length} ready)`,
            `Resources: ${Object.keys(status.resources).length} (${Object.values(status.resources).filter((resource) => resource.status === "active" || resource.status === "ready").length} active)`,
        ].join("\n") + "\n");
        return 0;
    }
    finally {
        await client.close();
    }
}
async function doctor(home) {
    const checks = [];
    const nodeMajor = Number(process.versions.node.split(".")[0]);
    checks.push({ name: "Node", ok: nodeMajor === 24, detail: process.versions.node });
    try {
        const config = await loadConfig(home);
        checks.push({ name: "Config", ok: true, detail: `${home}/config.json` });
        checks.push({
            name: "Model",
            ok: config.model !== null,
            detail: config.model ? `${config.model.provider}/${config.model.model}` : "not configured",
        });
        checks.push({
            name: "MCP config",
            ok: true,
            detail: `${config.mcpServers.length} configured (${config.mcpServers.filter((server) => server.enabled).length} enabled)`,
        });
        const [{ readResourceTrustSummary }, { ShellService }] = await Promise.all([
            import("../plugins/extension-manager.js"),
            import("../shell/shell-service.js"),
        ]);
        const resourceTrust = await readResourceTrustSummary(psporePaths(home, config.runtime.workspace).resourceTrust);
        checks.push({
            name: "Resource trust",
            ok: true,
            detail: `${resourceTrust.trusted} trusted, ${resourceTrust.disabled} disabled (${resourceTrust.skills} skills, ${resourceTrust.hostPlugins} host plugins)`,
        });
        const shell = new ShellService({
            artifactRoot: psporePaths(home, config.runtime.workspace).artifacts,
            ...(config.shell.executable === undefined ? {} : { configuredShell: config.shell.executable }),
        });
        const resolved = await shell.initialize();
        checks.push({ name: "Shell", ok: true, detail: `${resolved.path} (${resolved.source})` });
    }
    catch (error) {
        checks.push({ name: "Config", ok: false, detail: toError(error).message });
    }
    try {
        if (process.platform === "win32") {
            checks.push({ name: "Search", ok: true, detail: "Built-in Node search" });
        }
        else {
            const result = await execFileAsync("rg", ["--version"], { encoding: "utf8" });
            checks.push({ name: "ripgrep", ok: true, detail: result.stdout.split("\n")[0] ?? "available" });
        }
    }
    catch (error) {
        checks.push({ name: "ripgrep", ok: false, detail: toError(error).message });
    }
    try {
        const endpoint = await endpointFor(home);
        const client = new ProtocolClient({ socketPath: endpoint.socket, clientId: "doctor" });
        await client.connect();
        await client.close();
        checks.push({ name: "Daemon", ok: true, detail: `${endpoint.state} at ${endpoint.socket}` });
    }
    catch (error) {
        checks.push({ name: "Daemon", ok: false, detail: toError(error).message });
    }
    for (const check of checks)
        process.stdout.write(`${check.ok ? "OK" : "FAIL"}  ${check.name}: ${check.detail}\n`);
    return checks.every((check) => check.ok || check.name === "Model" || check.name === "Daemon") ? 0 : 1;
}
async function runTui(home) {
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
        throw new CliError(`tui requires an interactive TTY; use \`${resolveInvokedName(process.argv[1])} status\` for a non-interactive check`);
    }
    const { paths } = await initializePsporeHome(home);
    const service = await cliSystemService(home, paths.workspace);
    const ensured = await service.manager.ensureRunning(service.spec);
    if (ensured.lingerWarning)
        process.stderr.write(`pSpore service warning: ${ensured.lingerWarning}\n`);
    if (ensured.recoveredFromFailure) {
        process.stderr.write("pSpore service: cleared a failed unit state before starting the daemon\n");
    }
    const [{ LlmSettingsService }, { PsporeTuiApp }] = await Promise.all([
        import("../settings/llm-settings-service.js"),
        import("../ui/tui/tui-app.js"),
    ]);
    const settings = new LlmSettingsService(home, paths);
    await new PsporeTuiApp({
        socketPath: paths.socket,
        settings,
        onSettingsSaved: async () => {
            await service.manager.restart();
            return { applied: true, restartRequired: false, message: "Settings saved and applied. The background Agent has restarted." };
        },
    }).run();
    return 0;
}
async function runServiceCommand(home, args) {
    const action = args[0] ?? "status";
    const { paths } = await initializePsporeHome(home);
    const service = await cliSystemService(home, paths.workspace);
    if (action === "install" || action === "enable" || action === "start") {
        requireNoArgs(args.slice(1), `service ${action}`);
        const status = await service.manager.ensureRunning(service.spec, action === "start" ? "start" : "enable");
        process.stdout.write(serviceStatusText(status));
        if (status.lingerWarning)
            process.stderr.write(`Warning: ${status.lingerWarning}\n`);
        return 0;
    }
    if (action === "restart") {
        requireNoArgs(args.slice(1), "service restart");
        if (!(await service.manager.status()).installed)
            await service.manager.ensureRunning(service.spec, "start");
        else
            await service.manager.restart("start");
        process.stdout.write(serviceStatusText(await service.manager.status()));
        return 0;
    }
    if (action === "stop") {
        requireNoArgs(args.slice(1), "service stop");
        await service.manager.stop();
        process.stdout.write(serviceStatusText(await service.manager.status()));
        return 0;
    }
    if (action === "uninstall") {
        requireNoArgs(args.slice(1), "service uninstall");
        await service.manager.uninstall();
        process.stdout.write(`Removed the pSpore service registration for ${home}\n`);
        return 0;
    }
    if (action === "logs") {
        if (args.length > 2)
            throw new CliError("service logs accepts an optional line count");
        const lines = args[1] === undefined ? 100 : Number(args[1]);
        process.stdout.write(await service.manager.logs(lines));
        return 0;
    }
    if (action === "status") {
        requireNoArgs(args.slice(1), "service status");
        process.stdout.write(serviceStatusText(await service.manager.status()));
        return 0;
    }
    throw new CliError("service usage: service install|enable|start|restart|stop|status|logs [LINES]|uninstall");
}
async function cliSystemService(home, workspace) {
    const spec = await serviceLaunchSpec(home, workspace, {
        execPath: process.execPath,
        ...(process.argv[1] === undefined ? {} : { argvEntry: process.argv[1] }),
        moduleUrl: import.meta.url,
    });
    return { manager: createUserService(home, spec), spec };
}
function serviceStatusText(status) {
    return [
        `Service: ${status.unitName}`,
        `Unit: ${status.unitPath}`,
        `Installed: ${status.installed ? "yes" : "no"}`,
        `Enabled: ${status.enabled ? "yes" : "no"}`,
        `Active: ${status.active ? "yes" : "no"}`,
        `Boot without login: ${status.linger === undefined ? "unknown" : status.linger ? "yes" : "no"}`,
        ...(status.detail === undefined ? [] : [`Details: ${status.detail}`]),
    ].join("\n") + "\n";
}
async function runDesktop(home) {
    const entry = fileURLToPath(new URL("../desktop/main.js", import.meta.url));
    try {
        await access(entry);
    }
    catch {
        throw new CliError(`Electron entry is not built at ${entry}; run \`npm run build\` first`);
    }
    const packaged = portableWindowsDesktop(import.meta.url, process.execPath);
    let electron = packaged;
    if (!packaged) {
        try {
            electron = createRequire(import.meta.url)("electron");
        }
        catch {
            throw new CliError("Electron is not included in the npm CLI package; use the pSpore desktop zip");
        }
    }
    if (typeof electron !== "string")
        throw new CliError("The local Electron executable could not be resolved");
    return new Promise((resolve, reject) => {
        const child = spawn(electron, [...(packaged ? [] : [entry]), "--home", home], { stdio: "inherit", env: process.env });
        child.once("error", reject);
        child.once("exit", (code, signal) => {
            if (signal)
                reject(new CliError(`Electron exited after signal ${signal}`));
            else
                resolve(code ?? 1);
        });
    });
}
/** True when nothing usable is configured yet, including a home that does not exist. */
async function modelNeedsSetup(home) {
    const paths = psporePaths(home);
    try {
        await access(paths.config);
    }
    catch {
        return true;
    }
    return (await loadConfig(home)).model === null;
}
async function runHelp(home, offerSetup) {
    // Never let a settings problem hide the help text.
    const needsSetup = await modelNeedsSetup(home).catch(() => false);
    if (!needsSetup) {
        process.stdout.write(helpText());
        return 0;
    }
    const cli = resolveInvokedName(process.argv[1]);
    process.stdout.write(`No model is configured yet, so prompts would fail with model_not_configured.\n`
        + `Run \`${cli} setup\` for guided setup, or \`${cli} config set ...\` to configure it directly.\n\n`);
    if (!offerSetup || !process.stdin.isTTY || !process.stdout.isTTY) {
        process.stdout.write(helpText());
        return 0;
    }
    const answer = await readLineInput("Run the model setup wizard now? [Y/n] ");
    const { acceptsModelSetupOffer } = await import("../ui/tui/tui-app.js");
    if (!acceptsModelSetupOffer(answer)) {
        process.stdout.write(`\nSkipped. Run \`${cli} setup\` whenever you are ready.\n\n`);
        process.stdout.write(helpText());
        return 0;
    }
    return runSetupWizard(home);
}
async function runSetupWizard(home) {
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
        throw new CliError(`setup requires an interactive TTY; use \`${resolveInvokedName(process.argv[1])} config set ...\` instead`);
    }
    const { paths } = await initializePsporeHome(home);
    const { LlmSettingsService } = await import("../settings/llm-settings-service.js");
    const service = new LlmSettingsService(home, paths);
    const current = await service.get();
    process.stdout.write("\nModel setup — press Enter to accept each default, Ctrl+C to abort.\n\n");
    const providerAnswer = await readLineInput(`1/6 provider [${current.provider}] (deepseek · openai · custom-openai): `);
    const provider = providerAnswer.trim() ? parseConfigProvider(providerAnswer.trim()) : current.provider;
    const suggestedModel = provider === current.provider ? current.model : defaultModelFor(provider);
    const modelAnswer = await readLineInput(`2/6 model [${suggestedModel}]: `);
    const model = modelAnswer.trim() || suggestedModel;
    let baseUrl = "";
    let api = "provider-default";
    if (provider === "custom-openai") {
        const suggestedUrl = current.provider === provider ? current.baseUrl : "";
        const urlAnswer = await readLineInput(`3/6 Base URL${suggestedUrl ? ` [${suggestedUrl}]` : " (required)"}: `);
        baseUrl = urlAnswer.trim() || suggestedUrl;
        if (!baseUrl)
            throw new CliError("A Base URL is required for custom OpenAI");
        const apiAnswer = await readLineInput("3/6 API [chat] (chat · responses): ");
        api = parseConfigApi(apiAnswer.trim() || "chat");
    }
    const thinkingAnswer = await readLineInput(`4/6 thinking [${current.thinking}] (${THINKING_LEVELS.join(" · ")}): `);
    const thinking = parseConfigThinking(thinkingAnswer.trim() || current.thinking);
    const keyDefault = current.hasApiKey ? "keep" : "set";
    const keyAnswer = await readLineInput(`5/6 API key [${keyDefault}] (set · keep · clear): `);
    const keyAction = (keyAnswer.trim().toLowerCase() || keyDefault);
    if (!["set", "keep", "clear"].includes(keyAction))
        throw new CliError("Key action must be set, keep, or clear");
    let apiKey;
    if (keyAction === "set") {
        apiKey = await readSecretInput("API key");
        if (!apiKey)
            throw new CliError("API key cannot be empty");
    }
    const cookieDefault = current.hasCookie ? "keep" : "skip";
    const cookieAnswer = await readLineInput(`6/6 Cookie [${cookieDefault}] (set · keep · clear · skip): `);
    const cookieAction = (cookieAnswer.trim().toLowerCase() || cookieDefault);
    if (!["set", "keep", "clear", "skip"].includes(cookieAction))
        throw new CliError("Cookie action must be set, keep, clear, or skip");
    let cookie;
    if (cookieAction === "set") {
        cookie = await readSecretInput("Cookie");
        if (!cookie)
            throw new CliError("Cookie cannot be empty");
    }
    const saved = await service.save(settingsUpdate(current, {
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
    process.stdout.write("\n");
    printModelSettings(saved);
    const cli = resolveInvokedName(process.argv[1]);
    process.stdout.write(saved.hasApiKey
        ? `\nSaved. Start the agent with \`${cli} tui\`.\n`
        : `\nSaved, but no API key is configured yet; add one with \`${cli} config key\`.\n`);
    return 0;
}
async function runConfigCommand(home, args) {
    if (args[0] === "wizard") {
        requireNoArgs(args.slice(1), "config wizard");
        return runSetupWizard(home);
    }
    const { paths } = await initializePsporeHome(home);
    const { LlmSettingsService } = await import("../settings/llm-settings-service.js");
    const service = new LlmSettingsService(home, paths);
    const action = args[0] ?? "show";
    if (action === "show") {
        if (args.length > 1)
            throw new CliError("config show does not accept arguments");
        printModelSettings(await service.get());
        return 0;
    }
    // Indexing is its own config section rather than an LLM setting, so it is
    // written directly instead of going through the settings service.
    if (action === "indexing")
        return runIndexingConfig(home, paths, args.slice(1));
    const current = await service.get();
    let update;
    if (action === "set") {
        const provider = parseConfigProvider(args[1]);
        if (provider === "custom-openai") {
            const model = args[2];
            const baseUrl = args[3];
            if (!model || !baseUrl || args.length > 6) {
                throw new CliError("config set usage: config set custom-openai MODEL BASE_URL [chat|responses] [THINKING]");
            }
            update = settingsUpdate(current, {
                provider,
                model,
                baseUrl,
                api: parseConfigApi(args[4] ?? "chat"),
                thinking: parseConfigThinking(args[5] ?? current.thinking),
                customModel: true,
            });
        }
        else {
            if (args.length > 4)
                throw new CliError("config set usage: config set PROVIDER [MODEL] [THINKING]");
            update = settingsUpdate(current, {
                provider,
                model: args[2] ?? defaultModelFor(provider),
                thinking: parseConfigThinking(args[3] ?? current.thinking),
                baseUrl: "",
                api: "provider-default",
                customModel: false,
            });
        }
    }
    else if (action === "provider") {
        const provider = parseConfigProvider(args[1]);
        if (provider === "custom-openai")
            throw new CliError("Use `config endpoint BASE_URL` to select custom-openai");
        if (args.length !== 2)
            throw new CliError("config provider usage: config provider deepseek|openai");
        update = settingsUpdate(current, {
            provider,
            model: defaultModelFor(provider),
            baseUrl: "",
            api: "provider-default",
            customModel: false,
        });
    }
    else if (action === "model") {
        const model = args[1];
        if (!model || args.length !== 2)
            throw new CliError("config model requires exactly one MODEL");
        update = settingsUpdate(current, { model });
    }
    else if (action === "endpoint") {
        const baseUrl = args[1];
        if (!baseUrl || args.length > 3)
            throw new CliError("config endpoint usage: config endpoint BASE_URL [chat|responses]");
        update = settingsUpdate(current, {
            provider: "custom-openai",
            model: current.provider === "custom-openai" ? current.model : defaultModelFor("custom-openai"),
            baseUrl,
            api: parseConfigApi(args[2] ?? "chat"),
            customModel: true,
        });
    }
    else if (action === "thinking") {
        if (args.length !== 2)
            throw new CliError(`config thinking usage: config thinking ${THINKING_LEVELS.join("|")}`);
        update = settingsUpdate(current, { thinking: parseConfigThinking(args[1]) });
    }
    else if (action === "permissions") {
        if (args.length !== 2) {
            throw new CliError(`config permissions usage: config permissions ${PERMISSION_MODES.join("|")}|bypass`);
        }
        update = settingsUpdate(current, { permissionMode: parsePermissionMode(args[1]) });
    }
    else if (action === "compact") {
        if (args.length < 2 || args.length > 5) {
            throw new CliError("config compact usage: config compact on|off [RESERVE_TOKENS] [KEEP_RECENT_TOKENS] [TRIGGER_TOKENS]");
        }
        update = settingsUpdate(current, {
            autoCompactionEnabled: parseConfigOnOff(args[1]),
            autoCompactionReserveTokens: args[2] === undefined
                ? current.autoCompactionReserveTokens
                : parseConfigCompactionTokens(args[2], "reserve tokens"),
            autoCompactionKeepRecentTokens: args[3] === undefined
                ? current.autoCompactionKeepRecentTokens
                : parseConfigCompactionTokens(args[3], "keep recent tokens"),
            autoCompactionTriggerTokens: args[4] === undefined
                ? current.autoCompactionTriggerTokens
                : parseConfigCompactionTokens(args[4], "trigger tokens"),
        });
    }
    else if (action === "key") {
        if (args.length !== 1)
            throw new CliError("API keys are never accepted as command arguments; use `config key` and enter it securely");
        const apiKey = await readSecretInput("API key");
        if (!apiKey)
            throw new CliError("API key cannot be empty");
        update = settingsUpdate(current, { apiKey });
    }
    else if (action === "clear-key") {
        if (args.length !== 1)
            throw new CliError("config clear-key does not accept arguments");
        update = settingsUpdate(current, { clearApiKey: true });
    }
    else if (action === "cookie") {
        if (args.length !== 1)
            throw new CliError("Cookies are never accepted as command arguments; use `config cookie` and enter it securely");
        const cookie = await readSecretInput("Cookie");
        if (!cookie)
            throw new CliError("Cookie cannot be empty");
        update = settingsUpdate(current, { cookie });
    }
    else if (action === "clear-cookie") {
        if (args.length !== 1)
            throw new CliError("config clear-cookie does not accept arguments");
        update = settingsUpdate(current, { clearCookie: true });
    }
    else if (action === "header") {
        const name = args[1];
        if (!name || args.length !== 2)
            throw new CliError("config header usage: config header NAME (the value is read securely)");
        const value = await readSecretInput(`${name} value`);
        if (!value)
            throw new CliError("Header value cannot be empty");
        const others = current.customHeaders.filter((header) => header.name.toLowerCase() !== name.toLowerCase());
        update = settingsUpdate(current, {
            customHeaders: [...others.map((header) => ({ name: header.name })), { name, value }],
        });
    }
    else if (action === "clear-header") {
        const name = args[1];
        if (!name || args.length !== 2)
            throw new CliError("config clear-header usage: config clear-header NAME");
        if (!current.customHeaders.some((header) => header.name.toLowerCase() === name.toLowerCase())) {
            throw new CliError(`No custom header named ${name}`);
        }
        update = settingsUpdate(current, {
            customHeaders: current.customHeaders
                .filter((header) => header.name.toLowerCase() !== name.toLowerCase())
                .map((header) => ({ name: header.name })),
        });
    }
    else {
        throw new CliError("config usage: show | set | provider | model | endpoint | thinking | permissions | compact | key | clear-key | cookie | clear-cookie | header | clear-header");
    }
    const saved = await service.save(update);
    printModelSettings(saved);
    process.stdout.write("Saved. Restart an existing daemon to apply the new model settings.\n");
    return 0;
}
/**
 * Reads and edits `config.indexing`. Directories are resolved to absolute paths
 * and checked to exist, because a typo here silently indexes nothing.
 */
async function runIndexingConfig(home, paths, args) {
    const config = await loadConfig(home);
    const indexing = config.indexing;
    const action = args[0] ?? "show";
    if (action === "show") {
        requireNoArgs(args.slice(1), "config indexing show");
        printIndexingSettings(indexing, paths.config);
        return 0;
    }
    let next = { ...indexing, directories: [...indexing.directories], extensions: [...indexing.extensions] };
    if (action === "on" || action === "off") {
        requireNoArgs(args.slice(1), `config indexing ${action}`);
        next.enabled = action === "on";
    }
    else if (action === "add" || action === "remove") {
        if (args.length < 2)
            throw new CliError(`config indexing ${action} usage: config indexing ${action} DIR [DIR...]`);
        const targets = await Promise.all(args.slice(1).map(async (value) => resolveIndexDirectory(value, action === "add")));
        next.directories = action === "add"
            ? [...new Set([...next.directories, ...targets])].sort()
            : next.directories.filter((existing) => !targets.includes(existing));
    }
    else if (action === "interval") {
        if (args.length !== 2)
            throw new CliError("config indexing interval usage: config indexing interval MINUTES");
        const minutes = Number(args[1]);
        if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 10_080) {
            throw new CliError("Indexing interval must be a whole number of minutes between 1 and 10080");
        }
        next.intervalMinutes = minutes;
    }
    else if (action === "ext") {
        if (args.length !== 2)
            throw new CliError("config indexing ext usage: config indexing ext txt,md,pdf");
        const extensions = (args[1] ?? "").split(",").map((value) => value.trim()).filter(Boolean);
        if (extensions.length === 0)
            throw new CliError("At least one extension is required");
        next.extensions = extensions;
    }
    else {
        throw new CliError("config indexing usage: show | on | off | add DIR | remove DIR | interval MINUTES | ext a,b,c");
    }
    // Re-parsing validates the edit exactly as the daemon will read it.
    const updated = parseConfig({ ...config, indexing: next }, home);
    await atomicWriteJson(paths.config, updated, 0o600);
    printIndexingSettings(updated.indexing, paths.config);
    process.stdout.write("\nSaved. Restart the service to apply: `pspore service restart`.\n");
    return 0;
}
async function resolveIndexDirectory(value, mustExist) {
    const resolved = isAbsolute(value) ? normalize(value) : resolve(process.cwd(), value);
    if (!mustExist)
        return resolved;
    try {
        if (!(await stat(resolved)).isDirectory())
            throw new CliError(`Not a directory: ${resolved}`);
    }
    catch (error) {
        if (error instanceof CliError)
            throw error;
        throw new CliError(`Directory does not exist: ${resolved}`);
    }
    return resolved;
}
function printIndexingSettings(indexing, configPath) {
    process.stdout.write([
        `Indexing: ${indexing.enabled ? "on" : "off"}`,
        `Interval: every ${indexing.intervalMinutes} minutes`,
        `Extensions: ${indexing.extensions.join(", ")}`,
        indexing.directories.length > 0
            ? `Directories:\n  ${indexing.directories.join("\n  ")}`
            : "Directories: none configured (nothing will be indexed)",
        `Config file: ${configPath}`,
    ].join("\n") + "\n");
}
function printModelSettings(settings) {
    process.stdout.write([
        `Provider: ${settings.provider}`,
        `Model: ${settings.model}`,
        `Base URL: ${settings.baseUrl || "provider default"}`,
        `API: ${settings.api}`,
        `Thinking: ${settings.thinking}`,
        `Permissions: ${settings.permissionMode} — ${permissionModeSummary(settings.permissionMode)}`,
        `Auto compact: ${settings.autoCompactionEnabled ? "on" : "off"}`,
        `Compact trigger tokens: ${settings.autoCompactionTriggerTokens}`,
        `Compact reserve tokens: ${settings.autoCompactionReserveTokens}`,
        `Compact keep recent tokens: ${settings.autoCompactionKeepRecentTokens}`,
        `API key: ${settings.hasApiKey ? "configured (hidden)" : "not configured"} — ${settings.apiKeyPath}`,
        `Cookie: ${settings.hasCookie ? "configured (hidden)" : "not configured"} — ${settings.cookiePath}`,
        settings.customHeaders.length === 0
            ? "Custom headers: none"
            : `Custom headers: ${settings.customHeaders.map((header) => `${header.name} (${header.hasValue ? "configured" : "missing value"})`).join(", ")}`,
        `Config file: ${settings.configPath}`,
        `Derived model catalog: ${settings.modelsPath}`,
    ].join("\n") + "\n");
}
/** Visible single-line prompt; secrets must go through readSecretInput instead. */
async function readLineInput(prompt) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
        return await rl.question(prompt);
    }
    finally {
        rl.close();
    }
}
async function readSecretInput(label = "API key") {
    if (!process.stdin.isTTY) {
        let value = "";
        for await (const chunk of process.stdin) {
            value += String(chunk);
            if (value.length > 16_386)
                throw new CliError(`${label} input exceeds 16384 characters`);
        }
        return value.replace(/\r?\n$/, "");
    }
    process.stdout.write(`${label} (hidden): `);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    return new Promise((resolve, reject) => {
        let value = "";
        const finish = (error) => {
            process.stdin.off("data", onData);
            process.stdin.setRawMode(false);
            process.stdin.pause();
            process.stdout.write("\n");
            if (error)
                reject(error);
            else
                resolve(value);
        };
        const onData = (chunk) => {
            const data = String(chunk);
            if (data.includes("\u0003"))
                return finish(new CliError(`${label} input cancelled`));
            if (data.includes("\r") || data.includes("\n"))
                return finish();
            if (data === "\u007f" || data === "\b") {
                value = [...value].slice(0, -1).join("");
                return;
            }
            const pasted = data.startsWith("\u001b[200~") && data.endsWith("\u001b[201~")
                ? data.slice(6, -6)
                : data;
            const printable = [...pasted].filter((character) => character >= " " && character <= "~").join("");
            if (value.length + printable.length > 16_384)
                return finish(new CliError(`${label} input exceeds 16384 characters`));
            value += printable;
        };
        process.stdin.on("data", onData);
    });
}
function parseConfigProvider(value) {
    const normalized = value?.trim().toLowerCase();
    if (!normalized || !PROVIDER_OPTIONS.includes(normalized)) {
        throw new CliError("Provider must be deepseek, openai, or custom-openai");
    }
    return normalized;
}
function parseConfigThinking(value) {
    const normalized = value?.trim().toLowerCase();
    if (!normalized || !THINKING_LEVELS.includes(normalized)) {
        throw new CliError(`Thinking must be one of: ${THINKING_LEVELS.join(", ")}`);
    }
    return normalized;
}
function parsePermissionMode(value) {
    const normalized = value?.trim().toLowerCase();
    // `bypass` is the name users reach for; it maps onto the existing allow_all policy.
    const mode = normalized === "bypass" ? "allow_all" : normalized;
    if (!mode || !PERMISSION_MODES.includes(mode)) {
        throw new CliError(`Permission mode must be one of: ${PERMISSION_MODES.join(", ")} (or bypass)`);
    }
    return mode;
}
function parseConfigOnOff(value) {
    if (value === "on")
        return true;
    if (value === "off")
        return false;
    throw new CliError("Auto compact must be on or off");
}
function parseConfigCompactionTokens(value, label) {
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > 1_000_000) {
        throw new CliError(`${label} must be an integer from 1 to 1000000`);
    }
    return parsed;
}
function parseConfigApi(value) {
    const normalized = value.trim().toLowerCase();
    const api = normalized === "chat" ? "openai-completions" : normalized === "responses" ? "openai-responses" : normalized;
    if (!MODEL_APIS.includes(api) || (api !== "openai-completions" && api !== "openai-responses")) {
        throw new CliError("Custom OpenAI API must be chat/openai-completions or responses/openai-responses");
    }
    return api;
}
function settingsUpdate(settings, changes) {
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
        ...(changes.customHeaders ? { customHeaders: changes.customHeaders } : {}),
        clearApiKey: changes.clearApiKey ?? false,
        clearCookie: changes.clearCookie ?? false,
    };
}
async function runPromptCommand(home, args) {
    let sessionId = "main";
    let textArgs = args;
    if (args[0] === "--session") {
        const selected = args[1];
        if (!selected)
            throw new CliError("prompt --session requires a session ID");
        sessionId = selected;
        textArgs = args.slice(2);
    }
    const text = textArgs.join(" ").trim();
    if (!text)
        throw new CliError("prompt requires text");
    return runPrompt(home, text, sessionId);
}
async function runPrompt(home, text, sessionId) {
    const client = await connectFromEndpoint(home, "prompt", [PROMPT_CORRELATION_CAPABILITY]);
    const hello = client.hello;
    if (!hello)
        throw new CliError("Connection closed while starting the prompt");
    if (!hello.capabilities?.includes(PROMPT_CORRELATION_CAPABILITY)) {
        await client.close();
        throw new CliError("Restart the running pSpore daemon to enable CLI prompts with this version");
    }
    const commandId = randomUUID();
    let acknowledged = false;
    let started = false;
    let finished = false;
    let reportedQueued = false;
    let streamedItem;
    let replyError;
    let complete;
    const settled = new Promise((resolve, reject) => {
        complete = (error) => {
            if (finished)
                return;
            finished = true;
            if (error)
                reject(error);
            else
                resolve();
        };
    });
    const unsubscribe = client.subscribe((event) => {
        // The hello can resolve while replay frames are still in flight.
        if (finished || event.streamId !== hello.streamId || event.seq <= hello.latestSeq)
            return;
        const payload = event.payload;
        if (payload["sessionId"] !== sessionId)
            return;
        if ((acknowledged || started) && (event.type === "session.closed" || event.type === "session.replaced")) {
            complete(new CliError("Session changed before the prompt completed"));
            return;
        }
        const related = payload["relatedPromptIds"];
        const ours = event.correlationId === commandId || (Array.isArray(related) && related.includes(commandId));
        const abortedIds = payload["abortedPromptIds"];
        const aborted = Array.isArray(abortedIds) && abortedIds.includes(commandId);
        if (event.type === "transcript.item.started") {
            const item = payload["item"];
            if (item.role === "user") {
                if (ours)
                    started = true;
                else if (started)
                    complete(aborted ? new CliError("Prompt aborted") : replyError);
            }
        }
        if (!ours)
            return;
        if (event.type === "run.settled" || event.type === "runtime.error") {
            const queuedIds = payload["queuedPromptIds"];
            if (aborted) {
                complete(new CliError("Prompt aborted"));
            }
            else if (Array.isArray(queuedIds) && queuedIds.includes(commandId)) {
                if (!reportedQueued)
                    process.stderr.write("pSpore: Your prompt is still queued. Waiting for it to resume.\n");
                reportedQueued = true;
            }
            else if (event.type === "runtime.error") {
                complete(new CliError(String(payload["message"] ?? "Prompt failed")));
            }
            else {
                complete(started ? replyError : new CliError("Prompt did not start before the run ended"));
            }
        }
        else if (event.type === "queue.updated" && payload["cancelled"] === true) {
            complete(new CliError("Queued prompt was cancelled"));
        }
        else if (event.type === "transcript.delta" && started && payload["kind"] === "text" && typeof payload["delta"] === "string") {
            streamedItem = payload["itemId"];
            process.stdout.write(payload["delta"]);
        }
        else if (event.type === "transcript.item.finished" && started) {
            const item = payload["item"];
            if (item.role !== "assistant")
                return;
            // Pi may retry a failed assistant item. Evaluate the last attempt when
            // this prompt ends, and use the finalized text for non-streamed replies.
            if (item.status === "complete") {
                replyError = undefined;
                if (streamedItem !== item.id && item.text)
                    process.stdout.write(item.text);
            }
            else {
                replyError = new CliError(String(payload["message"] ?? `Prompt ${item.status}`));
            }
        }
    });
    const disconnect = client.subscribeConnection((connected, error) => {
        if (!connected)
            complete(error ?? new CliError("Connection closed while waiting for the prompt"));
    });
    let interruption;
    const abort = () => {
        if (finished)
            return;
        interruption = interruptPrompt(client, sessionId, commandId);
        complete();
    };
    process.once("SIGINT", abort);
    try {
        const submit = client.command("session.prompt", { text, mode: "auto" }, { id: commandId, sessionId });
        const acceptance = submit.then((response) => {
            if (response.commandId !== commandId) {
                throw new CliError("The daemon accepted the prompt but did not return its tracking ID. Check the session for the reply");
            }
            acknowledged = true;
        });
        void acceptance.catch((error) => complete(toError(error)));
        await settled;
        if (interruption) {
            process.stderr.write(`pSpore: ${await interruption}\n`);
            return 130;
        }
        await acceptance;
        process.stdout.write("\n");
        return 0;
    }
    finally {
        process.off("SIGINT", abort);
        unsubscribe();
        disconnect();
        await client.close();
    }
}
async function interruptPrompt(client, sessionId, commandId) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("The daemon did not confirm cancellation")), 5_000);
    });
    try {
        const { status } = await Promise.race([
            client.command("session.prompt.cancel", { commandId }, { sessionId }),
            timeout,
        ]);
        if (status === "cancelled")
            return "Queued prompt cancelled.";
        if (status === "aborted")
            return "Prompt aborted.";
        return "Stopped waiting. The prompt may continue in the shared session.";
    }
    catch (error) {
        return `Stopped waiting. The prompt may continue (${toError(error).message}).`;
    }
    finally {
        clearTimeout(timer);
    }
}
async function printSessions(home) {
    const client = await connectFromEndpoint(home, "sessions");
    try {
        const status = await client.command("status.get", {});
        const roots = Object.values(status.sessions)
            .filter((session) => session.rootSession)
            .sort((left, right) => Number(right.rootSession?.pinned === true) - Number(left.rootSession?.pinned === true))
            .map((session) => ({
            id: session.sessionId,
            title: session.rootSession?.title,
            pinned: session.rootSession?.pinned === true,
            status: session.status,
            messages: session.messageCount,
            updatedAt: session.rootSession?.updatedAt,
        }));
        process.stdout.write(`${JSON.stringify(roots, null, 2)}\n`);
        return 0;
    }
    finally {
        await client.close();
    }
}
const SESSION_MEMORY_USAGE = "session usage: session memory ID [--init-notes]";
const SESSION_USAGE = "session usage: session new [TITLE] | session rename ID TITLE | session pin ID | session unpin ID"
    + " | session window ID TOKENS|model | session memory ID [--init-notes] | session source REF"
    + " | session interrupted ID | session dismiss ID REQUEST_ID | session delete ID";
async function runSessionCommand(home, args) {
    const [action, sessionId] = args;
    if (action === "new")
        return createSession(home, args.slice(1).join(" ").trim());
    if (action === "interrupted" || action === "dismiss") {
        const receipt = args[2];
        if (!sessionId || (action === "interrupted" ? args.length !== 2 : args.length !== 3 || !receipt))
            throw new CliError(SESSION_USAGE);
        const client = await connectFromEndpoint(home, `session-${action}`);
        try {
            if (action === "dismiss") {
                const { dismissed } = await client.command("session.interrupted.dismiss", { id: receipt }, { sessionId });
                if (!dismissed)
                    throw new CliError("Interrupted request was not found in this session.");
                return 0;
            }
            const detail = await client.command("session.snapshot", { interruptedOnly: true }, { sessionId });
            if (!detail)
                throw new CliError("Session was not found.");
            for (const entry of detail.interruptedRequests ?? []) {
                const text = entry.preview ?? "Text unavailable. Provide the request again if needed.";
                process.stdout.write(`${entry.id}\t${entry.receivedAt}\tReceived; execution unconfirmed\n${text}\n`);
            }
            return 0;
        }
        finally {
            await client.close();
        }
    }
    if (action === "memory") {
        const initialize = args.length === 3 && args[2] === "--init-notes";
        if (!sessionId || (args.length !== 2 && !initialize))
            throw new CliError(SESSION_MEMORY_USAGE);
        return printSessionMemory(home, sessionId, initialize);
    }
    if (action === "source") {
        if (!sessionId || args.length !== 2)
            throw new CliError("session usage: session source REF");
        const source = await locateSessionMemorySource(psporePaths(home).sessions, sessionId);
        if (!source)
            throw new CliError("No stored recording matches this memory source.");
        process.stdout.write(`${JSON.stringify(source, null, 2)}\n`);
        return 0;
    }
    if (action === "delete") {
        if (!sessionId || args.length !== 2)
            throw new CliError("session usage: session delete ID");
        return deleteSession(home, sessionId);
    }
    if (action === "window") {
        const value = args[2];
        if (!sessionId || !value || args.length !== 3)
            throw new CliError("session usage: session window ID TOKENS|model");
        const tokens = value === "model" ? null : Number(value);
        if (tokens !== null && (!Number.isSafeInteger(tokens) || tokens < MIN_SESSION_CONTEXT_WINDOW || tokens > MAX_SESSION_CONTEXT_WINDOW)) {
            throw new CliError(`session window TOKENS must be "model" or an integer from ${MIN_SESSION_CONTEXT_WINDOW} to ${MAX_SESSION_CONTEXT_WINDOW}`);
        }
        const client = await connectFromEndpoint(home, "session-window");
        try {
            const metadata = await client.command("session.context-window", { tokens }, { sessionId });
            process.stdout.write(`${sessionId}\t${metadata.title}\t${metadata.contextWindow === undefined ? "model window" : `${metadata.contextWindow} tokens`}\n`);
            return 0;
        }
        finally {
            await client.close();
        }
    }
    if (sessionId && (action === "rename" || action === "pin" || action === "unpin")) {
        const title = args.slice(2).join(" ").trim();
        if (action === "rename" ? !title : args.length !== 2)
            throw new CliError(SESSION_USAGE);
        const client = await connectFromEndpoint(home, `session-${action}`);
        try {
            const metadata = action === "rename"
                ? await client.command("session.rename", { title }, { sessionId })
                : await client.command("session.pin", { pinned: action === "pin" }, { sessionId });
            process.stdout.write(`${sessionId}\t${metadata.title}\t${metadata.pinned ? "pinned" : "unpinned"}\n`);
            return 0;
        }
        finally {
            await client.close();
        }
    }
    throw new CliError(SESSION_USAGE);
}
async function printSessionMemory(home, sessionId, initialize) {
    const client = await connectFromEndpoint(home, "session-memory");
    try {
        const config = await loadConfig(home);
        const paths = psporePaths(home, config.runtime.workspace);
        let directory;
        if (initialize) {
            ({ directory } = await client.command("session.memory.init", {}, { sessionId }));
        }
        else {
            const status = await client.command("status.get", {});
            const session = status.sessions[sessionId];
            if (!session?.rootSession || !session.sessionFile)
                throw new CliError(`No persistent root session found with ID ${JSON.stringify(sessionId)}`);
            ({ directory } = await SessionWorkingMemory.forTranscript(session.sessionFile, paths.sessions));
        }
        process.stdout.write(`${JSON.stringify({
            sessionId,
            directory,
            checkpoint: join(directory, "checkpoint.md"),
            progress: join(directory, "progress.md"),
            notes: join(directory, "notes.md"),
            globalMemory: join(paths.workspace, "MEMORY.md"),
        }, null, 2)}\n`);
        return 0;
    }
    finally {
        await client.close();
    }
}
async function createSession(home, title) {
    const client = await connectFromEndpoint(home, "session-new");
    try {
        const created = await client.command("session.create", title ? { title } : {});
        process.stdout.write(`${created.sessionId}\t${created.rootSession?.title ?? "New session"}\n`);
        return 0;
    }
    finally {
        await client.close();
    }
}
/** Deletes a root session together with the transcript file it owns. */
async function deleteSession(home, sessionId) {
    const client = await connectFromEndpoint(home, "session-delete");
    try {
        const deleted = await client.command("session.delete", {}, { sessionId });
        process.stdout.write(`${deleted.sessionId}\t${deleted.title ?? ""}\t${deleted.transcriptRemoved ? "transcript removed" : "transcript kept"}\n`);
        return 0;
    }
    finally {
        await client.close();
    }
}
async function printProtocolList(home, command) {
    const client = await connectFromEndpoint(home, command.split(".")[0] ?? "list");
    try {
        const values = await client.command(command, {});
        process.stdout.write(`${JSON.stringify(values, null, 2)}\n`);
        return 0;
    }
    finally {
        await client.close();
    }
}
async function runJob(home, jobId) {
    const client = await connectFromEndpoint(home, "run");
    try {
        const run = await client.command("job.run", { jobId });
        process.stdout.write(`${run.id} ${run.status}${run.reason ? `: ${run.reason}` : run.error ? `: ${run.error}` : ""}\n`);
        return run.status === "succeeded" ? 0 : 1;
    }
    finally {
        await client.close();
    }
}
async function putJobFile(home, path) {
    let value;
    try {
        const { decodeJobSource } = await import("../automation/job-store.js");
        value = decodeJobSource(await readFile(path));
    }
    catch (error) {
        throw new CliError(`Cannot read job JSON ${path}: ${toError(error).message}`);
    }
    if (!isRecord(value) || typeof value["id"] !== "string" || !value["id"].trim()) {
        throw new CliError("Job JSON must contain a non-empty id");
    }
    const client = await connectFromEndpoint(home, "schedule");
    try {
        const jobs = await client.command("jobs.list", {});
        const current = jobs.find((job) => job.id === value["id"]);
        const updated = await client.command("job.put", {
            job: value,
            expectedSha256: current?.sourceSha256 ?? null,
        });
        process.stdout.write(`${updated.id} ${current ? "updated" : "created"} ${updated.sourceSha256 ?? ""}\n`);
        return 0;
    }
    finally {
        await client.close();
    }
}
async function runAgentCommand(home, args) {
    const action = args[0];
    const client = await connectFromEndpoint(home, "agent");
    try {
        let result;
        if (action === "spawn") {
            const objective = args.slice(1).join(" ").trim();
            if (!objective)
                throw new CliError("agent spawn requires an objective");
            const config = await loadConfig(home);
            result = await client.command("agent.spawn", {
                parentId: "main",
                objective,
                cwd: config.runtime.workspace,
                workspaceMode: "shared-read",
                budget: {
                    maxTurns: 8,
                    maxToolCalls: 24,
                    maxInputTokens: 50_000,
                    maxOutputTokens: 8_000,
                    maxChildren: 0,
                },
            });
        }
        else if (action === "send") {
            const agentId = args[1];
            const message = args.slice(2).join(" ").trim();
            if (!agentId || !message)
                throw new CliError("agent send requires AGENT_ID and MESSAGE");
            result = await client.command("agent.send", { agentId, message, mode: "next" });
        }
        else if (action === "cancel") {
            const agentId = args[1];
            if (!agentId || args.length !== 2)
                throw new CliError("agent cancel requires exactly one AGENT_ID");
            result = await client.command("agent.cancel", { agentId, reason: "cancelled from CLI" });
        }
        else if (action === "join") {
            const agentIds = args.slice(1);
            if (agentIds.length === 0)
                throw new CliError("agent join requires at least one AGENT_ID");
            result = await client.command("agent.join", { agentIds, timeoutMs: 300_000 });
        }
        else {
            throw new CliError("agent usage: agent spawn OBJECTIVE | send ID MESSAGE | join ID... | cancel ID");
        }
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        return 0;
    }
    finally {
        await client.close();
    }
}
async function runMcpCommand(home, args) {
    const action = args[0] ?? "list";
    const client = await connectFromEndpoint(home, "mcp");
    try {
        let result;
        if (action === "list") {
            if (args.length > 1)
                throw new CliError("mcp list does not accept arguments");
            result = await client.command("mcp.servers", {});
        }
        else if (action === "tools") {
            if (args.length > 1)
                throw new CliError("mcp tools does not accept arguments");
            result = await client.command("mcp.tools", {});
        }
        else if (action === "discover" || action === "ping") {
            const serverId = args[1];
            if (!serverId || args.length !== 2)
                throw new CliError(`mcp ${action} requires exactly one SERVER_ID`);
            result = await client.command(action === "discover" ? "mcp.discover" : "mcp.ping", { serverId });
        }
        else {
            throw new CliError("mcp usage: mcp list | tools | discover SERVER_ID | ping SERVER_ID");
        }
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        return 0;
    }
    finally {
        await client.close();
    }
}
async function printResourceList(home, command) {
    const client = await connectFromEndpoint(home, command.split(".")[0] ?? "resources");
    try {
        const result = await client.command(command, {});
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        return 0;
    }
    finally {
        await client.close();
    }
}
async function runResourceCommand(home, args) {
    const action = args[0];
    const client = await connectFromEndpoint(home, "resource");
    try {
        let result;
        if (action === "inspect") {
            const stagingPath = args[1];
            if (!stagingPath || args.length !== 2)
                throw new CliError("resource inspect requires exactly one STAGING_PATH");
            result = await client.command("resources.inspect", { stagingPath });
        }
        else if (action === "install") {
            const stagingPath = args[1];
            const expectedDigest = args[2];
            if (!stagingPath || !expectedDigest || args.length !== 3) {
                throw new CliError("resource install requires STAGING_PATH and the exact inspected SHA256");
            }
            result = await client.command("resources.install", { stagingPath, expectedDigest });
        }
        else if (action === "disable") {
            const kind = args[1];
            const name = args[2];
            const expectedDigest = args[3];
            if ((kind !== "skill" && kind !== "host-plugin") || !name || !expectedDigest || args.length !== 4) {
                throw new CliError("resource disable requires KIND(skill|host-plugin), NAME, and exact SHA256");
            }
            result = await client.command("resources.disable", { kind, name, expectedDigest });
        }
        else {
            throw new CliError("resource usage: resource inspect PATH | install PATH SHA256 | disable KIND NAME SHA256");
        }
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        return 0;
    }
    finally {
        await client.close();
    }
}
async function cancelRun(home, runId) {
    const client = await connectFromEndpoint(home, "cancel");
    try {
        const run = await client.command("run.cancel", { runId });
        process.stdout.write(`${run.id} ${run.status}\n`);
        return 0;
    }
    finally {
        await client.close();
    }
}
async function connectFromEndpoint(home, purpose, capabilities) {
    const endpoint = await endpointFor(home);
    const client = new ProtocolClient({
        socketPath: endpoint.socket,
        clientId: `${purpose}-${process.pid}`,
        ...(capabilities === undefined ? {} : { capabilities }),
    });
    try {
        await client.connect();
        return client;
    }
    catch (error) {
        await client.close().catch(() => undefined);
        throw new CliError(`Cannot connect to pSpore daemon at ${endpoint.socket}: ${toError(error).message}`);
    }
}
async function endpointFor(home) {
    const paths = psporePaths(home);
    try {
        return await readEndpoint(paths);
    }
    catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
            throw error;
        throw new CliError(`No service endpoint at ${paths.endpoint}; start it with \`${resolveInvokedName(process.argv[1])} service start\``);
    }
}
function parseGlobalOptions(argv) {
    const args = [];
    let home;
    for (let index = 0; index < argv.length; index++) {
        const argument = argv[index];
        if (argument === "--home") {
            const value = argv[++index];
            if (!value)
                throw new CliError("--home requires a path");
            home = value;
        }
        else if (argument?.startsWith("--home=")) {
            home = argument.slice("--home=".length);
            if (!home)
                throw new CliError("--home requires a path");
        }
        else if (argument !== undefined) {
            args.push(argument);
        }
    }
    return { ...(home === undefined ? {} : { home }), args };
}
function requireNoArgs(args, command) {
    if (args.length > 0)
        throw new CliError(`${command} does not accept positional arguments`);
}
function helpText() {
    const windows = process.platform === "win32";
    const platform = windows ? "Windows" : "Linux";
    const install = windows ? "Register and start the current user's sign-in task" : "Install, enable, and start the systemd user service";
    return `pSpore ${PSPORE_VERSION} — ${platform} local agent core\n\nUsage: ${resolveInvokedName(process.argv[1])} [--home PATH] <command>\n\nCommands:\n  setup            Guided model setup (provider, model, thinking, API key, cookie)\n  init             Initialize private config/workspace/state directories\n  service install  ${install}\n  service enable   Enable the per-user service and start the Agent\n  service start    Start the shared background Agent\n  service status   Show service status and startup behavior\n  service logs     Show recent background Agent logs\n  service restart  Restart the full background service\n  service stop     Stop the shared background Agent\n  service uninstall  Remove the local service registration\n  daemon           Run the Agent in the foreground for diagnostics\n  tui              Open the reconnecting terminal shell; service stays running after exit\n  desktop          Open the secure Electron 43 shell\n  config wizard    Same guided setup as the setup command\n  config show      Show model settings without exposing the API key or cookie\n  config set ...   Configure DeepSeek, OpenAI, or a custom OpenAI endpoint\n  config permissions MODE\n                   Set the approval policy: ask_risky | ask_all | allow_all (bypass) | deny\n  config compact on|off [RESERVE] [KEEP] [TRIGGER]\n                   Configure automatic context compaction thresholds\n  config indexing ...\n                   show | on | off | add DIR | remove DIR | interval MINUTES | ext a,b,c\n  config key       Read an API key from hidden TTY input or stdin\n  config clear-key Remove the current provider's managed API key\n  config cookie    Read an LLM proxy Cookie header from hidden TTY input or stdin\n  config clear-cookie Remove the current provider's managed Cookie header\n  config header NAME\n                   Add or replace one custom request header; the value is read securely\n  config clear-header NAME\n                   Remove one custom request header and its stored value\n  sessions         List persistent root sessions\n  session new [TITLE]\n                   Create a persistent root session\n  session rename ID TITLE\n                   Rename a root session\n  session pin|unpin ID\n                   Pin or unpin a root session\n  session window ID TOKENS|model\n                   Cap a root session's context window, or follow the model again\n  session memory ID [--init-notes]\n                   Locate memory files. Add --init-notes to create missing editable notes\n  session interrupted ID\n                   Review received requests with unconfirmed execution\n  session dismiss ID REQUEST_ID\n                   Withdraw one interrupted request\n  session source REF\n                   Locate a recorded memory source by transcript and line\n  session delete ID\n                   Delete a root session and its stored transcript and memory\n  prompt [--session ID] TEXT\n                   Send normally; if busy, continue queuing and wait\n  jobs             List loaded cron jobs\n  runs             List durable automation runs\n  notifications    List durable local notifications\n  agents           List child agents and their current status\n  agent spawn TEXT Spawn a bounded shared-read child agent\n  agent send ID TEXT\n                   Send a queued message to a child agent\n  agent join ID... Wait for one or more child agents\n  agent cancel ID  Cancel a child agent and its descendants\n  mcp list         List configured MCP health without connecting\n  mcp tools        List schemas activated in this service process\n  mcp discover ID  Lazily connect and activate one trusted server\n  mcp ping ID      Check one trusted MCP server connection\n  resources        List trusted skills and host plugins\n  skills           List installed, bundled, and workspace skills, and why any is not loaded\n  plugins          List trusted host plugins and activation state\n  resource inspect PATH\n                   Inspect one directory under workspace/staging without executing it\n  resource install PATH SHA256\n                   Trust and install only the exact inspected content digest\n  resource disable KIND NAME SHA256\n                   Revoke trust without deleting installed content\n  schedule put FILE\n                   Atomically create/update a cron job from JSON\n  run JOB_ID       Trigger one job now and wait for completion\n  cancel RUN_ID    Cancel a queued or active run\n  status           Show service and session status\n  doctor           Check Node, config, model, shell, search, resource trust, MCP, and service\n  version          Print pinned runtime versions\n  help             Show this help\n`;
}
class CliError extends Error {
    constructor(message) {
        super(message);
        this.name = "CliError";
    }
}
function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
function toError(error) {
    return error instanceof Error ? error : new Error(String(error));
}
if (isEntrypoint(process.argv[1], import.meta.url)) {
    runCli().then((code) => {
        process.exitCode = code;
    }, (error) => {
        process.stderr.write(`pSpore: ${toError(error).message}\n`);
        process.exitCode = 1;
    });
}
export function resolveInvokedName(argvPath) {
    if (!argvPath)
        return DEFAULT_BIN_ALIAS;
    const invoked = basename(argvPath);
    return BIN_ALIASES.has(invoked) ? invoked : DEFAULT_BIN_ALIAS;
}
export function isEntrypoint(argvPath, moduleUrl) {
    if (!argvPath)
        return false;
    try {
        return realpathSync(argvPath) === fileURLToPath(moduleUrl);
    }
    catch {
        return false;
    }
}
//# sourceMappingURL=main.js.map