import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { access, mkdir, readFile, unlink } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { dirname, isAbsolute, join, normalize, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

import { atomicWriteFile } from "../storage/atomic.js";
import { ProtocolClient } from "../protocol/client.js";
import { javascriptDaemonBuildId, SEA_DAEMON_BUILD_ASSET } from "./daemon-build-id.js";
import type { UserServiceStart } from "./user-service.js";

const execFileAsync = promisify(execFile);
const quotedWord = String.raw`"/(?:[^"\\%\x00-\x1f\x7f]|\\["\\]|%%)+"`;
const launchPrefix = new RegExp(`^${quotedWord}(?: (${quotedWord}))?$`, "u");
const serviceReadyTimeoutMs = 60_000;
const readinessProbeTimeoutMs = 2_500;
const readinessPollMs = 250;

export interface SystemServiceLaunchSpec {
  executable: string;
  args: readonly string[];
  workingDirectory: string;
  environment?: Readonly<Record<string, string>>;
}

export interface SystemServiceCommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type SystemServiceCommandRunner = (
  executable: string,
  args: readonly string[],
  timeoutMs?: number,
) => Promise<SystemServiceCommandResult>;

export interface SystemServiceStatus {
  unitName: string;
  unitPath: string;
  installed: boolean;
  enabled: boolean;
  active: boolean;
  linger: boolean | undefined;
  detail?: string;
}

export interface SystemServiceEnsureResult extends SystemServiceStatus {
  unitChanged: boolean;
  lingerWarning?: string;
  /** Set when a previously failed unit had to be reset before it could start. */
  recoveredFromFailure?: boolean;
}

export interface SystemServiceManagerOptions {
  home: string;
  userConfigDirectory?: string;
  username?: string;
  runner?: SystemServiceCommandRunner;
  beforeStart?: () => Promise<void>;
  readyTimeoutMs?: number;
}

interface SystemServiceEndpoint {
  socket: string;
  pid: number;
  state: string;
  instanceId: string;
}

/**
 * Installs and controls the per-user systemd service used by production clients.
 * GUI/TUI callers never own the daemon process; their only lifecycle action is
 * asking systemd to keep the authoritative service enabled and running.
 */
export class SystemServiceManager {
  readonly #home: string;
  readonly #runner: SystemServiceCommandRunner;
  readonly #username: string;
  readonly #beforeStart: (() => Promise<void>) | undefined;
  readonly #readyTimeoutMs: number;
  readonly unitName: string;
  readonly unitPath: string;

  constructor(options: SystemServiceManagerOptions) {
    this.#home = resolve(options.home);
    this.#runner = options.runner ?? runSystemCommand;
    this.#username = options.username ?? userInfo().username;
    this.#beforeStart = options.beforeStart;
    this.#readyTimeoutMs = options.readyTimeoutMs ?? serviceReadyTimeoutMs;
    this.unitName = serviceUnitName(this.#home);
    const configDirectory = options.userConfigDirectory
      ?? resolve(process.env["XDG_CONFIG_HOME"] || join(homedir(), ".config"));
    this.unitPath = join(configDirectory, "systemd", "user", this.unitName);
  }

  async ensureRunning(spec: SystemServiceLaunchSpec, start: UserServiceStart = "automatic"): Promise<SystemServiceEnsureResult> {
    const automatic = start === "automatic" || start === "desktop";
    const build = await daemonBuildId(this.#home, spec);
    const content = renderSystemdUserUnit(this.#home, spec, build);
    const current = await readInstalledUnit(this.unitPath);
    const wasActive = await this.#isSystemctlState("is-active");
    const reuse = automatic && wasActive && build !== undefined && current !== undefined &&
      current !== content && sameDaemonUnit(this.#home, current, content) && await this.#healthyActiveDaemon();
    const unitChanged = !reuse && await this.#writeUnit(content, current);
    if (unitChanged) await this.#systemctl("daemon-reload");

    const recoveredFromFailure = wasActive ? false : await this.#resetFailedUnit();
    if (!wasActive) await this.#beforeStart?.();
    const replacing = unitChanged && wasActive;
    const previousInstance = replacing && !automatic ? (await this.#endpoint())?.instanceId : undefined;
    if (replacing) {
      await this.#systemctl("restart", this.unitName);
    } else {
      await this.#systemctl("enable", "--now", this.unitName);
    }

    let lingerWarning: string | undefined;
    let linger = await this.#lingerEnabled();
    if (linger === false) {
      const result = await this.#runner("loginctl", ["--no-ask-password", "enable-linger", this.#username]);
      if (result.code === 0) linger = await this.#lingerEnabled();
      else lingerWarning = commandFailure("Could not enable boot-time user lingering", result);
    }

    const status = await this.status();
    if (!status.active) {
      throw new Error(status.detail ?? `System service ${this.unitName} did not become active`);
    }
    if (!automatic) await this.#waitUntilReady(previousInstance);
    return {
      ...status,
      unitChanged,
      ...(recoveredFromFailure ? { recoveredFromFailure } : {}),
      ...(lingerWarning === undefined ? {} : { lingerWarning }),
    };
  }

  async install(spec: SystemServiceLaunchSpec): Promise<boolean> {
    const content = renderSystemdUserUnit(this.#home, spec, await daemonBuildId(this.#home, spec));
    return this.#writeUnit(content, await readInstalledUnit(this.unitPath));
  }

  async #writeUnit(content: string, current: string | undefined): Promise<boolean> {
    if (current === content) return false;
    await mkdir(dirname(this.unitPath), { recursive: true, mode: 0o700 });
    await atomicWriteFile(this.unitPath, content, 0o644);
    return true;
  }

  async #healthyActiveDaemon(): Promise<boolean> {
    const result = await this.#runner("systemctl", ["--user", "show", "--property=MainPID", "--property=NeedDaemonReload",
      "--property=FragmentPath", "--property=DropInPaths", this.unitName]);
    const pid = Number(/^MainPID=([1-9][0-9]*)$/m.exec(result.stdout)?.[1]);
    const properties = result.stdout.trimEnd().split("\n");
    if (result.code !== 0 || !Number.isSafeInteger(pid) || !properties.includes("NeedDaemonReload=no") ||
        !properties.includes(`FragmentPath=${this.unitPath}`) || !properties.includes("DropInPaths=")) return false;
    return this.#probeReady(pid, readinessProbeTimeoutMs);
  }

  async #endpoint(): Promise<SystemServiceEndpoint | undefined> {
    const run = join(this.#home, "run");
    const socketPath = join(run, "daemon.sock");
    try {
      const record: unknown = JSON.parse(await readFile(join(run, "endpoint.json"), "utf8"));
      if (isRecord(record) && record["version"] === 1 && record["socket"] === socketPath &&
          typeof record["pid"] === "number" && Number.isSafeInteger(record["pid"]) && record["pid"] > 0 &&
          typeof record["instanceId"] === "string" && typeof record["state"] === "string") {
        return { socket: socketPath, pid: record["pid"], instanceId: record["instanceId"], state: record["state"] };
      }
    } catch {
      // The endpoint may not exist yet or may still belong to a previous process.
    }
    return undefined;
  }

  async #probeReady(pid: number, timeoutMs: number, previousInstance?: string): Promise<boolean> {
    const endpoint = await this.#endpoint();
    if (!endpoint || endpoint.pid !== pid || endpoint.instanceId === previousInstance ||
        (endpoint.state !== "ready" && endpoint.state !== "degraded")) return false;
    const client = new ProtocolClient({ socketPath: endpoint.socket, clientId: `systemd-probe-${randomUUID()}`, connectTimeoutMs: timeoutMs });
    try {
      const hello = await client.connect();
      const phase = hello.snapshot.daemon.phase;
      return hello.instanceId === endpoint.instanceId && (phase === "ready" || phase === "degraded");
    } catch {
      return false;
    } finally {
      await client.close();
    }
  }

  /** A Type=simple unit can be active before its local Agent transport is usable. */
  async #waitUntilReady(previousInstance?: string): Promise<void> {
    const deadline = performance.now() + this.#readyTimeoutMs;
    while (performance.now() < deadline) {
      const result = await this.#runner("systemctl", ["--user", "show", "--property=MainPID", "--property=ActiveState",
        "--property=Result", this.unitName], Math.max(1, Math.floor(deadline - performance.now())));
      if (result.code !== 0) throw new Error(commandFailure(`Could not verify system service ${this.unitName}`, result));
      const active = /^ActiveState=(\S+)$/m.exec(result.stdout)?.[1];
      if (active === "inactive" || active === "failed") {
        const detail = /^Result=(\S+)$/m.exec(result.stdout)?.[1];
        throw new Error(`System service ${this.unitName} became ${active} before the Agent was ready${detail ? ` (${detail})` : ""}. See \`pspore service logs\`.`);
      }
      const pid = Number(/^MainPID=([1-9][0-9]*)$/m.exec(result.stdout)?.[1]);
      const remaining = Math.floor(deadline - performance.now());
      if (remaining <= 0) break;
      if (active === "active" && Number.isSafeInteger(pid) &&
          await this.#probeReady(pid, Math.min(readinessProbeTimeoutMs, remaining), previousInstance)) return;
      const wait = Math.min(readinessPollMs, Math.floor(deadline - performance.now()));
      if (wait > 0) await delay(wait);
    }
    throw new Error(`Timed out waiting for the Agent in system service ${this.unitName} to become ready. See \`pspore service logs\`.`);
  }

  async restart(start: "automatic" | "start" = "automatic"): Promise<void> {
    const previousInstance = start === "start" ? (await this.#endpoint())?.instanceId : undefined;
    await this.#resetFailedUnit();
    await this.#systemctl("restart", this.unitName);
    if (start === "start") await this.#waitUntilReady(previousInstance);
  }

  async start(): Promise<void> {
    await this.#resetFailedUnit();
    await this.#systemctl("enable", "--now", this.unitName);
  }

  async stop(): Promise<void> {
    await this.#systemctl("stop", this.unitName);
  }

  async uninstall(): Promise<void> {
    await this.#runner("systemctl", ["--user", "disable", "--now", this.unitName]);
    await unlink(this.unitPath).catch((error: unknown) => {
      if (!isNodeError(error) || error.code !== "ENOENT") throw error;
    });
    await this.#systemctl("daemon-reload");
  }

  async status(): Promise<SystemServiceStatus> {
    const installed = await access(this.unitPath).then(() => true, () => false);
    const enabledResult = await this.#runner("systemctl", ["--user", "is-enabled", this.unitName]);
    const activeResult = await this.#runner("systemctl", ["--user", "is-active", this.unitName]);
    const enabled = enabledResult.code === 0 && enabledResult.stdout.trim() === "enabled";
    const active = activeResult.code === 0 && activeResult.stdout.trim() === "active";
    const detail = active
      ? undefined
      : [activeResult.stderr.trim(), activeResult.stdout.trim()].filter(Boolean).join(": ") || undefined;
    return {
      unitName: this.unitName,
      unitPath: this.unitPath,
      installed,
      enabled,
      active,
      linger: await this.#lingerEnabled(),
      ...(detail === undefined ? {} : { detail }),
    };
  }

  async logs(lines = 100): Promise<string> {
    if (!Number.isSafeInteger(lines) || lines < 1 || lines > 2_000) {
      throw new Error("Service log line count must be between 1 and 2000");
    }
    const result = await this.#runner("journalctl", [
      "--user-unit",
      this.unitName,
      "--lines",
      String(lines),
      "--no-pager",
      "--output",
      "short-iso",
    ]);
    if (result.code !== 0) throw new Error(commandFailure("Could not read service logs", result));
    return result.stdout;
  }

  async #systemctl(...args: string[]): Promise<void> {
    const result = await this.#runner("systemctl", ["--user", ...args]);
    if (result.code !== 0) throw new Error(commandFailure(`systemctl --user ${args.join(" ")} failed`, result));
  }

  /**
   * A daemon that crashes repeatedly trips `StartLimitBurst`, and systemd then
   * refuses every further start with "start request repeated too quickly". The
   * unit stays failed across client restarts, so clients report a permanently
   * lost connection until the failure is cleared. Clearing it is safe: it only
   * resets systemd's bookkeeping, never a running service.
   */
  async #resetFailedUnit(): Promise<boolean> {
    const result = await this.#runner("systemctl", ["--user", "is-failed", this.unitName]);
    if (result.stdout.trim() !== "failed") return false;
    await this.#runner("systemctl", ["--user", "reset-failed", this.unitName]);
    return true;
  }

  async #isSystemctlState(command: "is-active" | "is-enabled"): Promise<boolean> {
    const result = await this.#runner("systemctl", ["--user", command, this.unitName]);
    return result.code === 0 && result.stdout.trim() === (command === "is-active" ? "active" : "enabled");
  }

  async #lingerEnabled(): Promise<boolean | undefined> {
    const result = await this.#runner("loginctl", ["show-user", this.#username, "--property", "Linger", "--value"]);
    if (result.code !== 0) return undefined;
    const value = result.stdout.trim().toLowerCase();
    return value === "yes" ? true : value === "no" ? false : undefined;
  }
}

