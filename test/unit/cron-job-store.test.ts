import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";

import { CronSchedule, validateFiveFieldCron } from "../../src/automation/cron-adapter.js";
import { budgetStopReason } from "../../src/automation/daemon-run-executor.js";
import { JobStore, parseJob } from "../../src/automation/job-store.js";
import { describeAgentJobBudgetRules, MIN_AGENT_JOB_TOKENS } from "../../src/automation/run-budget.js";
import { runSessionId } from "../../src/automation/run-session.js";

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true }))));

describe("cron adapter", () => {
  test("accepts only standard five-field cron and valid IANA timezone", () => {
    assert.doesNotThrow(() => validateFiveFieldCron("*/5 * * * MON-FRI", "Asia/Shanghai"));
    assert.throws(() => validateFiveFieldCron("0 */5 * * * *", "UTC"), /exactly 5 fields/);
    assert.throws(() => validateFiveFieldCron("0 0 L * *", "UTC"), /non-standard/);
    assert.throws(() => validateFiveFieldCron("0 0 * * *", "Mars/Olympus"), /Invalid IANA/);
  });

  test("pins Croner timezone/DST behavior to UTC instants", () => {
    const spring = new CronSchedule("30 2 * * *", "America/New_York");
    assert.deepEqual(
      spring.nextMany(3, new Date("2026-03-07T00:00:00.000Z")).map((date) => date.toISOString()),
      ["2026-03-07T07:30:00.000Z", "2026-03-08T07:30:00.000Z", "2026-03-09T06:30:00.000Z"],
    );
    spring.stop();
    const fall = new CronSchedule("30 1 * * *", "America/New_York");
    assert.deepEqual(
      fall.nextMany(3, new Date("2026-10-31T00:00:00.000Z")).map((date) => date.toISOString()),
      ["2026-10-31T05:30:00.000Z", "2026-11-01T05:30:00.000Z", "2026-11-02T06:30:00.000Z"],
    );
    fall.stop();
  });
});

describe("job schema", () => {
  test("strictly parses a command job and canonicalizes cwd", async () => {
    const root = await mkdtemp(join(tmpdir(), "pspore-job-"));
    roots.push(root);
    const job = await parseJob(definition(), "daily", root);
    assert.equal(job.activity.kind, "command");
    assert.equal(job.activity.cwd, root);
    await assert.rejects(parseJob({ ...definition(), typo: true }, "daily", root), /unknown keys/);
    await assert.rejects(parseJob({ ...definition(), id: "other" }, "daily", root), /must match filename/);
    await writeFile(join(root, "not-a-directory"), "data");
    await assert.rejects(
      parseJob({ ...definition(), cwd: "not-a-directory" }, "daily", root),
      /must resolve to a directory/,
    );
  });

  test("atomically creates and updates a job only against the expected source hash", async () => {
    const root = await mkdtemp(join(tmpdir(), "pspore-job-store-"));
    roots.push(root);
    const jobsDirectory = join(root, "jobs");
    await mkdir(jobsDirectory);
    const store = new JobStore({ jobsDirectory, workspaceRoot: root });
    const created = await store.put(definition(), null);
    assert.match(created.sourceSha256 ?? "", /^[a-f0-9]{64}$/);
    assert.equal((await stat(join(jobsDirectory, "daily.json"))).mode & 0o777, 0o600);
    await assert.rejects(store.put(definition(), null), /update conflict/);

    const updatedSource = {
      ...definition(),
      payload: { command: "printf updated" },
    };
    const updated = await store.put(updatedSource, created.sourceSha256 ?? "missing");
    assert.notEqual(updated.sourceSha256, created.sourceSha256);
    assert.match(await readFile(join(jobsDirectory, "daily.json"), "utf8"), /printf updated/);
    assert.equal((await store.loadAll())[0]?.sourceSha256, updated.sourceSha256);
    await assert.rejects(store.put(definition(), created.sourceSha256 ?? "missing"), /update conflict/);
  });
});

