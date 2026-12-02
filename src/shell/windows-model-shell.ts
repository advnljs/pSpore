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
const systemCommand = /^(?:Get-Service|Get-CimClass|Get-CimInstance|Get-WmiObject|Get-WinEvent|Get-ComputerInfo)(?=$|\s)/iu;
const nativeCommand = /^(?:reg(?:\.exe)?\s+(?:query|add|delete|copy|export|import)|sc\.exe\s+(?:query|queryex|qc)|schtasks(?:\.exe)?\s+\/query|systeminfo(?:\.exe)?)(?=$|\s)/iu;
const registryCommand = /^(?:\(\s*)?(?:Get-ChildItem|(?:Get|New|Set|Remove|Clear)-Item(?:Property(?:Value)?)?)\s+(?:(?:-LiteralPath|-Path)\s+)?['"]?(?:HK(?:LM|CU|CR|U|CC):|(?:Microsoft\.PowerShell\.Core\\)?Registry::HKEY_[A-Z_]+)\\/iu;
const comActivation = /^(?:\$[a-z_]\w*\s*=\s*)?New-Object\s+-ComObject\s+['"]?([a-z][\w.-]*)(?=$|['"\s;])/iu;
const automationObjects = new Set(["excel.application", "word.application", "powerpoint.application", "outlook.application", "schedule.service"]);
const shortcutRead = /^(?:\(New-Object\s+-ComObject\s+['"]?WScript\.Shell['"]?\)|\$([a-z_]\w*)\s*=\s*New-Object\s+-ComObject\s+['"]?WScript\.Shell['"]?\s*;\s*\$\1)\.CreateShortcut\(\s*['"][^'"\r\n]+\.lnk['"]\s*\)\.TargetPath$/iu;

/** A small set of recognizable OS operations so ordinary model work stays in Node. */
function windowsOperation(command: string): "host-shell" | "powershell" | undefined {
  const source = command.trim();
  if (registryCommand.test(source)) {
    // The first operation is the Registry provider. Split later file work into Node.
    const remainder = source.replace(/^[^;|\r\n]+/u, "");
    return ordinaryFileCommand.test(remainder) ? undefined : "powershell";
  }
  if (ordinaryFileCommand.test(source)) return undefined;
  if (nativeCommand.test(source)) return "host-shell";
  if (systemCommand.test(source)) return "powershell";
  if (shortcutRead.test(source)) return "powershell";
  const progId = comActivation.exec(source)?.[1]?.toLowerCase();
  if (progId && automationObjects.has(progId)) return "powershell";
  return undefined;
}

export function windowsModelShell(input: Readonly<Record<string, unknown>>,
  currentUserInput?: string): "node" | "host-shell" | WindowsHostInterpreter {
  if (input["interpreter"] !== "host-shell") return "node";
  const reason = input["fallbackReason"];
  if (typeof reason !== "string" || !reason.trim()) {
    throw new Error("host-shell requires fallbackReason. Use the built-in tools or pass JavaScript to Node for ordinary work.");
  }
  const requested = currentUserInput === undefined ? undefined : explicitlyRequestedWindowsInterpreter(currentUserInput);
  if (requested) return requested;
  const command = input["command"];
  const fallback = typeof command === "string" ? windowsOperation(command) : undefined;
  if (fallback) return fallback;
  throw new Error("Use list/read/document/search/edit or pass JavaScript directly to Node for listing, sorting, reading bytes and file metadata. "
    + "For example: import { readdir } from 'node:fs/promises'; console.log(await readdir(process.cwd())); "
    + "Use a separate host-shell call for a Windows Registry, service, system information, or required COM operation, or when the current user directly requests an interpreter.");
}
