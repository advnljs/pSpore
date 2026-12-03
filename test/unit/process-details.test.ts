import assert from "node:assert/strict";
import test from "node:test";
import { createProcessDetails } from "../../src/tools/process-details.js";
import { LinuxProcessDiagnosticsError, type LinuxProcessDiagnosticsResult } from "../../src/shell/linux-process-diagnostics.js";
import { WindowsProcessDiagnosticsError } from "../../src/shell/windows-process-diagnostics.js";

test("requests one local decision after a real denial for a required field and preserves partial results", async () => {
  let command = "first";
  let denied = false;
  let approve = false;
  const calls: string[] = [];
  const normal: LinuxProcessDiagnosticsResult = { scope: "standard", runtime: "node", permissionDeniedPids: [],
    processes: [{ pid: 10, name: "sample", workingSetBytes: 100, imagePath: null }] };
  const tool = createProcessDetails("linux", {
    currentUserCommand: () => command,
    approve: async (_id, pids) => {
      calls.push("approval");
      assert.deepEqual(pids, [10]);
      return approve ? { decision: "allow" } : { decision: "deny", reason: "declined" };
    },
  }, async () => ({
    query: async scope => {
      calls.push(scope);
      if (scope === "administrator") throw new LinuxProcessDiagnosticsError("cancelled");
      return { ...normal, permissionDeniedPids: denied ? [10] : [] };
    },
    isFailure: (error): error is LinuxProcessDiagnosticsError => error instanceof LinuxProcessDiagnosticsError,
  }));
  const run = async (need: boolean) => (await tool.execute("call", { requireImagePaths: need }, undefined, undefined, {} as never)).details;
  await run(true);
  assert.deepEqual(calls.splice(0), ["standard"]);
  denied = true;
  await run(false);
  assert.deepEqual(calls.splice(0), ["standard"]);
  assert.equal((await run(true)).administratorRequest?.code, "not-approved");
  assert.equal((await run(true)).administratorRequest?.code, "already-attempted");
  assert.deepEqual(calls.splice(0), ["standard", "approval", "standard"]);
  command = "second";
  approve = true;
  const cancelled = await run(true);
  assert.deepEqual(calls, ["standard", "approval", "administrator"]);
  assert.deepEqual(cancelled.processes, normal.processes);
  assert.equal(cancelled.administratorRequest?.code, "cancelled");
});

test("an expired standard Windows query never asks for administrator access", async () => {
  const scopes: string[] = [];
  const tool = createProcessDetails("win32", {
    currentUserCommand: () => "active",
    approve: async () => assert.fail("A timeout does not establish an access denial"),
  }, async () => ({
    query: async (scope) => {
      scopes.push(scope);
      throw new WindowsProcessDiagnosticsError("timeout");
    },
    isFailure: (error): error is WindowsProcessDiagnosticsError => error instanceof WindowsProcessDiagnosticsError,
  }));
  await assert.rejects(tool.execute("call", { requireImagePaths: true }, undefined, undefined, {} as never), { code: "timeout" });
  assert.deepEqual(scopes, ["standard"]);
});
