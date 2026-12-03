import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { win32 } from "node:path";
import { StringDecoder } from "node:string_decoder";

import type { ResolvedShell } from "./shell-service.js";

export type WindowsHostInterpreter = "powershell" | "pwsh" | "cmd";

const COMMAND_FILE_ENV = "PSPORE_SHELL_COMMAND_FILE";
const POWERSHELL_BOOTSTRAP = Buffer.from(
  `$encoding = [System.Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = $encoding
[Console]::OutputEncoding = $encoding
$OutputEncoding = $encoding
$source = [System.IO.File]::ReadAllText($env:${COMMAND_FILE_ENV}, $encoding)
Remove-Item Env:${COMMAND_FILE_ENV}
$LASTEXITCODE = 0
& ([ScriptBlock]::Create($source))
if ($?) { exit $LASTEXITCODE }
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
exit 1`,
  "utf16le",
).toString("base64");

export const WINDOWS_PTY_UNAVAILABLE = "PTY mode is unavailable on Windows. Use pipe mode for non-interactive commands.";
export const WINDOWS_PIPE_SYNTAX_GUIDELINES = [
  "On Windows use the built-in Node tools first: list for directory inventories, read for text, document for Office/PDF, search for indexed content and edit for files.",
  "For other operations the shell tool defaults to the bundled Node runtime: pass JavaScript ES module source directly, with node: imports and process.cwd() for the working directory. Do not wrap it in node -e, PowerShell or cmd.",
  "Directory lists, file sizes, file sorting and byte reads always belong in the built-in tools or Node unless the current user directly requests an interpreter.",
  "For local process memory, send a standalone command such as Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 10 Name,Id,WorkingSet64. For a CMD process list, use tasklist.exe /FO CSV /NH or tasklist.exe /FI \"MEMUSAGE gt 65536\" /FO CSV. These read-only queries use the matching system interpreter without requiring the user to name it. WorkingSet64 is in bytes and tasklist MEMUSAGE is in KB.",
  "When Node lacks a needed Windows capability, use a separate host-shell call for a supported Registry, service, system information, Authenticode signature, or required COM operation. Use PowerShell for its native cmdlets and CMD syntax for native commands such as sc.exe query or tasklist.exe. Explain the need in fallbackReason unless invoking a supported standalone process query directly. Explicit user requests for an interpreter are also supported.",
  "For the ten largest working sets and their executable paths, use windows_process_details with standard scope. Return the measurements from the machine. Missing protected paths do not invalidate the memory ranking. Only when the user needs those missing paths, request administrator scope for the one-time read-only diagnostic. Respect cancellation and report any remaining inaccessible fields.",
  "If another operation is denied, report the specific permission. Changing interpreters does not grant permission. Do not automatically retry a command that may already have changed state.",
] as const;

function isFullyQualifiedPath(path: string): boolean {
  return /^[a-z]:[\\/]|^\\\\[^\\]+\\[^\\]+\\/i.test(path);
}

function systemDirectory(env: NodeJS.ProcessEnv): string {
  const root = Object.entries(env).find(([key]) => key.toUpperCase() === "SYSTEMROOT")?.[1];
  if (!root || !/^[a-z]:[\\/]/i.test(root)) throw new Error("Windows SystemRoot must be an absolute drive path");
  return win32.join(root, "System32");
}

function configuredFamily(path: string): "powershell" | "cmd" {
  if (!isFullyQualifiedPath(path)) throw new Error("Windows shell configuration requires an absolute executable path");
  const executable = win32.basename(path).toLowerCase();
  if (executable === "powershell.exe" || executable === "pwsh.exe") return "powershell";
  if (executable === "cmd.exe") return "cmd";
  throw new Error("Windows shell executable must be powershell.exe, pwsh.exe, or cmd.exe");
}

