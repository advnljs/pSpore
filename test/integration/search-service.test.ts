import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";

import { searchExactText, SearchService } from "../../src/memory/search-service.js";

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true }))));

describe("incremental exact and BM25 search", () => {
  test("indexes memory/workspace/session text, excludes secrets and symlinks, then refreshes changed sources", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "pspore-search-")));
    roots.push(root);
    const workspace = join(root, "workspace");
    const sessions = join(root, "sessions");
    const cache = join(root, "cache", "index.json");
    await mkdir(join(workspace, "memory"), { recursive: true });
    await mkdir(join(workspace, "node_modules", "hidden"), { recursive: true });
    await mkdir(sessions, { recursive: true });
    await mkdir(join(root, "cache"), { recursive: true });
    await writeFile(join(workspace, "MEMORY.md"), "# Decisions\n\n桌面客户端固定使用 Electron 43。\n", { mode: 0o600 });
    const notes = join(workspace, "notes.md");
    await writeFile(notes, "# Runtime\n\nThe durable approval is persisted before publish.\n", { mode: 0o600 });
    await writeFile(join(workspace, ".env"), "SEARCH_SECRET_NEVER=visible", { mode: 0o600 });
    await writeFile(join(workspace, "node_modules", "hidden", "secret.md"), "SEARCH_SECRET_NEVER", { mode: 0o600 });
    const outside = join(root, "outside");
    await mkdir(outside);
    await writeFile(join(outside, "sample.md"), "SEARCH_SECRET_NEVER", { mode: 0o600 });
    await symlink(outside, join(workspace, "linked"), process.platform === "win32" ? "junction" : "dir");
    await writeFile(
      join(sessions, "session.jsonl"),
      `${JSON.stringify({ type: "message", message: { role: "user", content: [{ type: "text", text: "remember protocol cursor" }] } })}\n`,
      { mode: 0o600 },
    );

    const search = new SearchService({ workspaceRoot: workspace, sessionsRoot: sessions, cachePath: cache });
    const chinese = await search.search({ query: "Electron 客户端", mode: "auto", maxResults: 5, maxReturnedTokens: 500 });
    assert.equal(chinese[0]?.scope, "memory");
    assert.match(chinese[0]?.snippet ?? "", /Electron 43/);
    assert.equal(chinese[0]?.contentSha256.length, 64);

    const exact = await search.search({ query: "durable approval", mode: "exact", maxResults: 5, maxReturnedTokens: 500 });
    assert.equal(exact[0]?.path, notes);
    assert.equal(exact[0]?.line, 3);
    assert.deepEqual(
      await search.search({ query: "durable approval", mode: "exact", glob: "*.txt", maxResults: 5, maxReturnedTokens: 500 }),
      [],
    );
    const session = await search.search({ query: "protocol cursor", scopes: ["sessions"], maxResults: 5, maxReturnedTokens: 500 });
    assert.equal(session[0]?.scope, "sessions");
    const excluded = await search.search({ query: "SEARCH_SECRET_NEVER", maxResults: 5, maxReturnedTokens: 500 });
    assert.deepEqual(excluded, []);
    assert.equal(JSON.parse(await readFile(cache, "utf8")).version, 4);

    await new Promise((resolve) => setTimeout(resolve, 5));
    await writeFile(notes, "# Runtime\n\nCrash recovery uses an unknown state marker.\n", { mode: 0o600 });
    const refreshed = await search.search({ query: "unknown state marker", mode: "exact", maxResults: 5, maxReturnedTokens: 500 });
    assert.equal(refreshed[0]?.path, notes);
    const removed = await search.search({ query: "durable approval", mode: "exact", maxResults: 5, maxReturnedTokens: 500 });
    assert.deepEqual(removed, []);
  });

  test("clears an older cache and filters complete memory documents and transcript messages before indexing", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "pspore-search-memory-")));
    roots.push(root);
    const workspace = join(root, "workspace");
    const sessionsRoot = join(root, "sessions");
    const memoryDirectory = join(workspace, "memory", "2026", "01");
    await Promise.all([mkdir(memoryDirectory, { recursive: true }), mkdir(sessionsRoot)]);
    const cachePath = join(root, "cache.json");
    const userPath = join(workspace, "USER.md");
    const daily = join(memoryDirectory, "01.md");
    const transcript = join(sessionsRoot, "session.jsonl");
    const demo = "synthetic-hidden-search-value";
    const protectedText = `password =\r  ${demo}\n\u2029Plain report format.\r\n`;
    const unicodeBytes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(protectedText, "utf16le")]);
    await writeFile(userPath, unicodeBytes);
    await writeFile(daily, protectedText);
    await writeFile(transcript, JSON.stringify({
      type: "message", message: { role: "user", content: [
        { type: "text", text: "password =" }, { type: "text", text: `  ${demo}\n\nPlain report format.` },
      ] },
    }) + "\n");
    await writeFile(join(workspace, "ordinary.ts"), 'const text = "password = synthetic-unrelated-value";\n');
    const original = await stat(userPath);
    const contentSha256 = createHash("sha256").update(unicodeBytes).digest("hex");
    await writeFile(cachePath, JSON.stringify({
      version: 2,
      files: { [userPath]: {
        path: userPath, scope: "workspace", size: original.size, mtimeMs: original.mtimeMs, contentSha256,
        chunks: [{
          id: "legacy", path: userPath, scope: "workspace", contentSha256, mtimeMs: original.mtimeMs, line: 1, text: demo,
        }],
      } },
    }));
    const search = new SearchService({ workspaceRoot: workspace, sessionsRoot, cachePath });
    const query = { mode: "exact", maxResults: 10, maxReturnedTokens: 500 } as const;
    assert.deepEqual(await search.search({ ...query, query: demo }), []);
    const hits = await search.search({ ...query, query: "Plain report format" });
    assert.equal(hits.length, 3);
    for (const path of [userPath, daily]) assert.equal(hits.find((hit) => hit.path === path)?.line, 4);
    assert.equal(hits.find((hit) => hit.path === userPath)?.contentSha256, contentSha256);
    assert.equal(hits.find((hit) => hit.path === transcript)?.line, 1);
    assert.doesNotMatch(JSON.stringify(hits), new RegExp(demo));
    const persisted = await readFile(cachePath, "utf8");
    assert.equal(JSON.parse(persisted).version, 4);
    assert.doesNotMatch(persisted, new RegExp(demo));
    assert.match(persisted, /synthetic-unrelated-value/);
    assert.equal(await readFile(daily, "utf8"), protectedText);
    assert.deepEqual(await readFile(userPath), unicodeBytes);
  });

  test("rebuilds a v3 cache containing newly recognized credential text on its first search", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "pspore-search-credential-upgrade-")));
    roots.push(root);
    const workspaceRoot = join(root, "workspace");
    const sessionsRoot = join(root, "sessions");
    const projectRoot = join(root, "project");
    await Promise.all([workspaceRoot, sessionsRoot, projectRoot].map((path) => mkdir(path)));
    const cachePath = join(root, "search.json");
    const untouchedCache = join(root, "other-search.json");
    const value = "imaginary-lichen-value";
    const body = `Credential: "${value}"\nThe regulator uses an amber dial.\n`;
    const sources = [
      { path: join(workspaceRoot, "USER.md"), scope: "workspace", text: body },
      { path: join(sessionsRoot, "source.jsonl"), scope: "sessions",
        text: JSON.stringify({ type: "message", message: { role: "user", content: body } }) + "\n" },
    ];
    const projectNote = join(projectRoot, "notes.md");
    const ordinary = "Record the inspection count for the neighboring project.\n";
    await writeFile(projectNote, ordinary);
    const oldEntries = await Promise.all(sources.map(async ({ path, scope, text }) => {
      await writeFile(path, text);
      const { size, mtimeMs } = await stat(path);
      const contentSha256 = createHash("sha256").update(text).digest("hex");
      return [path, {
        path, scope, size, mtimeMs, contentSha256, filtered: true,
        chunks: [{ id: `${scope}-v3`, path, scope, contentSha256, mtimeMs, line: 1, text: body }],
      }] as const;
    }));
    const oldCache = JSON.stringify({ version: 3, files: Object.fromEntries(oldEntries) });
    await Promise.all([cachePath, untouchedCache].map((path) => writeFile(path, oldCache)));
    const [originalProjectNote, originalUntouchedCache] = await Promise.all([stat(projectNote), stat(untouchedCache)]);

    const search = new SearchService({ workspaceRoot, sessionsRoot, projectRoot, cachePath });
    const options = { maxResults: 10, maxReturnedTokens: 500 };
    assert.deepEqual(await search.search({ ...options, query: value, mode: "exact" }), []);
    const rebuilt = await readFile(cachePath, "utf8");
    assert.equal(JSON.parse(rebuilt).version, 4);
    assert.ok(!rebuilt.includes(value));
    assert.deepEqual(await search.search({ ...options, query: value, mode: "bm25" }), []);
    const safeHits = await search.search({ ...options, query: "amber dial", mode: "exact" });
    assert.deepEqual(safeHits.map(({ path }) => path).sort(), sources.map(({ path }) => path).sort());
    assert.ok(safeHits.every(({ snippet }) => !snippet.includes(value)));

    for (const { path, text } of sources) {
      assert.equal(await readFile(path, "utf8"), text);
      const original = oldEntries.find(([entryPath]) => entryPath === path)![1];
      const current = await stat(path);
      assert.equal(current.size, original.size);
      assert.equal(current.mtimeMs, original.mtimeMs);
    }
    assert.equal(await readFile(projectNote, "utf8"), ordinary);
    assert.equal(await readFile(untouchedCache, "utf8"), oldCache);
    assert.equal((await stat(projectNote)).mtimeMs, originalProjectNote.mtimeMs);
    assert.equal((await stat(untouchedCache)).mtimeMs, originalUntouchedCache.mtimeMs);
  });

  test("ignores a malformed trailing JSONL record but fails closed on a malformed middle record", async () => {
    const root = await mkdtemp(join(tmpdir(), "pspore-search-jsonl-"));
    roots.push(root);
    const workspace = join(root, "workspace");
    const sessions = join(root, "sessions");
    const cache = join(root, "cache", "index.json");
    await mkdir(workspace);
    await mkdir(sessions);
    await mkdir(join(root, "cache"));
    const path = join(sessions, "session.jsonl");
    await writeFile(path, `${JSON.stringify({ type: "message", text: "valid entry" })}\n{"broken"`, { mode: 0o600 });
    const trailing = new SearchService({ workspaceRoot: workspace, sessionsRoot: sessions, cachePath: cache });
    assert.equal(
      (await trailing.search({ query: "valid entry", maxResults: 5, maxReturnedTokens: 100 }))[0]?.scope,
      "sessions",
    );

    await writeFile(path, `${JSON.stringify({ type: "message", text: "first" })}\n{broken}\n${JSON.stringify({ type: "message", text: "last" })}\n`, { mode: 0o600 });
    const middle = new SearchService({ workspaceRoot: workspace, sessionsRoot: sessions, cachePath: cache });
    await assert.rejects(middle.search({ query: "last", maxResults: 5, maxReturnedTokens: 100 }), /Malformed JSONL at line 2/);
  });
});

