import { realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { GLOBAL_MEMORY_FILE, USER_MEMORY_FILE } from "../memory/memory-paths.js";
import { isMemoryEditTarget, namesUserProfile, PROFILE_EDIT_GUIDANCE } from "../memory/profile-edit.js";
import { MEMORY_REMEMBER_TOOL_NAME, REMEMBER_INPUT_ERROR, rememberIntent } from "../memory/remember-intent.js";
import { resolveEditPath } from "../platform/edit-path.js";
import { localAbsolutePathComparison, localPathKey } from "../platform/local-filesystem.js";
import { shellHostPolicy } from "../shell/host-policy.js";
import { windowsScriptCall } from "../shell/windows-script.js";
const MUTATING_CAPABILITIES = new Set([
    "fs.write",
    "fs.delete",
    "process.exec",
    "process.signal",
    "process.pty",
    "network.connect",
    "network.publish",
    "privilege.escalate",
    "schedule.write",
    "agent.spawn",
    "agent.message",
    "memory.write",
    "external.side_effect",
]);
const SENSITIVE_PATH_PARTS = [".env", "credentials", ".ssh", ".gnupg", "keyring", "secrets"];
export class PolicyEngine {
    #mode;
    #rules;
    #workspaceRoot;
    #cwd;
    #platform;
    constructor(options, workspaceRoot, cwd) {
        this.#mode = options.mode;
        this.#rules = options.rules;
        this.#workspaceRoot = workspaceRoot;
        this.#cwd = cwd;
        this.#platform = options.platform ?? process.platform;
    }
    static async create(options) {
        return new PolicyEngine(options, await realpath(options.workspaceRoot), await realpath(options.cwd));
    }
    async evaluate(request) {
        const { invalidInput, profileTargetNamed, globalMemoryTarget, ...classified } = await this.#classify(request);
        if (invalidInput)
            return { ...classified, decision: "deny", denialReason: invalidInput };
        const shellDenyCapability = request.toolName === "process_details" || request.toolName === "process_details.admin" ? "process.exec"
            : request.toolName === "shell" ? shellHostPolicy(this.#platform).generalDenyCapability : undefined;
        const profilePath = profileTargetNamed === undefined ? undefined : join(this.#workspaceRoot, USER_MEMORY_FILE);
        const rules = this.#rules.filter(({ capability, effect }) => capability === "*" || capability === classified.capability ||
            (shellDenyCapability !== undefined && effect === "deny" && capability === shellDenyCapability));
        const edit = classified.editPath;
        const implicitParents = request.input["expectedSha256"] === "missing" ? edit?.missingParents ?? [] : [];
        const targets = new Set([classified.canonicalTarget, ...(edit ? [edit.target, ...implicitParents] : [])]);
        const decisions = [...targets].map((path) => explicitDecision(rules.filter(({ target, effect }) => target === undefined || targetMatches(target, path, this.#platform) ||
            (effect === "deny" && targetMatches(target, profilePath, this.#platform)))));
        // A narrow file allow may not grant creation of otherwise denied parents.
        let explicit = edit && this.#mode === "deny" && decisions.includes(undefined)
            ? "deny"
            : combinedDecision(decisions);
        if (globalMemoryTarget !== undefined) {
            const memoryRules = this.#rules.filter(({ capability, target }) => (capability === "memory.write" || capability === "*") &&
                (target === undefined || targetMatches(target, this.#workspaceRoot, this.#platform) ||
                    targetMatches(target, globalMemoryTarget, this.#platform)));
            const memoryDecision = explicitDecision(memoryRules);
            if (!edit) {
                explicit = memoryDecision;
                // A file-specific approval cannot be satisfied by an older workspace grant.
                if (explicit === "ask" && memoryRules.some(({ target, effect }) => effect === "ask" &&
                    target !== undefined && !targetMatches(target, this.#workspaceRoot, this.#platform))) {
                    classified.canonicalTarget = globalMemoryTarget;
                }
            }
            else if (explicit !== "deny") {
                // Keep the edit's filesystem restrictions and apply any additional memory restrictions.
                if (memoryDecision === "deny")
                    explicit = "deny";
                if (memoryDecision === "ask") {
                    explicit = "ask";
                    classified.canonicalTarget = globalMemoryTarget;
                    classified.approvalScope = "once";
                }
            }
        }
        if (request.toolName === "process_details.admin") {
            const unattended = request.jobId !== undefined || request.runId !== undefined || (request.agentPath?.length ?? 0) > 1;
            const denied = unattended || explicit === "deny" || (this.#mode === "deny" && explicit !== "allow");
            return { ...classified, decision: denied ? "deny" : "ask" };
        }
        if (profileTargetNamed !== undefined) {
            if (explicit === "deny" || (this.#mode === "deny" && explicit === undefined))
                return { ...classified, decision: "deny" };
            if (!profileTargetNamed)
                return { ...classified, decision: "deny", denialReason: PROFILE_EDIT_GUIDANCE };
            // Even an explicit file permission does not confirm this proposed profile write.
            return { ...classified, decision: "ask" };
        }
        if (explicit)
            return { ...classified, decision: explicit };
        switch (this.#mode) {
            case "deny":
                return { ...classified, decision: "deny" };
            case "allow_all":
                return { ...classified, decision: "allow" };
            case "ask_all":
                return {
                    ...classified,
                    decision: MUTATING_CAPABILITIES.has(classified.capability) || classified.riskReasons.length > 0 ? "ask" : "allow",
                };
            case "ask_risky":
                return { ...classified, decision: classified.riskReasons.length > 0 ? "ask" : "allow" };
        }
    }
    #classifyGlobalMemory(toolName) {
        const globalMemoryTarget = join(this.#workspaceRoot, GLOBAL_MEMORY_FILE);
        return {
            capability: "memory.write",
            canonicalTarget: this.#workspaceRoot,
            globalMemoryTarget,
            summary: toolName === MEMORY_REMEMBER_TOOL_NAME ? "Save a fact for future sessions" : `memory_curate ${globalMemoryTarget}`,
            riskReasons: this.#pathRisks(globalMemoryTarget, false),
        };
    }
    async #classify(request) {
        const input = request.input;
        switch (request.toolName) {
            case "list":
            case "read":
            case "search":
            case "document": {
                const path = stringInput(input, "path") ?? this.#workspaceRoot;
                const canonicalTarget = await canonicalizePotentialPath(path, this.#cwd);
                return {
                    capability: "fs.read",
                    canonicalTarget,
                    summary: `${request.toolName} ${canonicalTarget}`,
                    riskReasons: this.#pathRisks(canonicalTarget, true),
                };
            }
            case "article":
                return {
                    capability: "fs.write",
                    canonicalTarget: join(this.#workspaceRoot, "articles"),
                    summary: `maintain article ${stringInput(input, "title") ?? stringInput(input, "id") ?? "document"}`,
                    // The tool never takes a path. It can only write snapshots inside the
                    // article directory, so the default ask_risky mode does not prompt
                    // on every revision of a draft.
                    riskReasons: [],
                };
            case "session_checkpoint": {
                const action = input["action"];
                const recalling = action === "recall";
                const interrupted = action === "interrupted";
                const readingFacts = action === "read_facts";
                const reading = action === "read" || recalling || interrupted || readingFacts;
                return {
                    capability: reading ? "memory.read" : "memory.write",
                    canonicalTarget: `session:${request.sessionId}`,
                    summary: interrupted ? "Review received requests with unconfirmed execution in the current session"
                        : recalling ? "Read original messages in the current session"
                            : readingFacts ? "Read saved facts in the current session"
                                : reading ? "Read the current session checkpoint"
                                    : action === "append" ? "Append a fact to the current session checkpoint"
                                        : action === "edit_fact" ? "Edit one saved fact in the current session"
                                            : action === "replace_facts" ? "Replace confirmed facts in the current session"
                                                : action === "clear" ? "Clear progress and facts in the current session"
                                                    : "Replace the current session checkpoint",
                    riskReasons: [],
                };
            }
            case MEMORY_REMEMBER_TOOL_NAME: {
                const intent = rememberIntent(input);
                if (!intent)
                    return { capability: "memory.write", summary: "Save a memory fact", riskReasons: [], invalidInput: REMEMBER_INPUT_ERROR };
                if (intent.target === "session")
                    return {
                        capability: "memory.write",
                        canonicalTarget: `session:${request.sessionId}`,
                        summary: "Append a fact to the current session checkpoint",
                        riskReasons: [],
                    };
                return this.#classifyGlobalMemory(request.toolName);
            }
            case "memory_curate":
                return this.#classifyGlobalMemory(request.toolName);
            case "edit":
            case "memory_append": {
                const path = stringInput(input, "path") ?? this.#workspaceRoot;
                const absolute = isAbsolute(path) ? resolve(path) : resolve(this.#cwd, path);
                const editPath = request.toolName === "edit" ? await resolveEditPath(absolute) : undefined;
                const canonicalTarget = editPath?.readTarget ?? await canonicalizePotentialPath(path, this.#cwd);
                const [profileEdit, globalMemoryEdit] = editPath ? await Promise.all([
                    isMemoryEditTarget(this.#workspaceRoot, USER_MEMORY_FILE, absolute, editPath),
                    isMemoryEditTarget(this.#workspaceRoot, GLOBAL_MEMORY_FILE, absolute, editPath),
                ]) : [false, false];
                const distinctTargets = editPath !== undefined && localPathKey(editPath.target) !== localPathKey(canonicalTarget);
                const paths = distinctTargets ? [canonicalTarget, editPath.target] : [canonicalTarget];
                const createsParents = input["expectedSha256"] === "missing" && Boolean(editPath?.missingParents.length);
                const summary = distinctTargets
                    ? `edit ${editPath.target} (reads ${canonicalTarget})`
                    : `${request.toolName} ${canonicalTarget}`;
                return {
                    capability: request.toolName.startsWith("memory_") ? "memory.write" : "fs.write",
                    canonicalTarget,
                    ...(editPath === undefined ? {} : { editPath }),
                    ...(globalMemoryEdit ? {
                        globalMemoryTarget: join(this.#workspaceRoot, GLOBAL_MEMORY_FILE),
                        additionalCapabilities: ["memory.write"],
                    } : {}),
                    summary: createsParents ? `${summary} (creates missing parent directories)` : summary,
                    // A single-target grant cannot cover a distinct read path or uncreated parents.
                    ...(profileEdit || distinctTargets || createsParents ? { approvalScope: "once" } : {}),
                    ...(profileEdit ? {
                        profileTargetNamed: namesUserProfile(this.#workspaceRoot, absolute, path, request.currentUserInput),
                    } : {}),
                    riskReasons: [
                        ...new Set(paths.flatMap((path) => this.#pathRisks(path, false))),
                        ...(profileEdit ? ["changes the user-maintained profile loaded by new sessions"] : []),
                        // Workspace skills load into every new session without an install
                        // step, so a model writing one would be granting itself standing
                        // instructions; the user decides that, not the model.
                        ...(paths.some((path) => isWithin(join(this.#workspaceRoot, "skills"), path))
                            ? ["changes skill instructions that new sessions load automatically"]
                            : []),
                    ],
                };
            }
            case "process_details":
            case "process_details.admin": {
                const elevated = request.toolName === "process_details.admin";
                const pids = Array.isArray(input["pids"]) ? input["pids"].filter(Number.isSafeInteger).slice(0, 10).join(", ") : "";
                return {
                    capability: elevated ? "privilege.escalate" : "process.exec",
                    canonicalTarget: this.#workspaceRoot,
                    summary: elevated ? `${this.#platform === "win32" ? "Windows UAC" : "sudo"} · 只读查询前十进程的内存及程序路径 / Inspect memory and protected image paths`
                        : "Inspect the ten local processes using the most resident memory",
                    riskReasons: elevated ? [`系统拒绝读取进程路径 / Access denied for PID: ${pids}`] : [],
                };
            }
            case "shell": {
                // Approval shows the exact invocation a Windows script runs with.
                const script = this.#platform === "win32" ? windowsScriptPreview(input) : undefined;
                const command = script?.command ?? stringInput(input, "command") ?? "";
                const cwd = await canonicalizePotentialPath(stringInput(input, "cwd") ?? this.#cwd, this.#cwd);
                const shellRisks = classifyShellRisk(command, this.#platform);
                const scriptRisks = script && !isWithin(this.#workspaceRoot, script.path) ? ["script is outside the configured workspace"] : [];
                return {
                    capability: shellRisks.some((reason) => reason.startsWith("privilege")) ? "privilege.escalate" : "process.exec",
                    canonicalTarget: cwd,
                    summary: script ? `run ${script.interpreter === "cmd" ? "batch" : "PowerShell"} script in ${cwd}` : `shell in ${cwd}`,
                    command,
                    cwd,
                    riskReasons: [...this.#pathRisks(cwd, false), ...scriptRisks, ...shellRisks],
                };
            }
            case "notify":
                return {
                    capability: "external.side_effect",
                    canonicalTarget: "local-notification",
                    summary: "send a local notification",
                    riskReasons: [],
                };
            case "schedule": {
                const action = stringInput(input, "action") ?? "unknown";
                const job = input["job"];
                const jobId = isRecord(job) ? stringInput(job, "id") : undefined;
                return {
                    capability: action === "list" ? "schedule.read" : "schedule.write",
                    canonicalTarget: jobId ? `job:${jobId}` : "jobs",
                    summary: action === "list" ? "list scheduled jobs" : `update scheduled job ${jobId ?? "unknown"}`,
                    riskReasons: action === "list" ? [] : ["scheduled activity persists beyond the current session"],
                };
            }
            case "agent_spawn": {
                // A conversation the user is working in dispatches its own child tasks
                // without a prompt: each child's protected tools are still approved one
                // by one, and the root budget still bounds how many children start.
                // Child tasks, scheduled jobs and runs keep asking.
                const interactiveRoot = request.jobId === undefined && request.runId === undefined
                    && (request.agentPath?.length ?? 1) <= 1;
                return {
                    capability: "agent.spawn",
                    canonicalTarget: request.sessionId,
                    summary: `spawn a child agent from ${request.sessionId}`,
                    riskReasons: interactiveRoot ? [] : ["creates an independent model/tool activity"],
                };
            }
            case "agent_send":
            case "agent_join":
            case "agent_cancel":
                return {
                    capability: "agent.message",
                    canonicalTarget: stringInput(input, "agentId") ?? request.sessionId,
                    summary: `${request.toolName} for ${stringInput(input, "agentId") ?? request.sessionId}`,
                    riskReasons: [],
                };
            case "mcp_discover":
                return {
                    capability: "external.side_effect",
                    canonicalTarget: stringInput(input, "serverId") ?? "mcp",
                    summary: `start and discover MCP server ${stringInput(input, "serverId") ?? "unknown"}`,
                    riskReasons: ["starts explicitly trusted MCP server code with local user privileges"],
                };
            case "mcp_call":
            default:
                if (request.toolName === "mcp_call" || request.toolName.startsWith("mcp__")) {
                    return {
                        capability: "external.side_effect",
                        canonicalTarget: request.toolName === "mcp_call"
                            ? `${stringInput(input, "serverId") ?? "unknown"}/${stringInput(input, "toolName") ?? "unknown"}`
                            : request.toolName,
                        summary: `invoke MCP tool ${request.toolName}`,
                        riskReasons: ["MCP server code and remote tool effects are outside the pSpore process boundary"],
                    };
                }
                return {
                    capability: "external.side_effect",
                    canonicalTarget: request.toolName,
                    summary: `invoke unclassified tool ${request.toolName}`,
                    riskReasons: ["unclassified tool capability"],
                };
        }
    }
    #pathRisks(path, reading) {
        const risks = [];
        if (!isWithin(this.#workspaceRoot, path))
            risks.push("target is outside the configured workspace");
        const lower = path.toLowerCase();
        if (reading && SENSITIVE_PATH_PARTS.some((part) => lower.includes(part))) {
            risks.push("target path may contain credentials or secrets");
        }
        return risks;
    }
}
function windowsScriptPreview(input) {
    try {
        return windowsScriptCall(input);
    }
    catch {
        // The tool's own preflight rejects an invalid script before it reaches approval.
        return undefined;
    }
}
export function classifyShellRisk(command, platform = process.platform) {
    const normalized = command.replace(/\s+/g, " ").trim().toLowerCase();
    const risks = shellHostPolicy(platform).syntaxRiskReasons(normalized);
    // /dev/null is a conventional output sink, not a device mutation. Remove only
    // exact redirections to it before evaluating writes to every other /dev target.
    const deviceRiskInput = normalized.replace(/(^|[\s;&|])\d*>{1,2}\s*\/dev\/null\b/g, "$1");
    if (/(^|[;&|]\s*|\s)(sudo|doas|su)(\s|$)/.test(normalized))
        risks.push("privilege escalation command");
    if (/\brm\s+[^\n]*(?:-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r|--recursive)/.test(normalized)) {
        risks.push("recursive or forced deletion");
    }
    if (/\b(mkfs|fdisk|parted|dd)\b|>\s*\/dev\//.test(deviceRiskInput))
        risks.push("disk or device mutation");
    if (/\b(systemctl|service|mount|umount|shutdown|reboot)\b/.test(normalized))
        risks.push("system service or host state mutation");
    if (/\b(curl|wget)\b[^|\n]*\|\s*(?:ba)?sh\b/.test(normalized))
        risks.push("downloaded content piped to a shell");
    if (/\bgit\s+(push|tag)|\bnpm\s+publish\b|\bgh\s+release\b/.test(normalized))
        risks.push("publishing or remote repository mutation");
    if (/\bchmod\s+-r|\bchown\s+-r|>\s*\/(etc|boot|usr|var)\//.test(normalized))
        risks.push("protected or recursive filesystem mutation");
    if (/\bnohup\b|\bdisown\b|\bsystemd-run\b|&\s*$/.test(normalized))
        risks.push("detached or persistent process");
    return [...new Set(risks)];
}
async function canonicalizePotentialPath(input, cwd) {
    const absolute = isAbsolute(input) ? resolve(input) : resolve(cwd, input);
    try {
        return await realpath(absolute);
    }
    catch {
        const parent = await realpath(dirname(absolute));
        const candidate = resolve(parent, basename(absolute));
        const metadata = await stat(parent);
        if (!metadata.isDirectory())
            throw new Error(`Path parent is not a directory: ${parent}`);
        return candidate;
    }
}
function isWithin(root, target) {
    const path = relative(root, target);
    return path === "" || (!path.startsWith(`..${sep}`) && path !== ".." && !isAbsolute(path));
}
function explicitDecision(rules) {
    if (rules.some(({ effect }) => effect === "deny"))
        return "deny";
    if (rules.some(({ effect }) => effect === "ask"))
        return "ask";
    if (rules.some(({ effect }) => effect === "allow"))
        return "allow";
    return undefined;
}
function combinedDecision(decisions) {
    if (decisions.includes("deny"))
        return "deny";
    if (decisions.includes("ask"))
        return "ask";
    if (decisions.every((decision) => decision === "allow"))
        return "allow";
    return undefined;
}
function targetMatches(pattern, target, platform) {
    if (!target)
        return false;
    const { left: ruleTarget, right: canonicalTarget, separator } = localAbsolutePathComparison(pattern, target, platform);
    if (ruleTarget.endsWith("/**")) {
        const directory = ruleTarget.slice(0, -3);
        return canonicalTarget === directory || canonicalTarget.startsWith(`${directory}${separator}`);
    }
    if (!ruleTarget.includes("*"))
        return canonicalTarget === ruleTarget;
    const escaped = ruleTarget.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*");
    return new RegExp(`^${escaped}$`).test(canonicalTarget);
}
function stringInput(input, key) {
    const value = input[key];
    return typeof value === "string" ? value : undefined;
}
function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
//# sourceMappingURL=policy.js.map