export function renderSystemdUserUnit(home: string, spec: SystemServiceLaunchSpec, build?: string): string {
  const executable = resolveExecutable(spec.executable);
  const workingDirectory = resolve(spec.workingDirectory);
  const command = [executable, ...spec.args].map(systemdQuote).join(" ");
  const environment = Object.entries(spec.environment ?? {})
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error(`Invalid service environment name: ${key}`);
      return `Environment=${systemdQuote(`${key}=${value}`)}`;
    });
  return [
    ...(build === undefined ? [] : [`# pSpore JavaScript build ${build}`]),
    "[Unit]",
    "Description=pSpore local agent service",
    "Documentation=https://github.com/advnljs/pSpore",
    "StartLimitIntervalSec=30",
    "StartLimitBurst=5",
    "",
    "[Service]",
    "Type=simple",
    `ExecStart=${command}`,
    `WorkingDirectory=${systemdPath(workingDirectory)}`,
    `Environment=${systemdQuote(`PSPORE_HOME=${resolve(home)}`)}`,
    ...environment,
    "UMask=0077",
    "Restart=always",
    "RestartSec=2",
    "TimeoutStopSec=20",
    "KillMode=mixed",
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
}

async function daemonBuildId(home: string, spec: SystemServiceLaunchSpec): Promise<string | undefined> {
  const [homeFlag, launchHome, command] = spec.args.slice(-3);
  if (homeFlag !== "--home" || launchHome !== home || command !== "daemon") return undefined;
  if (spec.args.length === 3) {
    if (process.platform !== "linux" || spec.executable !== process.execPath || Object.keys(spec.environment ?? {}).length > 0) return undefined;
    try {
      // Keep node:sea out of the ordinary Node and Electron loader paths.
      const { isSea, getAsset } = await import("node:sea");
      if (!isSea()) return undefined;
      const build = getAsset(SEA_DAEMON_BUILD_ASSET, "utf8");
      return build.length === 64 && /^[0-9a-f]+$/.test(build) ? build : undefined;
    } catch {
      // An older standalone executable lacks the asset and cannot prove compatibility.
      return undefined;
    }
  }
  const [entry] = spec.args;
  if (spec.args.length !== 4 || !entry || !isAbsolute(entry) || !entry.endsWith("/dist/cli/main.js")) return undefined;
  const runAsNode = spec.environment?.["ELECTRON_RUN_AS_NODE"];
  if (runAsNode !== undefined && runAsNode !== "1") return undefined;
  return javascriptDaemonBuildId(dirname(dirname(entry)));
}