test("searches native exact text with Unicode paths, glob filters, exclusions, cancellation and output limits", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pspore-exact-")));
  roots.push(root);
  const scripts = join(root, "脚本目录");
  const target = join(scripts, "查看 示例.ps1");
  await mkdir(scripts, { recursive: true });
  await mkdir(join(root, "NoDe_MoDuLeS"));
  await writeFile(target, "first\r\n匹配 文本\r\n匹配 第二条\r\n");
  await writeFile(join(scripts, "api-key.txt"), "匹配 NEVER");
  await writeFile(join(root, "NoDe_MoDuLeS", "library.ps1"), "匹配 NEVER");
  await writeFile(join(scripts, "huge.ps1"), "匹配 NEVER" + " ".repeat(2 * 1024 * 1024));
  await writeFile(join(scripts, "binary.ps1"), Buffer.from("匹配 NEVER\0"));
  const options = { path: root, query: "匹配", maxResults: 10, maxOutputBytes: 1_024 };
  const result = await searchExactText({ ...options, glob: "**/*.ps1" });
  assert.equal(result.matchCount, 2);
  assert.equal(result.truncated, false);
  assert.equal(result.output, `${target}:2:匹配 文本\n${target}:3:匹配 第二条`);
  assert.equal((await searchExactText(options)).matchCount, 2);
  assert.equal((await searchExactText({ ...options, path: target, maxResults: 1 })).truncated, true);
  assert.equal((await searchExactText({ ...options, path: join(scripts, "api-key.txt") })).matchCount, 0);
  const limited = await searchExactText({ ...options, maxOutputBytes: 5 });
  assert.equal(limited.capturedBytes, 5);
  assert.equal(limited.truncated, true);
  await assert.rejects(searchExactText(options, AbortSignal.abort(new Error("search canceled"))), /search canceled/);
});

