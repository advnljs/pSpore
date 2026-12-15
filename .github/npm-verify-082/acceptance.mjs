/**
 * Acceptance of an installed p-spore 0.1.82 package: its two CLI entry points
 * and a real Daemon in an isolated home, with a scripted local model.
 *
 * Usage: node acceptance.mjs <installed-package-dir> <bin-dir> <output-dir>
 *
 * Replays the reported failure: a job stored with a 40000 input-token budget
 * while every model request reports 45422 input tokens. 0.1.81 ends that run
 * with budget_exhausted; 0.1.82 runs it in its own listed session. Then grows
 * the session catalog past the old limit of 1000 entries and restarts.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [packageDir, binDir, outputDir] = process.argv.slice(2);
assert.ok(packageDir && binDir && outputDir, "usage: node acceptance.mjs <package-dir> <bin-dir> <output-dir>");
const { initializePsporeHome } = await import(join(packageDir, "dist/storage/home.js"));
const { LlmSettingsService } = await import(join(packageDir, "dist/settings/llm-settings-service.js"));
const steps = [];
const step = (name, data) => {
  steps.push({ name, ...data });
  console.log(`STEP ${name} ${JSON.stringify(data).slice(0, 400)}`);
};
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// Scripted model: read the notes once, then answer. Every request reports
// 45422 prompt tokens, above the stored 40000 input cap.
let modelRequests = 0;
const model = createServer((request, response) => {
  void (async () => {
    let body = "";
    for await (const chunk of request) body += String(chunk);
    const messages = JSON.parse(body).messages ?? [];
    const lastUser = [...messages].reverse().find((message) => message.role === "user");
    const userText = typeof lastUser?.content === "string" ? lastUser.content : JSON.stringify(lastUser?.content ?? "");
    const wantsTool = !messages.some((message) => message.role === "tool") && userText.includes("notes/menu.md");
    modelRequests += 1;
    response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    if (wantsTool) {
      send(response, { tool_calls: [{ index: 0, id: `call-${modelRequests}`, type: "function",
        function: { name: "read", arguments: JSON.stringify({ path: "notes/menu.md" }) } }] });
      finish(response, "tool_calls");
      return;
    }
    send(response, { content: userText.includes("汤") ? "好的，周五再加一道番茄蛋花汤。" : "周五菜单：清蒸鲈鱼、蒜蓉西兰花、米饭。" });
    finish(response, "stop");
  })().catch(() => response.destroy());
});
model.listen(0, "127.0.0.1");
await once(model, "listening");

function send(response, delta, finishReason = null) {
  response.write(`data: ${JSON.stringify({ id: "chatcmpl-npm", object: "chat.completion.chunk", created: 0, model: "demo",
    choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`);
}
function finish(response, reason) {
  send(response, {}, reason);
  response.write(`data: ${JSON.stringify({ id: "chatcmpl-npm", object: "chat.completion.chunk", created: 0, model: "demo",
    choices: [], usage: { prompt_tokens: 45_422, completion_tokens: 380, total_tokens: 45_802 } })}\n\n`);
  response.end("data: [DONE]\n\n");
}

const home = await mkdtemp(join(tmpdir(), "pspore-npm-082-"));
const { paths } = await initializePsporeHome(home);
await new LlmSettingsService(home, paths).save({
  provider: "custom-openai", model: "demo", customModel: true, api: "openai-completions",
  baseUrl: `http://127.0.0.1:${model.address().port}/v1`, thinking: "off", permissionMode: "ask_risky",
  apiKey: "npm-acceptance-placeholder", clearApiKey: false, clearCookie: false,
});
await mkdir(join(paths.workspace, "notes"), { recursive: true });
await writeFile(join(paths.workspace, "notes", "menu.md"), "家里人想吃鱼和绿叶菜，周五不要辣。\n");
const job = (id, extra = {}) => ({
  version: 1, id, enabled: true, schedule: { cron: "0 9 * * 5", timezone: "Asia/Shanghai" }, cwd: ".",
  policyRef: "default", concurrency: "forbid", misfire: "skip", timeoutMs: 600_000,
  delivery: { kind: "local-notification" }, kind: "agent",
  payload: { prompt: "读取 notes/menu.md，写出本周五的菜单。" }, ...extra,
});
const legacyBudget = { maxTurns: 20, maxToolCalls: 50, maxInputTokens: 40_000, maxOutputTokens: 8_000, maxChildren: 0 };
await writeFile(join(paths.workspace, "jobs", "friday-menu.json"), JSON.stringify(job("friday-menu", { budget: legacyBudget }), null, 2));

// Asynchronous on purpose: the scripted model answers from this process.
async function cli(name, ...args) {
  const child = spawn(join(binDir, name), ["--home", home, ...args], { stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (chunk) => { out += chunk; });
  child.stderr.on("data", (chunk) => { out += chunk; });
  const timer = setTimeout(() => child.kill("SIGKILL"), 180_000);
  const [code] = await once(child, "exit");
  clearTimeout(timer);
  return { code, out: out.trim() };
}
const pspore = (...args) => cli("pspore", ...args);
const pSpore = (...args) => cli("p-spore", ...args);

let daemon;
let daemonLog = "";
async function startDaemon() {
  const started = Date.now();
  daemon = spawn(join(binDir, "pspore"), ["--home", home, "daemon"], { stdio: ["ignore", "pipe", "pipe"] });
  const exited = once(daemon, "exit").then(([code]) => ({ exited: code }));
  daemon.stdout.on("data", (chunk) => { daemonLog += chunk; });
  daemon.stderr.on("data", (chunk) => { daemonLog += chunk; });
  for (;;) {
    const state = await Promise.race([exited, sleep(250).then(() => undefined)]);
    assert.equal(state, undefined, `Daemon exited before it was ready: ${JSON.stringify(state)}\n${daemonLog}`);
    if ((await pspore("status")).code === 0) return Date.now() - started;
    assert.ok(Date.now() - started < 90_000, `Daemon not ready after 90 s\n${daemonLog}`);
  }
}
async function stopDaemon() {
  if (!daemon || daemon.exitCode !== null) return;
  daemon.kill("SIGTERM");
  await Promise.race([once(daemon, "exit"), sleep(15_000)]);
  if (daemon.exitCode === null) daemon.kill("SIGKILL");
}

try {
  step("daemon-started", { ms: await startDaemon() });
  const notice = daemonLog.split("\n").find((line) => line.includes("Scheduled job friday-menu.json"));
  assert.match(notice ?? "", /maxInputTokens 40000 is below the agent job minimum 200000.*runs go without a budget/);
  step("legacy-budget-notice", { notice });

  const jobs = await pSpore("jobs");
  assert.equal(jobs.code, 0, jobs.out);
  assert.deepEqual(JSON.parse(jobs.out).map((item) => item.id), ["friday-menu"]);

  const small = join(home, "small-budget.json");
  await writeFile(small, JSON.stringify(job("weekly-shopping", { budget: legacyBudget })));
  const rejected = await pspore("schedule", "put", small);
  assert.notEqual(rejected.code, 0, rejected.out);
  assert.match(rejected.out, /maxInputTokens 40000 is below the agent job minimum 200000/);
  assert.match(rejected.out, /Leave budget out unless the user asks for a limit/);
  step("put-small-budget-rejected", { code: rejected.code });
  const open = join(home, "open-budget.json");
  await writeFile(open, JSON.stringify(job("weekly-shopping")));
  const accepted = await pspore("schedule", "put", open);
  assert.equal(accepted.code, 0, accepted.out);
  assert.match(accepted.out, /^weekly-shopping created /);
  step("put-without-budget-accepted", { out: accepted.out });

  const run = await pspore("run", "friday-menu");
  assert.equal(run.code, 0, run.out);
  const runMatch = /^([0-9a-f-]{36}) succeeded$/.exec(run.out);
  assert.ok(runMatch, `the stored 40000 budget must not stop the run: ${run.out}`);
  const runSessionId = `session-run-${runMatch[1]}`;
  step("run-legacy-job", { out: run.out });

  const sessions = await pSpore("sessions");
  assert.equal(sessions.code, 0, sessions.out);
  const listedRun = JSON.parse(sessions.out).find((item) => item.id === runSessionId);
  assert.equal(listedRun?.title, "friday-menu", sessions.out);
  const catalog = JSON.parse(await readFile(paths.sessionCatalog, "utf8"));
  const record = catalog.sessions.find((item) => item.id === runSessionId);
  assert.deepEqual(record?.scheduled, { jobId: "friday-menu", runId: runMatch[1] });
  assert.equal(record.titleSource, "user");
  step("run-session-listed", { runSessionId, messages: listedRun.messages });

  const notifications = await pspore("notifications");
  assert.equal(notifications.code, 0, notifications.out);
  const notification = JSON.parse(notifications.out).find((item) => item.source?.runId === runMatch[1]);
  assert.equal(notification?.level, "success", notifications.out);
  assert.deepEqual(notification.source, { kind: "run", runId: runMatch[1], jobId: "friday-menu", sessionId: runSessionId });
  step("notification-opens-run-session", { title: notification.title });

  const reply = await pspore("prompt", "--session", runSessionId, "周五再加一道汤");
  assert.equal(reply.code, 0, reply.out);
  assert.match(reply.out, /番茄蛋花汤/);
  step("reply-in-run-session", { out: reply.out });

  // Grow the catalog past the old limit of 1000 entries, then restart.
  const template = await pspore("session", "new", "模板会话");
  assert.equal(template.code, 0, template.out);
  await stopDaemon();
  assert.ok(!existsSync(join(home, "run", "daemon.sock")), "the socket must go when the Daemon stops");
  const seeded = JSON.parse(await readFile(paths.sessionCatalog, "utf8"));
  const base = seeded.sessions.find((item) => item.title === "模板会话");
  const header = JSON.parse((await readFile(base.sessionFile, "utf8")).split("\n")[0]);
  const directory = join(paths.sessions, "seeded");
  await mkdir(directory, { recursive: true });
  for (let index = 0; index < 1200; index++) {
    const id = `session-seeded-${String(index).padStart(4, "0")}`;
    const sessionFile = join(directory, `${id}.jsonl`);
    await writeFile(sessionFile, `${JSON.stringify({ ...header, id: randomUUID() })}\n`, { mode: 0o600 });
    const at = new Date(Date.UTC(2026, 0, 1) + index * 60_000).toISOString();
    seeded.sessions.push({ ...base, id, sessionFile, title: `历史会话 ${index}`, createdAt: at, updatedAt: at });
  }
  await writeFile(paths.sessionCatalog, JSON.stringify(seeded), { mode: 0o600 });
  const entries = seeded.sessions.length;
  assert.ok(entries > 1200);
  daemonLog = "";
  step("daemon-restarted", { entries, ms: await startDaemon() });

  const listed = await pspore("sessions");
  assert.equal(listed.code, 0, listed.out);
  const ids = JSON.parse(listed.out).map((item) => item.id);
  assert.equal(ids.length, 1000, "the list shows the newest 1000 sessions");
  assert.ok(ids.includes(runSessionId) && ids.includes("session-seeded-1199") && !ids.includes("session-seeded-0000"));
  step("sessions-after-restart", { listed: ids.length });
  const oldest = await pspore("prompt", "--session", "session-seeded-0000", "这个会话还在吗");
  assert.equal(oldest.code, 0, oldest.out);
  assert.match(oldest.out, /周五菜单/);
  const created = await pSpore("session", "new", "又一个会话");
  assert.equal(created.code, 0, created.out);
  assert.match(created.out, /\t又一个会话$/);
  const grown = JSON.parse(await readFile(paths.sessionCatalog, "utf8"));
  assert.equal(grown.sessions.length, entries + 1, "nothing is dropped from the catalog");
  step("past-old-limit", { oldestReplied: true, catalog: grown.sessions.length });
  await stopDaemon();
  assert.equal(daemon.exitCode, 0, daemonLog);
  assert.ok(!existsSync(join(home, "run", "daemon.sock")));
  step("daemon-stopped", { exitCode: daemon.exitCode, modelRequests });
} finally {
  await stopDaemon();
  model.close();
  await mkdir(outputDir, { recursive: true });
  await writeFile(join(outputDir, "acceptance.json"), JSON.stringify({ home, modelRequests, steps }, null, 2));
  await writeFile(join(outputDir, "daemon.log"), daemonLog);
}
console.log("npm 0.1.82 acceptance passed");
