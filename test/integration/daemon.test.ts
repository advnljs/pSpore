import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, test } from "node:test";

import {
  AgentApplication,
  LISTED_ROOT_SESSIONS,
  RESTORED_ROOT_SESSIONS,
  SCHEDULED_SESSIONS_PER_JOB,
} from "../../src/application/agent-application.js";
import { defaultConfig } from "../../src/config/config.js";
import { encodeUnicodeText } from "../../src/documents/plain-text.js";
import { PsporeDaemon, type DaemonRuntimeFactoryContext } from "../../src/daemon/daemon.js";
import { ArticleStore } from "../../src/articles/store.js";
import type {
  Accepted,
  AgentHandle,
  AgentRuntimePort,
  AgentSessionSpec,
  ArticleDraftView,
  ResumeSessionSpec,
  RuntimeEvent,
  SessionMetadata,
  SessionView,
  TranscriptMessageSlice,
  TranscriptPage,
} from "../../src/domain/runtime.js";
import type { JobDefinition, RunRecord } from "../../src/automation/types.js";
import { DaemonBridge } from "../../src/desktop/daemon-bridge.js";
import { KernelLoop } from "../../src/kernel/loop.js";
import { ApprovalService } from "../../src/policy/approval-service.js";
import { DesktopStore } from "../../src/desktop/renderer/store.js";
import { ACTIVE_TRANSCRIPTS_CAPABILITY } from "../../src/protocol/active-transcripts.js";
import { ProtocolClient } from "../../src/protocol/client.js";
import { MAX_PUBLISHED_STRING_CHARS, publishedTextTruncation } from "../../src/protocol/limits.js";
import type { EventEnvelope } from "../../src/protocol/schema.js";
import { SessionCatalog } from "../../src/sessions/session-catalog.js";
import { atomicWriteJson } from "../../src/storage/atomic.js";
import { initializePsporeHome } from "../../src/storage/home.js";
import { conversationIntent } from "../../src/ui/shared/presentation.js";
import { TuiStore } from "../../src/ui/tui/store.js";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => Promise.all(cleanups.splice(0).map(async (cleanup) => cleanup())));