test("searches PowerShell UTF-16 output with exact lines and raw-byte source hashes", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pspore-utf16-search-")));
  roots.push(root);
  const workspace = join(root, "workspace");
  const sessions = join(root, "sessions");
  const cachePath = join(root, "cache.json");
  await mkdir(workspace);
  await mkdir(sessions);
  await writeFile(cachePath, '{"version":1,"files":{}}');
  const path = join(workspace, "中文 参数.txt");
  const source = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("PowerShell output\r\n\r\n项目 配置\r\n", "utf16le")]);
  await writeFile(path, source);
  await writeFile(join(workspace, "broken.txt"), Buffer.from([0xff, 0xfe, 0x61]));

  const options = { query: "项目 配置", maxResults: 5, maxOutputBytes: 1_024 };
  const exact = await searchExactText({ ...options, path: workspace });
  assert.equal(exact.output, `${path}:3:项目 配置`);
  const retrieval = new SearchService({ workspaceRoot: workspace, sessionsRoot: sessions, cachePath });
  const [hit] = await retrieval.search({ query: options.query, mode: "exact", maxResults: 5, maxReturnedTokens: 500 });
  assert.equal(hit?.path, path);
  assert.equal(hit?.line, 1);
  assert.match(hit?.snippet ?? "", /项目 配置/);
  assert.equal(hit?.contentSha256, createHash("sha256").update(source).digest("hex"));
  const persisted = JSON.parse(await readFile(cachePath, "utf8")) as { version: number; files: Record<string, unknown> };
  assert.equal(persisted.version, 4);
  assert.deepEqual(Object.keys(persisted.files), [path]);
});
