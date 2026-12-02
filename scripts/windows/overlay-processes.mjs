import { execFile } from "node:child_process";
import { access, readFile, realpath } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { isAbsolute, join, win32 } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const runFile = promisify(execFile);
const samePath = (a, b) => typeof a === "string" && win32.normalize(a).toLowerCase() === win32.normalize(b).toLowerCase();

function parseCommandLine(command) {
  if (typeof command !== "string") return [];
  const args = [];
  let current = "", quoted = false, argument = false;
  for (let i = 0; i < command.length; i++) {
    const char = command[i];
    if (!quoted && /[ \t]/u.test(char)) {
      if (argument) args.push(current);
      current = "";
      argument = false;
      continue;
    }
    argument = true;
    if (char === "\\") {
      let count = 1;
      while (command[i + count] === "\\") count++;
      i += count - 1;
      if (command[i + 1] !== '"') {
        current += "\\".repeat(count);
        continue;
      }
      current += "\\".repeat(count >> 1);
      if (count % 2) {
        current += command[++i];
        continue;
      }
      i++;
    } else if (char !== '"') {
      current += char;
      continue;
    }
    if (quoted && command[i + 1] === '"') current += command[++i];
    else quoted = !quoted;
  }
  if (argument) args.push(current);
  return quoted ? [] : args;
}

function option(args, name) {
  const index = args.findIndex(arg => arg === name || arg.startsWith(name + "="));
  if (index === -1) return undefined;
  return args[index] === name ? (args[index + 1] ?? "") : args[index].slice(name.length + 1);
}

// The process names limit the inventory query. Classification requires a
// full executable path. A bundled Node process only qualifies as an Agent
// with the portable CLI, explicit home, and the background daemon invocation.
export function classifyOverlayProcesses(target, inventory, { excludePid = process.pid, sessionId, ownerSid } = {}) {
  const desktopPath = win32.join(target, "pSpore.exe");
  const nodePath = win32.join(target, "resources", "node", "node.exe");
  const cliPath = win32.join(target, "resources", "app", "dist", "cli", "main.js");
  const result = { gui: [], agents: [], blockers: [] };
  for (const item of inventory) {
    if (item.pid === excludePid) continue;
    const desktop = samePath(item.path, desktopPath);
    if (!desktop && !samePath(item.path, nodePath)) continue;
    const base = { pid: item.pid, path: item.path, creationTime: item.creationTime, sessionId: item.sessionId };
    const command = parseCommandLine(item.commandLine);
    const args = command.slice(1);
    if (item.sessionId !== sessionId || item.ownerSid !== ownerSid) {
      result.blockers.push({ ...base, kind: "other-session", detail: "Ask the user in the other Windows login session to quit pSpore and retry." });
    } else if (!/^[1-9]\d*$/u.test(item.creationTime ?? "")) {
      result.blockers.push({ ...base, kind: "unknown", detail: "Windows did not report the process creation time." });
    } else if (desktop && command.length === 0) {
      result.blockers.push({ ...base, kind: "unknown", detail: "Windows did not report the desktop launch arguments." });
    } else if (desktop) {
      const userDataDir = option(args, "--user-data-dir");
      result.gui.push({ ...base, kind: "desktop", child: args.some(arg => arg.startsWith("--type=")), userDataDir });
    } else if (samePath(args[0], cliPath) && args[1] === "--home" && win32.isAbsolute(args[2] ?? "")
        && args[3] === "daemon" && (args.length === 4 || (args.length === 5 && args[4] === "--scheduled"))) {
      result.agents.push({ ...base, kind: "agent", home: args[2] });
    } else {
      result.blockers.push({ ...base, kind: "terminal", detail: "Close the terminal or CLI for this installation and retry." });
    }
  }
  return result;
}

async function powershell(script, variables, timeout) {
  const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "PSMODULEPATH"));
  const executable = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const source = "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);\n" + script;
  const { stdout } = await runFile(executable, ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(source, "utf16le").toString("base64")], {
    env: { ...environment, ...variables }, windowsHide: true, timeout, maxBuffer: 2 ** 20,
  });
  return JSON.parse(stdout);
}