describe("daemon vertical slice", () => {
  test("becomes ready before a session, serves a prompt over UDS, and shuts down cleanly", async () => {
    const home = await mkdtemp(join(tmpdir(), "pspore-daemon-"));
    await initializePsporeHome(home);
    const config = defaultConfig(home);
    config.model = { provider: "fake", model: "fake", thinking: "off" };
    await atomicWriteJson(join(home, "config.json"), config);
    const runtime = new FakeRuntime();
    let toolNames: string[] = [];
    const daemon = await PsporeDaemon.start({
      home,
      runtimeFactory: async (context) => {
        toolNames = context.tools.map((tool) => tool.name);
        return runtime;
      },
      idFactory: sequence("daemon"),
    });
    const client = new ProtocolClient({ socketPath: daemon.paths.socket, clientId: "test-tui", idFactory: sequence("client") });
    cleanups.push(async () => {
      await client.close();
      await daemon.stop();
      await rm(home, { recursive: true, force: true });
    });

    const hello = await client.connect();
    assert.equal(hello.snapshot.daemon.phase, "ready");
    assert.equal(Object.keys(hello.snapshot.sessions).length, 0);
    assert.deepEqual(toolNames, [
      "list",
      "read",
      "document",
      "edit",
      "search",
      "shell",
      ...(process.platform === "linux" || process.platform === "win32" ? ["process_details"] : []),
      "article",
      "memory_append",
      "memory_remember",
      "memory_curate",
      "session_checkpoint",
      "notify",
      "schedule",
      "agent_spawn",
      "agent_send",
      "agent_join",
      "agent_cancel",
      "mcp_discover",
      "mcp_call",
    ]);
    const events: string[] = [];
    client.subscribe((event) => events.push(event.type));
    const accepted = await client.command<Accepted>("session.prompt", { text: "hello", mode: "prompt" }, {
      id: "prompt-once",
      sessionId: "main",
    });
    assert.equal(accepted.accepted, true);
    const duplicate = await client.command<Accepted>("session.prompt", { text: "hello", mode: "prompt" }, {
      id: "prompt-once",
      sessionId: "main",
    });
    assert.deepEqual(duplicate, accepted);
    assert.equal(runtime.promptCalls, 1);
    await waitFor(() => events.includes("run.settled"));
    const status = await client.command<{ sessions: Record<string, SessionView> }>("status.get", {});
    assert.equal(status.sessions["main"]?.messages.at(-1)?.text, "fake reply");

    await client.close();
    await daemon.stop();
    assert.equal(daemon.kernel.snapshot().daemon.phase, "stopped");
    await assert.rejects(access(daemon.paths.socket));
    await assert.rejects(access(daemon.paths.endpoint));
    await assert.rejects(access(daemon.paths.lock));
    assert.match(await readFile(join(home, "config.json"), "utf8"), /"fake"/);
  });

  test("loads current pinned memory for new sessions within the same daemon", async () => {
    const home = await configuredHome();
    const runtime = new FakeRuntime();
    let curate: DaemonRuntimeFactoryContext["tools"][number] | undefined;
    const daemon = await PsporeDaemon.start({
      home,
      runtimeFactory: async ({ tools }) => {
        curate = tools.find((tool) => tool.name === "memory_curate");
        return runtime;
      },
    });
    const client = new ProtocolClient({ socketPath: daemon.paths.socket, clientId: "pinned-memory" });
    cleanups.push(async () => {
      await client.close();
      await daemon.stop();
      await rm(home, { recursive: true, force: true });
    });
    await client.connect();
    const memoryPath = join(daemon.paths.workspace, "MEMORY.md");
    const initial = "# Curated Memory\n\n- Use the blue workspace.\n";
    await writeFile(memoryPath, initial);
    await client.command("session.prompt", { text: "Session A private conversation" }, { sessionId: "main" });
    await runtime.waitForIdle("main");
    assert.deepEqual(runtime.contextFiles.get("main")?.map(({ path }) => basename(path)), [
      "AGENTS.md", "SOUL.md", "USER.md", "MEMORY.md",
    ]);
    assert.equal(runtime.contextFiles.get("main")?.at(-1)?.content, initial);

    assert.ok(curate);
    const fact = "Save reports as plain text.";
    await assert.rejects(curate.execute("curate-memory", {
      expectedSha256: createHash("sha256").update(initial).digest("hex"),
      entries: [{ fact, sources: ["session:main"] }],
    }, undefined, undefined, {} as never), /current user's direct request/);
    assert.equal(await readFile(memoryPath, "utf8"), initial);
    const projected = `${initial.trimEnd()}\n\n## Entries\n\n- ${fact}\n`;
    const entryId = createHash("sha256").update(fact).digest("hex");
    const stored = `${projected.trimEnd()} _(sources: \`session:legacy-session\`)_\n  <!-- pSpore-memory-entry:${entryId} -->\n`;
    await writeFile(memoryPath, stored);
    const second = await client.command<SessionView>("session.create", { title: "Session B" });
    assert.equal(runtime.contextFiles.get(second.sessionId)?.at(-1)?.content, projected);
    assert.deepEqual(second.messages, []);

    await writeFile(memoryPath, "overlong memory ".repeat(6_000));
    await assert.rejects(client.command("session.create", {}), /exceeds maxPinnedTokens/);
    await client.command("session.prompt", { text: "Continue in A" }, { sessionId: "main" });
    await runtime.waitForIdle("main");
    assert.equal(runtime.contextFiles.size, 2);
    assert.equal(runtime.contextFiles.get("main")?.at(-1)?.content, initial);

    const corrected = "# Curated Memory\n\n- Use the green workspace.\n";
    await writeFile(memoryPath, corrected);
    await client.command("job.put", {
      job: { ...agentJobFile("fresh-memory"), payload: { prompt: "Use the latest memory" } },
      expectedSha256: null,
    });
    const run = await client.command<RunRecord>("job.run", { jobId: "fresh-memory" });
    assert.equal(run.status, "succeeded");
    assert.equal(runtime.contextFiles.get(run.sessionId ?? "")?.at(-1)?.content, corrected);
    assert.equal(runtime.contextFiles.get(second.sessionId)?.at(-1)?.content, projected);
  });

  test("validates pinned context at startup with no persisted sessions", async (t) => {
    const home = await configuredHome();
    t.after(() => rm(home, { recursive: true, force: true }));
    const { paths } = await initializePsporeHome(home);
    await writeFile(join(paths.workspace, "MEMORY.md"), "overlong memory ".repeat(6_000));
    await assert.rejects(PsporeDaemon.start({ home }), /exceeds maxPinnedTokens/);
    await assert.rejects(access(paths.lock), { code: "ENOENT" });
    await assert.rejects(access(paths.endpoint), { code: "ENOENT" });
  });

  test("parallel first sessions share runtime loading and can retry an unsuccessful load", async () => {
    const home = await configuredHome();
    const { paths } = await initializePsporeHome(home);
    const kernel = new KernelLoop(() => undefined);
    const approvals = new ApprovalService({
      pendingPath: join(paths.approvals, "pending.json"),
      auditPath: join(paths.audit, "approvals.jsonl"),
      timeoutMs: 30_000,
    });
    const catalog = await SessionCatalog.open({
      path: paths.sessionCatalog, sessionsRoot: paths.sessions, workspaceId: "test", cwd: paths.workspace,
    });
    let failLoad!: (error: Error) => void;
    let finishLoad!: (runtime: AgentRuntimePort) => void;
    let attempts = 0;
    const application = new AgentApplication({
      runtime: () => new Promise((resolve, reject) => {
        attempts += 1;
        failLoad = reject;
        finishLoad = resolve;
      }),
      kernel,
      approvals,
      notifications: { list: () => [] },
      sessionCatalog: catalog,
      sessionTemplate: { workspaceId: "test", cwd: paths.workspace, model: { provider: "fake", model: "fake" } },
      modelConfigured: true,
      builtinTools: [],
    });
    cleanups.push(async () => {
      finishLoad?.(new FakeRuntime());
      await application.dispose();
      await approvals.close();
      await rm(home, { recursive: true, force: true });
    });
    const create = (title: string): Promise<unknown> => application.handleCommand({
      v: 1, kind: "command", id: title, clientId: "lazy-runtime-test", type: "session.create", payload: { title },
    });

    await application.restoreRootSessions();
    assert.equal(attempts, 0);
    const first = Promise.allSettled([create("First"), create("Second")]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(attempts, 1);
    const error = new Error("test runtime load failed");
    failLoad(error);
    assert.deepEqual(await first, [{ status: "rejected", reason: error }, { status: "rejected", reason: error }]);
    assert.deepEqual(kernel.snapshot().sessions, {});

    const retry = Promise.all([create("Third"), create("Fourth")]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(attempts, 2);
    finishLoad(new FakeRuntime());
    await retry;
    await create("Fifth");
    assert.equal(attempts, 2);
    assert.equal(Object.keys(kernel.snapshot().sessions).length, 3);
  });

  test("runs a persisted command job through UDS and exposes its durable run state", async () => {
    const home = await configuredHome();
    const daemon = await PsporeDaemon.start({
      home,
      runtimeFactory: async () => new FakeRuntime(),
      idFactory: sequence("job-daemon"),
    });
    const client = new ProtocolClient({ socketPath: daemon.paths.socket, clientId: "job-client" });
    cleanups.push(async () => {
      await client.close();
      await daemon.stop();
      await rm(home, { recursive: true, force: true });
    });
    await client.connect();
    const jobChanges: number[] = [];
    client.subscribe((event) => {
      const payload = event.payload as { jobsChanged?: boolean };
      if (event.type === "daemon.state" && payload.jobsChanged) jobChanges.push(event.seq);
    });
    const created = await client.command<JobDefinition>("job.put", {
      job: jobFile("command-job"),
      expectedSha256: null,
    });
    assert.match(created.sourceSha256 ?? "", /^[a-f0-9]{64}$/);
    await waitFor(() => jobChanges.length === 1);
    await assert.rejects(
      client.command("job.put", { job: jobFile("command-job"), expectedSha256: null }),
      /update conflict/,
    );
    const jobs = await client.command<JobDefinition[]>("jobs.list", {});
    assert.deepEqual(jobs.map((job) => job.id), ["command-job"]);
    assert.equal(jobChanges.length, 1, "a rejected write does not invalidate the jobs list");
    await client.command("job.put", {
      job: { ...jobFile("command-job"), schedule: { cron: "0 1 1 1 *", timezone: "UTC" } },
      expectedSha256: created.sourceSha256,
    });
    await waitFor(() => jobChanges.length === 2);
    const updated = await client.command<JobDefinition[]>("jobs.list", {});
    assert.equal(updated[0]?.schedule.cron, "0 1 1 1 *");
    const run = await client.command<RunRecord>("job.run", { jobId: "command-job" });
    assert.equal(run.status, "succeeded");
    const runs = await client.command<RunRecord[]>("runs.list", {});
    assert.equal(runs.at(-1)?.id, run.id);
    assert.equal(daemon.kernel.snapshot().runs[run.id]?.status, "succeeded");
    const artifactDirectories = (await readdir(daemon.paths.artifacts, { withFileTypes: true })).filter(
      (entry) => entry.isDirectory() && entry.name !== "recovery",
    );
    assert.equal(artifactDirectories.length, 1);
    assert.match(
      await readFile(join(daemon.paths.artifacts, artifactDirectories[0]?.name ?? "missing", "output.log"), "utf8"),
      /scheduled-ok/,
    );
  });

  test("starts with a PowerShell-encoded job alongside a malformed job and keeps accepting schedules", async () => {
    const home = await configuredHome();
    const { paths } = await initializePsporeHome(home);
    const jobs = join(paths.workspace, "jobs");
    await writeFile(join(jobs, "existing.json"), encodeUnicodeText(JSON.stringify(jobFile("existing")), { encoding: "utf-16le", bom: true }));
    await writeFile(join(jobs, "invalid.json"), "{ invalid job");
    const warnings: string[] = [];
    const daemon = await PsporeDaemon.start({ home, onWarning: (warning) => warnings.push(warning) });
    const client = new ProtocolClient({ socketPath: paths.socket, clientId: "job-recovery-test" });
    cleanups.push(async () => {
      await client.close();
      await daemon.stop();
      await rm(home, { recursive: true, force: true });
    });
    const hello = await client.connect();
    assert.equal(hello.snapshot.daemon.phase, "degraded");
    assert.match(hello.snapshot.daemon.error ?? "", /invalid\.json/);
    assert.ok(warnings.some((warning) => warning.includes("invalid.json")));
    await client.command("job.put", { job: jobFile("other"), expectedSha256: null });
    const listed = await client.command<JobDefinition[]>("jobs.list", {});
    assert.deepEqual(listed.map((job) => job.id), ["existing", "other"]);
    assert.equal(await readFile(join(jobs, "invalid.json"), "utf8"), "{ invalid job");
  });

  test("keeps an older agent job whose token budget is below the minimum and runs it without that budget", async () => {
    const home = await configuredHome();
    const { paths } = await initializePsporeHome(home);
    const jobs = join(paths.workspace, "jobs");
    const legacy = {
      ...agentJobFile("menu"),
      budget: { maxTurns: 8, maxToolCalls: 40, maxInputTokens: 40_000, maxOutputTokens: 8_000, maxChildren: 0 },
    };
    await writeFile(join(jobs, "menu.json"), JSON.stringify(legacy));
    const warnings: string[] = [];
    const daemon = await PsporeDaemon.start({ home, onWarning: (warning) => warnings.push(warning) });
    const client = new ProtocolClient({ socketPath: paths.socket, clientId: "legacy-budget-test" });
    cleanups.push(async () => {
      await client.close();
      await daemon.stop();
      await rm(home, { recursive: true, force: true });
    });
    const hello = await client.connect();
    assert.equal(hello.snapshot.daemon.phase, "ready");
    assert.ok(warnings.some((warning) => warning.includes("menu.json")
      && warning.includes("maxInputTokens 40000 is below the agent job minimum 200000")
      && warning.includes("so its runs go without a budget")));
    const [menu] = await client.command<JobDefinition[]>("jobs.list", {});
    assert.equal(menu?.budget, undefined);
    await assert.rejects(
      client.command("job.put", { job: legacy, expectedSha256: menu?.sourceSha256 ?? null }),
      /maxInputTokens 40000 is below the agent job minimum 200000;.*Leave budget out unless the user asks for a limit/,
    );
  });

  test("runs each agent job in a new listed session that the user can continue once the run ends", async (t) => {
    const home = await configuredHome();
    const { paths } = await initializePsporeHome(home);
    const runtime = new FakeRuntime(false, paths.sessions);
    const created: AgentSessionSpec[] = [];
    const resumed: ResumeSessionSpec[] = [];
    const create = runtime.create.bind(runtime);
    const resume = runtime.resume.bind(runtime);
    t.mock.method(runtime, "create", async (spec: AgentSessionSpec) => {
      created.push(spec);
      return create(spec);
    });
    t.mock.method(runtime, "resume", async (spec: ResumeSessionSpec) => {
      resumed.push(spec);
      return resume(spec);
    });
    const daemon = await PsporeDaemon.start({ home, runtimeFactory: async () => runtime });
    const client = new ProtocolClient({ socketPath: paths.socket, clientId: "scheduled-session-test" });
    let restarted: PsporeDaemon | undefined;
    cleanups.push(async () => {
      runtime.finishAll();
      await client.close();
      await daemon.stop();
      await restarted?.stop();
      await rm(home, { recursive: true, force: true });
    });
    await client.connect();
    await client.command("job.put", { job: { ...agentJobFile("menu"), delivery: { kind: "local-notification" } }, expectedSha256: null });
    const pending = client.command<RunRecord>("job.run", { jobId: "menu" });

    await waitFor(() => Object.values(daemon.kernel.snapshot().sessions).some((session) =>
      session.rootSession?.scheduled?.jobId === "menu" && session.status === "running"));
    const working = Object.values(daemon.kernel.snapshot().sessions).find((session) => session.rootSession?.scheduled);
    const sessionId = working?.sessionId ?? "";
    const runId = working?.rootSession?.scheduled?.runId ?? "";
    assert.equal(sessionId, `session-run-${runId}`);
    assert.equal(working?.rootSession?.title, "menu");
    assert.equal(working?.rootSession?.titleSource, "user");
    assert.deepEqual(working?.messages.map(({ text }) => text), ["Write next week's menu"]);
    assert.equal(daemon.kernel.snapshot().runs[runId]?.sessionId, sessionId);
    assert.equal(Object.keys(daemon.kernel.snapshot().sessions).some((id) => id.startsWith("run:")), false);
    const spec = created.find((candidate) => candidate.sessionId === sessionId);
    assert.deepEqual(spec?.authorization, {
      agentPath: ["automation", "menu", runId],
      runId,
      jobId: "menu",
      allowedApprovalScopes: ["once", "session", "job"],
    });
    const catalog = JSON.parse(await readFile(paths.sessionCatalog, "utf8")) as { sessions: Array<Record<string, unknown>> };
    assert.deepEqual(catalog.sessions.find((record) => record["id"] === sessionId)?.["scheduled"], { jobId: "menu", runId });

    runtime.finishAll();
    const run = await pending;
    assert.equal(run.status, "succeeded");
    assert.equal(run.sessionId, sessionId);
    // Once the run settles, the session stays listed with what it showed, unloaded.
    await waitFor(() => daemon.kernel.snapshot().sessions[sessionId]?.dormant === true);
    const listed = daemon.kernel.snapshot().sessions[sessionId];
    assert.deepEqual(listed?.messages.map(({ text }) => text), ["Write next week's menu", "fake reply"]);
    assert.equal(listed?.rootSession?.scheduled?.runId, runId);
    assert.equal(resumed.length, 0);
    await waitFor(() => daemon.kernel.snapshot().notifications.some((notification) =>
      notification.source.kind === "run" && notification.source.sessionId === sessionId));
    // Pinning it needs no loading.
    await client.command("session.pin", { pinned: true }, { sessionId });
    assert.equal(daemon.kernel.snapshot().sessions[sessionId]?.rootSession?.pinned, true);
    assert.equal(daemon.kernel.snapshot().sessions[sessionId]?.dormant, true);

    // Replying loads it as an ordinary conversation, without the job's authority.
    await client.command("session.prompt", { text: "Make Thursday vegetarian", mode: "prompt" }, { sessionId });
    assert.equal(resumed.find((candidate) => candidate.sessionId === sessionId)?.authorization, undefined);
    assert.equal(daemon.kernel.snapshot().sessions[sessionId]?.dormant, undefined);
    runtime.finishAll();
    await runtime.waitForIdle(sessionId);
    const replied = JSON.parse(await readFile(paths.sessionCatalog, "utf8")) as { sessions: Array<Record<string, unknown>> };
    const record = replied.sessions.find((candidate) => candidate["id"] === sessionId);
    assert.deepEqual(record?.["scheduled"], { jobId: "menu", runId, replied: true });
    assert.equal(record?.["title"], "menu");

    // A restart lists it again like any other saved session.
    await client.close();
    await daemon.stop();
    restarted = await PsporeDaemon.start({ home, runtimeFactory: async () => new FakeRuntime(true, paths.sessions) });
    assert.equal(restarted.kernel.snapshot().sessions[sessionId]?.rootSession?.scheduled?.jobId, "menu");
  });

  test("ends a scheduled run when the user deletes its session while it works", async () => {
    const home = await configuredHome();
    const { paths } = await initializePsporeHome(home);
    const runtime = new FakeRuntime(false, paths.sessions);
    const daemon = await PsporeDaemon.start({ home, runtimeFactory: async () => runtime });
    const client = new ProtocolClient({ socketPath: paths.socket, clientId: "scheduled-delete-test" });
    cleanups.push(async () => {
      runtime.finishAll();
      await client.close();
      await daemon.stop();
      await rm(home, { recursive: true, force: true });
    });
    await client.connect();
    await client.command("job.put", { job: agentJobFile("menu"), expectedSha256: null });
    const running = () => Object.values(daemon.kernel.snapshot().sessions)
      .find((session) => session.rootSession?.scheduled && session.status === "running")?.sessionId;

    const deletedRun = client.command<RunRecord>("job.run", { jobId: "menu" });
    await waitFor(() => running() !== undefined);
    const doomed = running() ?? "";
    await client.command("session.delete", {}, { sessionId: doomed });
    const failed = await deletedRun;
    assert.equal(failed.status, "failed");
    assert.match(failed.error ?? "", /was deleted before the run finished/);
    assert.equal(daemon.kernel.snapshot().sessions[doomed], undefined);
    const catalog = JSON.parse(await readFile(paths.sessionCatalog, "utf8")) as { sessions: Array<Record<string, unknown>> };
    assert.equal(catalog.sessions.some((record) => record["id"] === doomed), false);

    // The job keeps running on schedule; the next run gets a session of its own.
    const next = client.command<RunRecord>("job.run", { jobId: "menu" });
    await waitFor(() => running() !== undefined && running() !== doomed);
    runtime.finishAll();
    assert.equal((await next).status, "succeeded");
  });

  test("keeps the newest sessions of each job and never removes one the user pinned or replied to", async () => {
    const home = await configuredHome();
    const { paths } = await initializePsporeHome(home);
    const runtime = new FakeRuntime(true, paths.sessions);
    const daemon = await PsporeDaemon.start({ home, runtimeFactory: async () => runtime });
    const client = new ProtocolClient({ socketPath: paths.socket, clientId: "scheduled-retention-test" });
    cleanups.push(async () => {
      await client.close();
      await daemon.stop();
      await rm(home, { recursive: true, force: true });
    });
    await client.connect();
    await client.command("job.put", { job: agentJobFile("menu"), expectedSha256: null });
    await client.command("session.prompt", { text: "An ordinary conversation", mode: "prompt" }, { sessionId: "main" });
    const runs: RunRecord[] = [];
    const runOnce = async () => {
      const run = await client.command<RunRecord>("job.run", { jobId: "menu" });
      assert.equal(run.status, "succeeded");
      runs.push(run);
      return run.sessionId ?? "";
    };
    const pinned = await runOnce();
    await client.command("session.pin", { pinned: true }, { sessionId: pinned });
    const repliedTo = await runOnce();
    await client.command("session.prompt", { text: "Swap Monday and Tuesday", mode: "prompt" }, { sessionId: repliedTo });
    await runtime.waitForIdle(repliedTo);
    for (let index = 0; index < SCHEDULED_SESSIONS_PER_JOB + 1; index++) await runOnce();

    const oldestPrunable = runs[2]?.sessionId ?? "";
    await waitFor(() => daemon.kernel.snapshot().sessions[oldestPrunable] === undefined);
    const catalog = JSON.parse(await readFile(paths.sessionCatalog, "utf8")) as { sessions: Array<Record<string, unknown>> };
    const listed = new Set(catalog.sessions.map((record) => String(record["id"])));
    assert.equal(listed.has(oldestPrunable), false);
    assert.ok(listed.has(pinned), "a pinned session is the user's");
    assert.ok(listed.has(repliedTo), "a session the user replied to is the user's");
    assert.ok(listed.has("main"), "ordinary sessions are never pruned");
    for (const run of runs.slice(3)) assert.ok(listed.has(run.sessionId ?? ""), `${run.id} is among the newest`);
    assert.equal(catalog.sessions.filter((record) => record["scheduled"] !== undefined).length, SCHEDULED_SESSIONS_PER_JOB + 2);
    // The run's history stays in the ledger after its session is gone.
    const ledger = await client.command<RunRecord[]>("runs.list", {});
    assert.equal(ledger.find((run) => run.id === runs[2]?.id)?.sessionId, oldestPrunable);
  });

  test("loads only recent sessions at startup and the rest when opened, with no limit on saved sessions", async (t) => {
    const home = await configuredHome();
    const { paths } = await initializePsporeHome(home);
    const seed = await PsporeDaemon.start({ home, runtimeFactory: async () => new FakeRuntime(true, paths.sessions) });
    const seedClient = new ProtocolClient({ socketPath: paths.socket, clientId: "seed-sessions" });
    await seedClient.connect();
    const template = await seedClient.command<SessionView>("session.create", { title: "Template" });
    await seedClient.close();
    await seed.stop();

    // A long history: more sessions than are listed, written as an older build left them.
    const catalog = JSON.parse(await readFile(paths.sessionCatalog, "utf8")) as { version: 1; sessions: Array<Record<string, unknown>> };
    const base = catalog.sessions.find((record) => record["id"] === template.sessionId) ?? {};
    const directory = dirname(String(base["sessionFile"]));
    const total = LISTED_ROOT_SESSIONS + 10;
    const at = (index: number) => new Date(Date.UTC(2026, 0, 1) + index * 60_000).toISOString();
    const sessions = await Promise.all(Array.from({ length: total }, async (_value, index) => {
      const id = `session-history-${String(index).padStart(4, "0")}`;
      const sessionFile = join(directory, `${id}.jsonl`);
      await writeFile(sessionFile, `${JSON.stringify(baseSnapshot({ ...({} as AgentSessionSpec), sessionId: id, cwd: String(base["cwd"]) }))}\n`);
      return {
        ...base,
        id,
        sessionFile,
        title: index === 400 ? "Plan the move" : `History ${index}`,
        titleSource: index === 400 ? "prompt" : "user",
        ...(index === 0 ? { pinned: true } : {}),
        createdAt: at(index),
        updatedAt: at(index),
      };
    }));
    await writeFile(paths.sessionCatalog, JSON.stringify({ version: 1, sessions }), { mode: 0o600 });

    const runtime = new FakeRuntime(true, paths.sessions);
    const resumed: string[] = [];
    const resume = runtime.resume.bind(runtime);
    t.mock.method(runtime, "resume", async (spec: ResumeSessionSpec) => {
      resumed.push(spec.sessionId);
      return resume(spec);
    });
    const daemon = await PsporeDaemon.start({ home, runtimeFactory: async () => runtime });
    const client = new ProtocolClient({ socketPath: paths.socket, clientId: "dormant-sessions" });
    cleanups.push(async () => {
      await client.close();
      await daemon.stop();
      await rm(home, { recursive: true, force: true });
    });
    const hello = await client.connect();
    assert.equal(hello.snapshot.daemon.phase, "ready");
    // The pinned session and the most recently used ones load; nothing else does.
    assert.equal(resumed.length, RESTORED_ROOT_SESSIONS + 1);
    assert.ok(resumed.includes("session-history-0000"));
    assert.ok(resumed.includes(`session-history-${String(total - 1).padStart(4, "0")}`));
    const roots = () => Object.values(daemon.kernel.snapshot().sessions).filter((session) => session.rootSession);
    assert.equal(roots().length, LISTED_ROOT_SESSIONS);
    assert.equal(roots().filter((session) => session.dormant).length, LISTED_ROOT_SESSIONS - RESTORED_ROOT_SESSIONS - 1);
    // The oldest unpinned sessions stay saved, unlisted.
    assert.equal(daemon.kernel.snapshot().sessions["session-history-0001"], undefined);
    assert.equal(daemon.kernel.snapshot().sessions["session-history-0010"], undefined);
    assert.equal(daemon.kernel.snapshot().sessions["session-history-0011"]?.dormant, true);
    assert.equal(hello.snapshot.sessions["session-history-0011"]?.dormant, true);
    // A title taken from the first message lists like one.
    assert.equal(daemon.kernel.snapshot().sessions["session-history-0400"]?.firstUserText, "Plan the move");

    const dormant = "session-history-0500";
    assert.deepEqual(daemon.kernel.snapshot().sessions[dormant]?.messages, []);
    assert.equal(await client.command("session.transcript", {}, { sessionId: dormant }), null);
    await client.command("session.rename", { title: "Renamed while unloaded" }, { sessionId: dormant });
    assert.equal(daemon.kernel.snapshot().sessions[dormant]?.rootSession?.title, "Renamed while unloaded");
    assert.equal(daemon.kernel.snapshot().sessions[dormant]?.dormant, true);
    const opened = await client.command<SessionView>("session.open", {}, { sessionId: dormant });
    assert.equal(opened.dormant, undefined);
    assert.equal(opened.rootSession?.title, "Renamed while unloaded");
    assert.equal(daemon.kernel.snapshot().sessions[dormant]?.dormant, undefined);
    assert.ok(resumed.includes(dormant));
    // Opening a loaded session changes nothing.
    await client.command("session.open", {}, { sessionId: dormant });
    assert.equal(resumed.filter((id) => id === dormant).length, 1);

    // Sending a message to an unloaded session loads it first.
    await client.command("session.prompt", { text: "Pick this back up", mode: "prompt" }, { sessionId: "session-history-0600" });
    await runtime.waitForIdle("session-history-0600");
    assert.deepEqual(runtime.required("session-history-0600").messages.map(({ text }) => text), ["Pick this back up", "fake reply"]);

    // An unloaded session deletes like any other.
    const deleted = await client.command<{ deleted: boolean }>("session.delete", {}, { sessionId: "session-history-0700" });
    assert.equal(deleted.deleted, true);
    assert.equal(daemon.kernel.snapshot().sessions["session-history-0700"], undefined);
    await assert.rejects(client.command("session.open", {}, { sessionId: "session-history-0700" }), /Root session does not exist/);

    // New sessions never fail for the size of the history; the list stays bounded.
    await client.command("session.create", { title: "New one" });
    await client.command("session.create", { title: "Another" });
    assert.equal(roots().length, LISTED_ROOT_SESSIONS);
    assert.equal(daemon.kernel.snapshot().sessions["session-history-0011"], undefined, "the oldest listed one makes room");
    assert.equal(daemon.kernel.snapshot().sessions["session-history-0012"]?.dormant, true);
    const saved = JSON.parse(await readFile(paths.sessionCatalog, "utf8")) as { sessions: Array<Record<string, unknown>> };
    assert.equal(saved.sessions.length, total - 1 /* deleted */ + 2 /* created */);
    assert.ok(saved.sessions.some((record) => record["id"] === "session-history-0011"), "unlisting deletes nothing");
  });

  test("publishes ready before a BOOT agent run settles", async () => {
    const home = await configuredHome();
    const config = defaultConfig(home);
    config.model = { provider: "fake", model: "fake", thinking: "off" };
    config.boot.enabled = true;
    await atomicWriteJson(join(home, "config.json"), config);
    await writeFile(join(home, "workspace", "BOOT.md"), "# Startup\n\nCheck the local workspace once.\n", { mode: 0o600 });
    const runtime = new FakeRuntime(false);
    const daemon = await PsporeDaemon.start({
      home,
      runtimeFactory: async () => runtime,
      idFactory: sequence("boot-daemon"),
    });
    const client = new ProtocolClient({ socketPath: daemon.paths.socket, clientId: "boot-client" });
    cleanups.push(async () => {
      runtime.finishAll();
      await client.close();
      await daemon.stop();
      await rm(home, { recursive: true, force: true });
    });
    const hello = await client.connect();
    assert.equal(hello.snapshot.daemon.phase, "ready");
    await waitFor(() => Object.values(daemon.kernel.snapshot().runs).some((run) => run.source === "boot" && run.status === "running"));
    assert.equal(daemon.kernel.snapshot().daemon.phase, "ready");
    await waitFor(() => Object.values(daemon.kernel.snapshot().sessions).some((session) =>
      session.sessionId.startsWith("run:") && session.status === "running"));
    runtime.finishAll();
    await waitFor(() => Object.values(daemon.kernel.snapshot().runs).some((run) => run.source === "boot" && run.status === "succeeded"));
    assert.equal(Object.keys(daemon.kernel.snapshot().sessions).some((sessionId) => sessionId.startsWith("run:")), false);
    await waitFor(() => daemon.kernel.snapshot().notifications.length > 0);
    assert.match(daemon.kernel.snapshot().notifications.at(-1)?.title ?? "", /Run boot: succeeded/);
  });

  test("deletes a parent with a running child and can reuse main without stale replies", async () => {
    const home = await configuredHome();
    const runtime = new FakeRuntime(false);
    const daemon = await PsporeDaemon.start({ home, runtimeFactory: async () => runtime, idFactory: sequence("delete-tree") });
    const client = new ProtocolClient({ socketPath: daemon.paths.socket, clientId: "delete-tree-client" });
    cleanups.push(async () => {
      runtime.finishAll();
      await client.close();
      await daemon.stop();
      await rm(home, { recursive: true, force: true });
    });
    await client.connect();
    await client.command("session.prompt", { text: "old conversation", mode: "prompt" }, { sessionId: "main" });
    runtime.finishAll();
    const child = await client.command<{ id: string; sessionId: string }>("agent.spawn", {
      parentId: "main", objective: "hold a running child", cwd: daemon.paths.workspace, workspaceMode: "shared-read",
      budget: { maxTurns: 2, maxToolCalls: 2, maxInputTokens: 1_000, maxOutputTokens: 500, maxChildren: 0 },
    });
    await waitFor(() => daemon.kernel.snapshot().sessions[child.sessionId]?.status === "running");
    const deleted = await client.command<{ deleted: boolean }>("session.delete", {}, { sessionId: "main" });
    assert.equal(deleted.deleted, true);
    assert.equal(daemon.kernel.snapshot().agents[child.id]?.status, "cancelled");
    assert.equal(daemon.kernel.snapshot().sessions["main"], undefined);
    // The cancelled child's runtime closes; what it did stays readable until the task is deleted.
    await waitFor(() => daemon.kernel.snapshot().sessions[child.sessionId]?.retired === true);
    await client.command("session.prompt", { text: "new conversation", mode: "prompt" }, { sessionId: "main" });
    assert.deepEqual(runtime.required("main").messages.map((message) => message.text), ["new conversation"]);
    assert.deepEqual(runtime.required("main").queue.followUp, []);
  });

  test("routes two concurrent child agents and user steering through UDS", async () => {
    const home = await configuredHome();
    const runtime = new FakeRuntime(false);
    const daemon = await PsporeDaemon.start({
      home,
      runtimeFactory: async () => runtime,
      idFactory: sequence("agent-daemon"),
    });
    const client = new ProtocolClient({ socketPath: daemon.paths.socket, clientId: "agent-client" });
    cleanups.push(async () => {
      runtime.finishAll();
      await client.close();
      await daemon.stop();
      await rm(home, { recursive: true, force: true });
    });
    await client.connect();

    await client.command("session.prompt", { text: "coordinate children", mode: "prompt" }, { sessionId: "main" });
    runtime.finishAll();
    await waitFor(() => runtime.required("main").status === "idle");
    const parentMemory = runtime.contextFiles.get("main")?.at(-1)?.content;
    const childMemory = "# Curated Memory\n\n- Store current results under reports.\n";
    await writeFile(join(daemon.paths.workspace, "MEMORY.md"), childMemory);

    const budget = {
      maxTurns: 2,
      maxToolCalls: 4,
      maxInputTokens: 1_000,
      maxOutputTokens: 500,
      maxChildren: 0,
    };
    const first = await client.command<{ id: string; sessionId: string }>("agent.spawn", {
      parentId: "main",
      objective: "inspect alpha",
      cwd: daemon.paths.workspace,
      workspaceMode: "shared-read",
      budget,
    });
    const second = await client.command<{ id: string; sessionId: string }>("agent.spawn", {
      parentId: "main",
      objective: "inspect beta",
      cwd: daemon.paths.workspace,
      workspaceMode: "shared-read",
      budget,
    });
    await waitFor(() => [first.sessionId, second.sessionId].every((id) => daemon.kernel.snapshot().sessions[id]?.status === "running"));
    assert.equal(runtime.contextFiles.get(first.sessionId)?.at(-1)?.content, childMemory);
    assert.equal(runtime.contextFiles.get(second.sessionId)?.at(-1)?.content, childMemory);
    assert.equal(runtime.contextFiles.get("main")?.at(-1)?.content, parentMemory);

    await client.command("agent.send", {
      agentId: first.id,
      message: "focus on the public API",
      mode: "steer",
    });
    assert.match(runtime.required(first.sessionId).messages.at(-1)?.text ?? "", /steer:focus on the public API/);

    runtime.finishAll();
    const joined = await client.command<Array<{ id: string; status: string; result?: { summary: string } }>>("agent.join", {
      agentIds: [first.id, second.id],
      timeoutMs: 1_000,
    });
    assert.deepEqual(joined.map((agent) => agent.status), ["succeeded", "succeeded"]);
    assert.ok(joined.every((agent) => agent.result?.summary === "fake reply"));
    // Tasks a person started are read in their own sessions: nothing is delivered to main.
    await waitFor(() => [first.sessionId, second.sessionId].every((id) => daemon.kernel.snapshot().sessions[id]?.retired === true));
    assert.equal(daemon.kernel.snapshot().agentMessages.filter((message) => message.recipientId === "main").length, 0);
    assert.ok(runtime.required("main").messages.every((message) => !message.text.includes("child-task-result")));
    assert.equal(runtime.required("main").status, "idle");
  });

  test("creates persistent root sessions and restores their full history after daemon restart", async () => {
    const home = await configuredHome();
    const first = await PsporeDaemon.start({
      home,
      runtimeFactory: async (context) => new FakeRuntime(true, context.paths.sessions),
      idFactory: sequence("session-first"),
    });
    const firstClient = new ProtocolClient({ socketPath: first.paths.socket, clientId: "session-first-client" });
    await firstClient.connect();
    const created = await firstClient.command<SessionView>("session.create", { title: "Persistent research" });
    await firstClient.command("session.prompt", { text: "remember this history", mode: "auto" }, { sessionId: created.sessionId });
    await waitFor(() => first.kernel.snapshot().sessions[created.sessionId]?.messages.at(-1)?.text === "fake reply");
    await firstClient.close();
    await first.stop();

    const second = await PsporeDaemon.start({
      home,
      runtimeFactory: async (context) => new FakeRuntime(true, context.paths.sessions),
      idFactory: sequence("session-second"),
    });
    const secondClient = new ProtocolClient({ socketPath: second.paths.socket, clientId: "session-second-client" });
    cleanups.push(async () => {
      await secondClient.close();
      await second.stop();
      await rm(home, { recursive: true, force: true });
    });
    const hello = await secondClient.connect();
    const restored = hello.snapshot.sessions[created.sessionId];
    assert.equal(restored?.rootSession?.title, "Persistent research");
    assert.deepEqual(restored?.messages.map((message) => message.text), ["remember this history", "fake reply"]);
    assert.equal(restored?.status, "idle");
    assert.match(await readFile(second.paths.sessionCatalog, "utf8"), new RegExp(created.sessionId));
  });

  test("refreshes pinned memory when a persisted session is retried in the same daemon", async (t) => {
    const home = await configuredHome();
    const first = await PsporeDaemon.start({
      home,
      runtimeFactory: async ({ paths }) => new FakeRuntime(true, paths.sessions),
    });
    const firstClient = new ProtocolClient({ socketPath: first.paths.socket, clientId: "pinned-resume-setup" });
    let second: PsporeDaemon | undefined;
    let secondClient: ProtocolClient | undefined;
    cleanups.push(async () => {
      await firstClient.close();
      await first.stop();
      await secondClient?.close();
      await second?.stop();
      await rm(home, { recursive: true, force: true });
    });
    await firstClient.connect();
    await firstClient.command("session.prompt", { text: "Preserve this history" }, { sessionId: "main" });
    await waitFor(() => first.kernel.snapshot().sessions["main"]?.messages.at(-1)?.text === "fake reply");
    await firstClient.close();
    await first.stop();

    const memoryPath = join(first.paths.workspace, "MEMORY.md");
    const initial = "# Curated Memory\n\n- Original startup note.\n";
    await writeFile(memoryPath, initial);
    const runtime = new FakeRuntime(true, first.paths.sessions);
    const resume = runtime.resume.bind(runtime);
    const attempts: ResumeSessionSpec[] = [];
    t.mock.method(runtime, "resume", async (spec: ResumeSessionSpec) => {
      attempts.push(spec);
      if (attempts.length === 1) throw new Error("temporary restore failure");
      return resume(spec);
    });
    second = await PsporeDaemon.start({ home, runtimeFactory: async () => runtime });
    secondClient = new ProtocolClient({ socketPath: second.paths.socket, clientId: "pinned-resume-retry" });
    const hello = await secondClient.connect();
    assert.match(hello.snapshot.daemon.error ?? "", /temporary restore failure/);
    assert.equal(attempts[0]?.contextFiles?.at(-1)?.content, initial);

    const corrected = "# Curated Memory\n\n- Corrected startup note.\n";
    await writeFile(memoryPath, corrected);
    await secondClient.command("session.prompt", { text: "Continue with corrected memory" }, { sessionId: "main" });
    await runtime.waitForIdle("main");
    assert.equal(attempts.length, 2);
    assert.equal(attempts[1]?.contextFiles?.at(-1)?.content, corrected);
    assert.deepEqual(runtime.required("main").messages.map(({ text }) => text), [
      "Preserve this history", "fake reply", "Continue with corrected memory", "fake reply",
    ]);
  });

  test("desktop and TUI keep the selected conversation during graceful shutdown and reconnect", async () => {
    const home = await configuredHome();
    const runtimeFactory = async (context: { paths: { sessions: string } }) => new FakeRuntime(true, context.paths.sessions);
    const old = await PsporeDaemon.start({ home, runtimeFactory });
    const socketPath = old.paths.socket;
    const terminal = new ProtocolClient({ socketPath, clientId: "shutdown-selection-tui", capabilities: [ACTIVE_TRANSCRIPTS_CAPABILITY] });
    const bridge = new DaemonBridge({ socketPath, stagingRoot: join(home, "workspace", "staging"), reconnectDelay: () => 10,
      versions: { pspore: "test", pi: "0.84.1", electron: "43.3.0", node: "24" } });
    let restarted: PsporeDaemon | undefined;
    cleanups.push(async () => {
      await bridge.stop();
      await terminal.close();
      await (restarted ?? old).stop();
      await rm(home, { recursive: true, force: true });
    });
    const tui = new TuiStore();
    const desktop = new DesktopStore();
    const observed = { desktop: [] as string[], tui: [] as string[] };
    const closed = new Set<string>();
    terminal.subscribe((event) => {
      tui.applyEvent(event);
      if (event.type === "session.closed") {
        const { sessionId } = event.payload as { sessionId: string };
        closed.add(sessionId);
        observed.tui.push(tui.snapshot().selectedSessionId);
      }
    });
    bridge.subscribe((frame) => {
      desktop.applyFrame(frame);
      if (frame.kind === "event" && frame.event.type === "session.closed") observed.desktop.push(desktop.snapshot().selectedSessionId);
    });
    tui.applyHello(await terminal.connect());
    const first = await terminal.command<SessionView>("session.create", { title: "Conversation A" });
    const other = await terminal.command<SessionView>("session.create", { title: "Conversation B" });
    await waitFor(() => Boolean(tui.snapshot().kernel.sessions[first.sessionId]));
    tui.selectSession(first.sessionId);
    bridge.start();
    await waitFor(() => Boolean(desktop.snapshot().kernel.sessions[first.sessionId]));
    desktop.selectSession(first.sessionId);

    await old.stop();
    await waitFor(() => observed.desktop.length === 2 && observed.tui.length === 2);
    assert.deepEqual([...closed].sort(), [first.sessionId, other.sessionId].sort());
    assert.deepEqual(observed, {
      desktop: [first.sessionId, first.sessionId],
      tui: [first.sessionId, first.sessionId],
    });
    for (const store of [desktop, tui]) {
      assert.equal(store.snapshot().kernel.sessions[first.sessionId]?.rootSession?.title, "Conversation A");
    }
    await terminal.close();

    restarted = await PsporeDaemon.start({ home, runtimeFactory });
    tui.applyHello(await terminal.connect());
    await waitFor(() => desktop.snapshot().kernel.daemon.instanceId === restarted?.instanceId);
    for (const store of [desktop, tui]) {
      const snapshot = store.snapshot();
      assert.equal(snapshot.selectedSessionId, first.sessionId);
      const draft = conversationIntent(snapshot.kernel, snapshot.selectedSessionId, "Unsubmitted draft for A", "auto");
      assert.equal(draft.sessionId, first.sessionId);
      assert.deepEqual(snapshot.kernel.notifications, []);
    }

    await terminal.command("session.delete", {}, { sessionId: first.sessionId });
    await waitFor(() => [desktop, tui].every((store) => store.snapshot().selectedSessionId === other.sessionId));
    for (const store of [desktop, tui]) assert.equal(store.snapshot().kernel.sessions[first.sessionId], undefined);
  });

  test("deletes a root session, its transcript and its catalog entry, and never restores it", async () => {
    const home = await configuredHome();
    const first = await PsporeDaemon.start({
      home,
      runtimeFactory: async (context) => new FakeRuntime(true, context.paths.sessions),
      idFactory: sequence("delete-first"),
    });
    const firstClient = new ProtocolClient({ socketPath: first.paths.socket, clientId: "delete-first-client" });
    await firstClient.connect();
    const doomed = await firstClient.command<SessionView>("session.create", { title: "Throwaway" });
    const kept = await firstClient.command<SessionView>("session.create", { title: "Keeper" });
    await firstClient.command("session.prompt", { text: "history to destroy", mode: "auto" }, { sessionId: doomed.sessionId });
    await waitFor(() => first.kernel.snapshot().sessions[doomed.sessionId]?.messages.at(-1)?.text === "fake reply");
    const transcript = first.kernel.snapshot().sessions[doomed.sessionId]?.sessionFile;
    assert.ok(transcript);
    await access(transcript);

    const deleted = await firstClient.command<{ sessionId: string; title?: string; transcriptRemoved: boolean }>(
      "session.delete",
      {},
      { sessionId: doomed.sessionId },
    );
    assert.equal(deleted.sessionId, doomed.sessionId);
    assert.equal(deleted.title, "Throwaway");
    assert.equal(deleted.transcriptRemoved, true);
    // The session leaves live state, the catalog and the filesystem together.
    assert.equal(first.kernel.snapshot().sessions[doomed.sessionId], undefined);
    assert.ok(first.kernel.snapshot().sessions[kept.sessionId]);
    await assert.rejects(access(transcript), /ENOENT/);
    assert.doesNotMatch(await readFile(first.paths.sessionCatalog, "utf8"), new RegExp(doomed.sessionId));
    await assert.rejects(
      firstClient.command("session.delete", {}, { sessionId: doomed.sessionId }),
      /session_not_found|does not exist/,
    );
    await firstClient.close();
    await first.stop();

    const second = await PsporeDaemon.start({
      home,
      runtimeFactory: async (context) => new FakeRuntime(true, context.paths.sessions),
      idFactory: sequence("delete-second"),
    });
    const secondClient = new ProtocolClient({ socketPath: second.paths.socket, clientId: "delete-second-client" });
    cleanups.push(async () => {
      await secondClient.close();
      await second.stop();
      await rm(home, { recursive: true, force: true });
    });
    const hello = await secondClient.connect();
    assert.equal(hello.snapshot.sessions[doomed.sessionId], undefined);
    assert.equal(hello.snapshot.sessions[kept.sessionId]?.rootSession?.title, "Keeper");
  });

  test("automatically queues a normal send while running and can promote it for direct delivery", async () => {
    const home = await configuredHome();
    const runtime = new FakeRuntime(false);
    const daemon = await PsporeDaemon.start({
      home,
      runtimeFactory: async () => runtime,
      idFactory: sequence("queue-daemon"),
    });
    const client = new ProtocolClient({ socketPath: daemon.paths.socket, clientId: "queue-client" });
    cleanups.push(async () => {
      runtime.finishAll();
      await client.close();
      await daemon.stop();
      await rm(home, { recursive: true, force: true });
    });
    await client.connect();
    await client.command("session.prompt", { text: "start", mode: "auto" }, { sessionId: "main" });
    await client.command("session.prompt", { text: "queued next", mode: "auto" }, { sessionId: "main" });
    await waitFor(() => daemon.kernel.snapshot().sessions["main"]?.queue.followUp[0] === "queued next");
    await client.command("session.queue.send-now", { index: 0 }, { sessionId: "main" });
    await waitFor(() => daemon.kernel.snapshot().sessions["main"]?.queue.steering[0] === "queued next");
    assert.deepEqual(daemon.kernel.snapshot().sessions["main"]?.queue.followUp, []);
  });

  test("lazily discovers configured MCP schemas through UDS and publishes health", async () => {
    const home = await configuredHome();
    const config = defaultConfig(home);
    config.model = { provider: "fake", model: "fake", thinking: "off" };
    const fixture = fileURLToPath(new URL("../fixtures/fake-mcp-server.ts", import.meta.url));
    config.mcpServers = [{
      id: "fixture",
      enabled: true,
      trust: "trusted-local",
      transport: {
        type: "stdio",
        command: process.execPath,
        args: ["--import", "tsx", fixture],
        cwd: process.cwd(),
        envRefs: {},
      },
      allowedTools: ["echo"],
      deniedTools: ["mutate"],
      idleTimeoutMs: 60_000,
      requestTimeoutMs: 2_000,
    }];
    await atomicWriteJson(join(home, "config.json"), config);
    const daemon = await PsporeDaemon.start({
      home,
      runtimeFactory: async () => new FakeRuntime(),
      idFactory: sequence("mcp-daemon"),
    });
    const client = new ProtocolClient({ socketPath: daemon.paths.socket, clientId: "mcp-client" });
    cleanups.push(async () => {
      await client.close();
      await daemon.stop();
      await rm(home, { recursive: true, force: true });
    });
    await client.connect();

    const before = await client.command<Array<{ serverId: string; status: string }>>("mcp.servers", {});
    assert.deepEqual(before.map((server) => [server.serverId, server.status]), [["fixture", "idle"]]);
    const tools = await client.command<Array<{ name: string; normalizedName: string }>>("mcp.discover", {
      serverId: "fixture",
    });
    assert.deepEqual(tools.map((tool) => [tool.name, tool.normalizedName]), [["echo", "mcp__fixture__echo"]]);
    const activated = await client.command<Array<{ normalizedName: string }>>("mcp.tools", {});
    assert.deepEqual(activated.map((tool) => tool.normalizedName), ["mcp__fixture__echo"]);
    await waitFor(() => daemon.kernel.snapshot().mcpServers["fixture"]?.status === "ready");
    assert.equal(daemon.kernel.snapshot().mcpServers["fixture"]?.toolCount, 1);
    assert.equal(daemon.kernel.snapshot().daemon.phase, "ready");
  });

  test("inspects and installs a staged skill through UDS without trusting staged content implicitly", async () => {
    const home = await configuredHome();
    const staged = join(home, "workspace", "staging", "daemon-skill");
    await mkdir(staged, { recursive: true });
    await writeFile(join(staged, "SKILL.md"), [
      "---",
      "name: daemon-skill",
      "description: Exercises explicit resource installation over the local protocol.",
      "---",
      "",
      "# Daemon skill",
      "",
    ].join("\n"));
    const daemon = await PsporeDaemon.start({
      home,
      runtimeFactory: async () => new FakeRuntime(),
      idFactory: sequence("resource-daemon"),
    });
    const client = new ProtocolClient({ socketPath: daemon.paths.socket, clientId: "resource-client" });
    cleanups.push(async () => {
      await client.close();
      await daemon.stop();
      await rm(home, { recursive: true, force: true });
    });
    const hello = await client.connect();
    assert.deepEqual(hello.snapshot.resources, {});
    assert.deepEqual(await client.command("skills.list", {}), []);

    const inspected = await client.command<{ digest: string; installable: boolean }>("resources.inspect", {
      stagingPath: "daemon-skill",
    });
    assert.equal(inspected.installable, true);
    const installed = await client.command<{ record: { digest: string }; health: { status: string } }>("resources.install", {
      stagingPath: "daemon-skill",
      expectedDigest: inspected.digest,
    });
    assert.equal(installed.record.digest, inspected.digest);
    assert.equal(installed.health.status, "active");
    await waitFor(() => daemon.kernel.snapshot().resources["skill:daemon-skill"]?.status === "active");
    const listed = await client.command<Array<{ record: { name: string } }>>("skills.list", {});
    assert.deepEqual(listed.map((entry) => entry.record.name), ["daemon-skill"]);

    // A skill the user drops into the workspace appears in the catalog without a restart or an install.
    const own = join(home, "workspace", "skills", "ccb-mail");
    await mkdir(own, { recursive: true });
    await writeFile(join(own, "SKILL.md"), "---\nname: ccb-mail\ndescription: Sends and reads mail.\n---\n");
    const catalog = await client.command<Array<{ name: string; source: string; status: string; path: string }>>("skills.catalog", {});
    assert.deepEqual(
      catalog.filter((entry) => entry.source !== "bundled").map((entry) => [entry.source, entry.name, entry.status]),
      [["installed", "daemon-skill", "active"], ["workspace", "ccb-mail", "active"]],
    );
    assert.equal(catalog.find((entry) => entry.name === "ccb-mail")?.path, join(own, "SKILL.md"));
    await assert.rejects(client.command("skills.catalog", { unexpected: true }));

    await client.command("resources.disable", {
      kind: "skill",
      name: "daemon-skill",
      expectedDigest: inspected.digest,
    });
    await waitFor(() => daemon.kernel.snapshot().resources["skill:daemon-skill"]?.status === "disabled");
  });

  test("activates an exact trusted host plugin only after config grant and daemon restart", async () => {
    const home = await configuredHome();
    const marker = join(home, "plugin-lifecycle.log");
    const staged = join(home, "workspace", "staging", "daemon-plugin");
    await mkdir(staged, { recursive: true });
    await writeFile(join(staged, "pspore.plugin.json"), `${JSON.stringify({
      apiVersion: 1,
      name: "daemon-plugin",
      version: "1.0.0",
      entry: "index.mjs",
      capabilities: ["diagnostic.write"],
      contributes: [],
    }, null, 2)}\n`);
    await writeFile(join(staged, "index.mjs"), [
      'import { appendFile } from "node:fs/promises";',
      `const marker = ${JSON.stringify(marker)};`,
      "export default {",
      "  async start(context) { await appendFile(marker, `start:${context.digest}\\n`); },",
      "  health() { return { status: 'ready' }; },",
      "  async stop(reason) { await appendFile(marker, `stop:${reason}\\n`); },",
      "};",
      "",
    ].join("\n"));

    const first = await PsporeDaemon.start({
      home,
      runtimeFactory: async () => new FakeRuntime(),
      idFactory: sequence("plugin-install-daemon"),
    });
    const firstClient = new ProtocolClient({ socketPath: first.paths.socket, clientId: "plugin-install-client" });
    let second: PsporeDaemon | undefined;
    let secondClient: ProtocolClient | undefined;
    cleanups.push(async () => {
      await firstClient.close();
      await first.stop();
      await secondClient?.close();
      await second?.stop();
      await rm(home, { recursive: true, force: true });
    });
    await firstClient.connect();
    const inspection = await firstClient.command<{ digest: string }>("resources.inspect", { stagingPath: "daemon-plugin" });
    await firstClient.command("resources.install", {
      stagingPath: "daemon-plugin",
      expectedDigest: inspection.digest,
    });
    await assert.rejects(access(marker));
    await firstClient.close();
    await first.stop();

    const config = defaultConfig(home);
    config.model = { provider: "fake", model: "fake", thinking: "off" };
    config.plugins = [{
      name: "daemon-plugin",
      enabled: true,
      digest: inspection.digest,
      grantedCapabilities: ["diagnostic.write"],
    }];
    await atomicWriteJson(join(home, "config.json"), config);
    second = await PsporeDaemon.start({
      home,
      runtimeFactory: async () => new FakeRuntime(),
      idFactory: sequence("plugin-active-daemon"),
    });
    secondClient = new ProtocolClient({ socketPath: second.paths.socket, clientId: "plugin-active-client" });
    const hello = await secondClient.connect();
    assert.equal(hello.snapshot.daemon.phase, "ready");
    assert.equal(hello.snapshot.resources["host-plugin:daemon-plugin"]?.status, "ready");
    const plugins = await secondClient.command<Array<{ health: { status: string } }>>("plugins.list", {});
    assert.deepEqual(plugins.map((entry) => entry.health.status), ["ready"]);
    assert.match(await readFile(marker, "utf8"), new RegExp(`start:${inspection.digest}`));
    await secondClient.close();
    await second.stop();
    assert.match(await readFile(marker, "utf8"), /stop:daemon shutdown/);
  });

  test("serves a streaming article call as the text the panel draws, edits applied to the version they revise", async () => {
    const home = await configuredHome();
    const runtime = new FakeRuntime();
    const daemon = await PsporeDaemon.start({
      home,
      runtimeFactory: async () => runtime,
      idFactory: sequence("article-daemon"),
    });
    const client = new ProtocolClient({ socketPath: daemon.paths.socket, clientId: "article-panel" });
    cleanups.push(async () => {
      await client.close();
      await daemon.stop();
      await rm(home, { recursive: true, force: true });
    });
    await client.connect();
    const saved = await new ArticleStore(join(home, "workspace", "articles"))
      .create({ sessionId: "main", title: "雨", content: "# 雨\n\n第一段。\n\n第二段。" });
    const read = (toolCallId: string, sessionId = "main") => client.command<Record<string, unknown> | null>(
      "article.preview",
      { toolCallId, offset: 0, limit: MAX_PUBLISHED_STRING_CHARS },
      { sessionId },
    );

    // Opened on the call alone: the version being revised is what shows.
    runtime.drafts.set("call-open", { toolCallId: "call-open", sessionId: "main", action: "update", articleId: saved.id });
    const opened = await read("call-open");
    assert.equal(opened?.["whole"], true);
    assert.equal(opened?.["baseVersion"], 1);
    assert.equal(opened?.["edits"], 0);
    assert.equal(opened?.["text"], "# 雨\n\n第一段。\n\n第二段。");

    runtime.drafts.set("call-edit", {
      toolCallId: "call-edit",
      sessionId: "main",
      action: "update",
      articleId: saved.id,
      edits: [{ find: "第二段。", replace: "改写后的第二" }],
      editOpen: true,
    });
    const edited = await read("call-edit");
    assert.equal(edited?.["whole"], true);
    assert.equal(edited?.["edits"], 1);
    assert.equal(edited?.["text"], "# 雨\n\n第一段。\n\n改写后的第二");

    // A full draft is the start of the next version, with the version it replaces named.
    runtime.drafts.set("call-rewrite", { toolCallId: "call-rewrite", sessionId: "main", action: "update", articleId: saved.id, content: "# 雨\n\n新" });
    const rewrite = await read("call-rewrite");
    assert.equal(rewrite?.["whole"], false);
    assert.equal(rewrite?.["baseVersion"], 1);
    assert.equal(rewrite?.["text"], "# 雨\n\n新");

    runtime.drafts.set("call-new", { toolCallId: "call-new", sessionId: "main", action: "create", title: "新" });
    const fresh = await read("call-new");
    assert.equal(fresh?.["whole"], false);
    assert.equal(fresh?.["length"], 0);
    assert.equal("baseVersion" in (fresh ?? {}), false);

    // Another session's draft, and an article of another session, stay unreadable.
    assert.equal(await read("call-edit", "other"), null);
    runtime.drafts.set("call-foreign", { toolCallId: "call-foreign", sessionId: "other", action: "update", articleId: saved.id, edits: [] });
    assert.equal(await read("call-foreign", "other"), null);
  });

  test("stays reachable for the desktop client when a session holds bytes that were never text", async () => {
    const home = await configuredHome();
    const runtime = new FakeRuntime();
    const daemon = await PsporeDaemon.start({
      home,
      runtimeFactory: async () => runtime,
      idFactory: sequence("binary-daemon"),
    });
    const seed = new ProtocolClient({ socketPath: daemon.paths.socket, clientId: "binary-seed" });
    await seed.connect();
    await seed.command<Accepted>("session.prompt", { text: "summarize the docx", mode: "prompt" }, { sessionId: "main" });
    await seed.close();
    // Reading a .docx — a ZIP — decodes to text carrying NUL bytes. The client
    // refuses any string holding one, and it refuses the whole snapshot, which
    // arrives again on every reconnect: the desktop never recovered on its own.
    const nul = String.fromCharCode(0);
    runtime.seedMessage("main", "tool", `path: /home/user/notes.docx\n\nPK${nul}${nul}binary`, "entry-binary");
    // The seeded message only reaches the authoritative snapshot once an event
    // re-renders the session view, and the snapshot is what the hello carries.
    runtime.emit("main", "transcript.item.finished", false, { item: finishedItem("main", "done") });
    await waitFor(() => daemon.kernel.snapshot().sessions["main"]?.messages.at(-1)?.text.includes(nul) === true, 5_000);

    const bridge = new DaemonBridge({
      socketPath: daemon.paths.socket,
      stagingRoot: join(home, "workspace", "staging"),
      versions: { pspore: "0.1.20", pi: "0.84.1", electron: "43.3.0", node: process.versions.node },
      reconnectDelay: () => 20,
    });
    cleanups.push(async () => {
      await bridge.stop();
      await daemon.stop();
      await rm(home, { recursive: true, force: true });
    });
    bridge.start();
    await waitFor(() => bridge.bootstrap().connection.phase === "connected", 5_000);
    assert.equal(bridge.bootstrap().connection.attempt, 0);
    // The authoritative snapshot the desktop holds is the proof: it got through
    // validation, and the refused character was replaced rather than dropped.
    const published = bridge.bootstrap().snapshot?.sessions["main"]?.messages.at(-1)?.text ?? "";
    assert.equal(published.includes(nul), false);
    assert.match(published, /PK\uFFFD\uFFFDbinary$/);

    // A reconnect replays the same snapshot, which is where the lock-out showed.
    await bridge.stop();
    bridge.start();
    await waitFor(() => bridge.bootstrap().connection.phase === "connected", 5_000);
    assert.equal(bridge.bootstrap().connection.phase, "connected");
  });

  test("stays reachable for the desktop client when a session holds an oversized message", async () => {
    const home = await configuredHome();
    const runtime = new FakeRuntime();
    const daemon = await PsporeDaemon.start({
      home,
      runtimeFactory: async () => runtime,
      idFactory: sequence("oversized-daemon"),
    });
    const seed = new ProtocolClient({ socketPath: daemon.paths.socket, clientId: "oversized-seed" });
    await seed.connect();
    await seed.command<Accepted>("session.prompt", { text: "read the log", mode: "prompt" }, { sessionId: "main" });
    await seed.close();
    // A long tool result or a big model answer used to travel verbatim into the
    // authoritative snapshot. The desktop client rejected the frame, and since
    // the snapshot arrives on every reconnect, restarting never recovered it.
    const oversized = `${"x".repeat(299_999)}!`;
    runtime.seedMessage("main", "assistant", oversized, "entry-oversized");

    const bridge = new DaemonBridge({
      socketPath: daemon.paths.socket,
      stagingRoot: join(home, "workspace", "staging"),
      versions: { pspore: "0.1.18", pi: "0.84.1", electron: "43.3.0", node: process.versions.node },
      reconnectDelay: () => 20,
    });
    cleanups.push(async () => {
      await bridge.stop();
      await daemon.stop();
      await rm(home, { recursive: true, force: true });
    });
    bridge.start();
    await waitFor(() => bridge.bootstrap().connection.phase === "connected", 5_000);

    const client = new ProtocolClient({ socketPath: daemon.paths.socket, clientId: "oversized-client" });
    cleanups.push(async () => client.close());
    const events: EventEnvelope[] = [];
    client.subscribe((event) => events.push(event));
    await client.connect();
    runtime.emit("main", "transcript.item.finished", false, { item: finishedItem("main", "done") });
    await waitFor(() => events.some((event) => event.type === "transcript.item.finished"), 5_000);
    await waitFor(() => bridge.bootstrap().connection.phase === "connected", 5_000);
    assert.equal(bridge.bootstrap().connection.phase, "connected");
    assert.equal(bridge.bootstrap().connection.attempt, 0);

    // The published copy says how much it had to cut, and the reader can ask for
    // the rest one publishable slice at a time.
    const view = await client.command<SessionView>("session.snapshot", {}, { sessionId: "main" });
    const published = view.messages.at(-1)?.text ?? "";
    assert.equal(published.length, MAX_PUBLISHED_STRING_CHARS);
    assert.deepEqual(publishedTextTruncation(published), { kept: MAX_PUBLISHED_STRING_CHARS, total: oversized.length });

    let restored = "";
    for (let request = 0; request < 10 && restored.length < oversized.length; request += 1) {
      const slice = await client.command<TranscriptMessageSlice>(
        "session.message",
        { id: "entry-oversized", offset: restored.length, limit: MAX_PUBLISHED_STRING_CHARS },
        { sessionId: "main" },
      );
      assert.equal(slice.offset, restored.length);
      assert.equal(slice.length, oversized.length);
      assert.ok(slice.text.length <= MAX_PUBLISHED_STRING_CHARS, "a slice must never need truncating on its way out");
      restored += slice.text;
    }
    assert.equal(restored, oversized);

    // An index addresses the same message, and an unknown one is an error rather
    // than a silently wrong message.
    const byIndex = await client.command<TranscriptMessageSlice>(
      "session.message",
      { index: view.messageOffset + view.messages.length - 1, limit: 4 },
      { sessionId: "main" },
    );
    assert.equal(byIndex.id, "entry-oversized");
    assert.equal(byIndex.text, "xxxx");
    await assert.rejects(
      client.command("session.message", { id: "entry-missing", limit: 4 }, { sessionId: "main" }),
      /unavailable/,
    );
  });

  test("broadcasts a bounded transcript tail and serves older history on request", async () => {
    const home = await configuredHome();
    const runtime = new FakeRuntime();
    const daemon = await PsporeDaemon.start({
      home,
      runtimeFactory: async () => runtime,
      idFactory: sequence("tail-daemon"),
    });
    const client = new ProtocolClient({ socketPath: daemon.paths.socket, clientId: "tail-client" });
    cleanups.push(async () => {
      await client.close();
      await daemon.stop();
      await rm(home, { recursive: true, force: true });
    });
    await client.connect();
    await client.command<Accepted>("session.prompt", { text: "start", mode: "prompt" }, { sessionId: "main" });
    await waitFor(() => runtime.required("main").messages.length >= 2);
    for (let index = 0; index < 600; index += 1) runtime.seedMessage("main", "assistant", `line ${index}`);

    const events: EventEnvelope[] = [];
    client.subscribe((event) => events.push(event));
    runtime.emit("main", "run.settled", false, {});
    await waitFor(() => events.some((event) => event.type === "run.settled"));

    const view = (events.find((event) => event.type === "run.settled")?.payload as {
      session: { messages: unknown[]; messageOffset: number; messageCount: number };
    }).session;
    // The broadcast stays the same size whether the session holds 60 messages
    // or 60000; the rest is fetched only when someone scrolls back to it.
    assert.equal(view.messages.length, 200);
    assert.equal(view.messageCount, 602);
    assert.equal(view.messageOffset, 402);

    const page = await client.command<{ from: number; count: number; messages: Array<{ text: string }> }>(
      "session.transcript",
      { from: 5, limit: 3 },
      { sessionId: "main" },
    );
    assert.equal(page.count, 602);
    assert.equal(page.from, 5);
    assert.deepEqual(page.messages.map((message) => message.text), ["line 3", "line 4", "line 5"]);

    const tail = await client.command<{ from: number; messages: unknown[] }>(
      "session.transcript",
      { limit: 10 },
      { sessionId: "main" },
    );
    assert.equal(tail.from, 592);
    assert.equal(tail.messages.length, 10);

    // A fresh handshake pays the same bounded price.
    const second = new ProtocolClient({ socketPath: daemon.paths.socket, clientId: "tail-client-2" });
    cleanups.push(async () => second.close());
    const hello = await second.connect();
    assert.equal(hello.snapshot.sessions["main"]?.messages.length, 200);
    assert.equal(hello.snapshot.sessions["main"]?.messageCount, 602);
  });

  test("keeps streaming cheap by attaching the session only where clients need it", async () => {
    const home = await configuredHome();
    const runtime = new FakeRuntime();
    const daemon = await PsporeDaemon.start({
      home,
      runtimeFactory: async () => runtime,
      idFactory: sequence("stream-daemon"),
    });
    const client = new ProtocolClient({ socketPath: daemon.paths.socket, clientId: "stream-client" });
    cleanups.push(async () => {
      await client.close();
      await daemon.stop();
      await rm(home, { recursive: true, force: true });
    });
    await client.connect();
    const events: EventEnvelope[] = [];
    client.subscribe((event) => events.push(event));

    await client.command<Accepted>("session.prompt", { text: "hello", mode: "prompt" }, { sessionId: "main" });
    await waitFor(() => events.some((event) => event.type === "run.settled"));

    // A transcript rebuilt and shipped for every streamed token is what made a
    // long run stall the daemon and drop its clients.
    runtime.emit("main", "transcript.delta", true, { itemId: "item-1", kind: "text", delta: "chunk" });
    runtime.emit("main", "tool.started", false, { toolName: "shell" });
    runtime.emit("main", "tool.completed", false, { toolName: "shell" });
    await waitFor(() => events.filter((event) => event.type === "tool.completed").length === 1);

    const payload = (type: string): Record<string, unknown> =>
      events.find((event) => event.type === type)?.payload as Record<string, unknown>;
    const sessionOf = (type: string) => payload(type)["session"] as Record<string, unknown> | undefined;
    // A streamed token carries nothing but the delta and the item it belongs to.
    assert.equal(payload("transcript.delta")["session"], undefined);
    assert.equal(payload("transcript.delta")["revision"], undefined);
    assert.equal(payload("transcript.delta")["itemId"], "item-1");
    // A finished item carries its own text, so clients append it; only the end
    // of a run re-establishes the authoritative transcript wholesale.
    assert.ok(Array.isArray(sessionOf("run.settled")?.["messages"]));
    assert.equal((payload("transcript.item.finished")["item"] as Record<string, unknown>)["text"], "fake reply");
    // Everything else keeps clients current at constant cost: status, usage and
    // queue travel, the transcript does not.
    for (const type of ["tool.started", "tool.completed", "run.started", "transcript.item.finished"]) {
      const session = sessionOf(type);
      assert.ok(session, `${type} must still carry session metadata`);
      assert.equal(session["messages"], undefined, `${type} must not carry a transcript`);
      assert.equal(typeof session["messageCount"], "number");
    }
    // State stays authoritative even where the broadcast omits the snapshot.
    assert.equal(daemon.kernel.snapshot().sessions["main"]?.messages.at(-1)?.text, "fake reply");
  });

  test("restores missed live output to desktop and TUI before the same turn settles", async () => {
    const home = await configuredHome();
    const runtime = new FakeRuntime(false);
    const daemon = await PsporeDaemon.start({ home, runtimeFactory: async () => runtime });
    const socketPath = daemon.paths.socket;
    const client = new ProtocolClient({ socketPath, clientId: "reconnecting-client", capabilities: [ACTIVE_TRANSCRIPTS_CAPABILITY] });
    const legacy = new ProtocolClient({ socketPath, clientId: "legacy-client" });
    const legacyEvents: string[] = [];
    legacy.subscribe((event) => legacyEvents.push(event.type));
    cleanups.push(async () => {
      runtime.finishAll();
      await client.close();
      await legacy.close();
      await daemon.stop();
      await rm(home, { recursive: true, force: true });
    });
    let events: EventEnvelope[] = [];
    client.subscribe((event) => events.push(event));
    const initial = await client.connect();
    await client.command("session.prompt", { text: "synthetic work", mode: "prompt" }, { sessionId: "main" });
    const sendDelta = (kind: "thinking" | "text", delta: string) =>
      runtime.emit("main", "transcript.delta", true, { itemId: "answer", kind, delta });
    sendDelta("text", "First line\n");
    await waitFor(() => events.some((event) => event.type === "transcript.delta"));
    await client.close();
    events = [];
    sendDelta("thinking", "Thinking while disconnected.");
    sendDelta("text", "Disconnected line\n");
    const ts = new Date().toISOString();
    await daemon.kernel.dispatch({
      type: "notification.created", id: "notice-event", ts,
      notification: { version: 1, id: "notice", ts, level: "info", title: "Synthetic progress", body: "Test only",
        source: { kind: "agent", sessionId: "main" }, target: { kind: "local-notification" } },
    });
    await daemon.kernel.dispatch({
      type: "approval.requested", id: "approval-event", ts,
      request: { id: "pending-approval", sessionId: "main", agentPath: ["main"], toolCallId: "tool-id", capability: "fs.write",
        display: { summary: "Synthetic test request" }, riskReasons: [], requestedAt: ts, expiresAt: ts, allowedScopes: ["once"] },
    });

    const oldHello = await legacy.connect();
    assert.equal(oldHello.snapshot.activeTranscripts, undefined);
    assert.equal(oldHello.capabilities?.includes(ACTIVE_TRANSCRIPTS_CAPABILITY), undefined);
    await waitFor(() => legacyEvents.includes("notification.created") && legacyEvents.includes("approval.requested"));

    const hello = await client.connect();
    assert.equal(hello.instanceId, initial.instanceId);
    assert.equal(client.cursors[hello.streamId], hello.latestSeq);
    assert.equal(hello.snapshot.sessions["main"]?.status, "running");
    assert.deepEqual(hello.snapshot.sessions["main"]?.messages.map(({ role }) => role), ["user"]);
    assert.deepEqual(hello.snapshot.activeTranscripts, [{
      sessionId: "main", itemId: "answer", text: "First line\nDisconnected line\n", thinking: "Thinking while disconnected.",
    }]);
    assert.equal(hello.snapshot.notifications.at(-1)?.id, "notice");
    assert.equal(hello.snapshot.approvals["pending-approval"]?.sessionId, "main");
    const tui = new TuiStore();
    tui.applyHello(hello);
    const desktop = new DesktopStore();
    const cursors = { [hello.streamId]: hello.latestSeq };
    desktop.applyFrame({ version: 1, kind: "snapshot", snapshot: hello.snapshot, cursors });
    const both = [tui, desktop];
    for (const store of both) {
      assert.equal(store.snapshot().streamingText["main"], "First line\nDisconnected line\n");
      assert.equal(store.snapshot().streamingThinking["main"], "Thinking while disconnected.");
      assert.equal(store.snapshot().streamingItems["main"], "answer");
    }

    sendDelta("text", "Live again.");
    await waitFor(() => events.some((event) => event.type === "transcript.delta"));
    assert.deepEqual(events.map((event) => event.type), ["transcript.delta"]);
    assert.equal(events[0]?.seq, hello.latestSeq + 1);
    const apply = (event: EventEnvelope) => { tui.applyEvent(event); desktop.applyFrame({ version: 1, kind: "event", event }); };
    for (const event of events) apply(event);
    for (const store of both) assert.equal(store.snapshot().streamingText["main"], "First line\nDisconnected line\nLive again.");
    events = [];
    runtime.finishAll();
    await waitFor(() => events.some((event) => event.type === "run.settled"));
    for (const event of events) apply(event);
    for (const store of both) {
      assert.equal(store.snapshot().streamingText["main"], undefined);
      assert.equal(store.snapshot().streamingThinking["main"], undefined);
      assert.deepEqual(store.snapshot().kernel.sessions["main"]?.messages.map(({ text }) => text), ["synthetic work", "fake reply"]);
    }
    await client.close();
    assert.equal((await client.connect()).snapshot.activeTranscripts, undefined);
  });
});

class FakeRuntime implements AgentRuntimePort {
  promptCalls = 0;
  readonly drafts = new Map<string, ArticleDraftView>();
  readonly contextFiles = new Map<string, AgentSessionSpec["contextFiles"]>();
  readonly #listeners = new Map<string, Set<(event: RuntimeEvent) => void>>();
  readonly #snapshots = new Map<string, SessionView>();
  readonly #autoSettle: boolean;
  readonly #persistenceRoot: string | undefined;
  readonly #files = new Map<string, string>();
  readonly #settlers: Array<{ sessionId: string; settle: () => void }> = [];
  readonly #idle = new Map<string, Promise<void>>();
  readonly #resolveIdle = new Map<string, () => void>();

  constructor(autoSettle = true, persistenceRoot?: string) {
    this.#autoSettle = autoSettle;
    this.#persistenceRoot = persistenceRoot;
  }

  articlePreview(toolCallId: string): ArticleDraftView | undefined {
    return this.drafts.get(toolCallId);
  }

  async create(spec: AgentSessionSpec): Promise<AgentHandle> {
    this.contextFiles.set(spec.sessionId, spec.contextFiles);
    let snapshot = baseSnapshot(spec);
    let sessionFile: string | undefined;
    if (this.#persistenceRoot) {
      const directory = join(this.#persistenceRoot, spec.workspaceId);
      await mkdir(directory, { recursive: true, mode: 0o700 });
      sessionFile = join(directory, `${spec.sessionId.replace(/[^A-Za-z0-9._-]/g, "-")}.jsonl`);
      snapshot = { ...snapshot, sessionFile };
      this.#files.set(spec.sessionId, sessionFile);
      await writeFile(sessionFile, `${JSON.stringify(snapshot)}\n`, { mode: 0o600 });
    }
    this.#snapshots.set(spec.sessionId, snapshot);
    return {
      sessionId: spec.sessionId,
      upstreamSessionId: `fake-${spec.sessionId}`,
      ...(sessionFile === undefined ? {} : { sessionFile }),
    };
  }

  async resume(spec: ResumeSessionSpec): Promise<AgentHandle> {
    const stored = JSON.parse((await readFile(spec.sessionFile, "utf8")).trim()) as SessionView;
    const snapshot = {
      ...stored,
      sessionId: spec.sessionId,
      upstreamSessionId: `fake-${spec.sessionId}`,
      cwd: spec.cwd,
      status: "idle" as const,
      sessionFile: spec.sessionFile,
    };
    this.#snapshots.set(spec.sessionId, snapshot);
    this.#files.set(spec.sessionId, spec.sessionFile);
    return { sessionId: spec.sessionId, upstreamSessionId: snapshot.upstreamSessionId, sessionFile: spec.sessionFile };
  }

  async prompt(sessionId: string, input: string): Promise<Accepted> {
    this.promptCalls += 1;
    const current = this.required(sessionId);
    const idle = new Promise<void>((resolve) => this.#resolveIdle.set(sessionId, resolve));
    this.#idle.set(sessionId, idle);
    this.#snapshots.set(sessionId, { ...current, status: "running", messages: [...current.messages, { role: "user", text: input }] });
    this.#emit(sessionId, "run.started", false);
    const settle = () => {
      if (this.#idle.get(sessionId) !== idle || !this.#resolveIdle.has(sessionId)) return;
      const running = this.required(sessionId);
      this.#snapshots.set(sessionId, {
        ...running,
        status: "idle",
        messages: [...running.messages, { role: "assistant", text: "fake reply" }],
      });
      this.emit(sessionId, "transcript.item.finished", false, { item: finishedItem(sessionId, "fake reply") });
      this.#emit(sessionId, "run.settled", false);
      this.#resolveIdle.get(sessionId)?.();
      this.#resolveIdle.delete(sessionId);
    };
    if (this.#autoSettle) setImmediate(settle);
    else this.#settlers.push({ sessionId, settle });
    return { accepted: true, commandId: "fake-command", acceptedAt: new Date(0).toISOString() };
  }

  async steer(sessionId: string, input: string): Promise<Accepted> {
    const current = this.required(sessionId);
    this.#snapshots.set(sessionId, { ...current, messages: [...current.messages, { role: "user", text: `steer:${input}` }] });
    return { accepted: true, commandId: "fake-steer", acceptedAt: new Date(0).toISOString() };
  }

  async followUp(sessionId: string, input: string): Promise<Accepted> {
    const current = this.required(sessionId);
    this.#snapshots.set(sessionId, {
      ...current,
      queue: { ...current.queue, followUp: [...current.queue.followUp, input] },
    });
    this.#emit(sessionId, "queue.updated", false);
    return { accepted: true, commandId: "fake-follow", acceptedAt: new Date(0).toISOString() };
  }

  async promoteFollowUp(sessionId: string, index: number): Promise<Accepted> {
    const current = this.required(sessionId);
    const message = current.queue.followUp[index];
    if (message === undefined) throw new Error(`Follow-up queue index is out of range: ${index}`);
    this.#snapshots.set(sessionId, {
      ...current,
      queue: {
        steering: [...current.queue.steering, message],
        followUp: current.queue.followUp.filter((_value, queuedIndex) => queuedIndex !== index),
      },
    });
    this.#emit(sessionId, "queue.updated", false);
    return { accepted: true, commandId: "fake-promote", acceptedAt: new Date(0).toISOString() };
  }

  async cancelPrompt(): Promise<{ status: "detached" }> {
    return { status: "detached" };
  }

  async abort(sessionId: string): Promise<void> {
    const current = this.#snapshots.get(sessionId);
    if (current) this.#snapshots.set(sessionId, { ...current, status: "idle" });
    this.#resolveIdle.get(sessionId)?.();
    this.#resolveIdle.delete(sessionId);
  }
  async cancelQueued(sessionId: string, mode: "steering" | "followUp", index: number): Promise<Accepted> {
    const session = this.required(sessionId);
    const values = [...session.queue[mode]];
    values.splice(index, 1);
    this.#snapshots.set(sessionId, { ...session, queue: { ...session.queue, [mode]: values } });
    this.#emit(sessionId, "queue.updated", false);
    return { accepted: true, commandId: "cancel", acceptedAt: new Date().toISOString() };
  }

  async compact(): Promise<void> {}
  snapshot(sessionId: string): SessionMetadata {
    const { messages, messageOffset, ...metadata } = this.required(sessionId);
    return structuredClone({ ...metadata, messageCount: messages.length });
  }

  transcript(sessionId: string, options: { from?: number; limit: number }): TranscriptPage {
    const messages = this.required(sessionId).messages;
    const from = Math.min(options.from ?? Math.max(0, messages.length - options.limit), messages.length);
    return { from, count: messages.length, messages: structuredClone(messages.slice(from, from + options.limit)) };
  }
  transcriptMessage(
    sessionId: string,
    options: { id?: string; index?: number; offset?: number; limit: number },
  ): TranscriptMessageSlice {
    const messages = this.required(sessionId).messages;
    const index = options.id === undefined
      ? options.index ?? -1
      : messages.findIndex((message) => message.id === options.id);
    const message = index >= 0 ? messages[index] : undefined;
    if (!message) throw new Error(`Transcript message is unavailable: ${options.id ?? String(options.index)}`);
    const offset = Math.min(Math.max(0, options.offset ?? 0), message.text.length);
    return {
      ...(message.id === undefined ? {} : { id: message.id }),
      index,
      role: message.role,
      offset,
      length: message.text.length,
      text: message.text.slice(offset, offset + Math.max(0, options.limit)),
    };
  }
  subscribe(sessionId: string, sink: (event: RuntimeEvent) => void): () => void {
    const listeners = this.#listeners.get(sessionId) ?? new Set();
    listeners.add(sink);
    this.#listeners.set(sessionId, listeners);
    return () => listeners.delete(sink);
  }
  async waitForIdle(sessionId: string): Promise<void> {
    await this.#idle.get(sessionId);
  }
  async dispose(sessionId: string): Promise<void> {
    const snapshot = this.#snapshots.get(sessionId);
    const file = this.#files.get(sessionId);
    if (snapshot && file) await writeFile(file, `${JSON.stringify(snapshot)}\n`, { mode: 0o600 });
    this.#snapshots.delete(sessionId);
    this.#listeners.delete(sessionId);
    this.#idle.delete(sessionId);
    this.#resolveIdle.delete(sessionId);
    this.#files.delete(sessionId);
  }

  finishAll(): void {
    for (const pending of this.#settlers.splice(0)) pending.settle();
  }

  seedMessage(sessionId: string, role: string, text: string, id?: string): void {
    const current = this.required(sessionId);
    this.#snapshots.set(sessionId, {
      ...current,
      messages: [...current.messages, { ...(id === undefined ? {} : { id }), role, text }],
    });
  }

  emit(sessionId: string, type: RuntimeEvent["type"], transient: boolean, payload: Record<string, unknown> = {}): void {
    const event: RuntimeEvent = {
      id: `runtime-${type}-${Math.random()}`,
      sessionId,
      upstreamSessionId: `fake-${sessionId}`,
      type,
      ts: new Date().toISOString(),
      transient,
      payload,
    };
    for (const listener of this.#listeners.get(sessionId) ?? []) listener(event);
  }

  #emit(sessionId: string, type: RuntimeEvent["type"], transient: boolean): void {
    this.emit(sessionId, type, transient);
  }

  required(sessionId: string): SessionView {
    const snapshot = this.#snapshots.get(sessionId);
    if (!snapshot) throw new Error(`Fake session was not created: ${sessionId}`);
    return snapshot;
  }
}

