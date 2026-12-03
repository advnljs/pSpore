import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { lstat, open, readFile, readdir, readlink, realpath } from "node:fs/promises";
import { userInfo } from "node:os";
import { dirname, posix } from "node:path";
import { promisify } from "node:util";

export type LinuxProcessDiagnosticsScope = "standard" | "administrator";
type ErrorCode = "cancelled" | "authentication-unavailable" | "authorization-incomplete" | "executable-paths-unavailable" | "failed" | "unsupported";

export interface LinuxProcessRow {
  pid: number;
  name: string;
  workingSetBytes: number;
  imagePath: string | null;
}

export interface LinuxProcessDiagnosticsResult {
  scope: LinuxProcessDiagnosticsScope;
  runtime: "node" | "ps";
  processes: LinuxProcessRow[];
  permissionDeniedPids: number[];
}

const errors: Record<ErrorCode, string> = {
  cancelled: "The Linux process diagnostics were cancelled.",
  "authentication-unavailable": "Linux administrator diagnostics require a local foreground terminal or an available system authenticator for a local graphical session.",
  "authorization-incomplete": "The system did not authorize or complete the one-time Linux administrator query.",
  "executable-paths-unavailable": "The system process utility could not provide executable paths for the administrator diagnostic.",
  failed: "Linux process diagnostics could not read a valid result.",
  unsupported: "The Linux process diagnostics require Linux.",
};

export class LinuxProcessDiagnosticsError extends Error {
  constructor(readonly code: ErrorCode) {
    super(errors[code]);
    this.name = "LinuxProcessDiagnosticsError";
  }
}

const execute = promisify(execFile);
const resultCount = 10;
const sysEnv = { PATH: "/usr/sbin:/usr/bin:/sbin:/bin", LC_ALL: "C.UTF-8" };
const psFields = ["-ww", "-o", "pid=", "-o", "rss=", "-o", "comm:128=", "-o", "exe="];
const processQuery = ["-e", "--sort=-rss,pid", ...psFields];
const procUnavailableCodes = new Set(["ENOENT", "ESRCH", "EACCES", "EPERM", "ENOTDIR"]);
const unsafePathText = /[\u0000-\u001f\u007f\ufffd]/u;

function denied(error: unknown): boolean {
  return error instanceof Error && "code" in error && (error.code === "EACCES" || error.code === "EPERM");
}

function unavailable(error: unknown): boolean {
  return error instanceof Error && "code" in error && typeof error.code === "string" && procUnavailableCodes.has(error.code);
}

function checkCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new LinuxProcessDiagnosticsError("cancelled");
}

function rssBytes(value: string): number | undefined {
  const bytes = Number(value) * 1_024;
  return Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : undefined;
}

function processName(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]/gu, "\ufffd");
}

function imagePath(value: string): string | null {
  return value.startsWith("/") && !unsafePathText.test(value) ? value : null;
}

export function parseLinuxProcessStatus(status: string, pid: number): Omit<LinuxProcessRow, "imagePath"> | undefined {
  const recordedPid = /^Pid:[\t ]+(\d+)$/mu.exec(status)?.[1];
  const name = /^Name:[\t ]([^\n]*)$/mu.exec(status)?.[1];
  const rss = /^VmRSS:[\t ]+(\d+)[\t ]+kB$/mu.exec(status)?.[1];
  const workingSetBytes = rss === undefined ? undefined : rssBytes(rss);
  if (Number(recordedPid) !== pid || name === undefined || workingSetBytes === undefined) return undefined;
  // procfs escapes backslashes and newlines before returning the task name.
  return { pid, name: processName(name.replace(/\\(\\|n)/gu, (_, escaped: string) => escaped === "n" ? "\n" : "\\")), workingSetBytes };
}

function topRows<T extends LinuxProcessRow>(rows: T[]): T[] {
  return rows.sort((left, right) => right.workingSetBytes - left.workingSetBytes || left.pid - right.pid).slice(0, resultCount);
}

type ProcRow = LinuxProcessRow & { pathDenied: boolean };