const inventoryScript = String.raw`
$gui = Join-Path $env:PSPORE_OVERLAY_TARGET 'pSpore.exe'
$node = Join-Path $env:PSPORE_OVERLAY_TARGET 'resources\node\node.exe'
$rows = @(Get-CimInstance Win32_Process -Filter "Name = 'pSpore.exe' OR Name = 'node.exe'" | ForEach-Object {
  $item = $_
  if ($item.ExecutablePath -eq $gui -or $item.ExecutablePath -eq $node) {
    $creation = $null
    $owner = $null
    try {
      $native = [Diagnostics.Process]::GetProcessById([int]$item.ProcessId)
      if ($native.MainModule.FileName -eq $item.ExecutablePath -and
          [Math]::Abs(($native.StartTime - $item.CreationDate).TotalMilliseconds) -lt 1) {
        $creation = [string]$native.StartTime.ToFileTimeUtc()
      }
    } catch [ArgumentException] { return } catch {}
    try { $owner = (Invoke-CimMethod -InputObject $item -MethodName GetOwnerSid).Sid } catch {}
    [pscustomobject]@{pid=[int]$item.ProcessId; path=$item.ExecutablePath; creationTime=$creation;
      commandLine=$item.CommandLine; sessionId=$item.SessionId; ownerSid=$owner}
  }
})
@{processes=$rows; sessionId=[Diagnostics.Process]::GetCurrentProcess().SessionId;
  ownerSid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value} | ConvertTo-Json -Depth 4 -Compress
`;

async function queryProcesses(target, excludePid) {
  if (process.platform !== "win32") throw new Error("Checking a Windows installation requires Windows.");
  const { processes, sessionId, ownerSid } = await powershell(inventoryScript, { PSPORE_OVERLAY_TARGET: target }, 30_000);
  if (!Array.isArray(processes) || !Number.isInteger(sessionId) || typeof ownerSid !== "string") {
    throw new Error("Windows returned an invalid process inventory.");
  }
  return classifyOverlayProcesses(target, processes, { excludePid, sessionId, ownerSid });
}

export async function inspectOverlayProcesses(target, { excludePid = process.pid } = {}) {
  return queryProcesses(await realpath(target), excludePid);
}

const restartManagerScript = String.raw`
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

public static class OverlayRestartManager {
    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessIdentity {
        internal int Pid;
        internal uint TimeLow, TimeHigh;
        internal bool Matches(ProcessIdentity other) {
            return Pid == other.Pid && TimeLow == other.TimeLow && TimeHigh == other.TimeHigh;
        }
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct ProcessInfo {
        internal ProcessIdentity Process;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] internal string AppName;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] internal string ServiceName;
        internal uint AppType, AppStatus, SessionId;
        [MarshalAs(UnmanagedType.Bool)] internal bool Restartable;
    }

    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
    private static extern int RmStartSession(out uint session, uint flags, StringBuilder key);
    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
    private static extern int RmRegisterResources(uint session, uint files, string[] filenames, uint apps,
        ProcessIdentity[] processes, uint services, string[] serviceNames);
    [DllImport("rstrtmgr.dll")]
    private static extern int RmGetList(uint session, out uint needed, ref uint count, [In, Out] ProcessInfo[] entries, ref uint reboot);
    [DllImport("rstrtmgr.dll")]
    private static extern int RmShutdown(uint session, uint flags, IntPtr callback);
    [DllImport("rstrtmgr.dll")]
    private static extern int RmEndSession(uint session);

    private static string CloseWindow(Process process, string detail) {
        if (process.HasExited || process.CloseMainWindow()) return "";
        return detail + " Quit the desktop from the tray and retry.";
    }

    public static string RequestExit(int pid, long start, string executable) {
        using (var process = Process.GetProcessById(pid)) {
            if (!String.Equals(process.MainModule.FileName, executable, StringComparison.OrdinalIgnoreCase)
                || process.StartTime.ToFileTimeUtc() != start)
                return "Process identity changed before shutdown.";
            using (var updater = Process.GetCurrentProcess()) {
                if (process.SessionId != updater.SessionId)
                    return "Close the application in its original Windows session.";
            }

            uint session;
            int code = RmStartSession(out session, 0, new StringBuilder(33));
            if (code != 0) return CloseWindow(process, "Restart Manager could not start (" + code + ").");
            try {
                var match = new ProcessIdentity { Pid = pid, TimeLow = (uint)start, TimeHigh = (uint)(start >> 32) };
                code = RmRegisterResources(session, 0, null, 1, new [] { match }, 0, null);
                if (code != 0) return CloseWindow(process, "Restart Manager could not register the selected process (" + code + ").");

                uint count = 0, needed, reboot = 0;
                code = RmGetList(session, out needed, ref count, null, ref reboot);
                if (code == 0 && needed == 0) return CloseWindow(process, "No matching application was available in Restart Manager.");
                if (code != 234 || needed != 1) return CloseWindow(process, "Restart Manager found an unexpected shutdown scope (" + code + ").");
                var list = new ProcessInfo[1];
                count = 1;
                code = RmGetList(session, out needed, ref count, list, ref reboot);
                if (code != 0 || count != 1 || !list[0].Process.Matches(match) || !String.IsNullOrEmpty(list[0].ServiceName))
                    return CloseWindow(process, "Restart Manager did not verify the selected application.");
                code = RmShutdown(session, 0, IntPtr.Zero);
                return code == 0 ? "" : CloseWindow(process, "Normal shutdown was not completed (Restart Manager " + code + ").");
            } finally {
                RmEndSession(session);
            }
        }
    }
}
'@
$item = ConvertFrom-Json $env:PSPORE_OVERLAY_PROCESS
try {
  $message = [OverlayRestartManager]::RequestExit([int]$item.pid, [long]$item.creationTime, [string]$item.path)
} catch [ArgumentException] { $message = '' }
@{detail=$message} | ConvertTo-Json -Compress
`;

