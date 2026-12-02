import assert from "node:assert/strict";
import test from "node:test";

import { explicitlyRequestedWindowsInterpreter, windowsModelShell } from "../../src/shell/windows-model-shell.js";

const fallback = (command: string) => ({ interpreter: "host-shell", fallbackReason: "The user wants PowerShell for this.", command });

test("routine Windows model work stays in Node despite a model-supplied fallback explanation", () => {
  assert.equal(windowsModelShell({ command: "console.log(process.cwd())" }), "node");
  assert.throws(() => windowsModelShell({ ...fallback("Get-Service"), fallbackReason: " " }), /requires fallbackReason/);
  for (const command of [
    "Get-ChildItem -LiteralPath 'C:\\合成 数据' | Sort-Object LastWriteTime",
    "Get-Item -LiteralPath notes.txt",
    "Get-Content -LiteralPath notes.txt -Encoding Byte",
    "Sort-Object LastWriteTime",
    "$s = New-Object -ComObject WScript.Shell; Get-ChildItem -File",
    "$s = New-Object -ComObject WScript.Shell; $s.CreateShortcut('C:\\demo.lnk').TargetPath; Get-ChildItem",
    "Get-Service; Get-Content notes.txt",
    "Get-AuthenticodeSignature -LiteralPath a.ps1; Get-ChildItem -Force",
    "Get-AuthenticodeSignature -LiteralPath a.ps1; Get-Item a.ps1",
    "Get-Item -Path C:\\demo -Filter 'HKCU:\\Metadata'",
  ]) {
    assert.throws(() => windowsModelShell(fallback(command)), /list\/read\/document\/search\/edit.*node:fs\/promises/, command);
  }
});

test("keeps recognizable registry, system, and necessary COM operations in the right interpreter", () => {
  assert.equal(windowsModelShell(fallback(String.raw`reg.exe query HKLM\SOFTWARE`)), "host-shell");
  assert.equal(windowsModelShell(fallback("sc.exe query")), "host-shell");
  assert.equal(windowsModelShell(fallback("systeminfo.exe")), "host-shell");
  for (const command of [
    String.raw`Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion' -Name ProductName`,
    String.raw`Get-ChildItem -Path 'HKCU:\SOFTWARE' | Sort-Object Name`,
    "Get-CimClass -ClassName Win32_OperatingSystem; Get-CimInstance -ClassName Win32_OperatingSystem",
    "Get-Service | Sort-Object Name",
    "Get-AuthenticodeSignature -LiteralPath '合成 脚本.ps1' | Select-Object -ExpandProperty Status",
    "$app = New-Object -ComObject Excel.Application; $app.Version; $app.Quit()",
    String.raw`(New-Object -ComObject WScript.Shell).CreateShortcut('C:\合成.lnk').TargetPath`,
  ]) {
    assert.equal(windowsModelShell(fallback(command)), "powershell", command);
  }
});

test("recognizes an interpreter in a direct request, not a prohibition, file name, or subject", () => {
  for (const [input, interpreter] of [
    ["帮我用 PowerShell 列一下文件", "powershell"],
    ["请明确使用 PowerShell 执行 Write-Output 'QA_USER_POWERSHELL'", "powershell"],
    ["请用 cmd 执行 echo OK", "cmd"],
    ["Please run this in PowerShell", "powershell"],
    ["Please use PowerShell.", "powershell"],
    ["请在 cmd.exe 里运行", "cmd"],
    ["Use pwsh.exe for this", "pwsh"],
  ] as const) {
    assert.equal(explicitlyRequestedWindowsInterpreter(input), interpreter, input);
    assert.equal(windowsModelShell(fallback("Get-ChildItem"), input), interpreter);
  }
  for (const input of [
    "不要用 PowerShell，使用 Node", "文件名 PowerShell 教程.txt", "解释 PowerShell 是什么",
    "Do not use PowerShell", "Read the file PowerShell guide.txt", "Explain how cmd works",
    "我上次说过用 PowerShell", "请用 PowerShell.txt", "PowerShell 或 cmd 有什么区别？",
  ]) {
    assert.equal(explicitlyRequestedWindowsInterpreter(input), undefined, input);
    assert.throws(() => windowsModelShell(fallback("Get-ChildItem"), input), /pass JavaScript directly to Node/);
  }
});
