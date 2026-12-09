import assert from "node:assert/strict";
import test from "node:test";

import { explicitlyRequestedWindowsInterpreter, planWindowsModelShell, windowsModelShell } from "../../src/shell/windows-model-shell.js";
import { windowsScriptCall } from "../../src/shell/windows-script.js";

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

test("uses native PowerShell to locate Startup and save a pSpore shortcut", () => {
  const command = String.raw`$link = (New-Object -ComObject WScript.Shell).CreateShortcut('C:\Users\QA\Start Menu\Programs\Startup\pSpore.lnk')
$link.TargetPath = 'D:\应用 与数据\pSpore.exe'
$link.WorkingDirectory = 'D:\应用 与数据'
$link.Save()`;
  assert.equal(windowsModelShell(fallback("[Environment]::GetFolderPath('Startup')")), "powershell");
  assert.equal(windowsModelShell(fallback(command)), "powershell");
  assert.equal(windowsModelShell(fallback(command.replaceAll("\n", "; "))), "powershell");
  for (const mixed of [
    command + "\nStart-Process cmd",
    command + "\n(New-Object -ComObject WScript.Shell).Run('cmd')",
    command.replace("pSpore.exe", "cmd.exe"),
    command.replace("$link.Save()", "$differentLink.Save()"),
  ]) assert.throws(() => windowsModelShell(fallback(mixed)), /pass JavaScript directly to Node/, mixed);
});

test("compiles standalone Windows process queries without a user-specified interpreter", () => {
  const inMiB = 'Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 10 Id,ProcessName,@{n="MB";e={[int]($_.WorkingSet64/1MB)}}';
  assert.equal(planWindowsModelShell({ command: inMiB }).interpreter, "powershell");
  assert.ok(planWindowsModelShell({ command: inMiB }).command?.includes("@{Name='MB';Expression={[int]($_.WorkingSet64 / 1MB)}}"));
  const top = "Get-Process | Sort-Object WorkingSet -Descending | Select-Object -First 10 Name,Id,WorkingSet64";
  assert.deepEqual(planWindowsModelShell({ command: top }), {
    interpreter: "powershell",
    command: String.raw`Microsoft.PowerShell.Management\Get-Process | Microsoft.PowerShell.Utility\Sort-Object -Property WorkingSet64 -Descending | Microsoft.PowerShell.Utility\Select-Object -First 10 -Property Name,Id,WorkingSet64 | Microsoft.PowerShell.Utility\Out-String -Width 240`,
  });
  assert.equal(windowsModelShell(fallback(top)), "powershell");
  assert.equal(windowsModelShell({ ...fallback(top), interpreter: "node" }), "node");
  assert.deepEqual(planWindowsModelShell({
    command: "Get-Process -Name 'chrome','Visual Studio' | Where-Object { $_.WorkingSet64 -gt 64 MB } | Format-Table -AutoSize",
  }), {
    interpreter: "powershell",
    command: String.raw`Microsoft.PowerShell.Management\Get-Process -Name 'chrome','Visual Studio' | Microsoft.PowerShell.Core\Where-Object -Property WorkingSet64 -gt 64MB | Microsoft.PowerShell.Utility\Format-Table -AutoSize | Microsoft.PowerShell.Utility\Out-String -Width 240`,
  });
  assert.deepEqual(planWindowsModelShell({ command: "Get-Process -Id 100, 200 | Where-Object ProcessName -like chrome*" }), {
    interpreter: "powershell",
    command: String.raw`Microsoft.PowerShell.Management\Get-Process -Id 100,200 | Microsoft.PowerShell.Core\Where-Object -Property ProcessName -like 'chrome*' | Microsoft.PowerShell.Utility\Out-String -Width 240`,
  });
  const tasklist = 'TASKLIST.Exe /V /FI "PID gt 1000" /fi "MEMUSAGE gt 65536" /FO CSV /NH';
  assert.deepEqual(planWindowsModelShell({ command: tasklist }), {
    interpreter: "cmd",
    command: String.raw`"%SystemRoot%\System32\tasklist.exe" /v /fi "PID gt 1000" /fi "MEMUSAGE gt 65536" /fo csv /nh`,
  });
  assert.equal(windowsModelShell(fallback("tasklist.exe /svc /fo table")), "cmd");
});