function sameDaemonUnit(home: string, current: string, desired: string): boolean {
  const expected = normalizedDaemonUnit(home, desired);
  return expected !== undefined && normalizedDaemonUnit(home, current) === expected;
}

function normalizedDaemonUnit(home: string, unit: string): string | undefined {
  const args = ["--home", home, "daemon"].map(systemdQuote).join(" ");
  const lines = unit.split("\n");
  const commandIndex = lines.findIndex((line) => line.startsWith("ExecStart="));
  const command = lines[commandIndex];
  if (!command?.endsWith(` ${args}`)) return undefined;
  const launch = launchPrefix.exec(command.slice("ExecStart=".length, -(args.length + 1)));
  const entry = launch?.[1];
  if (!launch || (entry !== undefined && !entry.endsWith('/dist/cli/main.js"'))) return undefined;
  const nodeMode = 'Environment="ELECTRON_RUN_AS_NODE=1"';
  const homeEnvironment = `Environment=${systemdQuote(`PSPORE_HOME=${home}`)}`;
  const nodeModeIndex = lines.indexOf(nodeMode);
  if ((nodeModeIndex !== -1 &&
      (entry === undefined || lines[nodeModeIndex - 1] !== homeEnvironment || nodeModeIndex !== lines.lastIndexOf(nodeMode))) ||
      lines.some((line) => line.startsWith("Environment=") && line !== homeEnvironment && line !== nodeMode)) return undefined;
  // Keep the build identity, daemon arguments, and every non-launch directive.
  lines[commandIndex] = `ExecStart=<runtime> ${args}`;
  if (nodeModeIndex !== -1) lines.splice(nodeModeIndex, 1);
  return lines.join("\n");
}

