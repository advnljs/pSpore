import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdtemp, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { ShellService } from "../src/shell/shell-service.ts";
import { createCoreTools } from "../src/tools/core-tools.ts";

const windows = process.platform === "win32";
if (!windows) assert.notEqual(process.geteuid(), 0, "The fixture needs an ordinary POSIX account.");
const root = await realpath(await mkdtemp(join(tmpdir(), "pspore-file-permissions-")));
const file = join(root, "protected-synthetic.txt");
const missing = join(root, "synthetic-file-does-not-exist.txt");
const payload = "pSpore synthetic file permission probe";
const tools = createCoreTools({
  workspaceRoot: root,
  shell: new ShellService({ artifactRoot: join(root, "artifacts") }),
  defaultShellTimeoutMs: 10_000,
  maxShellOutputBytes: 4_096,
});

function execute(name, params) {
  const tool = tools.find((entry) => entry.name === name);
  assert.ok(tool, "Expected the product's " + name + " tool");
  return tool.execute("file-permissions-" + name, params, undefined, undefined, {});
}

function content(result) {
  assert.equal(result.content[0]?.type, "text");
  return result.content[0].text;
}

function fileDacl(action, snapshot = "") {
  const powershell = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$path = $env:PSPORE_TEST_FILE
$acl = Get-Acl -LiteralPath $path
$section = [Security.AccessControl.AccessControlSections]::Access
switch ($env:PSPORE_TEST_ACL_ACTION) {
  'snapshot' { [Console]::WriteLine($acl.GetSecurityDescriptorSddlForm($section)) }
  'deny' {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    try {
      $user = $identity.User
      $rule = [Security.AccessControl.FileSystemAccessRule]::new($user, [Security.AccessControl.FileSystemRights]::ReadData, 'Deny')
      $acl.AddAccessRule($rule)
      Set-Acl -LiteralPath $path -AclObject $acl
      $observed = (Get-Acl -LiteralPath $path).GetAccessRules($true, $false, [Security.Principal.SecurityIdentifier])
      $confirmed = @($observed | Where-Object {
        $_.IdentityReference -eq $user -and $_.AccessControlType -eq 'Deny' -and
          ($_.FileSystemRights -band [Security.AccessControl.FileSystemRights]::ReadData)
      })
      if ($confirmed.Count -ne 1) { throw 'Did not find the one explicit read-deny rule' }
      [Console]::WriteLine('ReadData denied')
    } finally { $identity.Dispose() }
  }
  'restore' {
    $acl.SetSecurityDescriptorSddlForm($env:PSPORE_TEST_ACL_SNAPSHOT, $section)
    Set-Acl -LiteralPath $path -AclObject $acl
  }
  default { throw 'Unsupported fixture action' }
}
`;
  return execFileSync(powershell, [
    "-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64"),
  ], {
    encoding: "utf8",
    timeout: 15_000,
    windowsHide: true,
    env: { ...process.env, PSPORE_TEST_FILE: file, PSPORE_TEST_ACL_ACTION: action, PSPORE_TEST_ACL_SNAPSHOT: snapshot },
  }).trim();
}

async function captureError(pending) {
  let failure;
  try { await pending; } catch (error) { failure = error; }
  assert.ok(failure instanceof Error);
  assert.equal(typeof failure.code, "string");
  return { code: failure.code, syscall: failure.syscall || null };
}

function comparableDacl(sddl) {
  // Set-Acl can mark an otherwise identical DACL as auto-inherited. All
  // entries and other flags (including protected inheritance) must match.
  return sddl.replace(/^D:([A-Z]*)(?=\()/u, (_, flags) => "D:" + flags.replace("AI", ""));
}

try {
  await writeFile(file, payload, { mode: 0o600 });
  assert.ok(content(await execute("read", { path: file })).includes(payload));
  const saved = windows ? fileDacl("snapshot") : (await stat(file)).mode & 0o777;
  if (windows) assert.match(saved, /^D:/u);

  let visible;
  let denied;
  let missingRead;
  let missingList;
  let program;
  let windowsAutoInheritanceNormalized;
  try {
    if (windows) assert.equal(fileDacl("deny"), "ReadData denied");
    else {
      await chmod(file, 0);
      assert.equal((await stat(file)).mode & 0o777, 0);
    }

    const listing = JSON.parse(content(await execute("list", { path: root })));
    visible = listing.entries.find(({ name }) => name === basename(file));
    assert.equal(visible?.kind, "file");
    assert.equal(visible.sizeBytes, Buffer.byteLength(payload));

    denied = await captureError(execute("read", { path: file }));
    assert.match(denied.code, /^(?:EACCES|EPERM)$/u);
    missingRead = await captureError(execute("read", { path: missing }));
    missingList = await captureError(execute("list", { path: missing }));
    assert.equal(missingRead.code, "ENOENT");
    assert.equal(missingList.code, "ENOENT");

    const command = windows
      ? "process.stderr.write('access denied\\n'); process.exitCode = 7;"
      : "printf '%s\\n' 'access denied' >&2; exit 7";
    const result = JSON.parse(content(await execute("shell", { cwd: root, command })));
    assert.equal(result.exitCode, 7);
    assert.equal(result.stderr.trim(), "access denied");
    assert.equal(result.stdout.trim(), "");
    program = { returned: true, exitCode: result.exitCode, stderr: result.stderr.trim() };
  } finally {
    if (windows) {
      fileDacl("restore", saved);
      const restored = fileDacl("snapshot");
      assert.equal(comparableDacl(restored), comparableDacl(saved));
      windowsAutoInheritanceNormalized = restored !== saved;
    } else {
      await chmod(file, saved);
      assert.equal((await stat(file)).mode & 0o777, saved);
    }
  }

  assert.ok(content(await execute("read", { path: file })).includes(payload));
  process.stdout.write(JSON.stringify({
    platform: process.platform,
    restriction: windows ? "explicit ReadData deny for current SID; DACL restored" : "mode 000 as ordinary user; mode restored",
    list: { visible: true, kind: visible.kind, sizeBytes: visible.sizeBytes },
    readDenied: denied,
    missingRead,
    missingList,
    ordinaryProgram: program,
    readAfterRestoration: true,
    ...(windows ? { windowsAutoInheritanceNormalized } : {}),
  }) + "\n");
} finally {
  await rm(root, { recursive: true, force: true });
}
