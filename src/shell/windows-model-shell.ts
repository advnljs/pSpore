import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import type { ShellResult } from "./shell-service.js";
import { windowsProcessQuery } from "./windows-process-query.js";
import { windowsScriptCall } from "./windows-script.js";
import type { WindowsHostInterpreter } from "./windows-shell.js";

const interpreterName = "`?(powershell(?:\\.exe)?|pwsh(?:\\.exe)?|cmd(?:\\.exe)?|command prompt)`?";
const politeRequest = "(?:请(?:你)?\\s*)?(?:帮我\\s*)?(?:明确\\s*)?";
const chooseInterpreter = new RegExp(
  `^(?:(?:please\\s+)?(?:use|run (?:this |the )?(?:command |script )?(?:in|with))\\s+|${politeRequest}(?:使用|用)\\s*)${interpreterName}(?=$|[\\s:：,，。!！]|\\.(?:\\s|$)|[\\p{Script=Han}])`,
  "iu",
);
const runInInterpreter = new RegExp(`^${politeRequest}在\\s*${interpreterName}\\s*(?:中|里)?\\s*(?:运行|执行)`, "iu");

/** Inspect only the original text of an interactive request, before prompt expansions. */
export function explicitlyRequestedWindowsInterpreter(input: string): WindowsHostInterpreter | undefined {
  const text = input.trimStart();
  const name = (chooseInterpreter.exec(text) ?? runInInterpreter.exec(text))?.[1]?.toLowerCase();
  if (name?.startsWith("pwsh")) return "pwsh";
  if (name?.startsWith("powershell")) return "powershell";
  if (name?.startsWith("cmd") || name === "command prompt") return "cmd";
  return undefined;
}

