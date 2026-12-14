import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import { summaryFromCompaction, titleFromCompaction } from "../../src/sessions/compaction-metadata.js";
import { SessionCatalog } from "../../src/sessions/session-catalog.js";
import { SessionWorkingMemory } from "../../src/sessions/working-memory.js";

const cleanups: string[] = [];

afterEach(async () => Promise.all(cleanups.splice(0).map(async (path) => rm(path, { recursive: true, force: true }))));

test("persists root session metadata and derives a stable title from the first prompt", async () => {
  const fixture = await catalogFixture();
  const sessionFile = join(fixture.workspaceSessions, "session-one.jsonl");
  await writeFile(sessionFile, "{}\n", { mode: 0o600 });
  const catalog = await SessionCatalog.open(fixture.options);
  const created = await catalog.add({
    id: "session-one",
    sessionFile,
    cwd: fixture.cwd,
  });
  assert.equal(created.title, "New session");
  const touched = await catalog.touch("session-one", { prompt: "调查一个很长的跨 session 历史恢复问题并给出证据" });
  assert.equal(touched?.title, "调查一个很长的跨 session 历史恢复问题并给出证据");
  const reopened = await SessionCatalog.open(fixture.options);
  assert.deepEqual(reopened.list(), catalog.list());
  assert.equal((await stat(fixture.options.path)).mode & 0o777, 0o600);
});

test("retains a safe missing Pi JSONL path so the runtime can recreate it", async () => {
  const fixture = await catalogFixture();
  const sessionFile = join(fixture.workspaceSessions, "deferred-session.jsonl");
  const catalog = await SessionCatalog.open(fixture.options);
  const created = await catalog.add({ id: "deferred", sessionFile, cwd: fixture.cwd });
  assert.equal(created.sessionFile, sessionFile);
  assert.equal((await SessionCatalog.open(fixture.options)).get("deferred")?.sessionFile, sessionFile);
  await assert.rejects(
    catalog.add({ id: "outside-missing", sessionFile: join(fixture.root, "outside-missing.jsonl"), cwd: fixture.cwd }),
    /inside the session root/,
  );
});

test("initializes editable notes only on root creation and preserves existing notes", async () => {
  const fixture = await catalogFixture();
  const catalog = await SessionCatalog.open(fixture.options);
  const sessionFile = join(fixture.workspaceSessions, "existing-notes.jsonl");
  const memory = await SessionWorkingMemory.forTranscript(sessionFile, fixture.options.sessionsRoot);
  const notes = join(memory.directory, "notes.md");
  await memory.initializeNotes();
  assert.equal(await readFile(notes, "utf8"), "");
  if (process.platform !== "win32") assert.equal((await stat(notes)).mode & 0o777, 0o600);
  await writeFile(notes, "Keep the original correction.\n");
  await catalog.add({ id: "main", sessionFile, cwd: fixture.cwd });
  assert.equal(await readFile(notes, "utf8"), "Keep the original correction.\n");

  await rm(notes);
  assert.ok((await SessionCatalog.open(fixture.options)).get("main"));
  await memory.saveCheckpoint("first-compaction", "A new checkpoint.", "", null);
  await assert.rejects(stat(notes), { code: "ENOENT" });
});

