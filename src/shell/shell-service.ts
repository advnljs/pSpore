import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { constants } from "node:fs";
import { access, chmod, mkdir, open, readFile, realpath, rm, stat } from "node:fs/promises";
import { userInfo } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { StringDecoder } from "node:string_decoder";

import {
  CmdOutputDecoder, resolveWindowsShell, spawnWindowsShell, terminateWindowsTree, type WindowsHostInterpreter,
  WINDOWS_PIPE_SYNTAX_GUIDELINES, WINDOWS_PTY_UNAVAILABLE, windowsTaskkillPath,
} from "./windows-shell.js";

export type ShellMode = "pipe" | "pty";
export type ShellStream = "stdout" | "stderr";

export interface ShellRequest {
  command: string;
  /** Opt in at the model tool boundary. Persisted shell jobs retain host syntax. */
  interpreter?: "node" | "host-shell" | WindowsHostInterpreter;
  cwd: string;
  envDelta?: Readonly<Record<string, string>>;
  mode: ShellMode;
  timeoutMs: number;
  maxOutputBytes: number;
  signal?: AbortSignal;
}

export interface ShellChunk {
  processId: string;
  stream: ShellStream;
  data: string;
  ts: string;
}

export interface ShellResult {
  processId: string;
  pid: number;
  shell: string;
  mode: ShellMode;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  durationMs: number;
  timedOut: boolean;
  aborted: boolean;
  outputLimitExceeded: boolean;
  stdout: string;
  stderr: string;
  capturedBytes: number;
  artifactPath: string;
  artifactSha256: string;
}

export interface ShellProcessStatus {
  processId: string;
  pid: number;
  state: "running" | "settled";
  capturedBytes: number;
  startedAt: string;
}

export interface ShellProcessHandle {
  readonly id: string;
  readonly pid: number;
  readonly completion: Promise<ShellResult>;
  write(data: string | Uint8Array, options?: { secret?: boolean }): Promise<void>;
  signal(signal: NodeJS.Signals): void;
  poll(): ShellProcessStatus;
}

export interface ResolvedShell {
  path: string;
  family: "posix" | "powershell" | "cmd" | "node";
  source: "config" | "environment" | "passwd" | "fallback" | "runtime";
}

export interface ResolveShellOptions {
  configuredShell?: string;
  env?: NodeJS.ProcessEnv;
  uid?: number;
  passwdPath?: string;
}

export interface ShellServiceOptions {
  artifactRoot: string;
  configuredShell?: string;
  env?: NodeJS.ProcessEnv;
  passwdPath?: string;
  scriptPath?: string;
  clock?: () => Date;
  idFactory?: () => string;
  summaryBytesPerStream?: number;
}

interface MutableProcessState {
  state: "running" | "settled";
  capturedBytes: number;
}

const PTY_BRIDGE_SOURCE = String.raw`
const { spawn } = require("node:child_process");
const shell = process.env.PSPORE_PTY_SHELL;
const command = process.env.PSPORE_PTY_COMMAND;
const cwd = process.env.PSPORE_PTY_CWD;
if (!shell || command === undefined || !cwd) process.exit(126);
const child = spawn(shell, ["-l", "-c", command], { cwd, env: process.env, stdio: "inherit" });
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
  process.on(signal, () => {
    try { child.kill(signal); } catch {}
  });
}
child.once("error", () => process.exit(126));
child.once("exit", (code) => process.exit(code === null ? 1 : code));
`;

export class ShellService {
  readonly #artifactRoot: string;
  readonly #baseEnv: NodeJS.ProcessEnv;
  readonly #configuredShell: string | undefined;
  readonly #passwdPath: string;
  readonly #configuredScriptPath: string | undefined;
  readonly #clock: () => Date;
  readonly #idFactory: () => string;
  readonly #summaryBytesPerStream: number;
  #resolvedShell?: ResolvedShell;
  #resolvedScriptPath?: string;