const ordinaryFileCommand = /(?:^|[\s;|(&{])Get-(?:ChildItem|Item|Content)(?=$|[\s;|)&}])/iu;
const systemCommand = /^(?:Get-Service|Get-CimClass|Get-CimInstance|Get-WmiObject|Get-WinEvent|Get-ComputerInfo|Get-AuthenticodeSignature)(?=$|\s)/iu;
const nativeCommand = /^(?:reg(?:\.exe)?\s+(?:query|add|delete|copy|export|import)|sc\.exe\s+(?:query|queryex|qc)|schtasks(?:\.exe)?\s+\/query|systeminfo(?:\.exe)?)(?=$|\s)/iu;
const registryCommand = /^(?:\(\s*)?(?:Get-ChildItem|(?:Get|New|Set|Remove|Clear)-Item(?:Property(?:Value)?)?)\s+(?:(?:-LiteralPath|-Path)\s+)?['"]?(?:HK(?:LM|CU|CR|U|CC):|(?:Microsoft\.PowerShell\.Core\\)?Registry::HKEY_[A-Z_]+)\\/iu;
const comActivation = /^(?:\$[a-z_]\w*\s*=\s*)?New-Object\s+-ComObject\s+['"]?([a-z][\w.-]*)(?=$|['"\s;])/iu;
const automationObjects = new Set([
  "excel.application", "word.application", "powerpoint.application", "outlook.application", "schedule.service",
  // WPS Office registers its own writer, spreadsheet and presentation servers.
  "kwps.application", "wps.application", "ket.application", "et.application", "kwpp.application", "wpp.application",
]);
const shortcutRead = /^(?:\(New-Object\s+-ComObject\s+['"]?WScript\.Shell['"]?\)|\$([a-z_]\w*)\s*=\s*New-Object\s+-ComObject\s+['"]?WScript\.Shell['"]?\s*;\s*\$\1)\.CreateShortcut\(\s*['"][^'"\r\n]+\.lnk['"]\s*\)\.TargetPath$/iu;
const windowsFolderQuery = /^\[Environment\]::GetFolderPath\(\s*['"](?:Startup|DesktopDirectory)['"]\s*\)$/iu;
const commandBoundary = String.raw`[ \t]*(?:;|\r?\n)\s*`;
const psporeShortcutWrite = new RegExp([
  String.raw`^\$([a-z_]\w*)\s*=\s*\(New-Object\s+-ComObject\s+['"]?WScript\.Shell['"]?\)\.CreateShortcut\(\s*'[a-z]:\\(?:[^'\r\n]|'')+\.lnk'\s*\)`,
  String.raw`\$\1\.TargetPath\s*=\s*'[a-z]:\\(?:(?:[^'\r\n]|'')*\\)?pSpore\.exe'`,
  String.raw`\$\1\.WorkingDirectory\s*=\s*'[a-z]:\\(?:[^'\r\n]|'')*'`,
  String.raw`\$\1\.Save\(\)\s*;?$`,
].join(commandBoundary), "iu");

/** A small set of recognizable OS operations so ordinary model work stays in Node. */
function windowsOperation(command: string): "host-shell" | "powershell" | undefined {
  const source = command.trim();
  if (registryCommand.test(source)) {
    // The first operation is the Registry provider. Split later file work into Node.
    const remainder = source.replace(/^[^;|\r\n]+/u, "");
    return ordinaryFileCommand.test(remainder) ? undefined : "powershell";
  }
  if (windowsFolderQuery.test(source) || psporeShortcutWrite.test(source)) return "powershell";
  if (ordinaryFileCommand.test(source)) return undefined;
  if (nativeCommand.test(source)) return "host-shell";
  if (systemCommand.test(source)) return "powershell";
  if (shortcutRead.test(source)) return "powershell";
  const progId = comActivation.exec(source)?.[1]?.toLowerCase();
  if (progId && automationObjects.has(progId)) return "powershell";
  return undefined;
}

/** Names the layer that refused, so the model can tell it apart from approval, Windows or the script itself. */
const PREFLIGHT = "pSpore preflight refused the call before approval or launch:";

interface WindowsModelShellPlan {
  readonly interpreter: "node" | "host-shell" | WindowsHostInterpreter;
  readonly command?: string;
}

export function planWindowsModelShell(
  input: Readonly<Record<string, unknown>>,
  currentUserInput?: string,
): WindowsModelShellPlan {
  const host = input["interpreter"] === "host-shell";
  let script: ReturnType<typeof windowsScriptCall>;
  try {
    script = windowsScriptCall(input);
  } catch (error) {
    throw new Error(`${PREFLIGHT} ${error instanceof Error ? error.message : String(error)}`);
  }
  if (script && !host) throw new Error(`${PREFLIGHT} a script runs with interpreter host-shell and a fallbackReason naming the Windows capability it needs.`);
  if (script && input["command"] !== undefined) throw new Error(`${PREFLIGHT} pass either command or script, not both.`);
  if (!script && typeof input["command"] !== "string") throw new Error(`${PREFLIGHT} shell needs a command, or a script with interpreter host-shell.`);
  if (host) {
    const reason = input["fallbackReason"];
    if (typeof reason !== "string" || !reason.trim()) {
      throw new Error("host-shell requires fallbackReason. Use the built-in tools or pass JavaScript to Node for ordinary work.");
    }
    const requested = currentUserInput === undefined ? undefined : explicitlyRequestedWindowsInterpreter(currentUserInput);
    if (script) {
      // The file decides the interpreter; only PowerShell 7 is a choice the user can make for a .ps1.
      return { interpreter: script.interpreter === "powershell" && requested === "pwsh" ? "pwsh" : script.interpreter, command: script.command };
    }
    if (requested) return { interpreter: requested };
  }
  const command = input["command"];
  if (input["interpreter"] !== "node" && typeof command === "string") {
    const processQuery = windowsProcessQuery(command);
    if (processQuery) return processQuery;
  }
  if (!host) return { interpreter: "node" };
  const fallback = typeof command === "string" ? windowsOperation(command) : undefined;
  if (fallback) return { interpreter: fallback };
  throw new Error(`${PREFLIGHT} this host-shell command is not a recognized Windows operation. `
    + "Use list/read/document/search/edit or pass JavaScript directly to Node for listing, sorting, reading bytes and file metadata. "
    + "For example: import { readdir } from 'node:fs/promises'; console.log(await readdir(process.cwd())); "
    + "For process memory use Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 10 Name,Id,WorkingSet64 as a standalone query. "
    + "Use a separate host-shell call for a Windows Registry, service, system information, Authenticode signature, a pSpore shortcut, or another supported COM operation, or when the current user directly requests an interpreter. "
    + "For a step that needs a Windows capability Node lacks, run an existing local .ps1, .bat or .cmd file with script and args.");
}

export function windowsModelShell(input: Readonly<Record<string, unknown>>,
  currentUserInput?: string): WindowsModelShellPlan["interpreter"] {
  return planWindowsModelShell(input, currentUserInput).interpreter;
}

export function windowsNodeCommandHint(command: string, result: ShellResult): string | undefined {
  if (result.exitCode !== 1 || result.signal !== null || result.aborted || result.timedOut || result.outputLimitExceeded) {
    return undefined;
  }
  if (!ordinaryFileCommand.test(command) && !/^cd[ \t]+[^\r\n]+&&/u.test(command.trimStart())) return undefined;
  const source = pathToFileURL(join(dirname(result.artifactPath), "command.mjs")).href;
  // The entry URL and compiler frame distinguish parse failures from a SyntaxError thrown while running JavaScript.
  if (!result.stderr.startsWith(source + ":")
    || !/\r?\nSyntaxError:[^\r\n]*\r?\n\s+at compileSourceTextModule \(node:internal\/modules\/esm\/utils:/u.test(result.stderr)) {
    return undefined;
  }
  return "Use list with path set to the target directory. Sort entries by sizeBytes if needed. "
    + "For custom processing, set shell.cwd to that directory and pass JavaScript as shell.command: "
    + "import { readdir } from 'node:fs/promises'; console.log(await readdir(process.cwd()));";
}