test("uses the summary's title or goal and keeps an explicit rename through compaction", async () => {
  const fixture = await catalogFixture();
  const catalog = await SessionCatalog.open(fixture.options);
  await catalog.add({ id: "main", sessionFile: join(fixture.workspaceSessions, "main.jsonl"), cwd: fixture.cwd });
  assert.equal(titleFromCompaction("## Goal\r\n\r\n- 核对任务状态\r\n\r\n## Progress"), "核对任务状态");
  assert.equal(titleFromCompaction("Session title: Older task\n\n**Session title:** New task"), "New task");
  assert.equal(titleFromCompaction("Session title: " + "😀".repeat(45)), "😀".repeat(35) + "…");
  assert.equal(summaryFromCompaction("## Goal\n- 核对任务状态\n\n## Progress"), "核对任务状态");
  assert.equal(summaryFromCompaction("Session summary: Old recap\n**Session summary:** New recap"), "New recap");
  assert.equal(summaryFromCompaction("Session summary: " + "😀".repeat(101)), "😀".repeat(99) + "…");
  const splitTurn = "## Original Request\n核对任务状态\n\n## Early Progress\n- 验证了两项计划";
  assert.equal(titleFromCompaction(splitTurn), "核对任务状态");
  assert.equal(summaryFromCompaction(splitTurn), "验证了两项计划");
  await catalog.updateMetadata("main", { title: "Summary title", source: "compaction" });
  await Promise.all([
    catalog.updateMetadata("main", { title: "My own title", source: "user" }),
    catalog.updateMetadata("main", { pinned: true }),
    catalog.updateMetadata("main", { title: "Another summary title", source: "compaction" }),
  ]);
  const reopened = await SessionCatalog.open(fixture.options);
  assert.equal(reopened.get("main")?.title, "My own title");
  assert.equal(reopened.get("main")?.pinned, true);
});

test("migrates only the most recent legacy JSONL as main and rejects paths outside the session root", async () => {
  const fixture = await catalogFixture();
  const older = join(fixture.workspaceSessions, "older.jsonl");
  const newer = join(fixture.workspaceSessions, "newer.jsonl");
  await writeFile(older, "{}\n", { mode: 0o600 });
  await writeFile(newer, "{}\n", { mode: 0o600 });
  await utimes(older, new Date("2026-01-01T00:00:00.000Z"), new Date("2026-01-01T00:00:00.000Z"));
  await utimes(newer, new Date("2026-02-01T00:00:00.000Z"), new Date("2026-02-01T00:00:00.000Z"));
  const catalog = await SessionCatalog.open(fixture.options);
  assert.equal(catalog.list().length, 1);
  assert.equal(catalog.get("main")?.sessionFile, newer);

  const outside = join(fixture.root, "outside.jsonl");
  await writeFile(outside, "{}\n", { mode: 0o600 });
  await assert.rejects(
    catalog.add({ id: "outside", sessionFile: outside, cwd: fixture.cwd }),
    /inside the session root/,
  );
});

test("stores a session's context window cap, clears it, and rejects a cap outside its bounds", async () => {
  const fixture = await catalogFixture();
  const catalog = await SessionCatalog.open(fixture.options);
  await catalog.add({ id: "main", sessionFile: join(fixture.workspaceSessions, "main.jsonl"), cwd: fixture.cwd });
  assert.equal((await catalog.updateMetadata("main", { contextWindow: 64_000 }))?.contextWindow, 64_000);
  assert.equal((await SessionCatalog.open(fixture.options)).get("main")?.contextWindow, 64_000);
  for (const contextWindow of [32_767, 10_000_001, 64_000.5]) {
    await assert.rejects(catalog.updateMetadata("main", { contextWindow }), /contextWindow must be an integer/);
  }
  assert.equal((await SessionCatalog.open(fixture.options)).get("main")?.contextWindow, 64_000);
  const cleared = await catalog.updateMetadata("main", { contextWindow: null });
  assert.equal(cleared?.contextWindow, undefined);
  assert.ok(!("contextWindow" in ((await SessionCatalog.open(fixture.options)).get("main") ?? {})));
  const file = JSON.parse(await readFile(fixture.options.path, "utf8")) as { sessions: Record<string, unknown>[] };
  file.sessions[0]!["contextWindow"] = 1_024;
  await writeFile(fixture.options.path, JSON.stringify(file), { mode: 0o600 });
  await assert.rejects(SessionCatalog.open(fixture.options), /contextWindow must be an integer/);
});