  constructor(options: ShellServiceOptions) {
    this.#artifactRoot = options.artifactRoot;
    this.#baseEnv = { ...(options.env ?? process.env) };
    this.#configuredShell = options.configuredShell;
    this.#passwdPath = options.passwdPath ?? "/etc/passwd";
    this.#configuredScriptPath = options.scriptPath;
    this.#clock = options.clock ?? (() => new Date());
    this.#idFactory = options.idFactory ?? randomUUID;
    this.#summaryBytesPerStream = options.summaryBytesPerStream ?? 8 * 1024;
  }

  async initialize(): Promise<ResolvedShell> {
    await this.#prepareArtifacts();
    this.#resolvedShell = await resolveUserShell({
      ...(this.#configuredShell === undefined ? {} : { configuredShell: this.#configuredShell }),
      env: this.#baseEnv,
      passwdPath: this.#passwdPath,
    });
    return this.#resolvedShell;
  }

  async prepareForDaemon(): Promise<void> {
    if (process.platform === "win32") await this.#prepareArtifacts();
    else await this.initialize();
  }

  async #prepareArtifacts(): Promise<void> {
    await mkdir(this.#artifactRoot, { recursive: true, mode: 0o700 });
    await chmod(this.#artifactRoot, 0o700);
  }

  async doctor(): Promise<{
    shell: ResolvedShell;
    pipe: true;
    pty: { available: boolean; scriptPath?: string; reason?: string };
  }> {
    const shell = await this.#shell();
    if (process.platform === "win32") {
      await validateExecutable(windowsTaskkillPath(this.#baseEnv));
      return { shell, pipe: true, pty: { available: false, reason: WINDOWS_PTY_UNAVAILABLE } };
    }
    const scriptPath = await this.#scriptPath(false);
    return {
      shell,
      pipe: true,
      pty: scriptPath ? { available: true, scriptPath } : { available: false },
    };
  }

  async run(request: ShellRequest, onChunk?: (chunk: ShellChunk) => void): Promise<ShellResult> {
    return (await this.start(request, onChunk)).completion;
  }

  async start(request: ShellRequest, onChunk?: (chunk: ShellChunk) => void): Promise<ShellProcessHandle> {
    validateRequest(request);
    request.signal?.throwIfAborted();
    if (process.platform === "win32" && request.mode === "pty") throw new Error(WINDOWS_PTY_UNAVAILABLE);
    const useNode = process.platform === "win32" && request.interpreter === "node";
    const requested = process.platform === "win32" && request.interpreter !== "node" && request.interpreter !== "host-shell"
      ? request.interpreter : undefined;
    if (useNode || requested) await this.#prepareArtifacts();
    const shell: ResolvedShell = useNode
      ? { family: "node", path: process.execPath, source: "runtime" }
      : requested ? await resolveWindowsShell(this.#configuredShell, this.#baseEnv, validateExecutable, requested) : await this.#shell();
    const taskkill = process.platform === "win32" ? await validateExecutable(windowsTaskkillPath(this.#baseEnv)) : undefined;
    const cwd = await realpath(request.cwd);
    const cwdStat = await stat(cwd);
    if (!cwdStat.isDirectory()) {
      throw new Error(`Shell cwd is not a directory: ${cwd}`);
    }

    const processId = this.#idFactory();
    const processArtifactDir = join(this.#artifactRoot, processId);
    await mkdir(processArtifactDir, { recursive: false, mode: 0o700 });
    const artifactPath = join(processArtifactDir, "output.log");
    const commandPath = join(processArtifactDir, shell.family === "node" ? "command.mjs" : "command.txt");
    const artifact = await open(artifactPath, "wx", 0o600);
    const started = this.#clock();
    let child: ChildProcessWithoutNullStreams;
    try {
      child = await this.#spawn(request, shell, cwd, commandPath);
    } catch (error) {
      await artifact.close();
      await rm(processArtifactDir, { recursive: true, force: true });
      throw error;
    }
    if (child.pid === undefined) {
      await artifact.close();
      throw new Error("Shell process started without a PID");
    }

    const pid = child.pid;
    const stdoutSummary = new HeadTailBuffer(this.#summaryBytesPerStream);
    const stderrSummary = new HeadTailBuffer(this.#summaryBytesPerStream);
    const stdoutRedactor = new StreamingSecretRedactor();
    const stderrRedactor = new StreamingSecretRedactor();
    const stdoutDecoder = new StringDecoder("utf8");
    const stderrDecoder = new StringDecoder("utf8");
    const stdoutCmd = shell.family === "cmd" ? new CmdOutputDecoder() : undefined;
    const stderrCmd = shell.family === "cmd" ? new CmdOutputDecoder() : undefined;
    const digest = createHash("sha256");
    const mutable: MutableProcessState = { state: "running", capturedBytes: 0 };
    let writeChain = Promise.resolve();
    let timedOut = false;
    let aborted = false;
    let outputLimitExceeded = false;
    let settled = false;
    let timeout: NodeJS.Timeout | undefined;
    let escalation: NodeJS.Timeout | undefined;
    let termination: Promise<void> | undefined;
    let drainTimeout: NodeJS.Timeout | undefined;

    const enqueueArtifact = (buffer: Buffer): void => {
      if (buffer.length === 0) return;
      digest.update(buffer);
      writeChain = writeChain.then(async () => {
        await artifact.write(buffer);
      });
      // The completion promise reports artifact write failures.
      void writeChain.catch(() => undefined);
    };

    const terminate = (signal: NodeJS.Signals): void => {
      if (mutable.state === "settled") return;
      if (taskkill) {
        termination ??= terminateWindowsTree(child, taskkill).catch(() => {
          if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
          persistOutput("stderr", Buffer.from("\n[pSpore: Windows process tree termination could not be verified]\n"));
        }).then(() => {
          if (mutable.state === "settled") return;
          // A descendant that inherited a pipe can keep the close event
          // pending after the interpreter has exited, even after taskkill.
          drainTimeout = setTimeout(() => {
            persistOutput("stderr", Buffer.from("\n[pSpore: closing output pipes still held after Windows process termination]\n"));
            if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
            child.stdout.destroy();
            child.stderr.destroy();
          }, 1_000);
          drainTimeout.unref();
        });
        return;
      }
      killProcessGroup(child, signal);
      if (signal !== "SIGKILL") escalation ??= setTimeout(() => terminate("SIGKILL"), 1_000).unref();
    };

    const emit = (stream: ShellStream, data: string): void => {
      if (data) onChunk?.({ processId, stream, data, ts: this.#clock().toISOString() });
    };
    const persistOutput = (stream: ShellStream, buffer: Buffer): void => {
      if (buffer.length === 0) return;
      enqueueArtifact(buffer);
      if (stream === "stdout") stdoutSummary.append(buffer);
      else stderrSummary.append(buffer);
      emit(stream, (stream === "stdout" ? stdoutDecoder : stderrDecoder).write(buffer));
    };

    const capture = (stream: ShellStream, chunk: Buffer): void => {
      if (mutable.state === "settled") return;
      const remaining = request.maxOutputBytes - mutable.capturedBytes;
      const accepted = remaining > 0 ? chunk.subarray(0, remaining) : Buffer.alloc(0);
      if (accepted.length > 0) {
        mutable.capturedBytes += accepted.length;
        const redactor = stream === "stdout" ? stdoutRedactor : stderrRedactor;
        const cmdDecoder = stream === "stdout" ? stdoutCmd : stderrCmd;
        persistOutput(stream, redactor.push(cmdDecoder ? cmdDecoder.write(accepted) : accepted));
      }
      if (accepted.length < chunk.length && !outputLimitExceeded) {
        outputLimitExceeded = true;
        const marker = Buffer.from("\n[pSpore: output limit exceeded; process terminated]\n", "utf8");
        enqueueArtifact(marker);
        terminate("SIGTERM");
      }
    };

    child.stdout.on("data", (chunk: Buffer | string) => capture("stdout", Buffer.from(chunk)));
    child.stderr.on("data", (chunk: Buffer | string) => capture("stderr", Buffer.from(chunk)));

    if (request.timeoutMs > 0) {
      timeout = setTimeout(() => {
        timedOut = true;
        terminate("SIGTERM");
      }, request.timeoutMs);
      timeout.unref();
    }

    const abort = () => {
      aborted = true;
      terminate("SIGTERM");
    };
    const completion = new Promise<ShellResult>((resolve, reject) => {
      const finish = async (exitCode: number | null, signal: NodeJS.Signals | null, spawnError?: Error) => {
        if (settled) return;
        settled = true;
        mutable.state = "settled";
        if (timeout) clearTimeout(timeout);
        if (escalation) clearTimeout(escalation);
        request.signal?.removeEventListener("abort", abort);
        await termination;
        if (drainTimeout) clearTimeout(drainTimeout);
        if (spawnError) {
          const message = Buffer.from(`\n[pSpore: spawn error: ${spawnError.message}]\n`, "utf8");
          enqueueArtifact(message);
          stderrSummary.append(message);
        }
        if (stdoutCmd) persistOutput("stdout", stdoutRedactor.push(stdoutCmd.end()));
        if (stderrCmd) persistOutput("stderr", stderrRedactor.push(stderrCmd.end()));
        persistOutput("stdout", stdoutRedactor.flush());
        persistOutput("stderr", stderrRedactor.flush());
        emit("stdout", stdoutDecoder.end());
        emit("stderr", stderrDecoder.end());
        try {
          await writeChain;
          await artifact.sync();
        } finally {
          await artifact.close();
          if (shell.family === "powershell" || shell.family === "node") await rm(commandPath, { force: true });
        }
        const ended = this.#clock();
        resolve({
          processId,
          pid,
          shell: shell.path,
          mode: request.mode,
          exitCode,
          signal,
          durationMs: Math.max(0, ended.getTime() - started.getTime()),
          timedOut,
          aborted,
          outputLimitExceeded,
          stdout: stdoutSummary.toString(),
          stderr: stderrSummary.toString(),
          capturedBytes: mutable.capturedBytes,
          artifactPath,
          artifactSha256: digest.digest("hex"),
        });
      };
      child.once("error", (error) => void finish(null, null, error).catch(reject));
      child.once("close", (code, signal) => void finish(code, signal).catch(reject));
    });
    request.signal?.addEventListener("abort", abort, { once: true });
    if (request.signal?.aborted) abort();
    child.stdin.on("error", () => {
      // The per-write callback handles a closed interpreter input stream.
    });

    const handle: ShellProcessHandle = {
      id: processId,
      pid,
      completion,
      write: async (data, options) => {
        if (mutable.state !== "running" || !child.stdin.writable) {
          throw new Error(`Process ${processId} is not accepting input`);
        }
        const buffer = typeof data === "string" ? Buffer.from(data) : Buffer.from(data);
        if (options?.secret) {
          stdoutRedactor.addSecret(buffer);
          stderrRedactor.addSecret(buffer);
        }
        await new Promise<void>((resolve, reject) => {
          child.stdin.write(buffer, (error) => (error ? reject(error) : resolve()));
        });
      },
      signal: (signal) => {
        aborted = true;
        terminate(signal);
      },
      poll: () => ({
        processId,
        pid,
        state: mutable.state,
        capturedBytes: mutable.capturedBytes,
        startedAt: started.toISOString(),
      }),
    };

    completion.catch(() => undefined);
    return handle;
  }

  async #spawn(
    request: ShellRequest,
    shell: ResolvedShell,
    cwd: string,
    commandPath: string,
  ): Promise<ChildProcessWithoutNullStreams> {
    if (shell.family !== "posix") {
      return spawnWindowsShell(shell, request.command, commandPath, cwd, this.#baseEnv, request.envDelta, request.signal);
    }
    const env: NodeJS.ProcessEnv = { ...this.#baseEnv, ...request.envDelta };
    if (request.mode === "pipe") {
      request.signal?.throwIfAborted();
      const child = spawn(shell.path, ["-l", "-c", request.command], {
        cwd,
        env,
        detached: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
      await once(child, "spawn");
      return child;
    }

    const scriptPath = await this.#scriptPath(true);
    request.signal?.throwIfAborted();
    const bridgeCommand = `${quoteShellWord(process.execPath)} --input-type=commonjs -e ${quoteShellWord(PTY_BRIDGE_SOURCE)}`;
    const child = spawn(scriptPath, ["-qefc", bridgeCommand, "/dev/null"], {
      cwd,
      env: {
        ...env,
        PSPORE_PTY_SHELL: shell.path,
        PSPORE_PTY_COMMAND: request.command,
        PSPORE_PTY_CWD: cwd,
      },
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    await once(child, "spawn");
    return child;
  }

  async #shell(): Promise<ResolvedShell> {
    // Recheck the system interpreters before each Windows request. Fallback
    // must happen at executable discovery, never after execution is attempted.
    if (process.platform === "win32") return this.initialize();
    return this.#resolvedShell ?? this.initialize();
  }

  async #scriptPath(required: true): Promise<string>;
  async #scriptPath(required: false): Promise<string | undefined>;
  async #scriptPath(required: boolean): Promise<string | undefined> {
    if (this.#resolvedScriptPath) return this.#resolvedScriptPath;
    const configured = this.#configuredScriptPath;
    if (configured) {
      this.#resolvedScriptPath = await validateExecutable(configured);
      return this.#resolvedScriptPath;
    }
    const discovered = await findExecutable("script", this.#baseEnv["PATH"]);
    if (discovered) {
      this.#resolvedScriptPath = discovered;
      return discovered;
    }
    if (required) {
      throw new Error("PTY mode requires the util-linux `script` executable");
    }
    return undefined;
  }
}

export function pipeShellSyntaxGuidelines(platform = process.platform): readonly string[] {
  return platform === "win32" ? WINDOWS_PIPE_SYNTAX_GUIDELINES : [];
}

export async function resolveUserShell(options: ResolveShellOptions = {}): Promise<ResolvedShell> {
  const env = options.env ?? process.env;
  if (process.platform === "win32") return resolveWindowsShell(options.configuredShell, env, validateExecutable);
  if (options.configuredShell) {
    return { path: await validateExecutable(options.configuredShell), family: "posix", source: "config" };
  }

  const environmentShell = env["SHELL"];
  if (environmentShell && isAbsolute(environmentShell)) {
    try {
      return { path: await validateExecutable(environmentShell), family: "posix", source: "environment" };
    } catch {
      // Invalid inherited SHELL is ignored; passwd remains authoritative fallback.
    }
  }

  const uid = options.uid ?? userInfo().uid;
  try {
    const passwd = await readFile(options.passwdPath ?? "/etc/passwd", "utf8");
    for (const line of passwd.split("\n")) {
      if (!line || line.startsWith("#")) continue;
      const fields = line.split(":");
      if (Number(fields[2]) !== uid) continue;
      const shell = fields[6];
      if (shell && isAbsolute(shell)) {
        return { path: await validateExecutable(shell), family: "posix", source: "passwd" };
      }
    }
  } catch {
    // Fall through to a known POSIX shell.
  }

  return { path: await validateExecutable("/bin/sh"), family: "posix", source: "fallback" };
}

async function validateExecutable(path: string): Promise<string> {
  if (!isAbsolute(path)) {
    throw new Error(`Executable path must be absolute: ${path}`);
  }
  const canonical = await realpath(path);
  const metadata = await stat(canonical);
  if (!metadata.isFile()) {
    throw new Error(`Executable path is not a file: ${canonical}`);
  }
  await access(canonical, constants.X_OK);
  return canonical;
}

async function findExecutable(name: string, pathValue: string | undefined): Promise<string | undefined> {
  for (const directory of (pathValue ?? "/usr/local/bin:/usr/bin:/bin").split(":")) {
    if (!directory) continue;
    try {
      return await validateExecutable(join(directory, name));
    } catch {
      // Continue to the next PATH entry.
    }
  }
  return undefined;
}

function validateRequest(request: ShellRequest): void {
  if (!request.command.trim() || request.command.includes("\0")) throw new Error("Shell command must be nonempty text without NUL bytes");
  if (!Number.isSafeInteger(request.timeoutMs) || request.timeoutMs < 0) {
    throw new Error("timeoutMs must be a non-negative safe integer");
  }
  if (!Number.isSafeInteger(request.maxOutputBytes) || request.maxOutputBytes <= 0) {
    throw new Error("maxOutputBytes must be a positive safe integer");
  }
  for (const key of Object.keys(request.envDelta ?? {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || /^PSPORE_(?:PTY|SHELL)_/i.test(key)) {
      throw new Error(`Invalid or reserved environment variable name: ${key}`);
    }
  }
}

function killProcessGroup(child: ChildProcessWithoutNullStreams, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // The process already exited.
    }
  }
}

function quoteShellWord(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

class HeadTailBuffer {
  readonly #limit: number;
  #head = Buffer.alloc(0);
  #tail = Buffer.alloc(0);
  #total = 0;

  constructor(limit: number) {
    this.#limit = Math.max(256, limit);
  }

  append(chunk: Buffer): void {
    this.#total += chunk.length;
    if (this.#head.length < this.#limit) {
      const needed = this.#limit - this.#head.length;
      this.#head = Buffer.concat([this.#head, chunk.subarray(0, needed)]);
    }
    this.#tail = Buffer.concat([this.#tail, chunk]);
    if (this.#tail.length > this.#limit) {
      this.#tail = this.#tail.subarray(this.#tail.length - this.#limit);
    }
  }

  toString(): string {
    if (this.#total <= this.#limit) return this.#head.toString("utf8");
    if (this.#total <= this.#limit * 2) {
      const overlap = this.#limit * 2 - this.#total;
      return Buffer.concat([this.#head, this.#tail.subarray(Math.max(0, overlap))]).toString("utf8");
    }
    return `${this.#head.toString("utf8")}\n… ${this.#total - this.#limit * 2} bytes omitted …\n${this.#tail.toString("utf8")}`;
  }
}

class StreamingSecretRedactor {
  static readonly #marker = Buffer.from("[REDACTED]", "utf8");
  #patterns: Buffer[] = [];
  #carry = Buffer.alloc(0);

  addSecret(input: Buffer): void {
    let end = input.length;
    while (end > 0 && (input[end - 1] === 0x0a || input[end - 1] === 0x0d)) end--;
    if (end === 0) return;
    const pattern = Buffer.from(input.subarray(0, end));
    if (!this.#patterns.some((existing) => existing.equals(pattern))) {
      this.#patterns.push(pattern);
      this.#patterns.sort((left, right) => right.length - left.length);
    }
  }

  push(chunk: Buffer): Buffer {
    if (this.#patterns.length === 0) return chunk;
    const combined = Buffer.concat([this.#carry, chunk]);
    const longest = this.#patterns[0]?.length ?? 1;
    const safeBoundary = Math.max(0, combined.length - longest + 1);
    const { output, consumed } = this.#redactUntil(combined, safeBoundary);
    this.#carry = combined.subarray(consumed);
    return output;
  }

  flush(): Buffer {
    const { output } = this.#redactUntil(this.#carry, this.#carry.length, true);
    this.#carry = Buffer.alloc(0);
    this.#patterns = [];
    return output;
  }

  #redactUntil(input: Buffer, boundary: number, flush = false): { output: Buffer; consumed: number } {
    const parts: Buffer[] = [];
    let cursor = 0;
    const target = flush ? input.length : boundary;
    while (cursor < target) {
      const match = this.#nextMatch(input, cursor);
      if (!match || match.index >= target) {
        parts.push(input.subarray(cursor, target));
        cursor = target;
        break;
      }
      if (match.index > cursor) parts.push(input.subarray(cursor, match.index));
      parts.push(StreamingSecretRedactor.#marker);
      cursor = match.index + match.length;
    }
    return { output: Buffer.concat(parts), consumed: cursor };
  }

  #nextMatch(input: Buffer, offset: number): { index: number; length: number } | undefined {
    let best: { index: number; length: number } | undefined;
    for (const pattern of this.#patterns) {
      const index = input.indexOf(pattern, offset);
      if (index === -1) continue;
      if (!best || index < best.index || (index === best.index && pattern.length > best.length)) {
        best = { index, length: pattern.length };
      }
    }
    return best;
  }
}

export function shellDisplayName(path: string): string {
  return basename(path);
}
