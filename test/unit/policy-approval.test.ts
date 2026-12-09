import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";

import { ApprovalService, PolicyToolGate, type ApprovalRequest } from "../../src/policy/approval-service.js";
import { PolicyEngine } from "../../src/policy/policy.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true })));
});

async function rootFixture() {
  const root = await mkdtemp(join(tmpdir(), "pspore-policy-"));
  roots.push(root);
  const state = join(root, "state");
  await mkdir(state, { mode: 0o700 });
  return { root, state };
}

describe("policy", () => {
  test("a deny rule for USER.md applies to its backing file", { skip: process.platform === "win32" }, async () => {
    const { root } = await rootFixture();
    const profile = join(await realpath(root), "USER.md");
    await writeFile(join(root, "backing.md"), "Profile fixture.");
    await symlink("backing.md", profile);
    const policy = await PolicyEngine.create({
      mode: "allow_all", workspaceRoot: root, cwd: root,
      rules: [{ effect: "allow", capability: "fs.write" }, { effect: "deny", capability: "fs.write", target: profile }],
    });
    const request = {
      sessionId: "main", toolCallId: "profile-edit", toolName: "edit", currentUserInput: "Edit USER.md.",
    };
    assert.equal((await policy.evaluate({ ...request, input: { path: "backing.md" } })).decision, "deny");
    assert.equal((await policy.evaluate({ ...request, input: { path: "ordinary.md" } })).decision, "allow");
  });

  test("global memory writes respect workspace rules, file rules, and parent ceilings", async () => {
    const { root, state } = await rootFixture();
    const options = { workspaceRoot: root, cwd: root };
    const request = { sessionId: "main", toolCallId: "remember", toolName: "memory_remember",
      input: { fact: "Use the approved archive." } };
    const canonicalTarget = await realpath(root);
    const ask = await PolicyEngine.create({ ...options, mode: "ask_all", rules: [] });
    assert.deepEqual(await ask.evaluate(request), {
      decision: "ask", capability: "memory.write", canonicalTarget, summary: "Save a fact for future sessions", riskReasons: [],
    });
    const file = join(canonicalTarget, "MEMORY.md");
    const workspaceAllow = { capability: "memory.write", effect: "allow", target: canonicalTarget } as const;
    const workspaceDeny = { ...workspaceAllow, effect: "deny" } as const;
    const workspaceAsk = { ...workspaceAllow, effect: "ask" } as const;
    const fileRule = (effect: "allow" | "ask" | "deny") => ({ ...workspaceAllow, target: file, effect });
    const ruleCases = [
      { rules: [workspaceAllow], mode: "deny", decision: "allow", target: canonicalTarget },
      { rules: [workspaceAllow, fileRule("deny")], mode: "allow_all", decision: "deny", target: canonicalTarget },
      { rules: [workspaceDeny, fileRule("allow")], mode: "allow_all", decision: "deny", target: canonicalTarget },
      { rules: [workspaceAllow, fileRule("ask")], mode: "allow_all", decision: "ask", target: file },
      { rules: [workspaceAsk, fileRule("allow")], mode: "allow_all", decision: "ask", target: canonicalTarget },
    ] as const;
    for (const { rules, mode, decision, target } of ruleCases) {
      const policy = await PolicyEngine.create({ ...options, mode, rules });
      for (const toolName of ["memory_remember", "memory_curate"]) {
        const result = await policy.evaluate({ ...request, toolName });
        assert.equal(result.decision, decision, `${toolName} follows ${JSON.stringify(rules)}`);
        assert.equal(result.canonicalTarget, target);
      }
    }
    const globalPolicy = await PolicyEngine.create({ ...options, mode: "allow_all", rules: [fileRule("deny")] });
    const local = { ...request, input: { sessionFact: request.input.fact, crossSessionFact: null } };
    const global = { ...request, input: { crossSessionFact: request.input.fact } };
    const bySource = { ...request, input: { crossSessionFact: { start: "Complete source", end: "for future sessions." } } };
    assert.equal((await globalPolicy.evaluate(global)).decision, "deny");
    assert.deepEqual(await globalPolicy.evaluate(bySource), await globalPolicy.evaluate(global));
    assert.deepEqual(await globalPolicy.evaluate(local), {
      decision: "allow", capability: "memory.write", canonicalTarget: "session:main",
      summary: "Append a fact to the current session checkpoint", riskReasons: [],
    });
    const localDeny = await PolicyEngine.create({ ...options, mode: "allow_all",
      rules: [{ capability: "memory.write", effect: "deny", target: "session:main" }] });
    assert.equal((await localDeny.evaluate(local)).decision, "deny");
    assert.equal((await localDeny.evaluate(global)).decision, "allow");
    assert.deepEqual(await localDeny.evaluate(bySource), await localDeny.evaluate(global));
    const malformed = await globalPolicy.evaluate({ ...local, input: { ...local.input, path: "other.md" } });
    assert.equal(malformed.decision, "deny");
    assert.equal(malformed.canonicalTarget, undefined);
    assert.equal((await ask.evaluate({ ...request, toolName: "memory_curate" })).decision, "ask");
    const approvals = new ApprovalService({
      pendingPath: join(state, "pending.json"), auditPath: join(state, "audit.jsonl"), timeoutMs: 2_000,
    });
    await approvals.initialize();
    try {
      const gate = new PolicyToolGate(ask, approvals);
      assert.deepEqual(await gate.authorize({ ...request, sessionId: "child", deniedCapabilities: ["memory.write"] }), {
        decision: "deny", reason: "Denied by parent agent permission ceiling", terminate: false,
      });
      assert.deepEqual(approvals.list(), []);
      const approval = gate.authorize(request);
      await waitFor(() => approvals.list().length === 1);
      const [pending] = approvals.list();
      assert.equal(pending?.capability, "memory.write");
      assert.equal(pending?.canonicalTarget, canonicalTarget);
      await approvals.resolve(pending!.id, { approved: true, scope: "once", actor: "tester" });
      assert.deepEqual(await approval, { decision: "allow" });

      const filePolicy = await PolicyEngine.create({ ...options, mode: "ask_all", rules: [fileRule("ask")] });
      const fileGate = new PolicyToolGate(filePolicy, approvals);
      const workspaceApproval = fileGate.authorize({ ...request, toolName: "memory_append", toolCallId: "append" });
      await waitFor(() => approvals.list().length === 1);
      const [workspacePending] = approvals.list();
      assert.equal(workspacePending?.canonicalTarget, canonicalTarget);
      await approvals.resolve(workspacePending!.id, { approved: true, scope: "session", actor: "tester" });
      assert.deepEqual(await workspaceApproval, { decision: "allow" });
      const fileApproval = fileGate.authorize({ ...request, toolCallId: "remember-file" });
      await waitFor(() => approvals.list().length === 1);
      const [filePending] = approvals.list();
      assert.equal(filePending?.canonicalTarget, file);
      await approvals.resolve(filePending!.id, { approved: false, scope: "once", actor: "tester" });
      assert.equal((await fileApproval).decision, "deny");

      const localApproval = fileGate.authorize({ ...local, toolCallId: "remember-session" });
      await waitFor(() => approvals.list().length === 1);
      const [localPending] = approvals.list();
      assert.equal(localPending?.canonicalTarget, "session:main", "workspace approval does not grant a different memory destination");
      await approvals.resolve(localPending!.id, { approved: true, scope: "once", actor: "tester" });
      assert.deepEqual(await localApproval, { decision: "allow" });
      const audited = (await readFile(join(state, "audit.jsonl"), "utf8")).trim().split("\n")
        .map((line) => JSON.parse(line) as { approvalId: string; canonicalTarget: string });
      assert.equal(audited.find((entry) => entry.approvalId === localPending!.id)?.canonicalTarget, "session:main");
      assert.equal(audited.find((entry) => entry.approvalId === filePending!.id)?.canonicalTarget, file);
    } finally {
      await approvals.close();
    }
  });

  test("editing global memory applies memory restrictions alongside filesystem rules", async () => {
    const { root } = await rootFixture();
    const workspace = await realpath(root);
    const memory = join(workspace, "MEMORY.md");
    const request = { sessionId: "main", toolCallId: "edit-memory", toolName: "edit",
      input: { path: memory, expectedSha256: "missing", content: "A preference." } };
    const fsAllow = { capability: "fs.write", effect: "allow", target: memory } as const;
    const memoryRule = (effect: "allow" | "ask" | "deny", target = memory) =>
      ({ capability: "memory.write", effect, target }) as const;
    const cases = [
      { rules: [fsAllow, memoryRule("deny")], decision: "deny" },
      { rules: [fsAllow, memoryRule("allow"), memoryRule("deny", workspace)], decision: "deny" },
      { rules: [fsAllow, memoryRule("ask")], decision: "ask" },
      { rules: [fsAllow, memoryRule("ask", workspace)], decision: "ask" },
      { rules: [{ ...fsAllow, effect: "deny" }, memoryRule("ask")], decision: "deny" },
      { rules: [{ ...fsAllow, effect: "deny" }, memoryRule("allow")], decision: "deny" },
      { rules: [fsAllow, memoryRule("allow")], decision: "allow" },
      { rules: [], decision: "allow" },
    ] as const;
    for (const { rules, decision } of cases) {
      const policy = await PolicyEngine.create({ workspaceRoot: root, cwd: root, mode: "allow_all", rules });
      const edit = await policy.evaluate(request);
      assert.equal(edit.decision, decision, JSON.stringify(rules));
      assert.equal(edit.capability, "fs.write");
      assert.deepEqual(edit.additionalCapabilities, ["memory.write"]);
      if (decision === "ask") {
        assert.equal(edit.approvalScope, "once");
        assert.equal(edit.canonicalTarget, memory);
      }
      const ordinary = await policy.evaluate({ ...request, input: { ...request.input, path: "inventory.md" } });
      assert.equal(ordinary.decision, "allow");
      assert.equal(ordinary.additionalCapabilities, undefined);
    }
    const closed = await PolicyEngine.create({ workspaceRoot: root, cwd: root, mode: "deny", rules: [memoryRule("allow")] });
    assert.equal((await closed.evaluate(request)).decision, "deny", "a memory allow does not grant file editing");
  });

  test("a global memory edit checks parent ceilings and receives its own approval", async () => {
    const { root, state } = await rootFixture();
    const workspace = await realpath(root);
    const memory = join(workspace, "MEMORY.md");
    const policy = await PolicyEngine.create({ workspaceRoot: root, cwd: root, mode: "ask_all",
      rules: [{ capability: "memory.write", effect: "ask", target: memory }] });
    const approvals = new ApprovalService({ pendingPath: join(state, "pending.json"),
      auditPath: join(state, "audit.jsonl"), timeoutMs: 2_000 });
    await approvals.initialize();
    const gate = new PolicyToolGate(policy, approvals);
    const request = { sessionId: "main", toolCallId: "edit-memory", toolName: "edit",
      input: { path: memory, expectedSha256: "missing", content: "A preference." } };
    try {
      for (const capability of ["memory.write", "fs.write"]) {
        const result = await gate.authorize({ ...request, deniedCapabilities: [capability] });
        assert.equal(result.decision, "deny");
        assert.deepEqual(approvals.list(), []);
      }

      const append = gate.authorize({ ...request, toolName: "memory_append", toolCallId: "append", input: { fact: "A historical note." } });
      await waitFor(() => approvals.list().length === 1);
      const [workspaceApproval] = approvals.list();
      assert.equal(workspaceApproval?.canonicalTarget, workspace);
      await approvals.resolve(workspaceApproval!.id, { approved: true, scope: "session", actor: "tester" });
      assert.equal((await append).decision, "allow");

      for (const [index, approved] of [true, false].entries()) {
        const edit = gate.authorize({ ...request, toolCallId: `edit-${index}` });
        await waitFor(() => approvals.list().length === 1);
        const [pending] = approvals.list();
        assert.ok(pending);
        assert.equal(pending.canonicalTarget, memory);
        assert.deepEqual(pending.allowedScopes, ["once"]);
        await approvals.resolve(pending.id, { approved, scope: "once", actor: "tester" });
        const result = await edit;
        assert.equal(result.decision, approved ? "allow" : "deny");
        if (result.decision === "allow") assert.equal(result.editPath?.target, memory);
      }
    } finally {
      await approvals.close();
    }
  });

  test("an edit to the backing file of linked MEMORY.md follows the memory policy", { skip: process.platform === "win32" }, async () => {
    const { root } = await rootFixture();
    const workspace = await realpath(root);
    const memory = join(workspace, "MEMORY.md");
    const backing = join(workspace, "preferences.md");
    await writeFile(backing, "A hand-maintained preference.");
    await symlink("preferences.md", memory);
    const policy = await PolicyEngine.create({ workspaceRoot: root, cwd: root, mode: "allow_all",
      rules: [{ capability: "memory.write", effect: "deny", target: memory }] });
    const request = { sessionId: "main", toolCallId: "edit-preference", toolName: "edit" };
    assert.equal((await policy.evaluate({ ...request, input: { path: backing } })).decision, "deny");
    assert.equal((await policy.evaluate({ ...request, input: { path: memory } })).decision, "deny");
    assert.equal((await policy.evaluate({ ...request, input: { path: "ordinary.md" } })).decision, "allow");
  });

  test("protected Windows process details require fresh approval and deny unattended requests", async () => {
    const { root, state } = await rootFixture();
    const options = { workspaceRoot: root, cwd: root, platform: "win32", mode: "allow_all" } as const;
    const target = { toolName: "process_details.admin", sessionId: "main", toolCallId: "details", input: { pids: [711] } };
    const policy = await PolicyEngine.create({ ...options, rules: [{ effect: "allow", capability: "privilege.escalate" }] });
    const service = new ApprovalService({ pendingPath: join(state, "pending.json"), auditPath: join(state, "audit.jsonl"), timeoutMs: 2_000 });
    await service.initialize();
    const gate = new PolicyToolGate(policy, service);
    assert.equal((await gate.authorize({ ...target, toolName: "process_details", input: { scope: "standard" } })).decision, "allow");
    for (const extra of [{ jobId: "j" }, { runId: "r" }, { agentPath: ["main", "child"] }, { deniedCapabilities: ["process.exec"] }]) {
      assert.equal((await gate.authorize({ ...target, ...extra })).decision, "deny");
    }
    for (const capability of ["process.exec", "privilege.escalate"] as const) {
      const blocked = await PolicyEngine.create({ ...options, rules: [{ effect: "deny", capability }] });
      assert.equal((await blocked.evaluate(target)).decision, "deny");
    }
    for (const approved of [true, false]) {
      const pending = gate.authorize(target);
      await waitFor(() => service.list().length === 1);
      const [first] = service.list();
      assert.deepEqual(first!.allowedScopes, ["once"]);
      assert.equal((await service.resolve(first!.id, { approved: true, scope: "session", actor: "tester" })).status, "invalid_scope");
      await service.resolve(first!.id, { approved, scope: "once", actor: "tester" });
      assert.equal((await pending).decision, approved ? "allow" : "deny");
    }
    await service.close();
  });
  test("asks before running Windows shell syntax and preserves explicit process denials", async () => {
    const { root } = await rootFixture();
    const options = { workspaceRoot: root, cwd: root, platform: "win32" } as const;
    const risky = await PolicyEngine.create({ ...options, mode: "ask_risky", rules: [] });
    const request = { sessionId: "s", toolCallId: "windows-shell", toolName: "shell" };
    const skill = join(root, "skills", "demo");
    await mkdir(skill, { recursive: true });
    const result = await risky.evaluate({ ...request, input: { command: "Get-ChildItem", cwd: skill } });
    assert.equal(result.decision, "ask");
    assert.deepEqual(result.riskReasons, ["Windows shell command requires review"]);
    const diagnostics = await risky.evaluate({ ...request, input: { command: "node --version 2>/dev/null; df -h .", cwd: root } });
    assert.equal(diagnostics.decision, "ask");
    assert.deepEqual(diagnostics.riskReasons, ["Windows shell command requires review"]);
    const input = { path: join(skill, "SKILL.md") };
    assert.equal((await risky.evaluate({ ...request, toolName: "read", input })).decision, "allow");
    const skillEdit = await risky.evaluate({ ...request, toolName: "edit", input });
    assert.equal(skillEdit.decision, "ask");
    assert.deepEqual(skillEdit.riskReasons, ["changes skill instructions that new sessions load automatically"]);

    const permissive = await PolicyEngine.create({
      ...options, mode: "allow_all", rules: [{ effect: "deny", capability: "process.exec" }],
    });
    const escalation = await permissive.evaluate({ ...request, input: { command: "Start-Process cmd.exe -Verb RunAs", cwd: root } });
    assert.equal(escalation.capability, "privilege.escalate");
    assert.equal(escalation.decision, "deny");
  });

  test("asks before the model edits a workspace skill, but not for reading one or running a command beside it", async () => {
    const { root } = await rootFixture();
    const skill = join(root, "skills", "ccb-mail");
    await mkdir(skill, { recursive: true });
    const policy = await PolicyEngine.create({ mode: "ask_risky", rules: [], workspaceRoot: root, cwd: root, platform: "linux" });

    const edit = await policy.evaluate({
      sessionId: "s",
      toolCallId: "skill-edit",
      toolName: "edit",
      input: { path: join(skill, "SKILL.md") },
    });
    assert.equal(edit.decision, "ask");
    assert.ok(edit.riskReasons.includes("changes skill instructions that new sessions load automatically"));

    const note = await policy.evaluate({
      sessionId: "s",
      toolCallId: "note-edit",
      toolName: "edit",
      input: { path: join(root, "notes.md") },
    });
    assert.equal(note.decision, "allow");
    assert.equal(
      (await policy.evaluate({ sessionId: "s", toolCallId: "skill-read", toolName: "read", input: { path: join(skill, "SKILL.md") } })).decision,
      "allow",
    );
    assert.equal(
      (await policy.evaluate({ sessionId: "s", toolCallId: "skill-run", toolName: "shell", input: { command: "ls", cwd: skill } })).decision,
      "allow",
    );
    const article = await policy.evaluate({
      sessionId: "s",
      toolCallId: "article-1",
      toolName: "article",
      input: { action: "create", title: "周报", content: "正文" },
    });
    assert.equal(article.decision, "allow");
    assert.deepEqual(article.riskReasons, []);
    const document = await policy.evaluate({
      sessionId: "s",
      toolCallId: "doc-1",
      toolName: "document",
      input: { path: join(root, "notes.md") },
    });
    assert.equal(document.decision, "allow");
    assert.equal(document.capability, "fs.read");
    const list = await policy.evaluate({ sessionId: "s", toolCallId: "dir", toolName: "list", input: { path: root } });
    assert.equal(list.capability, "fs.read");
    const blocked = await PolicyEngine.create({ mode: "allow_all", rules: [{ effect: "deny", capability: "fs.read" }], workspaceRoot: root, cwd: root });
    assert.equal((await blocked.evaluate({ sessionId: "s", toolCallId: "dir", toolName: "list", input: { path: root } })).decision, "deny");
  });

  test("asks for risky shell, allows low-risk reads, and keeps explicit deny under allow_all", async () => {
    const { root } = await rootFixture();
    const risky = await PolicyEngine.create({ mode: "ask_risky", rules: [], workspaceRoot: root, cwd: root, platform: "linux" });
    assert.equal(
      (await risky.evaluate({ sessionId: "s", toolCallId: "1", toolName: "read", input: { path: root } })).decision,
      "allow",
    );
    const sudo = await risky.evaluate({
      sessionId: "s",
      toolCallId: "2",
      toolName: "shell",
      input: { command: "sudo systemctl restart demo", cwd: root },
    });
    assert.equal(sudo.decision, "ask");
    assert.ok(sudo.riskReasons.some((reason) => reason.includes("privilege")));
    const readonlyDiagnostics = await risky.evaluate({
      sessionId: "s",
      toolCallId: "diagnostics",
      toolName: "shell",
      input: { command: "node --version 2>/dev/null; df -h .", cwd: root },
    });
    assert.equal(readonlyDiagnostics.decision, "allow");
    const deviceWrite = await risky.evaluate({
      sessionId: "s",
      toolCallId: "device-write",
      toolName: "shell",
      input: { command: "printf data >/dev/sdb", cwd: root },
    });
    assert.equal(deviceWrite.decision, "ask");
    assert.ok(deviceWrite.riskReasons.includes("disk or device mutation"));
    assert.equal(
      (
        await risky.evaluate({
          sessionId: "s",
          toolCallId: "schedule-read",
          toolName: "schedule",
          input: { action: "list" },
        })
      ).decision,
      "allow",
    );
    const scheduleWrite = await risky.evaluate({
      sessionId: "s",
      toolCallId: "schedule-write",
      toolName: "schedule",
      input: { action: "put", job: { id: "daily" } },
    });
    assert.equal(scheduleWrite.decision, "ask");
    assert.equal(scheduleWrite.capability, "schedule.write");
    const mcpDiscover = await risky.evaluate({
      sessionId: "s",
      toolCallId: "mcp-discover",
      toolName: "mcp_discover",
      input: { serverId: "local" },
    });
    assert.equal(mcpDiscover.decision, "ask");
    assert.equal(mcpDiscover.capability, "external.side_effect");
    assert.equal(
      (
        await risky.evaluate({
          sessionId: "s",
          toolCallId: "mcp-call",
          toolName: "mcp__local__read",
          input: {},
        })
      ).decision,
      "ask",
    );

    const permissive = await PolicyEngine.create({
      mode: "allow_all",
      rules: [{ effect: "deny", capability: "process.exec" }],
      workspaceRoot: root,
      cwd: root,
      platform: "linux",
    });
    assert.equal(
      (
        await permissive.evaluate({
          sessionId: "s",
          toolCallId: "3",
          toolName: "shell",
          input: { command: "printf ok", cwd: root },
        })
      ).decision,
      "deny",
    );
  });

  test("enforces a parent agent capability ceiling even under allow_all", async () => {
    const { root, state } = await rootFixture();
    const approvals = new ApprovalService({
      pendingPath: join(state, "pending.json"),
      auditPath: join(state, "audit.jsonl"),
      timeoutMs: 2_000,
    });
    await approvals.initialize();
    const policy = await PolicyEngine.create({ mode: "allow_all", rules: [], workspaceRoot: root, cwd: root });
    const result = await new PolicyToolGate(policy, approvals).authorize({
      sessionId: "agent:read-only",
      toolCallId: "write-attempt",
      toolName: "edit",
      input: { path: join(root, "result.txt") },
      deniedCapabilities: ["fs.write"],
    });
    assert.deepEqual(result, {
      decision: "deny",
      reason: "Denied by parent agent permission ceiling",
      terminate: false,
    });
    assert.equal(approvals.list().length, 0);
    const mcpResult = await new PolicyToolGate(policy, approvals).authorize({
      sessionId: "agent:read-only",
      toolCallId: "mcp-attempt",
      toolName: "mcp_call",
      input: { serverId: "local", toolName: "read" },
      deniedCapabilities: ["external.side_effect"],
    });
    assert.equal(mcpResult.decision, "deny");
    await approvals.close();
  });
});