test("records which scheduled run opened a session and when the user replies to it", async () => {
  const fixture = await catalogFixture();
  const catalog = await SessionCatalog.open(fixture.options);
  const created = await catalog.add({
    id: "session-run-1",
    sessionFile: join(fixture.workspaceSessions, "session-run-1.jsonl"),
    cwd: fixture.cwd,
    title: "menu",
    scheduled: { jobId: "menu", runId: "run-1" },
  });
  assert.deepEqual(created.scheduled, { jobId: "menu", runId: "run-1" });
  assert.equal(created.title, "menu");
  // The runtime settling a run touches the record without a prompt; that is not a reply.
  assert.deepEqual((await catalog.touch("session-run-1"))?.scheduled, { jobId: "menu", runId: "run-1" });
  assert.deepEqual((await catalog.touch("session-run-1", { prompt: "Make Thursday vegetarian" }))?.scheduled,
    { jobId: "menu", runId: "run-1", replied: true });
  assert.equal((await SessionCatalog.open(fixture.options)).get("session-run-1")?.scheduled?.replied, true);
  assert.equal((await catalog.touch("session-run-1", { prompt: "Thanks" }))?.title, "menu", "the job name stays the title");

  await catalog.add({ id: "plain", sessionFile: join(fixture.workspaceSessions, "plain.jsonl"), cwd: fixture.cwd });
  await catalog.touch("plain", { prompt: "Hello" });
  assert.equal("scheduled" in (catalog.get("plain") ?? {}), false);

  const file = JSON.parse(await readFile(fixture.options.path, "utf8")) as { sessions: Record<string, unknown>[] };
  file.sessions[0]!["scheduled"] = { jobId: "menu", runId: "run-1", replied: false };
  await writeFile(fixture.options.path, JSON.stringify(file), { mode: 0o600 });
  await assert.rejects(SessionCatalog.open(fixture.options), /scheduled\.replied must be true/);
  file.sessions[0]!["scheduled"] = { jobId: "menu" };
  await writeFile(fixture.options.path, JSON.stringify(file), { mode: 0o600 });
  await assert.rejects(SessionCatalog.open(fixture.options), /scheduled is missing fields: runId/);
});

test("loads and keeps growing a catalog past a thousand sessions", async () => {
  const fixture = await catalogFixture();
  const now = "2026-12-14T08:00:00.000Z";
  const sessions = Array.from({ length: 1_005 }, (_value, index) => ({
    id: `session-${index}`,
    sessionFile: join(fixture.workspaceSessions, `session-${index}.jsonl`),
    cwd: fixture.cwd,
    title: `Session ${index}`,
    titleSource: "user",
    createdAt: now,
    updatedAt: now,
  }));
  // Older builds refused more than 1000 entries here, which stopped the daemon from starting.
  await writeFile(fixture.options.path, JSON.stringify({ version: 1, sessions }), { mode: 0o600 });
  const catalog = await SessionCatalog.open(fixture.options);
  assert.equal(catalog.list().length, 1_005);
  assert.ok(await catalog.add({ id: "one-more", sessionFile: join(fixture.workspaceSessions, "one-more.jsonl"), cwd: fixture.cwd }));
  assert.equal((await SessionCatalog.open(fixture.options)).list().length, 1_006);
});

test("fails closed on unknown catalog fields", async () => {
  const fixture = await catalogFixture();
  await writeFile(fixture.options.path, '{"version":1,"sessions":[],"extra":true}\n', { mode: 0o600 });
  await assert.rejects(SessionCatalog.open(fixture.options), /unknown fields: extra/);
  assert.match(await readFile(fixture.options.path, "utf8"), /"extra"/);
});

