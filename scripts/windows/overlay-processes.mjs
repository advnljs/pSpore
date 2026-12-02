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
    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool TerminateProcess(IntPtr process, uint exitCode);
    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetProcessTimes(IntPtr process, out long start,
        out long exit, out long kernel, out long user);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder executable, ref int length);

    private static string CloseWindow(Process process, string detail) {
        if (process.HasExited || process.CloseMainWindow()) return "";
        return detail + " Quit the desktop from the tray and retry.";
    }

    public static string RequestExit(int pid, long start, string executable, bool force) {
        using (var process = Process.GetProcessById(pid)) {
            if (!String.Equals(process.MainModule.FileName, executable, StringComparison.OrdinalIgnoreCase)
                || process.StartTime.ToFileTimeUtc() != start)
                return "Process identity changed before shutdown.";
            using (var updater = Process.GetCurrentProcess()) {
                if (process.SessionId != updater.SessionId)
                    return "Close the application in its original Windows session.";
            }
            if (force) {
                // Act on the verified Windows process handle. Never close a process tree.
                IntPtr handle = process.Handle;
                long started, exited, kernel, user;
                var image = new StringBuilder(32768);
                int length = image.Capacity;
                if (!GetProcessTimes(handle, out started, out exited, out kernel, out user) || started != start
                    || !QueryFullProcessImageName(handle, 0, image, ref length)
                    || !String.Equals(image.ToString(), executable, StringComparison.OrdinalIgnoreCase))
                    return "Process identity changed before the confirmed shutdown.";
                return TerminateProcess(handle, 1) ? "" : "The selected desktop could not be closed (" + Marshal.GetLastWin32Error() + ").";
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
$force = $env:PSPORE_FORCE_LEGACY_DESKTOP -eq '1'
if ($force) {
  $native = Get-CimInstance Win32_Process -Filter ("ProcessId = " + [int]$item.pid)
  $owner = if ($native) { (Invoke-CimMethod -InputObject $native -MethodName GetOwnerSid).Sid }
  if (!$native -or $native.ExecutablePath -ne $item.path -or $native.SessionId -ne [Diagnostics.Process]::GetCurrentProcess().SessionId -or
      $owner -ne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) {
    @{detail='The selected desktop changed. Retry a normal shutdown before confirming again.'} | ConvertTo-Json -Compress
    return
  }
}
try {
  $message = [OverlayRestartManager]::RequestExit([int]$item.pid, [long]$item.creationTime, [string]$item.path, $force)
} catch [ArgumentException] { $message = '' }
@{detail=$message} | ConvertTo-Json -Compress
`;

async function closeDesktop(processInfo, modern, force, timeout) {
  if (modern && (processInfo.userDataDir === undefined || win32.isAbsolute(processInfo.userDataDir))) {
    const args = ["--quit-for-upgrade=" + processInfo.pid];
    if (processInfo.userDataDir !== undefined) args.push("--user-data-dir=" + processInfo.userDataDir);
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "ELECTRON_RUN_AS_NODE"));
    await runFile(processInfo.path, args, { env, windowsHide: true, timeout });
    return "";
  }
  const result = await powershell(restartManagerScript, {
    PSPORE_OVERLAY_PROCESS: JSON.stringify(processInfo), PSPORE_FORCE_LEGACY_DESKTOP: force ? "1" : "0",
  }, timeout);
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
  const [{ ProtocolClient }, { localConnectTimeoutMs }] = await Promise.all([
    import(moduleUrl.href), import(new URL("../platform/local-transport.js", moduleUrl).href),
  ]);
  const remaining = deadline - Date.now();
  if (remaining <= 0) return "Timed out verifying the selected Agent before shutdown.";
  const client = new ProtocolClient({
    socketPath, clientId: "windows-overlay-" + randomUUID(),
    connectTimeoutMs: Math.min(localConnectTimeoutMs ?? remaining, remaining),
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
export function matchesLegacyDesktopConfirmation(mainWindows, confirmed) {
  return mainWindows.length > 0 && Array.isArray(confirmed) && confirmed.length > 0
    && confirmed.every(key => typeof key === "string" && /^[1-9]\d*:[1-9]\d*$/u.test(key))
    && mainWindows.every(entry => confirmed.includes(identity(entry)));
}

const isPresent = pid => {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === "ESRCH") return false; return true; }
};

export async function closeOverlayProcesses(target, {
  excludePid = process.pid, timeoutMs = 120_000, onProgress, verifiedPayload, forceLegacyDesktop = false, confirmedLegacyProcesses,
} = {}) {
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
  const confirmed = forceLegacyDesktop === true;
  if (confirmed && (modern || !matchesLegacyDesktopConfirmation(mainWindows, confirmedLegacyProcesses))) {
    return { closed: [], remaining: previous.map(entry => ({
      ...entry, detail: "The selected desktop changed. Retry a normal shutdown before confirming again.",
    })) };
  }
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
    await close(entry, (item, timeout) => closeDesktop(item, modern, confirmed, timeout));
  }
  const guiWait = Math.min(deadline, Date.now() + 10_000);
  while (Date.now() < guiWait && initial.gui.some(entry => isPresent(entry.pid))) await delay(150);
  if (initial.gui.some(entry => isPresent(entry.pid))) {
    for (const entry of initial.agents) outcomes.set(identity(entry), "Quit the selected desktop before stopping its Agent.");
  } else {
    for (const entry of initial.agents) await close(entry, (item, timeout) => stopAgent(item, timeout, verifiedPayload));
  }
  const attempted = initial.agents.filter(entry => outcomes.get(identity(entry)) === "");
  while (Date.now() < deadline && attempted.some(entry => isPresent(entry.pid))) {
    await delay(Math.min(250, remainingTime()));
  }
  const after = listProcesses(await queryProcesses(target, excludePid));
  const afterIds = new Set(after.map(identity));
  const legacyCandidates = new Set(!modern && !confirmed ? mainWindows.filter(item => outcomes.has(identity(item))).map(identity) : []);
  const remaining = after.map(entry => ({
    ...entry, detail: entry.detail || outcomes.get(identity(entry)) || (entry.kind === "agent"
      ? "The selected Agent is still running."
      : "The selected desktop is still running. Quit it from the tray and retry."),
    ...(entry.kind === "desktop" && !entry.child && legacyCandidates.has(identity(entry)) ? { canForceLegacyDesktop: true } : {}),
  }));
  const closed = previous.filter(entry => !afterIds.has(identity(entry)));
  return { closed, remaining };
}
