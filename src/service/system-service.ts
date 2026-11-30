import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { access, mkdir, readFile, readdir, unlink } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { dirname, isAbsolute, join, normalize, resolve } from "node:path";
import { promisify } from "node:util";

import { atomicWriteFile } from "../storage/atomic.js";
import { ProtocolClient } from "../protocol/client.js";
import type { UserServiceStart } from "./user-service.js";

const execFileAsync = promisify(execFile);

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
  readonly unitName: string;
  readonly unitPath: string;

  constructor(options: SystemServiceManagerOptions) {
    this.#home = resolve(options.home);
    this.#runner = options.runner ?? runSystemCommand;
    this.#username = options.username ?? userInfo().username;
    this.#beforeStart = options.beforeStart;
    this.unitName = serviceUnitName(this.#home);
    const configDirectory = options.userConfigDirectory
      ?? resolve(process.env["XDG_CONFIG_HOME"] || join(homedir(), ".config"));
    this.unitPath = join(configDirectory, "systemd", "user", this.unitName);
  }

  async ensureRunning(spec: SystemServiceLaunchSpec, start: UserServiceStart = "automatic"): Promise<SystemServiceEnsureResult> {
    const build = await daemonBuildId(spec);
    const content = renderSystemdUserUnit(this.#home, spec, build);
    const current = await readInstalledUnit(this.unitPath);
    const wasActive = await this.#isSystemctlState("is-active");
    const reuse = start === "automatic" && wasActive && build !== undefined && current !== undefined &&
      current !== content && withoutRuntimePath(current) === withoutRuntimePath(content) && await this.#healthyActiveDaemon();
    const unitChanged = !reuse && await this.#writeUnit(content, current);
    if (unitChanged) await this.#systemctl("daemon-reload");

    const recoveredFromFailure = wasActive ? false : await this.#resetFailedUnit();
    if (!wasActive) await this.#beforeStart?.();
    if (unitChanged && wasActive) {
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
    return {
      ...status,
      unitChanged,
      ...(recoveredFromFailure ? { recoveredFromFailure } : {}),
      ...(lingerWarning === undefined ? {} : { lingerWarning }),
    };
  }

  async install(spec: SystemServiceLaunchSpec): Promise<boolean> {
    const content = renderSystemdUserUnit(this.#home, spec, await daemonBuildId(spec));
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

    const run = join(this.#home, "run");
    const socketPath = join(run, "daemon.sock");
    const client = new ProtocolClient({ socketPath, clientId: `systemd-reuse-${randomUUID()}`, connectTimeoutMs: 2_500 });
    try {
      const record: unknown = JSON.parse(await readFile(join(run, "endpoint.json"), "utf8"));
      if (!isRecord(record) || record["version"] !== 1 || record["pid"] !== pid || record["socket"] !== socketPath ||
          (record["state"] !== "ready" && record["state"] !== "degraded") || typeof record["instanceId"] !== "string") return false;
      const hello = await client.connect();
      const phase = hello.snapshot.daemon.phase;
      return hello.instanceId === record["instanceId"] && (phase === "ready" || phase === "degraded");
    } catch {
      return false;
    } finally {
      await client.close();
    }
  }

  async restart(): Promise<void> {
    await this.#resetFailedUnit();
    await this.#systemctl("restart", this.unitName);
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

/** An npm and desktop installation can share a unit if their built modules match. */
async function daemonBuildId(spec: SystemServiceLaunchSpec): Promise<string | undefined> {
  const [entry, homeFlag, home, command] = spec.args;
  if (spec.args.length !== 4 || !entry || !isAbsolute(entry) || !entry.endsWith("/dist/cli/main.js") ||
      homeFlag !== "--home" || !home || command !== "daemon") return undefined;
  const runAsNode = spec.environment?.["ELECTRON_RUN_AS_NODE"];
  if (runAsNode !== undefined && runAsNode !== "1") return undefined;
  const dist = dirname(dirname(entry));
  try {
    const modules = (await readdir(dist, { recursive: true }))
      .filter((path) => !path.startsWith("bundled-skills/") && /\.(?:js|cjs)$/.test(path)).sort();
    // version.js is part of the identity. npm and the desktop ZIP ship the
    // same JS; source maps, documents and platform-native helpers can differ.
    if (!modules.includes("version.js") || !modules.includes("daemon/daemon.js")) return undefined;
    const digest = createHash("sha256");
    for (const path of modules) {
      const bytes = await readFile(join(dist, path));
      digest.update(JSON.stringify([path, bytes.length])).update(bytes);
    }
    return digest.digest("hex");
  } catch {
    // An older package, SEA executable, or unreadable build is installed as
    // before, with no cross-runtime reuse based on an assumed identity.
    return undefined;
  }
}

function withoutRuntimePath(unit: string): string {
  // Generated units quote executable and JS entry independently. Keep all
  // subsequent ExecStart arguments and the rest of the unit byte-for-byte.
  return unit.replace(/^ExecStart="(?:[^"\\]|\\.)+" "(?:[^"\\]|\\.)+" /m, "ExecStart=<runtime> <entry> ")
    .replace(/^Environment="ELECTRON_RUN_AS_NODE=1"\n/m, "");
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

async function runSystemCommand(executable: string, args: readonly string[]): Promise<SystemServiceCommandResult> {
  try {
    const result = await execFileAsync(executable, [...args], {
      encoding: "utf8",
      timeout: 20_000,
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
