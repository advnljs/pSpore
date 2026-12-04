import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, realpath, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import type { PsporePaths } from "../storage/home.js";
import type { SystemServiceLaunchSpec } from "./system-service.js";

export interface WindowsLogonTaskState {
  name: string;
  enabled: boolean;
  wasEnabled: boolean;
  running: boolean;
  lastResult: number;
  matchesLaunch: boolean;
}

type TaskOperation = "status" | "enable" | "start" | "disable" | "stop" | "restore-enabled" | "remove";
const TASK_TIMEOUT_MS = 90_000;
const executeFile = promisify(execFile);
const taskScript = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
  $request = ConvertFrom-Json $env:PSPORE_TASK_REQUEST
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $sid = $identity.User.Value
  $sha = [Security.Cryptography.SHA256]::Create()
  try {
    $digest = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($sid))
  } finally {
    $sha.Dispose()
  }
  $userHash = [BitConverter]::ToString($digest, 0, 6).Replace('-', '').ToLowerInvariant()
  $name = 'pSpore Agent ' + $request.homeHash + '-' + $userHash
  $description = 'pSpore interactive background Agent for home ' + $request.homeHash
  $scheduler = New-Object -ComObject 'Schedule.Service'
  $scheduler.Connect()
  $folder = $scheduler.GetFolder('\')
  $task = $null
  try {
    $task = $folder.GetTask($name)
  } catch {
    # HRESULT_FROM_WIN32(ERROR_FILE_NOT_FOUND) is the only expected absence.
    if ($_.Exception.GetBaseException().HResult -ne -2147024894) { throw }
  }
  $matchesLaunch = $false
  if ($null -ne $task) {
    $definition = $task.Definition
    $account = $definition.Principal.UserId
    if ($account -ne $sid) {
      $account = [Security.Principal.NTAccount]::new($account).Translate([Security.Principal.SecurityIdentifier]).Value
    }
    if ($account -ne $sid -or $definition.RegistrationInfo.Description -cne $description -or
        $definition.Principal.LogonType -ne 3 -or $definition.Principal.RunLevel -ne 0) {
      throw "The scheduled task named $name is not this pSpore home registration"
    }
    if ($definition.Actions.Count -eq 1 -and $definition.Triggers.Count -eq 1) {
      $action = $definition.Actions.Item(1)
      $trigger = $definition.Triggers.Item(1)
      $triggerAccount = if ($trigger.Type -eq 9) { $trigger.UserId } else { '' }
      if ($triggerAccount -and $triggerAccount -ne $sid) {
        $triggerAccount = [Security.Principal.NTAccount]::new($triggerAccount).Translate([Security.Principal.SecurityIdentifier]).Value
      }
      $matchesLaunch = $action.Type -eq 0 -and $action.Path -ieq $request.executable -and
        $action.Arguments -ceq $request.arguments -and $action.WorkingDirectory -ieq $request.workingDirectory -and
        $triggerAccount -eq $sid -and $trigger.Enabled -and !$definition.Settings.Hidden -and
        $definition.Settings.MultipleInstances -eq 2 -and !$definition.Settings.StartWhenAvailable -and
        $definition.Settings.RestartInterval -eq 'PT1M' -and $definition.Settings.RestartCount -eq 3
    }
  }
  function Has-Instance($registered) {
    return $null -ne $registered -and ($registered.State -in (2, 4) -or $registered.GetInstances(0).Count -gt 0)
  }
  $wasEnabled = $null -ne $task -and $task.Enabled
  switch ($request.operation) {
    'status' {}
    'enable' {
      $created = $false
      if ((Has-Instance $task) -and !$matchesLaunch) {
        throw 'Stop the current pSpore task before updating its launch command'
      }
      if (!$matchesLaunch) {
        $definition = $scheduler.NewTask(0)
        $definition.RegistrationInfo.Description = $description
        $definition.Principal.UserId = $sid
        $definition.Principal.LogonType = 3
        $definition.Principal.RunLevel = 0
        # A new task must not start until the local opt-in marker is present.
        $definition.Settings.Enabled = $false
        $definition.Settings.Hidden = $false
        $definition.Settings.AllowDemandStart = $true
        $definition.Settings.DisallowStartIfOnBatteries = $false
        $definition.Settings.StopIfGoingOnBatteries = $false
        $definition.Settings.StartWhenAvailable = $false
        $definition.Settings.ExecutionTimeLimit = 'PT0S'
        $definition.Settings.MultipleInstances = 2
        $definition.Settings.RestartInterval = 'PT1M'
        $definition.Settings.RestartCount = 3
        $trigger = $definition.Triggers.Create(9)
        $trigger.UserId = $sid
        $action = $definition.Actions.Create(0)
        $action.Path = $request.executable
        $action.Arguments = $request.arguments
        $action.WorkingDirectory = $request.workingDirectory
        $flags = if ($null -eq $task) { 2 } else { 4 }
        $task = $folder.RegisterTaskDefinition($name, $definition, $flags, $sid, $null, 3, $null)
        $created = $flags -eq 2
        $matchesLaunch = $true
      }
      try {
        if (![IO.File]::Exists($request.marker)) {
          $marker = [IO.File]::Open($request.marker, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
          $marker.Dispose()
        }
      } catch {
        if ($created) { $folder.DeleteTask($name, 0) }
        throw
      }
      $task.Enabled = $true
      if ($request.runNow -and !(Has-Instance $task)) { [void]$task.Run($null) }
    }
    'start' {
      if ($null -ne $task -and !$matchesLaunch) {
        throw 'This pSpore task launch command changed; run service enable to update it'
      }
      if ($null -ne $task -and $task.Enabled -and !(Has-Instance $task)) {
        [void]$task.Run($null)
      }
    }
    'disable' {
      if ($wasEnabled) {
        # Gather the report before changing the task so a status read cannot
        # fail after disabling it without giving the caller the prior state.
        $disabledStatus = ConvertTo-Json -InputObject @{
          name = $name; enabled = $false; wasEnabled = $true; running = (Has-Instance $task);
          lastResult = $task.LastTaskResult; matchesLaunch = $matchesLaunch
        } -Compress
        $task.Enabled = $false
        [Console]::WriteLine($disabledStatus)
        return
      }
    }
    'stop' {
      if ($null -ne $task -and $task.Enabled) { throw 'Disable the pSpore task before stopping it' }
      if ($null -ne $task) {
        try {
          $task.Stop(0)
        } catch {
          # SCHED_E_TASK_NOT_RUNNING is harmless for an already stopped task.
          if ($_.Exception.GetBaseException().HResult -ne -2147216629) { throw }
        }
        $deadline = [DateTime]::UtcNow.AddSeconds(20)
        while (Has-Instance $task) {
          if ([DateTime]::UtcNow -ge $deadline) { throw 'Task Scheduler did not stop the pSpore task' }
          [Threading.Thread]::Sleep(200)
        }
        if ($request.restoreEnabled) { $task.Enabled = $true }
      }
    }
    'restore-enabled' {
      if ($null -eq $task) { throw 'The pSpore task no longer exists' }
      if (!$task.Enabled) { $task.Enabled = $true }
    }
    'remove' {
      if ($null -ne $task) {
        if ($task.Enabled -or (Has-Instance $task)) { throw 'Stop the pSpore task before removing it' }
        $folder.DeleteTask($name, 0)
        $task = $null
      }
    }
    default { throw 'Unsupported task operation' }
  }
  if ($null -eq $task) {
    [Console]::WriteLine('null')
  } else {
    $current = $folder.GetTask($name)
    $status = @{ name = $name; enabled = $current.Enabled; wasEnabled = $wasEnabled; running = (Has-Instance $current);
                 lastResult = $current.LastTaskResult; matchesLaunch = $matchesLaunch }
    [Console]::WriteLine((ConvertTo-Json -InputObject $status -Compress))
  }
} catch {
  $failure = $_.Exception.GetBaseException()
  [Console]::Error.WriteLine(('0x{0:X8}: {1}' -f $failure.HResult, $failure.Message))
  exit 1
}
`;

/**
 * A per-home opt-in marker avoids invoking Task Scheduler on the normal
 * portable/on-demand path. The scheduler's registered definition is authoritative.
 */
export class WindowsLogonTask {
  readonly #home: string;
  readonly #marker: string;
  readonly #launch: SystemServiceLaunchSpec;

  constructor(paths: PsporePaths, launch: SystemServiceLaunchSpec) {
    this.#home = paths.home;
    this.#marker = paths.logonTask;
    this.#launch = launch;
  }

  async status(): Promise<WindowsLogonTaskState | undefined> {
    return await this.#optedIn() ? this.#operate("status") : undefined;
  }

  async #optedIn(): Promise<boolean> {
    try {
      await lstat(this.#marker);
      return true;
    } catch (error) {
      if (hasCode(error, "ENOENT")) return false;
      throw error;
    }
  }

  async enable(launch: SystemServiceLaunchSpec, options: { runNow?: boolean } = {}): Promise<WindowsLogonTaskState> {
    const state = await this.#operate("enable", launch, options);
    if (!state?.enabled) throw new Error("Task Scheduler did not enable the pSpore login task");
    return state;
  }

  async start(): Promise<WindowsLogonTaskState | undefined> {
    return this.#operate("start");
  }

  async disable(discover = false): Promise<WindowsLogonTaskState | undefined> {
    if (!discover && !(await this.#optedIn())) return undefined;
    return this.#operate("disable");
  }

  async stop(restoreEnabled: boolean): Promise<void> {
    await this.#operate("stop", this.#launch, { restoreEnabled });
  }

  async restoreEnabled(): Promise<void> {
    if (!(await this.#operate("restore-enabled"))?.enabled) throw new Error("Task Scheduler did not restore the enabled pSpore login task");
  }

  async remove(): Promise<void> {
    await this.#operate("remove");
    await unlink(this.#marker).catch((error: unknown) => {
      if (!hasCode(error, "ENOENT")) throw error;
    });
  }

  async #operate(
    operation: TaskOperation,
    launch = this.#launch,
    { restoreEnabled = false, runNow = true }: { restoreEnabled?: boolean; runNow?: boolean } = {},
  ): Promise<WindowsLogonTaskState | undefined> {
    const home = (await realpath(this.#home)).toLowerCase();
    const homeHash = createHash("sha256").update(home).digest("hex").slice(0, 16);
    const values = [launch.executable, launch.workingDirectory, ...launch.args];
    if ((operation === "enable" || operation === "start") &&
        (values.some((value) => /%[^%]+%|\$\(Arg\d+\)|[\r\n\u0000]/iu.test(value)) ||
          Object.keys(launch.environment ?? {}).length > 0)) {
      throw new Error("A pSpore login task requires a direct Node launch without environment substitutions");
    }
    const request = {
      operation,
      restoreEnabled,
      runNow,
      homeHash,
      marker: resolve(this.#marker),
      executable: launch.executable,
      workingDirectory: launch.workingDirectory,
      arguments: [...launch.args, "--scheduled"].map(quoteWindowsArgument).join(" "),
    };
    const powershell = join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    try {
      const { stdout } = await executeFile(powershell, [
        "-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(taskScript, "utf16le").toString("base64"),
      ], {
        env: { ...process.env, PSPORE_TASK_REQUEST: JSON.stringify(request) },
        windowsHide: true,
        timeout: TASK_TIMEOUT_MS,
      });
      const value: unknown = JSON.parse(stdout);
      if (value === null) return undefined;
      if (!isTaskState(value)) throw new Error("Task Scheduler returned an invalid task state");
      return value;
    } catch (error) {
      const stderr: unknown = error instanceof Error ? Reflect.get(error, "stderr") : undefined;
      const code: unknown = error instanceof Error ? Reflect.get(error, "code") : undefined;
      const diagnostic = typeof stderr === "string" && stderr.trim();
      const detail = diagnostic || (code === null ? "Windows PowerShell timed out" : typeof code === "string" ? code : "");
      throw new Error(`Cannot ${operation} the pSpore login task${detail ? `: ${detail}` : ""}`, { cause: error });
    }
  }
}

function quoteWindowsArgument(argument: string): string {
  const escaped = argument.replace(/(\\*)"/g, (_match, slashes: string) => `${slashes}${slashes}\\"`);
  return `"${escaped.replace(/\\+$/, (slashes) => slashes.repeat(2))}"`;
}

function isTaskState(value: unknown): value is WindowsLogonTaskState {
  return value !== null && typeof value === "object" &&
    typeof Reflect.get(value, "name") === "string" &&
    typeof Reflect.get(value, "enabled") === "boolean" &&
    typeof Reflect.get(value, "wasEnabled") === "boolean" &&
    typeof Reflect.get(value, "running") === "boolean" &&
    typeof Reflect.get(value, "lastResult") === "number" &&
    typeof Reflect.get(value, "matchesLaunch") === "boolean";
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}