async function readInstalledUnit(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (!isNodeError(error) || error.code !== "ENOENT") throw error;
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function serviceUnitName(home: string, defaultHome = join(homedir(), ".pspore")): string {
  const normalizedHome = normalize(resolve(home));
  if (normalizedHome === normalize(resolve(defaultHome))) return "pspore.service";
  const suffix = createHash("sha256").update(normalizedHome).digest("hex").slice(0, 12);
  return `pspore-${suffix}.service`;
}

export function systemdQuote(value: string): string {
  if (/[\r\n\u0000]/u.test(value)) throw new Error("System service arguments cannot contain newlines or NUL");
  if (/[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) {
    throw new Error("System service arguments cannot contain control characters");
  }
  return `"${value.replaceAll("%", "%%").replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

/**
 * Path-valued directives do not use ExecStart's command-line quoting rules.
 * In particular, systemd 245 treats surrounding quotes as literal path bytes,
 * so an otherwise absolute WorkingDirectory becomes invalid. Spaces are valid
 * unquoted in this directive; percent signs still need escaping as specifiers.
 */
function systemdPath(value: string): string {
  if (/\s$/u.test(value)) throw new Error("System service paths cannot end with whitespace");
  if (/[\r\n\u0000]/u.test(value)) throw new Error("System service paths cannot contain newlines or NUL");
  if (/[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) {
    throw new Error("System service paths cannot contain control characters");
  }
  return value.replaceAll("%", "%%");
}

async function runSystemCommand(executable: string, args: readonly string[], timeoutMs = 20_000): Promise<SystemServiceCommandResult> {
  try {
    const result = await execFileAsync(executable, [...args], {
      encoding: "utf8",
      timeout: Math.min(timeoutMs, 20_000),
      maxBuffer: 1_048_576,
    });
    return { code: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    const candidate = error as NodeJS.ErrnoException & { code?: string | number; stdout?: string; stderr?: string };
    return {
      code: typeof candidate.code === "number" ? candidate.code : 1,
      stdout: typeof candidate.stdout === "string" ? candidate.stdout : "",
      stderr: typeof candidate.stderr === "string" ? candidate.stderr : candidate.message,
    };
  }
}

function resolveExecutable(value: string): string {
  if (!value.trim()) throw new Error("System service executable is required");
  return value.includes("/") ? resolve(value) : value;
}

function commandFailure(prefix: string, result: SystemServiceCommandResult): string {
  const detail = result.stderr.trim() || result.stdout.trim() || `exit ${result.code}`;
  return `${prefix}: ${detail}`;
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