test("removing a session drops its record and deletes only the transcript it owns", async () => {
  const fixture = await catalogFixture();
  const sessionFile = join(fixture.workspaceSessions, "doomed.jsonl");
  const survivor = join(fixture.workspaceSessions, "kept.jsonl");
  // Opened before the transcripts exist: a catalog opened over a directory of
  // loose JSONL files adopts the newest one as legacy `main`, which would add a
  // record this test never created.
  const catalog = await SessionCatalog.open(fixture.options);
  await writeFile(sessionFile, "{}\n", { mode: 0o600 });
  await writeFile(survivor, "{}\n", { mode: 0o600 });
  await catalog.add({ id: "doomed", sessionFile, cwd: fixture.cwd });
  await catalog.add({ id: "kept", sessionFile: survivor, cwd: fixture.cwd });
  const doomedMemory = await SessionWorkingMemory.forTranscript(sessionFile, fixture.options.sessionsRoot);
  const keptMemory = await SessionWorkingMemory.forTranscript(survivor, fixture.options.sessionsRoot);
  await doomedMemory.saveCheckpoint("doomed-compaction", "obsolete fixture work", "", null);
  await keptMemory.saveCheckpoint("kept-compaction", "retained fixture work", "", null);
  await writeFile(join(doomedMemory.directory, "notes.md"), "doomed fixture note\n");

  const removed = await catalog.remove("doomed");
  assert.equal(removed?.record.id, "doomed");
  assert.equal(removed?.transcriptRemoved, true);
  assert.equal(catalog.get("doomed"), undefined);
  await assert.rejects(stat(sessionFile), /ENOENT/);
  await assert.rejects(stat(doomedMemory.directory), /ENOENT/);
  assert.equal((await stat(survivor)).isFile(), true);
  assert.equal((await keptMemory.load()).checkpoint, "retained fixture work");
  // The deletion is durable, not just in memory.
  assert.deepEqual((await SessionCatalog.open(fixture.options)).list().map((record) => record.id), ["kept"]);
  assert.equal(await catalog.remove("doomed"), undefined);
});

test("removing a child transcript also removes its memory, while preserving the root's notes", async () => {
  const fixture = await catalogFixture();
  const catalog = await SessionCatalog.open(fixture.options);
  const parent = join(fixture.workspaceSessions, "parent.jsonl");
  const child = join(fixture.workspaceSessions, "child.jsonl");
  await writeFile(parent, "{}\n");
  await writeFile(child, "{}\n");
  const record = await catalog.add({ id: "parent", sessionFile: parent, cwd: fixture.cwd });
  const parentMemory = await SessionWorkingMemory.forTranscript(parent, fixture.options.sessionsRoot);
  const childMemory = await SessionWorkingMemory.forTranscript(child, fixture.options.sessionsRoot);
  await childMemory.initializeNotes();
  await writeFile(join(parentMemory.directory, "notes.md"), "Keep the parent notes.\n");

  await assert.rejects(catalog.removeChildTranscript(record.sessionFile), /no longer matches/);
  await catalog.removeChildTranscript(child);
  assert.equal(await readFile(parent, "utf8"), "{}\n");
  assert.equal(await readFile(join(parentMemory.directory, "notes.md"), "utf8"), "Keep the parent notes.\n");
  await assert.rejects(stat(child), { code: "ENOENT" });
  await assert.rejects(stat(childMemory.directory), { code: "ENOENT" });
});

test("removing a session whose transcript is already gone still drops the record", async () => {
  const fixture = await catalogFixture();
  const sessionFile = join(fixture.workspaceSessions, "no-transcript.jsonl");
  const catalog = await SessionCatalog.open(fixture.options);
  await catalog.add({ id: "no-transcript", sessionFile, cwd: fixture.cwd });
  const removed = await catalog.remove("no-transcript");
  assert.equal(removed?.record.id, "no-transcript");
  assert.equal(catalog.get("no-transcript"), undefined);
});

async function catalogFixture(): Promise<{
  root: string;
  cwd: string;
  workspaceSessions: string;
  options: { path: string; sessionsRoot: string; workspaceId: string; cwd: string; clock: () => Date };
}> {
  const root = await mkdtemp(join(tmpdir(), "pspore-session-catalog-"));
  cleanups.push(root);
  const cwd = join(root, "workspace");
  const sessionsRoot = join(root, "sessions");
  const workspaceSessions = join(sessionsRoot, "workspace-id");
  await mkdir(cwd, { recursive: true, mode: 0o700 });
  await mkdir(workspaceSessions, { recursive: true, mode: 0o700 });
  return {
    root,
    cwd,
    workspaceSessions,
    options: {
      path: join(root, "session-catalog.json"),
      sessionsRoot,
      workspaceId: "workspace-id",
      cwd,
      clock: () => new Date("2026-08-26T00:00:00.000Z"),
    },
  };
}