test("withholds the implicit process query fallback from extra commands, remote targets and arbitrary expressions", () => {
  for (const command of [
    "Get-Process -ComputerName qa-remote",
    "Get-Process -Name chrome -ComputerName qa-remote",
    "Get-Process -Id 1 -Module",
    "Get-Process | Stop-Process",
    "Get-Process | Select-Object -First 2 | Out-File result.txt",
    "Get-Process | Select-Object -First 3 -InputObject $payload",
    "Get-Process | Select-Object Name,@{n='x';e={Start-Process cmd}}",
    "Get-Process | Sort-Object -Property @{Expression={Get-Item Env:PATH}}",
    "Get-Process | Where-Object { $_.WorkingSet64 -gt 0; Start-Process cmd }",
    "Get-Process | Where-Object Name -eq foo -ErrorAction SilentlyContinue",
    "Get-Process -Name \"$(Start-Process cmd)\"",
    "Get-Process; Stop-Process -Id 1",
    "Get-Process\nStop-Process -Id 1",
    "Get-Process > output.txt",
    "tasklist.exe /S qa-remote /FO CSV",
    "tasklist.exe /u qa-user /p password",
    "tasklist.exe /FI \"IMAGENAME eq %USERNAME%\"",
    "tasklist.exe /FI \"PID gt 1 & echo no\"",
    "tasklist.exe /FI \"PID gt 1\" & echo no",
    "tasklist /FO CSV /NH | findstr pSpore",
    "tasklist.exe /FO CSV /FO LIST",
    "tasklist.exe /FO CSV /unknown",
    "tasklist.exe /FI \"STATUS gt RUNNING\"",
  ]) {
    assert.equal(windowsModelShell({ command }), "node", command);
    assert.throws(() => windowsModelShell(fallback(command)), /pass JavaScript directly to Node/, command);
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

test("runs an existing local script for a step Node cannot do, in the interpreter its extension names", () => {
  const job = String.raw`C:\作业 (1)\job.json`;
  const script = (path: string, args: readonly string[] = [], extra: Record<string, unknown> = {}) => ({
    interpreter: "host-shell", fallbackReason: "Embedding a ZIP part in a DOCX needs WPS COM automation.", script: path, args, ...extra,
  });
  const packed = script(String.raw`C:\作业 (1)\pack-ole.ps1`, ["-JobPath", job, "-Volume:", "3", "O'Brien’s"]);
  const invocation = String.raw`& 'C:\作业 (1)\pack-ole.ps1' -JobPath 'C:\作业 (1)\job.json' -Volume: '3' 'O''Brien’’s'`;
  // Approval shows the invocation; the host runs it so that a Windows refusal fails.
  assert.equal(windowsScriptCall(packed)?.command, invocation);
  assert.deepEqual(planWindowsModelShell(packed), {
    interpreter: "powershell",
    command: `try { ${invocation} } catch [System.Management.Automation.PSSecurityException] { [Console]::Error.WriteLine('Windows refused to run the script: ' + $_.Exception.Message); exit 1 }`,
  });
  // Values that only look like options stay literal strings.
  assert.equal(windowsScriptCall(script(String.raw`C:\jobs\a.ps1`, ["-5", "--force", "-Path=x", "-a b"]))?.command,
    String.raw`& 'C:\jobs\a.ps1' '-5' '--force' '-Path=x' '-a b'`);
  assert.deepEqual(planWindowsModelShell(script(String.raw`c:\jobs\..\jobs\Merge Parts.BAT`, [job, "a&b|c^d", ""])), {
    interpreter: "cmd",
    command: String.raw`"c:\jobs\Merge Parts.BAT" "C:\作业 (1)\job.json" "a&b|c^d" ""`,
  });
  assert.equal(planWindowsModelShell(script(String.raw`D:\tools\check.cmd`)).command, String.raw`"D:\tools\check.cmd"`);
  // The user may name PowerShell 7 for a .ps1; a batch file always runs in Command Prompt.
  assert.equal(windowsModelShell(script(String.raw`C:\jobs\a.ps1`), "请用 pwsh 运行"), "pwsh");
  assert.equal(windowsModelShell(script(String.raw`C:\jobs\a.bat`), "请用 PowerShell 运行"), "cmd");
  assert.equal(windowsModelShell(script(String.raw`C:\jobs\a.ps1`), "use cmd"), "powershell");
});

test("refuses a malformed script call before approval and names the preflight layer", () => {
  const base = { interpreter: "host-shell", fallbackReason: "WPS COM automation." };
  const refused = (input: Record<string, unknown>, pattern: RegExp) =>
    assert.throws(() => planWindowsModelShell(input), (error: Error) => error.message.startsWith("pSpore preflight refused") && pattern.test(error.message),
      JSON.stringify(input));
  refused({ script: String.raw`C:\jobs\a.ps1` }, /interpreter host-shell/);
  refused({ ...base, script: String.raw`C:\jobs\a.ps1`, command: "Get-Date" }, /either command or script/);
  refused({ ...base }, /needs a command/);
  refused({ ...base, script: String.raw`jobs\a.ps1` }, /absolute drive path/);
  refused({ ...base, script: String.raw`\\server\share\a.ps1` }, /absolute drive path/);
  refused({ ...base, script: String.raw`C:\jobs\a.exe` }, /\.ps1, \.bat or \.cmd/);
  refused({ ...base, script: String.raw`C:\jobs\a.js` }, /\.ps1, \.bat or \.cmd/);
  refused({ ...base, script: String.raw`C:\jobs\a.bat`, args: ['say "hi"'] }, /cannot contain " or %/);
  refused({ ...base, script: String.raw`C:\jobs\a.cmd`, args: ["%PATH%"] }, /cannot contain " or %/);
  refused({ ...base, script: String.raw`C:\jobs\a.ps1`, args: ["one\ntwo"] }, /line break/);
  refused({ ...base, script: String.raw`C:\jobs\a.ps1`, args: "-JobPath x" }, /array of strings/);
  refused({ ...base, script: String.raw`C:\jobs\a.ps1`, args: Array.from({ length: 65 }, () => "x") }, /at most 64/);
  assert.throws(() => planWindowsModelShell({ script: String.raw`C:\jobs\a.ps1`, interpreter: "host-shell" }), /requires fallbackReason/);
  // An ordinary command the preflight does not recognize says so, and points at the script entry.
  refused({ ...base, command: "Get-ChildItem" }, /not a recognized Windows operation.*existing local \.ps1, \.bat or \.cmd/s);
});

test("recognizes WPS Office automation servers alongside Microsoft Office", () => {
  for (const progId of ["KWPS.Application", "Kwps.Application", "WPS.Application", "KET.Application", "KWPP.Application"]) {
    assert.equal(windowsModelShell(fallback(`$app = New-Object -ComObject ${progId}; $app.Visible = $false; $app.Quit()`)), "powershell", progId);
  }
});
