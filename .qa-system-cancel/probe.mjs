import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [bundle, output] = process.argv.slice(2);
const load = relative => import(pathToFileURL(join(bundle, "resources/app.asar/dist", relative)));
const { createProcessDetails } = await load("tools/process-details.js");
const native = await load("shell/linux-process-diagnostics.js");
const { ApprovalService, PolicyToolGate } = await load("policy/approval-service.js");
const { PolicyEngine } = await load("policy/policy.js");
assert.notEqual(process.geteuid(), 0);
const state = await mkdtemp(join(output, "state-"));
const sessionId = "system-cancel-test";
const auditPath = join(state, "audit");
let approved = 0;
let resolved;
const service = new ApprovalService({
  pendingPath: join(state, "pending"), auditPath, timeoutMs: 20_000,
  onRequested(request) {
    resolved = (async () => {
      assert.equal(request.capability, "privilege.escalate");
      assert.deepEqual(request.allowedScopes, ["once"]);
      approved++;
      assert.deepEqual(await service.resolve(request.id, { approved: true, scope: "once", actor: "qa-single-operation" }), { status: "resolved" });
    })();
  },
});
await service.initialize();
const gate = new PolicyToolGate(await PolicyEngine.create({mode: "ask_risky", rules: [], cwd: state, workspaceRoot: state}), service);
let standard;
const scopes = [];
const tool = createProcessDetails("linux", {
  currentUserCommand: () => "inspect-paths",
  approve: (toolCallId, pids) => gate.authorize({sessionId, toolCallId, toolName: "process_details.admin", input: {pids}}),
}, async () => ({
  query: async (scope, signal) => {
    scopes.push(scope);
    const result = await native.runLinuxProcessDiagnostics(scope, signal);
    if (scope === "standard") standard = result;
    return result;
  },
  isFailure: error => error instanceof native.LinuxProcessDiagnosticsError,
}));
try {
  const result = (await tool.execute("paths", {requireImagePaths: true}, AbortSignal.timeout(45000))).details;
  await resolved;
  assert.deepEqual(scopes, ["standard", "administrator"]);
  assert.equal(approved, 1);
  assert.ok(standard.permissionDeniedPids.length > 0);
  assert.equal(result.scope, "standard");
  assert.equal(result.runtime, "node");
  assert.equal(result.processes.length, 10);
  assert.deepEqual(result.processes, standard.processes);
  assert.deepEqual(result.permissionDeniedPids, standard.permissionDeniedPids);
  assert.ok(["cancelled", "authorization-incomplete"].includes(result.administratorRequest?.code), result.administratorRequest?.code);
  assert.equal(service.list().length, 0);
  const audit = (await readFile(auditPath,"utf8")).trim().split("\n").map(line => JSON.parse(line));
  assert.equal(audit.length, 1);
  assert.equal(audit[0].resolution.approved, true);
  await writeFile(join(output, "tool-result.json"), JSON.stringify({
    version: "0.1.66", productSource: "public Linux x64 full package ASAR", case: "system askpass dismissal",
    approval: "one application approval via the product policy service", scopes,
    originalRows: result.processes.length, deniedPids: result.permissionDeniedPids.length,
    preservedOriginalRows: true, pendingApprovals: 0, administratorResult: result.administratorRequest.code,
  }, null, 2));
} finally {
  await service.close();
}