async function closeDesktop(processInfo, modern, timeout) {
  if (modern && (processInfo.userDataDir === undefined || win32.isAbsolute(processInfo.userDataDir))) {
    const args = ["--quit-for-upgrade=" + processInfo.pid];
    if (processInfo.userDataDir !== undefined) args.push("--user-data-dir=" + processInfo.userDataDir);
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "ELECTRON_RUN_AS_NODE"));
    await runFile(processInfo.path, args, { env, windowsHide: true, timeout });
    return "";
  }
  const result = await powershell(restartManagerScript, { PSPORE_OVERLAY_PROCESS: JSON.stringify(processInfo) }, timeout);
  return result.detail;
}

const processIdentityScript = String.raw`
$item = ConvertFrom-Json $env:PSPORE_OVERLAY_PROCESS
try {
  $native = [Diagnostics.Process]::GetProcessById([int]$item.pid)
  $same = $native.MainModule.FileName -eq $item.path -and ([string]$native.StartTime.ToFileTimeUtc()) -eq $item.creationTime -and
    $native.SessionId -eq [Diagnostics.Process]::GetCurrentProcess().SessionId
} catch [ArgumentException] { $same = $false }
@{matches=$same} | ConvertTo-Json -Compress
`;

export function matchesOverlayAgentEndpoint(agent, endpoint, socketPath, expectedInstance) {
  return endpoint?.version === 1 && endpoint.pid === agent.pid && typeof endpoint.instanceId === "string"
    && samePath(endpoint.socket, socketPath) && (expectedInstance === undefined || endpoint.instanceId === expectedInstance);
}

async function stopAgent(agent, timeout, verifiedPayload) {
  const deadline = Date.now() + timeout;
  const { matches } = await powershell(processIdentityScript, { PSPORE_OVERLAY_PROCESS: JSON.stringify(agent) }, Math.min(timeout, 15_000));
  if (!matches) return "The selected Agent process changed before shutdown.";
  const run = join(await realpath(agent.home), "run");
  const endpointPath = join(run, "endpoint.json");
  const socketPath = join(run, "daemon.transport.json");
  const readEndpoint = async () => JSON.parse(await readFile(endpointPath, "utf8"));
  const endpoint = await readEndpoint();
  if (!matchesOverlayAgentEndpoint(agent, endpoint, socketPath)) {
    return "The Agent endpoint changed or belongs to another installation.";
  }
  // Load the protocol implementation from the validated update payload.
  const moduleUrl = pathToFileURL(join(verifiedPayload, "resources", "app", "dist", "protocol", "client.js"));
  const { ProtocolClient } = await import(moduleUrl.href);
  const remaining = deadline - Date.now();
  if (remaining <= 0) return "Timed out verifying the selected Agent before shutdown.";
  const client = new ProtocolClient({
    socketPath, clientId: "windows-overlay-" + randomUUID(), connectTimeoutMs: Math.min(5000, remaining),
  });
  const limit = new AbortController();
  try {
    return await Promise.race([
      delay(remaining, "Timed out waiting for the selected Agent to respond.", { signal: limit.signal }),
      (async () => {
        const { instanceId, snapshot } = await client.connect();
        const latest = await readEndpoint();
        if (endpoint.instanceId !== instanceId || !matchesOverlayAgentEndpoint(agent, latest, socketPath, instanceId)) {
          return "The Agent restarted or was replaced before shutdown.";
        }
        if (limit.signal.aborted) return "The shutdown request timed out.";
        if (snapshot.daemon.phase !== "draining") await client.command("daemon.shutdown", {});
        return "";
      })(),
    ]);
  } finally {
    limit.abort();
    await client.close();
  }
}