async function configuredHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), "pspore-daemon-automation-"));
  await initializePsporeHome(home);
  const config = defaultConfig(home);
  config.model = { provider: "fake", model: "fake", thinking: "off" };
  await atomicWriteJson(join(home, "config.json"), config);
  return home;
}

/** Agent jobs leave budget out, as the schedule tool tells the model to; token limits below the agent minimum are refused. */
function agentJobFile(id: string): Record<string, unknown> {
  const { budget: _budget, ...job } = jobFile(id);
  return { ...job, kind: "agent", payload: { prompt: "Write next week's menu" } };
}

function jobFile(id: string): Record<string, unknown> {
  return {
    version: 1,
    id,
    enabled: true,
    schedule: { cron: "0 0 1 1 *", timezone: "UTC" },
    cwd: ".",
    policyRef: "default",
    concurrency: "forbid",
    misfire: "skip",
    timeoutMs: 2_000,
    budget: {
      maxTurns: 1,
      maxToolCalls: 1,
      maxInputTokens: 1_000,
      maxOutputTokens: 1_000,
      maxChildren: 0,
    },
    delivery: { kind: "none" },
    kind: "command",
    payload: { command: "printf scheduled-ok" },
  };
}

function baseSnapshot(spec: AgentSessionSpec): SessionView {
  return {
    sessionId: spec.sessionId,
    upstreamSessionId: `fake-${spec.sessionId}`,
    cwd: spec.cwd,
    status: "idle",
    thinking: "off",
    messages: [],
    messageCount: 0,
    messageOffset: 0,
    queue: { steering: [], followUp: [] },
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, costUsd: 0 },
  };
}

function finishedItem(sessionId: string, text: string): Record<string, unknown> {
  return { id: `${sessionId}:item`, role: "assistant", text, status: "complete", ts: "2026-09-07T00:00:00.000Z" };
}

function sequence(prefix: string): () => string {
  let value = 0;
  return () => `${prefix}-${++value}`;
}

async function waitFor(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("Timed out waiting for predicate");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
