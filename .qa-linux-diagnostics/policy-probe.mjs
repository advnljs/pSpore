import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const { ApprovalService, PolicyToolGate } = await import(pathToFileURL(resolve("src/policy/approval-service.ts")));
const { PolicyEngine } = await import(pathToFileURL(resolve("src/policy/policy.ts")));
const directory = await mkdtemp(join(tmpdir(), "pspore-linux-diagnostics-approval-"));
const audit = join(directory, "audit.jsonl");
const approvals = new ApprovalService({ pendingPath: join(directory, "pending.json"), auditPath: audit, timeoutMs: 2_000 });
try {
  await approvals.initialize();
  const options = { workspaceRoot: directory, cwd: directory, platform: "linux", mode: "allow_all" };
  const policy = await PolicyEngine.create({ ...options, rules: [{ effect: "allow", capability: "privilege.escalate" }] });
  const gate = new PolicyToolGate(policy, approvals);
  const target = { sessionId: "qa", toolName: "process_details", toolCallId: "standard", input: { scope: "standard" } };
  assert.equal((await gate.authorize(target)).decision, "allow");
  assert.deepEqual(approvals.list(), []);
  const admin = { ...target, toolName: "process_details.admin", input: { pids: [420] } };
  for (const denied of [{ jobId: "qa-job" }, { runId: "qa-run" }, { agentPath: ["qa", "child"] }, { deniedCapabilities: ["process.exec"] }]) {
    assert.equal((await gate.authorize({ ...admin, ...denied })).decision, "deny");
    assert.deepEqual(approvals.list(), []);
  }
  for (const capability of ["process.exec", "privilege.escalate"]) {
    const blocked = await PolicyEngine.create({ ...options, rules: [{ effect: "deny", capability }] });
    assert.equal((await new PolicyToolGate(blocked, approvals).authorize(admin)).decision, "deny");
  }

  const ids = [];
  for (const [toolCallId, approved] of [["first-allowed", true], ["second-denied", false]]) {
    const pending = gate.authorize({ ...admin, toolCallId });
    for (let step = 0; approvals.list().length === 0 && step < 100; step++) await delay(5);
    const [entry] = approvals.list();
    assert.ok(entry, "Expected fresh approval " + toolCallId);
    assert.ok(!ids.includes(entry.id));
    ids.push(entry.id);
    assert.deepEqual(entry.allowedScopes, ["once"]);
    assert.equal((await approvals.resolve(entry.id, { approved: true, scope: "session", actor: "qa" })).status, "invalid_scope");
    await approvals.resolve(entry.id, { approved, scope: "once", actor: "qa" });
    assert.equal((await pending).decision, approved ? "allow" : "deny");
    assert.deepEqual(approvals.list(), []);
  }

  const contents = await readFile(audit, "utf8");
  const records = contents.trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(records.map(({ approvalId, capability, commandHash, resolution }) => ({
    approvalId, capability, commandHash, resolution,
  })), [true, false].map((approved, index) => ({
    approvalId: ids[index],
    capability: "privilege.escalate",
    commandHash: null,
    resolution: { approved, scope: "once", actor: "qa" },
  })));
  assert.doesNotMatch(contents, /"credential"|"password"|"secret"/iu);
  process.stdout.write("Two independent once approvals verified: accept, deny.\n");
} finally {
  await approvals.close();
  await rm(directory, { recursive: true, force: true });
}