const listProcesses = ({ gui, agents, blockers }) => [...gui, ...agents, ...blockers];
const identity = processInfo => processInfo.pid + ":" + processInfo.creationTime;
const isPresent = pid => {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === "ESRCH") return false; return true; }
};

export async function closeOverlayProcesses(target, { excludePid = process.pid, timeoutMs = 45_000, onProgress, verifiedPayload } = {}) {
  if (typeof verifiedPayload !== "string" || !isAbsolute(verifiedPayload)) {
    throw new Error("A verified upgrade payload is required before closing the selected installation.");
  }
  target = await realpath(target);
  const initial = await queryProcesses(target, excludePid);
  const previous = listProcesses(initial);
  if (initial.blockers.length > 0) {
    return { closed: [], remaining: previous.map(entry => ({
      ...entry, detail: entry.detail ?? "Resolve the reported terminal or Windows login session before closing this process.",
    })) };
  }
  const deadline = Date.now() + timeoutMs;
  const remainingTime = () => Math.max(1, deadline - Date.now());
  const outcomes = new Map();
  const modern = await access(join(target, "resources", "app", "dist", "desktop", "upgrade-quit.js"))
    .then(() => true, error => { if (error.code === "ENOENT") return false; throw error; });

  const mainWindows = initial.gui.filter(item => !item.child);
  const close = async (entry, action) => {
    if (Date.now() >= deadline) return;
    try {
      outcomes.set(identity(entry), await action(entry, remainingTime()));
    } catch {
      outcomes.set(identity(entry), entry.kind === "agent"
        ? "The selected Agent did not accept an authenticated shutdown. Stop it from its installation and retry."
        : "The selected desktop did not exit. Quit it from the tray and retry.");
    }
    onProgress?.({ completed: outcomes.size, total: mainWindows.length + initial.agents.length, path: entry.path });
  };
  for (const entry of mainWindows) {
    await close(entry, (item, timeout) => closeDesktop(item, modern, timeout));
  }
  const guiWait = Math.min(deadline, Date.now() + 4_000);
  while (Date.now() < guiWait && initial.gui.some(entry => isPresent(entry.pid))) await delay(150);
  if (initial.gui.some(entry => isPresent(entry.pid))) {
    for (const entry of initial.agents) outcomes.set(identity(entry), "Quit the selected desktop before stopping its Agent.");
  } else {
    for (const entry of initial.agents) await close(entry, (item, timeout) => stopAgent(item, timeout, verifiedPayload));
  }
  const attempted = previous.filter(entry => outcomes.get(identity(entry)) === "" || entry.child);
  while (Date.now() < deadline && attempted.some(entry => isPresent(entry.pid))) {
    await delay(Math.min(250, remainingTime()));
  }
  const after = listProcesses(await queryProcesses(target, excludePid));
  const afterIds = new Set(after.map(identity));
  const remaining = after.map(entry => ({
    ...entry, detail: entry.detail || outcomes.get(identity(entry)) || (entry.kind === "agent"
      ? "The selected Agent is still running."
      : "The selected desktop is still running. Quit it from the tray and retry."),
  }));
  const closed = previous.filter(entry => !afterIds.has(identity(entry)));
  return { closed, remaining };
}
