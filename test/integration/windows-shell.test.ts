import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, win32 } from "node:path";
import { afterEach, describe, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { CmdOutputDecoder, resolveWindowsShell } from "../../src/shell/windows-shell.js";
import { ShellService, type ShellRequest } from "../../src/shell/shell-service.js";
import { createCoreShellTool, createCoreTools, validateCoreToolCall } from "../../src/tools/core-tools.js";
import { planWindowsModelShell } from "../../src/shell/windows-model-shell.js";

const system = "C:\\Windows\\System32";
const powershell = win32.join(system, "WindowsPowerShell", "v1.0", "powershell.exe");
const cmd = win32.join(system, "cmd.exe");
const missing = Object.assign(new Error("missing"), { code: "ENOENT" });

test("chooses Windows system executables without resolving PATH, COMSPEC or SHELL", async () => {
  const env = { SystemRoot: "C:\\Windows", PATH: "C:\\Other", COMSPEC: "C:\\Other\\cmd.exe", SHELL: "C:\\Other\\powershell.exe" };
  const probed: string[] = [];
  const probe = async (path: string) => {
    probed.push(path);
    if (path === powershell) throw missing;
    return path;
  };
  assert.deepEqual(await resolveWindowsShell(undefined, env, probe), { path: cmd, family: "cmd", source: "fallback" });
  assert.deepEqual(probed, [powershell, cmd]);
  probed.length = 0;
  const denied = Object.assign(new Error("access denied"), { code: "EACCES" });
  await assert.rejects(resolveWindowsShell(undefined, env, async (path) => {
    probed.push(path);
    throw denied;
  }), { code: "EACCES" });
  assert.deepEqual(probed, [powershell]);
  assert.deepEqual(await resolveWindowsShell(undefined, env, async (path) => path), {
    path: powershell, family: "powershell", source: "fallback",
  });
});

test("validates explicit Windows interpreter paths without silently falling back", async () => {
  const env = { SystemRoot: "C:\\Windows" };
  const explicit = "D:\\Tools With Spaces\\pwsh.exe";
  assert.deepEqual(await resolveWindowsShell(explicit, env, async (path) => path), {
    path: explicit, family: "powershell", source: "config",
  });
  await assert.rejects(resolveWindowsShell("powershell.exe", env, async (path) => path), /absolute executable path/);
  await assert.rejects(resolveWindowsShell("D:\\Tools\\other.exe", env, async (path) => path), /executable must be/);
  await assert.rejects(resolveWindowsShell(explicit, env, async () => cmd), /different interpreter/);
  await assert.rejects(resolveWindowsShell(explicit, env, async () => { throw missing; }), { code: "ENOENT" });
  assert.equal((await resolveWindowsShell(explicit, env, async (path) => path, "cmd")).path, cmd);
  assert.equal((await resolveWindowsShell(cmd, env, async (path) => path, "powershell")).path, powershell);
  assert.equal((await resolveWindowsShell(explicit, env, async (path) => path, "pwsh")).path, explicit);
  await assert.rejects(resolveWindowsShell(undefined, env, async (path) => path, "pwsh"), /requires.*pwsh\.exe/);
});

test("decodes fragmented Command Prompt Unicode and native UTF-8 output", () => {
  const unicode = new CmdOutputDecoder();
  const bytes = Buffer.from("你好\r\n", "utf16le");
  assert.equal(Buffer.concat([unicode.write(bytes.subarray(0, 3)), unicode.write(bytes.subarray(3)), unicode.end()]).toString(), "你好\r\n");
  const ascii = new CmdOutputDecoder();
  const utf8 = Buffer.from("你好\n");
  assert.equal(Buffer.concat([ascii.write(utf8.subarray(0, 1)), ascii.write(utf8.subarray(1)), ascii.end()]).toString(), "你好\n");
});

describe("native Windows shell", { skip: process.platform !== "win32" }, () => {
  const roots: string[] = [];
  afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))));

  async function fixture(configuredShell?: string) {
    const cwd = await realpath(await mkdtemp(join(tmpdir(), "pSpore 中文 shell ")));
    roots.push(cwd);
    const service = new ShellService({
      artifactRoot: join(cwd, "artifacts"),
      ...(configuredShell === undefined ? {} : { configuredShell }),
    });
    await service.prepareForDaemon();
    const request = { cwd, mode: "pipe", timeoutMs: 10_000, maxOutputBytes: 4_096 } satisfies Omit<ShellRequest, "command">;
    return { service, request };
  }

  test("runs PowerShell syntax once with Unicode, native exit status and private output", async () => {
    const { service, request } = await fixture();
    await writeFile(join(request.cwd, "脚本 空格.txt"), "输入 中文", "utf8");
    const doctor = await service.doctor();
    assert.equal(doctor.shell.family, "powershell");
    assert.equal(doctor.pty.available, false);
    assert.match(doctor.pty.reason ?? "", /unavailable on Windows/);
    const result = await service.run({
      ...request,
      command: "Get-Content -LiteralPath '脚本 空格.txt' -Encoding UTF8; [Console]::Error.Write('错误'); & $env:PSPORE_TEST_NODE -e 'process.exit(17)'",
      envDelta: { PSPORE_TEST_NODE: process.execPath },
    });
    assert.equal(result.exitCode, 17);
    assert.match(result.stdout, /输入 中文/);
    assert.match(result.stderr, /错误/);
    assert.equal(result.shell, doctor.shell.path);
    assert.match(await readFile(result.artifactPath, "utf8"), /输入 中文/);
    assert.deepEqual(await readdir(dirname(result.artifactPath)), ["output.log"]);
  });

  test("runs configured cmd.exe with Command Prompt quoting and Unicode", async () => {
    const systemRoot = process.env["SystemRoot"];
    assert.ok(systemRoot);
    const { service, request } = await fixture(win32.join(systemRoot, "System32", "cmd.exe"));
    await writeFile(join(request.cwd, "脚本 空格.txt"), "sample", "utf8");
    const result = await service.run({
      ...request,
      command: 'if exist "脚本 空格.txt" echo %PSPORE_TEST_VALUE% & exit /b 23',
      envDelta: { pspore_test_value: "命令 中文" },
    });
    assert.match(result.shell, /cmd\.exe$/i);
    assert.equal(result.exitCode, 23);
    assert.match(result.stdout, /命令 中文/);
  });

  test("model commands use Node unless an OS operation or current user request calls for a host interpreter", async () => {
    const { service, request } = await fixture();
    await writeFile(join(request.cwd, "中文 路径.txt"), "结果");
    let userInput: string | undefined;
    const tool = createCoreShellTool({
      workspaceRoot: request.cwd, shell: service, defaultShellTimeoutMs: 25_000, maxShellOutputBytes: 4_096,
    }, () => userInput);
    const call = (params: Record<string, unknown>) => tool.execute("w", params, undefined, undefined, {} as never);
    const result = await call({ command: "import { readFile } from 'node:fs/promises'; console.log(await readFile('中文 路径.txt', 'utf8'));" });
    assert.ok(result.content[0]?.type === "text");
    const info = JSON.parse(result.content[0].text);
    assert.equal(info.shell, process.execPath);
    assert.equal(info.stdout.trim(), "结果");
    assert.deepEqual(await readdir(dirname(info.artifactPath)), ["output.log"]);
    await assert.rejects(call({ interpreter: "host-shell", command: "Get-Date" }), /requires fallbackReason/);
    const artifacts = await readdir(join(request.cwd, "artifacts"));
    for (const command of ["Get-ChildItem | Sort-Object LastWriteTime", "Get-Item '中文 路径.txt'", "Get-Content '中文 路径.txt'",
      "$s = New-Object -ComObject WScript.Shell; Get-ChildItem"]) {
      await assert.rejects(call({ interpreter: "host-shell", fallbackReason: "User explicitly requested PowerShell.", command }),
        /pass JavaScript directly to Node/);
    }
    assert.deepEqual(await readdir(join(request.cwd, "artifacts")), artifacts);
    const registry = await call({ interpreter: "host-shell", fallbackReason: "Read a Windows Registry value.",
      command: "(Get-ItemProperty -Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion' -Name ProductName).ProductName" });
    assert.ok(registry.content[0]?.type === "text");
    const registryInfo = JSON.parse(registry.content[0].text);
    assert.equal(registryInfo.exitCode, 0, registryInfo.stderr);
    const signatureTarget = join(request.cwd, "合成 脚本.ps1");
    await writeFile(signatureTarget, "Write-Output 'synthetic'\n");
    const signature = await call({
      interpreter: "host-shell",
      fallbackReason: "Read the Windows Authenticode signature status.",
      command: `Get-AuthenticodeSignature -LiteralPath '${signatureTarget.replaceAll("'", "''")}' -ErrorAction Stop | Select-Object -ExpandProperty Status`,
    });
    assert.ok(signature.content[0]?.type === "text");
    const signatureInfo = JSON.parse(signature.content[0].text);
    assert.match(signatureInfo.shell, /powershell\.exe$/i);
    assert.equal(signatureInfo.exitCode, 0, signatureInfo.stderr);
    assert.equal(signatureInfo.stdout.trim(), "NotSigned", "Authenticode stderr:\n" + signatureInfo.stderr);
    userInput = "Please run this in PowerShell";
    const fallback = await call({ interpreter: "host-shell", fallbackReason: "User explicitly requested PowerShell.", command: "Write-Output 'OK'" });
    assert.ok(fallback.content[0]?.type === "text");
    const shellInfo = JSON.parse(fallback.content[0].text);
    assert.match(shellInfo.shell, /powershell\.exe$/i);
    assert.equal(shellInfo.stdout.trim(), "OK");
    userInput = "请用 cmd 执行 echo CMD_OK";
    const commandPrompt = await call({ interpreter: "host-shell", fallbackReason: "User requested Command Prompt.", command: "echo CMD_OK" });
    assert.ok(commandPrompt.content[0]?.type === "text");
    const commandInfo = JSON.parse(commandPrompt.content[0].text);
    assert.match(commandInfo.shell, /cmd\.exe$/i);
    assert.equal(commandInfo.stdout.trim(), "CMD_OK");
    userInput = "现在用 Node 阅读文件";
    await assert.rejects(call({ interpreter: "host-shell", fallbackReason: "User authorized PowerShell before.", command: "Get-ChildItem" }),
      /pass JavaScript directly to Node/);
  });

  test("runs an existing PS1, BAT or CMD for a step Node cannot do and returns its own output, exit code and Windows refusals", async () => {
    const { service, request } = await fixture();
    const tool = createCoreShellTool({
      workspaceRoot: request.cwd, shell: service, defaultShellTimeoutMs: 25_000, maxShellOutputBytes: 4_096,
    }, () => "把 ZIP 拆分后装入 WPS 文档，这个要你自动运行");
    const call = async (params: Record<string, unknown>) => {
      const result = await tool.execute("s", params, undefined, undefined, {} as never);
      assert.ok(result.content[0]?.type === "text");
      return JSON.parse(result.content[0].text) as { shell: string; exitCode: number; stdout: string; stderr: string };
    };
    const jobs = join(request.cwd, "作业 (1)");
    await mkdir(jobs);
    const job = join(jobs, "job.json");
    await writeFile(job, "{}");
    // Windows PowerShell 5.1 reads a script without a BOM in the ANSI code page.
    const powershellScript = join(jobs, "pack ole.ps1");
    await writeFile(powershellScript, "\uFEFFparam([string]$JobPath, [int]$Volume = 1, [string]$Note)\r\n"
      + "Write-Output \"job=$JobPath vol=$Volume note=$Note exists=$(Test-Path -LiteralPath $JobPath)\"\r\n"
      + "[Console]::Error.Write('脚本 警告')\r\nexit 7\r\n", "utf8");
    const reason = "Embedding each ZIP part in a DOCX needs WPS COM automation, which Node lacks.";
    const packed = await call({ interpreter: "host-shell", fallbackReason: reason, script: powershellScript, args: ["-JobPath", job, "-Volume", "3", "-Note", "O'Brien (中文)"] });
    assert.match(packed.shell, /powershell\.exe$/i);
    assert.equal(packed.exitCode, 7, packed.stderr);
    assert.equal(packed.stdout.trim(), `job=${job} vol=3 note=O'Brien (中文) exists=True`);
    assert.match(packed.stderr, /脚本 警告/);

    const batch = join(jobs, "merge parts.bat");
    // Delayed expansion prints & and | literally; %~2 inside echo would run them.
    await writeFile(batch, "@echo off\r\nsetlocal EnableDelayedExpansion\r\nset \"first=%~1\"\r\nset \"second=%~2\"\r\n"
      + "echo first=!first!\r\necho second=!second!\r\necho count=%3\r\nexit /b 5\r\n", "utf8");
    const merged = await call({ interpreter: "host-shell", fallbackReason: reason, script: batch, args: [job, "a&b|c", ""] });
    assert.match(merged.shell, /cmd\.exe$/i);
    assert.equal(merged.exitCode, 5, merged.stderr);
    assert.match(merged.stdout, new RegExp(`first=${job.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}`));
    assert.match(merged.stdout, /second=a&b\|c/);
    assert.match(merged.stdout, /count=""/);

    const check = join(jobs, "check.cmd");
    await writeFile(check, "@echo off\r\necho CHECK_OK\r\n", "utf8");
    const checked = await call({ interpreter: "host-shell", fallbackReason: reason, script: check });
    assert.equal(checked.exitCode, 0, checked.stderr);
    assert.equal(checked.stdout.trim(), "CHECK_OK");

    // The preflight refuses a missing script before approval, and says so.
    assert.match(validateCoreToolCall("shell", { interpreter: "host-shell", fallbackReason: reason, script: join(jobs, "missing.ps1") }, undefined) ?? "",
      /^pSpore preflight refused the call before approval or launch: script .*missing\.ps1 does not exist/);
    assert.equal(validateCoreToolCall("shell", { interpreter: "host-shell", fallbackReason: reason, script: batch, args: [job] }, undefined), undefined);

    // Windows' own execution policy still applies to a script and its refusal comes back as is.
    const plan = planWindowsModelShell({ interpreter: "host-shell", fallbackReason: reason, script: powershellScript, args: ["-JobPath", job] });
    assert.equal(plan.interpreter, "powershell");
    const refused = await service.run({ ...request, command: plan.command ?? "", interpreter: "powershell", envDelta: { PSExecutionPolicyPreference: "Restricted" } });
    // PowerShell alone would finish this with exit code 0; the launcher makes it a named failure.
    assert.equal(refused.exitCode, 1, refused.stderr);
    assert.doesNotMatch(refused.stdout, /job=/);
    assert.match(refused.stderr, /^Windows refused to run the script: .*(running scripts is disabled|禁止运行脚本)/im);
    // A signature requirement is refused, and reported, the same way.
    const viaTool = await service.run({ ...request, command: plan.command ?? "", interpreter: "powershell", envDelta: { PSExecutionPolicyPreference: "AllSigned" } });
    assert.equal(viaTool.exitCode, 1, viaTool.stderr);
    assert.match(viaTool.stderr, /^Windows refused to run the script: .*digitally signed/im);
  });

  test("runs ordinary read-only process queries in the Windows interpreters without a user interpreter request", async () => {
    const { service, request } = await fixture();
    const tool = createCoreShellTool({
      workspaceRoot: request.cwd, shell: service, defaultShellTimeoutMs: 25_000, maxShellOutputBytes: 4_096,
    });
    const call = async (command: string) => {
      const result = await tool.execute("process-query", { command }, undefined, undefined, {} as never);
      assert.ok(result.content[0]?.type === "text");
      return JSON.parse(result.content[0].text);
    };
    const memory = await call("Get-Process | Where-Object WorkingSet64 -gt 0 | Sort-Object WorkingSet64 -Descending | Select-Object -First 5 Id,WorkingSet64 | ConvertTo-Json -Compress");
    assert.match(memory.shell, /(?:powershell|pwsh)\.exe$/i);
    assert.equal(memory.exitCode, 0, memory.stderr);
    const rows = JSON.parse(memory.stdout) as { Id: number; WorkingSet64: number }[];
    assert.equal(rows.length, 5);
    assert.ok(rows.every(({ Id, WorkingSet64 }, index) => (
      Number.isInteger(Id) && WorkingSet64 > 0 && (index === 0 || rows[index - 1]!.WorkingSet64 >= WorkingSet64)
    )));

    const table = await call('Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 10 Id,ProcessName,@{n="MB";e={[int]($_.WorkingSet64/1MB)}}');
    assert.equal(table.exitCode, 0, table.stderr);
    assert.match(table.stdout, /\bId\s+ProcessName\s+MB\b/iu);
    assert.equal(table.stdout.split(/\r?\n/u).filter((line: string) => /^\s*\d+\s+.+\s+\d+\s*$/u.test(line)).length, 10);

    const native = await call(`tasklist.exe /FI "PID eq ${process.pid}" /FO CSV /NH`);
    assert.match(native.shell, /cmd\.exe$/i);
    assert.equal(native.exitCode, 0, native.stderr);
    assert.match(native.stdout, new RegExp(`,"${process.pid}",`));
  });

  test("preserves raw Node errors and offers a retry hint for pasted directory commands", async () => {
    const { service, request } = await fixture();
    const tool = createCoreShellTool({
      workspaceRoot: request.cwd, shell: service, defaultShellTimeoutMs: 10_000, maxShellOutputBytes: 4_096,
    });
    const call = async (command: string) => {
      const result = await tool.execute("node-command", { command }, undefined, undefined, {} as never);
      assert.ok(result.content[0]?.type === "text");
      return JSON.parse(result.content[0].text);
    };
    const inputPath = String.raw`C:\pSpore QA synthetic\虚构 目录`;
    for (const command of [
      `cd "${inputPath}" && du -sh * 2>/dev/null | sort -hr | head -50`,
      `Get-ChildItem -LiteralPath "${inputPath}" -Force | Sort-Object Name`,
    ]) {
      const result = await call(command);
      assert.equal(result.shell, process.execPath);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes(command));
      assert.match(result.stderr, /SyntaxError:/);
      assert.equal(result.stderr, await readFile(result.artifactPath, "utf8"));
      assert.match(result.hint, /list with path.*sizeBytes.*shell\.cwd.*node:fs\/promises.*process\.cwd\(\)/);
    }
    assert.equal((await readdir(join(request.cwd, "artifacts"))).length, 2);

    const valid = await call('console.log("Get-ChildItem -Force"); process.exitCode = 7;');
    assert.equal(valid.exitCode, 7);
    assert.equal(valid.stdout.trim(), "Get-ChildItem -Force");
    assert.equal(valid.hint, undefined);

    const runtimeFailure = await call('throw new SyntaxError("Do not run Get-ChildItem here");');
    assert.equal(runtimeFailure.exitCode, 1);
    assert.match(runtimeFailure.stderr, /SyntaxError: Do not run Get-ChildItem here/);
    assert.equal(runtimeFailure.hint, undefined);

    const typo = await call("console.log(,);");
    assert.equal(typo.exitCode, 1);
    assert.match(typo.stderr, /SyntaxError:/);
    assert.equal(typo.hint, undefined);
  });

  test("a legacy PowerShell child gets native modules even when Node inherits PowerShell 7 module paths", async () => {
    const { service, request } = await fixture();
    const coreModules = join(request.cwd, "PowerShell", "7", "Modules");
    const coreSecurity = join(coreModules, "Microsoft.PowerShell.Security");
    const customModules = join(request.cwd, "custom-modules");
    await mkdir(coreSecurity, { recursive: true });
    await mkdir(customModules);
    await writeFile(join(coreSecurity, "Microsoft.PowerShell.Security.psd1"), [
      "@{", "ModuleVersion = '7.0.0'", "RootModule = 'core-only.dll'",
      "CompatiblePSEditions = @('Core')", "CmdletsToExport = @('Get-AuthenticodeSignature')", "}",
    ].join("\n"));
    const unsigned = join(request.cwd, "unsigned.ps1");
    await writeFile(unsigned, "# Synthetic unsigned fixture\n");
    const result = await service.run({
      ...request,
      interpreter: "powershell",
      timeoutMs: 25_000,
      envDelta: { psmodulepath: [coreModules, customModules].join(";") },
      command: `Get-AuthenticodeSignature -LiteralPath '${unsigned.replaceAll("'", "''")}' -ErrorAction Stop | Select-Object -ExpandProperty Status; [Console]::WriteLine($env:PSModulePath)`,
    });
    assert.equal(result.timedOut, false, result.stderr);
    assert.equal(result.exitCode, 0, result.stderr);
    const [status, paths] = result.stdout.trim().split(/\r?\n/);
    assert.equal(status, "NotSigned", "Authenticode stderr:\n" + result.stderr);
    assert.ok(paths);
    assert.ok(paths.split(";").includes(customModules));
    assert.ok(!paths.split(";").includes(coreModules));
  });

  test("the standalone search tool uses Node on Windows", async () => {
    const { service, request } = await fixture();
    const path = join(request.cwd, "测试 目录.cmd");
    await writeFile(path, "ignore\r\n文本内容\r\n");
    const search = createCoreTools({
      workspaceRoot: request.cwd,
      shell: service,
      defaultShellTimeoutMs: 2_000,
      maxShellOutputBytes: 16_384,
    }).find((tool) => tool.name === "search");
    assert.ok(search);
    const result = await search.execute("native-search", { query: "文本", glob: "*.cmd" }, undefined, undefined, {} as never);
    assert.deepEqual(result.content, [{ type: "text", text: `${path}:2:文本内容` }]);
  });

  test("reports missing shell or PTY at use time and preserves a pre-launch abort", async () => {
    const { service, request } = await fixture("missing.exe");
    await assert.rejects(service.doctor(), /absolute executable path/);
    await assert.rejects(service.run({ ...request, command: "unused", mode: "pty" }), /PTY mode is unavailable/);
    await assert.rejects(
      service.run({ ...request, command: "unused", signal: AbortSignal.abort(new Error("already aborted")) }),
      /already aborted/,
    );
  });

  test("enforces timeout and output limits", async () => {
    const { service, request } = await fixture();
    const timedOut = await service.run({ ...request, command: "Start-Sleep -Seconds 25", timeoutMs: 1_500 });
    assert.equal(timedOut.timedOut, true);
    const limited = await service.run({
      ...request,
      command: "[Console]::Out.Write(('x' * 8192)); Start-Sleep -Seconds 25",
      maxOutputBytes: 256,
    });
    assert.equal(limited.outputLimitExceeded, true);
    assert.equal(limited.capturedBytes, 256);
  });

  test("aborts the interpreter and its running child", { timeout: 30_000 }, async () => {
    const { service, request } = await fixture();
    const abort = new AbortController();
    let childPid: number | undefined;
    let output = "";
    try {
      const result = await service.run({
        ...request,
        command: "& $env:PSPORE_TEST_NODE -e 'console.log(process.pid); setInterval(function(){}, 500)'",
        envDelta: { PSPORE_TEST_NODE: process.execPath },
        signal: abort.signal,
      }, ({ stream, data }) => {
        if (stream !== "stdout") return;
        output += data;
        const pid = /^\s*(\d+)\s*[\r\n]/.exec(output)?.[1];
        if (!pid) return;
        childPid = Number(pid);
        abort.abort();
      });
      assert.ok(childPid, result.stderr);
      assert.equal(result.aborted, true);
      for (let i = 0; i < 10 && isProcessRunning(childPid); i++) await delay(50);
      assert.equal(isProcessRunning(childPid), false);
    } finally {
      if (childPid && isProcessRunning(childPid)) process.kill(childPid, "SIGKILL");
    }
  });
});

function isProcessRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return false;
    throw error;
  }
}