describe("approval", () => {
  test("persists before publish and accepts only the first resolution", async () => {
    const { root, state } = await rootFixture();
    const pendingPath = join(state, "pending.json");
    const auditPath = join(state, "audit.jsonl");
    const published: ApprovalRequest[] = [];
    const service = new ApprovalService({
      pendingPath,
      auditPath,
      timeoutMs: 2_000,
      onRequested: (request) => published.push(request),
    });
    await service.initialize();
    const policy = await PolicyEngine.create({ mode: "ask_all", rules: [], workspaceRoot: root, cwd: root });
    const gate = new PolicyToolGate(policy, service);
    const authorization = gate.authorize({
      sessionId: "main",
      toolCallId: "tool-1",
      toolName: "shell",
      input: { command: "printf ok", cwd: root },
    });
    await waitFor(() => published.length === 1);
    const persisted = await readFile(pendingPath, "utf8");
    assert.match(persisted, new RegExp(published[0]?.id ?? "missing"));

    const id = published[0]?.id;
    assert.ok(id);
    assert.deepEqual(
      await service.resolve(id, { approved: true, scope: "once", actor: "test-client-a" }),
      { status: "resolved" },
    );
    assert.deepEqual(
      await service.resolve(id, { approved: false, scope: "once", actor: "test-client-b" }),
      { status: "already_resolved" },
    );
    assert.deepEqual(await authorization, { decision: "allow" });
    assert.equal(service.list().length, 0);
    await service.close();
  });

  test("fails closed on timeout and invalidates recovered approvals", async () => {
    const { root, state } = await rootFixture();
    const pendingPath = join(state, "pending.json");
    const auditPath = join(state, "audit.jsonl");
    const service = new ApprovalService({ pendingPath, auditPath, timeoutMs: 25 });
    await service.initialize();
    const policy = await PolicyEngine.create({ mode: "ask_all", rules: [], workspaceRoot: root, cwd: root });
    const gate = new PolicyToolGate(policy, service);
    const result = await gate.authorize({
      sessionId: "main",
      toolCallId: "tool-timeout",
      toolName: "shell",
      input: { command: "printf ok", cwd: root },
    });
    assert.equal(result.decision, "deny");
    assert.match(result.decision === "deny" ? result.reason : "", /approval-timeout/);

    const recovered: ApprovalRequest = {
      id: "old",
      sessionId: "main",
      agentPath: ["main"],
      toolCallId: "old-tool",
      capability: "process.exec",
      display: { summary: "old request" },
      riskReasons: [],
      requestedAt: new Date(0).toISOString(),
      expiresAt: new Date(1).toISOString(),
      allowedScopes: ["once"],
    };
    const { atomicWriteJson } = await import("../../src/storage/atomic.js");
    await atomicWriteJson(pendingPath, { version: 1, approvals: [recovered] });
    const restarted = new ApprovalService({ pendingPath, auditPath, timeoutMs: 25 });
    await restarted.initialize();
    assert.equal(restarted.list().length, 0);
    assert.match(await readFile(auditPath, "utf8"), /interrupted/);
  });

  test("rejects a scope that was not offered without consuming the pending approval", async () => {
    const { root, state } = await rootFixture();
    const published: ApprovalRequest[] = [];
    const service = new ApprovalService({
      pendingPath: join(state, "pending.json"),
      auditPath: join(state, "audit.jsonl"),
      timeoutMs: 2_000,
      onRequested: (request) => published.push(request),
    });
    await service.initialize();
    const policy = await PolicyEngine.create({ mode: "ask_all", rules: [], workspaceRoot: root, cwd: root });
    const authorization = new PolicyToolGate(policy, service).authorize({
      sessionId: "main",
      toolCallId: "tool-invalid-scope",
      toolName: "shell",
      input: { command: "printf ok", cwd: root },
    });
    await waitFor(() => published.length === 1);
    const id = published[0]?.id;
    assert.ok(id);
    assert.deepEqual(published[0]?.allowedScopes, ["once", "session"]);
    assert.deepEqual(
      await service.resolve(id, { approved: true, scope: "job", actor: "test-client" }),
      { status: "invalid_scope" },
    );
    assert.equal(service.list().length, 1);
    assert.deepEqual(
      await service.resolve(id, { approved: false, scope: "once", actor: "test-client" }),
      { status: "resolved" },
    );
    const result = await authorization;
    assert.equal(result.decision, "deny");
    await service.close();
  });

  test("restores exact job grants after restart while explicit deny remains authoritative", async () => {
    const { root, state } = await rootFixture();
    const pendingPath = join(state, "pending.json");
    const auditPath = join(state, "audit.jsonl");
    const grantsPath = join(state, "job-grants.json");
    const published: ApprovalRequest[] = [];
    const service = new ApprovalService({
      pendingPath,
      auditPath,
      grantsPath,
      timeoutMs: 2_000,
      onRequested: (request) => published.push(request),
    });
    await service.initialize();
    const askPolicy = await PolicyEngine.create({ mode: "ask_all", rules: [], workspaceRoot: root, cwd: root });
    const first = new PolicyToolGate(askPolicy, service).authorize({
      sessionId: "run:one",
      toolCallId: "tool-job-grant",
      toolName: "shell",
      input: { command: "printf first", cwd: root },
      agentPath: ["automation", "daily", "run-one"],
      runId: "run-one",
      jobId: "daily",
      allowedApprovalScopes: ["once", "session", "job"],
    });
    await waitFor(() => published.length === 1);
    const request = published[0];
    assert.ok(request);
    assert.deepEqual(request.agentPath, ["automation", "daily", "run-one"]);
    assert.equal(request.runId, "run-one");
    assert.equal(request.jobId, "daily");
    assert.deepEqual(request.allowedScopes, ["once", "session", "job"]);
    assert.deepEqual(
      await service.resolve(request.id, { approved: true, scope: "job", actor: "test-client" }),
      { status: "resolved" },
    );
    assert.deepEqual(await first, { decision: "allow" });
    assert.match(await readFile(grantsPath, "utf8"), /"jobId": "daily"/);
    await service.close();

    const reasked: ApprovalRequest[] = [];
    const restarted = new ApprovalService({
      pendingPath,
      auditPath,
      grantsPath,
      timeoutMs: 2_000,
      onRequested: (approval) => reasked.push(approval),
    });
    await restarted.initialize();
    const restoredGate = new PolicyToolGate(askPolicy, restarted);
    assert.deepEqual(
      await restoredGate.authorize({
        sessionId: "run:two",
        toolCallId: "tool-restored-grant",
        toolName: "shell",
        input: { command: "printf second", cwd: root },
        jobId: "daily",
        allowedApprovalScopes: ["once", "session", "job"],
      }),
      { decision: "allow" },
    );
    assert.equal(reasked.length, 0);

    const denyPolicy = await PolicyEngine.create({
      mode: "allow_all",
      rules: [{ effect: "deny", capability: "process.exec" }],
      workspaceRoot: root,
      cwd: root,
    });
    assert.deepEqual(
      await new PolicyToolGate(denyPolicy, restarted).authorize({
        sessionId: "run:three",
        toolCallId: "tool-denied-despite-grant",
        toolName: "shell",
        input: { command: "printf third", cwd: root },
        jobId: "daily",
      }),
      { decision: "deny", reason: "Denied by pSpore policy", terminate: false },
    );
    assert.equal(reasked.length, 0);
    await restarted.close();
  });

  test("fails closed when the durable job grant store is malformed", async () => {
    const { state } = await rootFixture();
    const grantsPath = join(state, "job-grants.json");
    const { atomicWriteJson } = await import("../../src/storage/atomic.js");
    await atomicWriteJson(grantsPath, { version: 1, grants: [{ version: 1, jobId: "missing-fields" }] });
    const service = new ApprovalService({
      pendingPath: join(state, "pending.json"),
      auditPath: join(state, "audit.jsonl"),
      grantsPath,
      timeoutMs: 25,
    });
    await assert.rejects(service.initialize(), /capability is invalid/);
  });
});

async function waitFor(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("Timed out waiting for predicate");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
