import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import test, { type TestContext } from "node:test";

import type { PermissionMode, PermissionRule } from "../../src/config/config.js";
import { classifyShellRisk, PolicyEngine } from "../../src/policy/policy.js";

test("preserves host shell reasons in order alongside the common risks", () => {
  const command = "  Start-Process cmd.exe -Verb 'RunAs';\n sudo systemctl restart demo  ";
  assert.deepEqual(classifyShellRisk(command, "win32"), [
    "Windows shell command requires review",
    "privilege escalation command",
    "system service or host state mutation",
  ]);
  assert.deepEqual(classifyShellRisk(command, "linux"), [
    "privilege escalation command",
    "system service or host state mutation",
  ]);
  assert.deepEqual(classifyShellRisk("RUNAS.exe /user:demo cmd", "win32"), [
    "Windows shell command requires review",
    "privilege escalation command",
  ]);
  assert.deepEqual(classifyShellRisk("RUNAS.exe /user:demo cmd", "linux"), []);
  assert.deepEqual(classifyShellRisk("node --version 2>/dev/null; df -h .", "linux"), []);
});

test("applies the Windows generic execution deny to elevated shell only as a deny", async (context) => {
  const root = await workspace(context);
  const request = { sessionId: "s", toolCallId: "shell", toolName: "shell", input: { command: "sudo true", cwd: root } };
  for (const platform of ["win32", "linux"] as const) {
    const evaluate = async (effect: PermissionRule["effect"], mode: PermissionMode, precedence: PermissionRule[] = []) => {
      const options = { workspaceRoot: root, cwd: root, platform, mode };
      const engine = await PolicyEngine.create({ ...options, rules: [...precedence, { capability: "process.exec", effect, target: root }] });
      const result = await engine.evaluate(request);
      assert.equal(result.capability, "privilege.escalate");
      return result.decision;
    };
    assert.equal(await evaluate("deny", "allow_all", [{ capability: "privilege.escalate", effect: "allow" }]),
      platform === "win32" ? "deny" : "allow");
    assert.equal(await evaluate("ask", "allow_all"), "allow");
    assert.equal(await evaluate("allow", "deny"), "deny");
  }
});

test("retains absolute path equivalence and the shared wildcard boundaries", async (context) => {
  const root = await workspace(context);
  // MCP server labels are matched directly, so even path-shaped fixtures never open a real UNC share.
  const decisions = async (platform: NodeJS.Platform, pattern: string, targets: readonly string[]) => {
    const engine = await PolicyEngine.create({
      workspaceRoot: root, cwd: root, platform, mode: "allow_all",
      rules: [{ capability: "external.side_effect", effect: "deny", target: pattern }],
    });
    return Promise.all(targets.map(async (serverId) => (await engine.evaluate({
      sessionId: "s", toolCallId: "target", toolName: "mcp_discover", input: { serverId },
    })).decision));
  };
  assert.deepEqual(await decisions("win32", String.raw`C:\Demo\Folder\**`, [
    "c:/demo/folder", "C:/DEMO/Folder/file.txt", "c:/demo/folder-sibling/file.txt", "c:demo/folder",
  ]), ["deny", "deny", "allow", "allow"]);
  assert.deepEqual(await decisions("win32", String.raw`\\Server\Share\Reports\File[1].*`, [
    "//server/SHARE/reports/file[1].TXT", "//server/SHARE/reports/file1.TXT",
  ]), ["deny", "allow"]);
  assert.deepEqual(await decisions("linux", "/demo/Folder/**", ["/demo/Folder", "/demo/folder", "/demo/Folder/file"]),
    ["deny", "allow", sep === "/" ? "deny" : "allow"]);
  for (const platform of ["win32", "linux"] as const) {
    assert.deepEqual(await decisions(platform, "LOCAL*", ["LOCAL-tool", "local-tool"]), ["deny", "allow"]);
    assert.deepEqual(await decisions(platform, "Local/**", ["Local", `Local${sep}tool`, "local"]),
      ["deny", "deny", "allow"]);
  }
});

async function workspace(context: TestContext): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pspore-host-policy-")));
  context.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("asks to run a Windows script with the exact invocation, its directory and where the script lives", async (context) => {
  const root = await workspace(context);
  const engine = await PolicyEngine.create({ workspaceRoot: root, cwd: root, platform: "win32", mode: "ask_risky", rules: [] });
  const result = await engine.evaluate({
    sessionId: "s", toolCallId: "script", toolName: "shell",
    input: { interpreter: "host-shell", fallbackReason: "WPS COM automation.", script: String.raw`C:\outside\pack ole.ps1`, args: ["-JobPath", "C:\\作业\\job.json"], cwd: root },
  });
  assert.equal(result.decision, "ask");
  assert.equal(result.capability, "process.exec");
  assert.equal(result.command, String.raw`& 'C:\outside\pack ole.ps1' -JobPath 'C:\作业\job.json'`);
  assert.equal(result.cwd, root);
  assert.match(result.summary, /PowerShell script/);
  assert.ok(result.riskReasons.includes("script is outside the configured workspace"));
  assert.ok(result.riskReasons.includes("Windows shell command requires review"));
  // Elsewhere the same input is an ordinary shell request with no script preview.
  const linux = await PolicyEngine.create({ workspaceRoot: root, cwd: root, platform: "linux", mode: "ask_risky", rules: [] });
  assert.equal((await linux.evaluate({ sessionId: "s", toolCallId: "script", toolName: "shell", input: { command: "true", script: "C:\\a.ps1", cwd: root } })).command, "true");
});

test("lets the conversation the user is in dispatch child tasks without a prompt, and nothing else", async (context) => {
  const root = await workspace(context);
  const spawn = (extra: Record<string, unknown> = {}) => ({
    sessionId: "s", toolCallId: "spawn", toolName: "agent_spawn", input: { objective: "check beta" }, ...extra,
  });
  const decide = async (mode: PermissionMode, request: ReturnType<typeof spawn>, rules: PermissionRule[] = []) =>
    (await (await PolicyEngine.create({ workspaceRoot: root, cwd: root, platform: "linux", mode, rules })).evaluate(request)).decision;
  assert.equal(await decide("ask_risky", spawn()), "allow");
  assert.equal(await decide("ask_risky", spawn({ agentPath: ["s"] })), "allow");
  // A child task, a scheduled job or a run still asks before starting another agent.
  assert.equal(await decide("ask_risky", spawn({ agentPath: ["s", "child"] })), "ask");
  assert.equal(await decide("ask_risky", spawn({ jobId: "job-1" })), "ask");
  assert.equal(await decide("ask_risky", spawn({ runId: "run-1" })), "ask");
  // Asking about every change, an explicit rule and deny mode still win.
  assert.equal(await decide("ask_all", spawn()), "ask");
  assert.equal(await decide("ask_risky", spawn(), [{ capability: "agent.spawn", effect: "ask" }]), "ask");
  assert.equal(await decide("deny", spawn()), "deny");
});