async function readProcess(pid: number, signal: AbortSignal | undefined): Promise<ProcRow | undefined> {
  try {
    const directory = await open(`/proc/${pid}`, constants.O_RDONLY | constants.O_DIRECTORY);
    try {
      // Anchor both lookups to the same process even if its numeric PID is reused.
      const anchored = `/proc/self/fd/${directory.fd}`;
      const status = await readFile(`${anchored}/status`, { encoding: "utf8", ...(signal ? { signal } : {}) });
      const row = parseLinuxProcessStatus(status, pid);
      if (!row) return undefined;
      try {
        const link = await readlink(`${anchored}/exe`, { encoding: "buffer" });
        return { ...row, imagePath: imagePath(link.toString("utf8")), pathDenied: false };
      } catch (error) {
        if (!unavailable(error)) throw error;
        return { ...row, imagePath: null, pathDenied: denied(error) };
      }
    } finally {
      await directory.close();
    }
  } catch (error) {
    if (!unavailable(error)) throw error;
    return undefined;
  }
}

async function readProc(signal: AbortSignal | undefined): Promise<LinuxProcessDiagnosticsResult> {
  const pids = (await readdir("/proc")).filter(name => /^[1-9]\d*$/u.test(name)).map(Number);
  const rows: ProcRow[] = [];
  const batchSize = 16;
  for (let offset = 0; offset < pids.length; offset += batchSize) {
    checkCancelled(signal);
    const batch = await Promise.all(pids.slice(offset, offset + batchSize).map(pid => readProcess(pid, signal)));
    for (const row of batch) {
      if (row) rows.push(row);
    }
  }
  const processes = topRows(rows);
  return {
    scope: "standard", runtime: "node",
    processes: processes.map(({ pid, name, workingSetBytes, imagePath }) => ({ pid, name, workingSetBytes, imagePath })),
    permissionDeniedPids: processes.filter(row => row.pathDenied).map(row => row.pid),
  };
}

export function parseLinuxProcessPs(output: string): LinuxProcessRow[] {
  const rows: LinuxProcessRow[] = [];
  const seen = new Set<number>();
  for (const line of output.split("\n")) {
    if (!line.trim()) continue;
    // procps pads the 128-column comm field. Task names can include spaces and
    // non-ASCII characters; split at the padding, not at text or byte offsets.
    const fields = /^[\t ]*(\d+)[\t ]+(\d+)[\t ]+(.*?) {64,}(.*)$/u.exec(line);
    if (!fields) throw new LinuxProcessDiagnosticsError("failed");
    const pid = Number(fields[1]);
    const workingSetBytes = rssBytes(fields[2]!);
    const name = processName(fields[3]!);
    const path = fields[4]!;
    if (!Number.isSafeInteger(pid) || pid <= 0 || workingSetBytes === undefined || seen.has(pid)) {
      throw new LinuxProcessDiagnosticsError("failed");
    }
    seen.add(pid);
    // procps can replace unprintable bytes with '?'; use an unavailable path
    // when its display text cannot be treated as the original filename.
    rows.push({ pid, name, workingSetBytes, imagePath: path.includes("?") ? null : imagePath(path) });
  }
  return topRows(rows);
}

async function protectedPath(path: string, executable: boolean): Promise<string | undefined> {
  try {
    const target = await realpath(path);
    const root = await lstat("/");
    if (!root.isDirectory() || root.uid !== 0 || (root.mode & 0o022)) return undefined;
    let pending = path.split("/").slice(1);
    let directory = "/";
    let links = 0;
    while (pending.length) {
      const entry = posix.join(directory, pending.shift()!);
      const info = await lstat(entry);
      if (info.uid !== 0) return undefined;
      if (info.isSymbolicLink()) {
        if (++links > 16) return undefined;
        const link = await readlink(entry);
        pending = posix.resolve(dirname(entry), link, ...pending).split("/").slice(1);
        directory = "/";
        continue;
      }
      if (info.mode & 0o022) return undefined;
      if (!pending.length) {
        return info.isFile() && (!executable || Boolean(info.mode & 0o111)) && entry === target ? target : undefined;
      }
      if (!info.isDirectory()) return undefined;
      directory = entry;
    }
    return undefined;
  } catch (error) {
    if (!unavailable(error)) throw error;
    return undefined;
  }
}