export async function resolveWindowsShell(
  configured: string | undefined,
  env: NodeJS.ProcessEnv,
  validateExecutable: (path: string) => Promise<string>,
  requested?: WindowsHostInterpreter,
): Promise<ResolvedShell> {
  if (configured !== undefined) {
    const family = configuredFamily(configured);
    if (!requested || (requested === "pwsh" ? win32.basename(configured).toLowerCase() === "pwsh.exe" : family === requested)) {
      const path = await validateExecutable(configured);
      if (configuredFamily(path) !== family || (requested === "pwsh" && win32.basename(path).toLowerCase() !== "pwsh.exe")) {
        throw new Error("Windows shell executable resolves to a different interpreter");
      }
      return { path, family, source: "config" };
    }
  }
  if (requested === "pwsh") throw new Error("PowerShell 7 requires an explicit absolute pwsh.exe path in pSpore shell configuration");
  const directory = systemDirectory(env);
  const powershell = win32.join(directory, "WindowsPowerShell", "v1.0", "powershell.exe");
  const cmd = win32.join(directory, "cmd.exe");
  if (requested) return { path: await validateExecutable(requested === "cmd" ? cmd : powershell), family: requested, source: "fallback" };
  for (const [candidate, family] of [[powershell, "powershell"], [cmd, "cmd"]] as const) {
    try {
      return { path: await validateExecutable(candidate), family, source: "fallback" };
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
  }
  throw new Error("Neither Windows PowerShell nor Command Prompt exists in the Windows system directory");
}

export function windowsTaskkillPath(env: NodeJS.ProcessEnv): string {
  return win32.join(systemDirectory(env), "taskkill.exe");
}

const corePowerShellModules = /(?:^|\\)PowerShell\\(?:\d+(?:-preview)?\\)?Modules\\?$/iu;

function useWindowsPowerShellModules(env: NodeJS.ProcessEnv, executable: string): void {
  const inherited = env["PSMODULEPATH"]?.split(";");
  if (!inherited || win32.basename(executable).toLowerCase() !== "powershell.exe") return;
  // PowerShell 7 strips its module paths when it launches 5.1 directly. Node inherits
  // them unmodified, so 5.1 can otherwise select an incompatible Core module.
  const compatible = inherited.filter(path => !corePowerShellModules.test(win32.normalize(path)));
  if (compatible.length === inherited.length) return;
  const builtInModules = win32.join(win32.dirname(executable), "Modules");
  if (!compatible.some(path => win32.normalize(path).replace(/\\$/, "").toLowerCase() === builtInModules.toLowerCase())) {
    compatible.push(builtInModules);
  }
  env["PSMODULEPATH"] = compatible.join(";");
}

export async function spawnWindowsShell(
  shell: ResolvedShell,
  command: string,
  commandPath: string,
  cwd: string,
  baseEnv: NodeJS.ProcessEnv,
  envDelta: Readonly<Record<string, string>> | undefined,
  signal: AbortSignal | undefined,
): Promise<ChildProcessWithoutNullStreams> {
  // Node sends the first spelling of a duplicate Windows environment key.
  // Merge case-insensitively so a request override has exactly one spelling.
  const env = Object.fromEntries(
    [...Object.entries(baseEnv), ...Object.entries(envDelta ?? {})].map(([key, value]) => [key.toUpperCase(), value]),
  );
  const options = { cwd, env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] as ["pipe", "pipe", "pipe"] };
  if (shell.family === "node") {
    await writeFile(commandPath, command, { flag: "wx", encoding: "utf8", mode: 0o600 });
    signal?.throwIfAborted();
    const child = spawn(shell.path, ["--", commandPath], options);
    await once(child, "spawn");
    return child;
  }
  if (shell.family === "cmd") {
    if (!/^[a-z]:[\\/]/i.test(cwd)) throw new Error("Command Prompt requires a working directory on a drive");
    const switches = ["/d", "/s", "/v:off", "/u", "/c"];
    const argv0 = `"${shell.path}"`;
    const argument = `"${command}"`;
    if ([argv0, ...switches, argument].join(" ").length > 8_191) {
      throw new Error("Command Prompt command line exceeds 8191 characters");
    }
    signal?.throwIfAborted();
    const child = spawn(shell.path, [...switches, argument], { ...options, argv0, windowsVerbatimArguments: true });
    await once(child, "spawn");
    return child;
  }
  // Keep command data off the Windows process command line. The fixed
  // bootstrap evaluates it using Windows PowerShell's command semantics.
  useWindowsPowerShellModules(env, shell.path);
  await writeFile(commandPath, command, { flag: "wx", encoding: "utf8", mode: 0o600 });
  env[COMMAND_FILE_ENV] = commandPath;
  signal?.throwIfAborted();
  const child = spawn(
    shell.path, ["-NoLogo", "-NoProfile", "-NonInteractive", "-OutputFormat", "Text", "-EncodedCommand", POWERSHELL_BOOTSTRAP], options,
  );
  await once(child, "spawn");
  return child;
}

export function terminateWindowsTree(child: ChildProcessWithoutNullStreams, taskkillPath: string): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.reject(new Error("Windows interpreter exited before tree termination"));
  }
  return new Promise((resolve, reject) => {
    execFile(taskkillPath, ["/F", "/T", "/PID", String(child.pid)], {
      windowsHide: true,
      timeout: 5_000,
    }, (error) => (error ? reject(error) : resolve()));
  });
}

export class CmdOutputDecoder {
  #decoder: StringDecoder | undefined;
  #pending = Buffer.alloc(0);

  write(chunk: Buffer): Buffer {
    // cmd /u sends built-in output as UTF-16LE. A native executable writes its
    // own byte stream. Inspect an initial fragment before choosing a decoder.
    if (this.#decoder) return Buffer.from(this.#decoder.write(chunk), "utf8");
    this.#pending = Buffer.concat([this.#pending, chunk]);
    if (this.#pending.length < 32 && !this.#pending.includes(0) && !this.#pending.includes(0x0a)) return Buffer.alloc(0);
    return this.#start();
  }

  end(): Buffer {
    const prefix = this.#decoder ? Buffer.alloc(0) : this.#start();
    return Buffer.concat([prefix, Buffer.from(this.#decoder?.end() ?? "", "utf8")]);
  }

  #start(): Buffer {
    this.#decoder = new StringDecoder(this.#pending.includes(0) ? "utf16le" : "utf8");
    const decoded = this.#decoder.write(this.#pending);
    this.#pending = Buffer.alloc(0);
    return Buffer.from(decoded, "utf8");
  }
}