describe("agent job budgets", () => {
  test("lets a job leave budget out, which is how the schedule tool asks for one", async () => {
    const root = await mkdtemp(join(tmpdir(), "pspore-job-default-"));
    roots.push(root);
    const jobsDirectory = join(root, "jobs");
    await mkdir(jobsDirectory);
    const store = new JobStore({ jobsDirectory, workspaceRoot: root });
    const { budget: _budget, ...source } = agentDefinition();
    const created = await store.put(source, null);
    assert.equal(created.budget, undefined);
    assert.equal("budget" in created, false);
    assert.equal(JSON.parse(await readFile(join(jobsDirectory, "menu.json"), "utf8")).budget, undefined);
    const [loaded] = await store.loadAll();
    assert.equal(loaded?.budget, undefined);
    assert.equal(loaded?.sourceSha256, created.sourceSha256);
    assert.match(describeAgentJobBudgetRules(), /^Leave budget out unless the user asks for a limit: each run of an agent job is a new session/);
  });

  test("refuses token limits that cannot finish an agent run and keeps limits that can", async () => {
    const root = await mkdtemp(join(tmpdir(), "pspore-job-budget-"));
    roots.push(root);
    const jobsDirectory = join(root, "jobs");
    await mkdir(jobsDirectory);
    const store = new JobStore({ jobsDirectory, workspaceRoot: root });
    const tooSmall = agentDefinition({ maxInputTokens: 40_000, maxOutputTokens: 8_000 });
    await assert.rejects(store.put(tooSmall, null), (error: Error) => {
      assert.match(error.message, /job\.budget\.maxInputTokens 40000 is below the agent job minimum 200000;/);
      assert.match(error.message, /job\.budget\.maxOutputTokens 8000 is below the agent job minimum 32000\. /);
      assert.match(error.message, /Leave budget out unless the user asks for a limit/);
      assert.match(error.message, /every model request in the whole run/);
      return true;
    });
    await assert.rejects(readFile(join(jobsDirectory, "menu.json")), { code: "ENOENT" });

    const atMinimum = await store.put(agentDefinition({ ...MIN_AGENT_JOB_TOKENS }), null);
    assert.equal(atMinimum.budget?.maxInputTokens, MIN_AGENT_JOB_TOKENS.maxInputTokens);
    assert.equal(atMinimum.budget?.maxOutputTokens, MIN_AGENT_JOB_TOKENS.maxOutputTokens);

    // Command jobs never call a model, so their token limits stay as written.
    const command = await parseJob(definition(), "daily", root);
    assert.equal(command.budget?.maxInputTokens, 10_000);
  });

  test("keeps loading an older agent job and runs it without its short budget", async () => {
    const root = await mkdtemp(join(tmpdir(), "pspore-job-legacy-"));
    roots.push(root);
    const jobsDirectory = join(root, "jobs");
    await mkdir(jobsDirectory);
    const stored = agentDefinition({ maxInputTokens: 40_000 });
    const content = `${JSON.stringify(stored, null, 2)}\n`;
    await writeFile(join(jobsDirectory, "menu.json"), content);
    await writeFile(join(jobsDirectory, "daily.json"), JSON.stringify(definition()));
    await writeFile(join(jobsDirectory, "roomy.json"), JSON.stringify({ ...agentDefinition(), id: "roomy" }));
    const store = new JobStore({ jobsDirectory, workspaceRoot: root });
    const notices: string[] = [];
    const invalid: Error[] = [];
    const jobs = await store.loadAll((error) => invalid.push(error), (message) => notices.push(message));
    assert.deepEqual(invalid, []);
    const menu = jobs.find((job) => job.id === "menu");
    assert.equal(menu?.budget, undefined);
    assert.equal(jobs.find((job) => job.id === "daily")?.budget?.maxInputTokens, 10_000);
    assert.equal(jobs.find((job) => job.id === "roomy")?.budget?.maxInputTokens, 300_000, "a budget above the minimum is kept");
    assert.deepEqual(notices, [
      "Scheduled job menu.json: job.budget.maxInputTokens 40000 is below the agent job minimum 200000, "
        + "so its runs go without a budget, like a job that leaves budget out. Update the job to set other limits.",
    ]);
    assert.equal(await readFile(join(jobsDirectory, "menu.json"), "utf8"), content, "the job file is left as written");

    // Updating it through put still has to meet the minimum.
    await assert.rejects(store.put(stored, menu?.sourceSha256 ?? null), /below the agent job minimum 200000/);
    const { budget: _budget, ...withoutBudget } = stored;
    const updated = await store.put(withoutBudget, menu?.sourceSha256 ?? null);
    assert.equal(updated.budget, undefined);
  });

  test("says which job budget stopped a scheduled run", () => {
    assert.equal(
      budgetStopReason({ jobId: "menu" }, "maxInputTokens exceeded: 245422/200000"),
      "maxInputTokens exceeded: 245422/200000. The limit comes from the budget of scheduled job menu: "
        + "raise it, or leave budget out of the job, if the task needs more.",
    );
    assert.equal(budgetStopReason({}, "maxTurns exceeded: 2/1"), "maxTurns exceeded: 2/1");
  });

  test("gives each agent run of a job its own session id and none to other runs", () => {
    const agent = { kind: "agent" as const, prompt: "Write next week's menu", cwd: "/tmp" };
    assert.equal(runSessionId({ id: "8c1d", jobId: "menu", activity: agent }), "session-run-8c1d");
    assert.equal(runSessionId({ id: "8c1d", activity: agent }), undefined, "the BOOT checklist has no job");
    assert.equal(runSessionId({ id: "8c1d", jobId: "daily", activity: { kind: "command", command: "true", cwd: "/tmp" } }), undefined);
    const odd = runSessionId({ id: "run with spaces/and slashes", jobId: "menu", activity: agent });
    assert.match(odd ?? "", /^session-run-[a-f0-9]{32}$/);
  });
});

function agentDefinition(budget: Record<string, number> = {}): Record<string, unknown> {
  return {
    ...definition(),
    id: "menu",
    schedule: { cron: "0 15 * * 5", timezone: "Asia/Shanghai" },
    timeoutMs: 1_800_000,
    budget: {
      maxTurns: 8,
      maxToolCalls: 40,
      maxInputTokens: 300_000,
      maxOutputTokens: 50_000,
      maxChildren: 0,
      ...budget,
    },
    kind: "agent",
    payload: { prompt: "Write next week's menu" },
  };
}

function definition(): Record<string, unknown> {
  return {
    version: 1,
    id: "daily",
    enabled: true,
    schedule: { cron: "0 9 * * *", timezone: "Asia/Shanghai" },
    cwd: ".",
    policyRef: "default",
    concurrency: "forbid",
    misfire: "skip",
    timeoutMs: 60_000,
    budget: {
      maxTurns: 4,
      maxToolCalls: 10,
      maxInputTokens: 10_000,
      maxOutputTokens: 2_000,
      maxChildren: 0,
    },
    delivery: { kind: "none" },
    kind: "command",
    payload: { command: "printf ok" },
  };
}