async function foregroundTerminal(): Promise<boolean> {
  try {
    const terminal = await open("/dev/tty", constants.O_RDWR | constants.O_NOCTTY);
    try {
      const stat = await readFile("/proc/self/stat", "utf8");
      const [, , group, , tty, foreground] = stat.slice(stat.lastIndexOf(")") + 2).trimEnd().split(" ");
      return Boolean(group && tty !== "0" && foreground === group && Number(group) > 0);
    } finally {
      await terminal.close();
    }
  } catch (error) {
    if (!unavailable(error) && !(error instanceof Error && "code" in error && error.code === "ENXIO")) throw error;
    return false;
  }
}

async function ownedSocket(path: string, owners: number[]): Promise<boolean> {
  try {
    const socket = await lstat(path);
    return socket.isSocket() && owners.includes(socket.uid);
  } catch (error) {
    if (!unavailable(error)) throw error;
    return false;
  }
}

async function graphicalAuthentication(): Promise<NodeJS.ProcessEnv | undefined> {
  const config = await protectedPath("/etc/sudo.conf", false);
  if (!config) return undefined;
  const directives = (await readFile(config, "utf8")).split("\n").filter(line => /^[\t ]*Path[\t ]+askpass(?:[\t ]|$)/u.test(line));
  const configured = directives.length === 1
    ? /^[\t ]*Path[\t ]+askpass[\t ]+(\/[a-zA-Z\d_/+.-]+)[\t ]*(?:#.*)?$/u.exec(directives[0]!)?.[1]
    : undefined;
  if (!configured) return undefined;
  const helper = await protectedPath(configured, true);
  if (!helper) return undefined;
  const { uid, homedir, username } = userInfo();
  const runtimePath = `/run/user/${uid}`;
  const display = /^:(\d+)(?:\.\d+)?$/u.exec(process.env["DISPLAY"] ?? "");
  const wayland = /^wayland-\d+$/u.exec(process.env["WAYLAND_DISPLAY"] ?? "")?.[0];
  const x11 = display !== null && await ownedSocket(`/tmp/.X11-unix/X${display[1]}`, [0, uid]);
  const localWayland = wayland !== undefined && await ownedSocket(`${runtimePath}/${wayland}`, [uid]);
  if (!x11 && !localWayland) return undefined;
  const env = { HOME: homedir, USER: username, LOGNAME: username, SUDO_ASKPASS: helper };
  if (localWayland) Object.assign(env, { WAYLAND_DISPLAY: wayland, XDG_RUNTIME_DIR: runtimePath });
  if (x11) {
    Object.assign(env, { DISPLAY: display[0] });
    const authority = process.env["XAUTHORITY"];
    if (authority && posix.isAbsolute(authority) && !unsafePathText.test(authority)) Object.assign(env, { XAUTHORITY: authority });
  }
  return env;
}

export function isActiveLinuxGraphicalSession(properties: string, uid: number): boolean {
  const observed = new Map<string, string>();
  for (const line of properties.trim().split("\n")) {
    const pair = /^([A-Za-z]+)=([^\r\n]*)$/u.exec(line);
    if (!pair || observed.has(pair[1]!)) return false;
    observed.set(pair[1]!, pair[2]!);
  }
  return observed.get("User") === String(uid) && observed.get("Class") === "user" &&
    observed.get("Active") === "yes" && observed.get("Remote") === "no" && observed.get("LockedHint") === "no" &&
    (observed.get("Type") === "x11" || observed.get("Type") === "wayland");
}

async function hasActiveGraphicalSession(signal: AbortSignal | undefined): Promise<boolean> {
  const loginctl = await protectedPath("/usr/bin/loginctl", true);
  if (!loginctl) return false;
  const output = await runFixed(loginctl, [
    "--no-pager", "--all", "show-session", "auto",
    "--property=User", "--property=Class", "--property=Active", "--property=Remote", "--property=LockedHint", "--property=Type",
  ], sysEnv, 5_000, signal).catch(() => "");
  return isActiveLinuxGraphicalSession(output, userInfo().uid);
}

type Authentication = { kind: "sudo" | "pkexec"; file: string; arguments: string[]; env: NodeJS.ProcessEnv };

export function selectLinuxProcessAuthentication(input: {
  sudo?: string;
  terminal?: boolean;
  askpass?: NodeJS.ProcessEnv;
  pkexec?: string;
  activeGraphicalSession?: boolean;
}, ps: string): Authentication | undefined {
  if (input.sudo && (input.terminal || input.askpass)) {
    const askpass = input.terminal ? undefined : input.askpass;
    return {
      kind: "sudo", file: input.sudo,
      arguments: ["-k", ...(askpass ? ["-A"] : []), "-u", "root", "--", ps, ...processQuery],
      env: { ...sysEnv, ...askpass },
    };
  }
  if (input.pkexec && input.activeGraphicalSession) {
    return { kind: "pkexec", file: input.pkexec, arguments: ["--disable-internal-agent", ps, ...processQuery], env: sysEnv };
  }
  return undefined;
}

export function linuxProcessAuthenticationFailure(
  kind: Authentication["kind"], code: unknown, signal: unknown,
): ErrorCode {
  return signal === "SIGINT" || (kind === "pkexec" && code === 126) ? "cancelled" : "authorization-incomplete";
}

async function authenticationFor(ps: string, signal: AbortSignal | undefined): Promise<Authentication | undefined> {
  if (process.env["SSH_CONNECTION"] || process.env["SSH_CLIENT"] || process.env["SSH_TTY"]) return undefined;
  const sudo = await protectedPath("/usr/bin/sudo", true) ?? await protectedPath("/bin/sudo", true);
  if (sudo) {
    if (await foregroundTerminal()) return selectLinuxProcessAuthentication({ sudo, terminal: true }, ps);
    const askpass = await graphicalAuthentication();
    if (askpass) return selectLinuxProcessAuthentication({ sudo, askpass }, ps);
  }
  const pkexec = await protectedPath("/usr/bin/pkexec", true);
  if (!pkexec) return undefined;
  return selectLinuxProcessAuthentication({ pkexec, activeGraphicalSession: await hasActiveGraphicalSession(signal) }, ps);
}

async function runFixed(file: string, args: string[], env: NodeJS.ProcessEnv, timeout: number, signal: AbortSignal | undefined): Promise<string> {
  const operation = execute(file, args, {
    cwd: "/", env, encoding: "utf8", maxBuffer: 16 * 1_024 * 1_024, timeout,
    ...(signal ? { signal } : {}),
  });
  // Authentication never reads from this subprocess input pipe.
  operation.child.stdin?.end();
  return (await operation).stdout;
}

export async function runLinuxProcessDiagnostics(
  scope: LinuxProcessDiagnosticsScope, signal?: AbortSignal,
): Promise<LinuxProcessDiagnosticsResult> {
  checkCancelled(signal);
  if (process.platform !== "linux") throw new LinuxProcessDiagnosticsError("unsupported");
  try {
    if (scope === "standard" || process.geteuid?.() === 0) return await readProc(signal);
    if (scope !== "administrator") throw new LinuxProcessDiagnosticsError("failed");
    const ps = await protectedPath("/usr/bin/ps", true) ?? await protectedPath("/bin/ps", true);
    if (!ps) throw new LinuxProcessDiagnosticsError("executable-paths-unavailable");
    const supported = await runFixed(ps, ["-p", String(process.pid), ...psFields], sysEnv, 5_000, signal)
      .then(output => parseLinuxProcessPs(output).some(row => row.pid === process.pid))
      .catch(() => false);
    checkCancelled(signal);
    if (!supported) throw new LinuxProcessDiagnosticsError("executable-paths-unavailable");

    const auth = await authenticationFor(ps, signal);
    checkCancelled(signal);
    if (!auth) throw new LinuxProcessDiagnosticsError("authentication-unavailable");
    const output = await runFixed(auth.file, auth.arguments, auth.env, 120_000, signal).catch((error: unknown) => {
      checkCancelled(signal);
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      const termination = error instanceof Error && "signal" in error ? error.signal : undefined;
      throw new LinuxProcessDiagnosticsError(linuxProcessAuthenticationFailure(auth.kind, code, termination));
    });
    const processes = parseLinuxProcessPs(output);
    if (!processes.some(row => row.imagePath !== null)) throw new LinuxProcessDiagnosticsError("executable-paths-unavailable");
    return { scope: "administrator", runtime: "ps", processes, permissionDeniedPids: [] };
  } catch (error) {
    checkCancelled(signal);
    if (error instanceof LinuxProcessDiagnosticsError) throw error;
    throw new LinuxProcessDiagnosticsError("failed");
  }
}
