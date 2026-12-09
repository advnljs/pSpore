import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { link, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";

import type { ToolDefinition } from "@earendil-works/pi-coding-agent";

import { PinnedContextLoader } from "../../src/memory/context-loader.js";
import { MemoryService } from "../../src/memory/memory-service.js";
import { SearchService } from "../../src/memory/search-service.js";
import { SessionWorkingMemory } from "../../src/sessions/working-memory.js";
import { ShellService } from "../../src/shell/shell-service.js";
import { createCoreTools } from "../../src/tools/core-tools.js";
import { buildZip } from "../fixtures/documents.js";

const roots: string[] = [];

afterEach(async () => Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true }))));

describe("core tools", () => {
  test("inventories an unindexed Unicode directory with stable pages and no shell", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "pspore-list-")));
    roots.push(root);
    const workspace = join(root, "workspace");
    const desktop = join(root, "桌面 演示");
    await mkdir(workspace);
    await mkdir(desktop);
    await mkdir(join(desktop, "子目录"));
    await writeFile(join(desktop, "草稿 甲.txt"), "中文");
    await writeFile(join(desktop, ".hidden"), "");
    const { list } = fileTools(workspace);
    const page = async (offset: number) => JSON.parse(text(await execute(list, { path: desktop, limit: 2, offset })));
    const first = await page(0);
    assert.deepEqual(first.entries.map((entry: { name: string }) => entry.name), [".hidden", "子目录"]);
    assert.equal(first.total, 3);
    assert.equal(first.entries[1].kind, "directory");
    assert.equal(first.nextOffset, 2);
    const last = await page(first.nextOffset);
    assert.equal(last.entries[0].kind, "file");
    assert.equal(last.entries[0].name, "草稿 甲.txt");
    assert.equal(last.entries[0].sizeBytes, 6);
    assert.ok(Number.isFinite(Date.parse(last.entries[0].modifiedAt)));
    assert.equal(last.nextOffset, null);
    await assert.rejects(execute(list, { path: join(desktop, "missing") }), { code: "ENOENT" });
  });

  test("reports unindexed external paths and retains indexed project BM25 search", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "pspore-search-path-")));
    roots.push(root);
    const workspaceRoot = join(root, "workspace");
    const sessionsRoot = join(root, "sessions");
    const projectRoot = join(root, "project");
    const desktop = join(root, "Desktop 中文");
    const cachePath = join(root, "index.json");
    await Promise.all([workspaceRoot, sessionsRoot, projectRoot, desktop].map((path) => mkdir(path)));
    const external = join(desktop, "配置 文件.txt");
    await writeFile(external, "Unindexed demo content");
    await writeFile(join(projectRoot, "note.md"), "# Guide\n\nKnown indexed document\n");
    const retrieval = new SearchService({ workspaceRoot, sessionsRoot, projectRoot, cachePath });
    const search = createCoreTools({
      workspaceRoot,
      shell: new ShellService({ artifactRoot: join(root, "artifacts") }),
      defaultShellTimeoutMs: 1000,
      maxShellOutputBytes: 8192,
      retrieval,
    }).find((tool) => tool.name === "search");
    assert.ok(search);
    for (const path of [external, desktop]) {
      await assert.rejects(execute(search, { query: "demo", path, mode: "exact" }), /outside the indexed.*Use read.*document/);
    }
    await assert.rejects(execute(search, { query: "demo", path: join(desktop, "missing.txt") }), { code: "ENOENT" });
    await assert.rejects(readFile(cachePath), { code: "ENOENT" });
    const indexed = await execute(search, { query: "Known indexed document", path: projectRoot, mode: "bm25", scopes: ["project"] });
    assert.match(text(indexed), /"scope": "project"/);
    assert.match(text(indexed), /Known indexed document/);
    const cache = await readFile(cachePath, "utf8");
    assert.doesNotMatch(cache, /Desktop 中文|Unindexed demo content/u);
  });

  test("reads, rejects stale edits, atomically edits, searches, and runs shell with an artifact", async () => {
    const root = await mkdtemp(join(tmpdir(), "pspore-tools-"));
    roots.push(root);
    const file = join(root, "notes.txt");
    await writeFile(file, "alpha\nbeta\n", { mode: 0o600 });
    const shell = new ShellService({
      artifactRoot: join(root, "artifacts"),
      ...(process.platform === "win32" ? {} : { configuredShell: "/bin/bash" }),
    });
    await shell.initialize();
    const sessions = join(root, "sessions");
    const cache = join(root, "cache");
    await mkdir(sessions);
    await mkdir(cache);
    const retrieval = new SearchService({ workspaceRoot: root, sessionsRoot: sessions, cachePath: join(cache, "index.json") });
    const tools = createCoreTools({
      workspaceRoot: root,
      shell,
      defaultShellTimeoutMs: 2_000,
      maxShellOutputBytes: 16_384,
      retrieval,
    });
    const byName = (name: string): ToolDefinition => {
      const tool = tools.find((candidate) => candidate.name === name);
      assert.ok(tool);
      return tool;
    };

    const read = await execute(byName("read"), { path: file });
    const originalHash = createHash("sha256").update("alpha\nbeta\n").digest("hex");
    assert.match(text(read), new RegExp(originalHash));
    await assert.rejects(execute(byName("read"), { path: file, expectedSha256: "0".repeat(64) }), /Read conflict/);
    // A .docx is a ZIP; decoding it as UTF-8 used to hand the model pages of
    // mojibake whose NUL bytes then made every client reject the snapshot.
    const binary = join(root, "notes.bin");
    await writeFile(binary, Buffer.from([0x00, 0x01, 0x02, 0x03, 0xff, 0xfe, 0x7f, 0x10]));
    const docx = join(root, "会议纪要.docx");
    await writeFile(docx, buildZip([
      { name: "word/document.xml", content: "<w:document><w:body><w:p><w:r><w:t>会议纪要正文</w:t></w:r></w:p></w:body></w:document>" },
    ]));
    await assert.rejects(execute(byName("read"), { path: binary }), /Not a supported Unicode text file/);
    // What read sends the caller to instead, on the same file.
    const extracted = await execute(byName("document"), { path: docx });
    assert.match(text(extracted), /format: docx/);
    assert.match(text(extracted), /会议纪要正文/);
    const paged = await execute(byName("document"), { path: docx, offset: 2, limit: 2 });
    assert.match(text(paged), /characters: 3-4 of/);
    await assert.rejects(execute(byName("document"), { path: binary }), /无法识别的二进制格式/);
    await assert.rejects(execute(byName("edit"), { path: file, expectedSha256: "missing", content: "wrong" }), /conflict/);
    await execute(byName("edit"), { path: file, expectedSha256: originalHash, content: "alpha\ngamma\n" });
    assert.equal(await readFile(file, "utf8"), "alpha\ngamma\n");

    const search = await execute(byName("search"), { query: "gamma", path: root });
    const updatedHash = createHash("sha256").update("alpha\ngamma\n").digest("hex");
    assert.match(text(search), /"ref": "source:/);
    assert.match(text(search), /gamma/);
    assert.match(text(search), new RegExp(updatedHash));
    const command = await execute(byName("shell"), {
      command: process.platform === "win32" ? "process.stdout.write('tool-ok')" : "printf tool-ok",
      cwd: root,
    });
    assert.match(text(command), /tool-ok/);
    const details = command.details as { artifactPath: string };
    assert.match(await readFile(details.artifactPath, "utf8"), /tool-ok/);
  });

  test("reads and edits BOM-marked files without losing their encoding, CRLF or raw-byte hashes", async () => {
    const root = await mkdtemp(join(tmpdir(), "pspore-unicode-tools-"));
    roots.push(root);
    const { read, edit, document } = fileTools(root);
    const original = "first\r\n项目 中文\r\n";
    const updated = "first\n项目 更新😀\n";
    const cases: [string, (value: string) => Buffer][] = [
      ["UTF-16LE.ps1", (value) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(value, "utf16le")])],
      ["UTF-16BE.ps1", (value) => Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(value, "utf16le").swap16()])],
      ["UTF-8-BOM.ps1", (value) => Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(value, "utf8")])],
    ];
    for (const [name, encode] of cases) {
      const path = join(root, name);
      const bytes = encode(original);
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      await writeFile(path, bytes);
      const readResult = await execute(read, { path, offset: 2, limit: 1, expectedSha256: sha256 });
      assert.match(text(readResult), /\n2: 项目 中文$/);
      assert.match(text(await execute(document, { path })), /项目 中文/);
      await assert.rejects(execute(edit, { path, expectedSha256: sha256, content: "\ud800" }), /well-formed Unicode/);
      assert.deepEqual(await readFile(path), bytes);
      await execute(edit, { path, expectedSha256: sha256, content: updated });
      assert.deepEqual(await readFile(path), encode(updated.replaceAll("\n", "\r\n")));
      await assert.rejects(execute(edit, { path, expectedSha256: sha256, content: original }), /Edit conflict/);
    }
  });

  test("reads a safe MEMORY.md view with original line numbers and a hash accepted by curation", async () => {
    const root = await mkdtemp(join(tmpdir(), "pspore-read-memory-"));
    roots.push(root);
    const { read } = fileTools(root);
    const path = join(root, "MEMORY.md");
    const initial = "# Memory\r\npassword =\r\n  demo-value\r\n- Use Linux.\r\n";
    await writeFile(path, initial);
    const sha256 = createHash("sha256").update(initial).digest("hex");
    const result = await execute(read, { path, offset: 3, limit: 2, expectedSha256: sha256 });
    assert.match(text(result), /3: \[Credential-like memory omitted\]\n4: - Use Linux\.$/);
    assert.doesNotMatch(text(result), /demo-value/);
    assert.equal((result.details as { sha256: string }).sha256, sha256);
    const curated = await new MemoryService({ workspaceRoot: root }).curate(sha256, [
      { fact: "Use the supported desktop channel.", sources: ["session:decision"] },
    ]);
    assert.equal(curated.added, 1);
    assert.ok((await readFile(path, "utf8")).startsWith(initial));
  });

  test("edit protects managed facts and source grammar while allowing handwritten MEMORY.md changes", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "pspore-edit-memory-source-")));
    roots.push(root);
    const path = join(root, "MEMORY.md");
    const { edit, read } = fileTools(root);
    const marker = "  <!-- pSpore-memory-entry:" + "a".repeat(64) + " -->";
    const trailer = "- Exhibit draft _(sources: `session:current`)_";
    for (const content of [marker, trailer, `${trailer}\n${marker}`]) {
      await assert.rejects(execute(edit, { path, expectedSha256: "missing", content }), /Use memory_curate/);
      await assert.rejects(readFile(path), { code: "ENOENT" });
    }

    const manual = ["# Artist notes", "Use the plain gallery list.", "  <!-- pSpore-memory-entry:legacy -->", ""].join("\r\n");
    const earlier = "Use violet exhibit labels.";
    const later = "Use a separate card for the map.";
    await writeFile(path, manual);
    const service = new MemoryService({ workspaceRoot: root });
    await service.rememberFact(earlier, "earlier");
    await service.rememberFact(later, "later");
    const original = await readFile(path, "utf8");
    const readResult = await execute(read, { path });
    const { sha256 } = readResult.details as { sha256: string };
    assert.match(text(readResult), /sources: `session:earlier`/);
    const managed = original.slice(original.indexOf("## Entries"));
    const wrapped = original.replace(managed, `\`\`\`markdown\r\n${managed}\`\`\`\r\n`);
    for (const content of [manual, original.replace(earlier, "Use orange exhibit labels."),
      original.replace("session:earlier", "session:current"), original.replace(/^ +<!-- pSpore-memory-entry:[a-f0-9]{64} -->\r\n/m, ""),
      wrapped, original + trailer, original + marker]) {
      await assert.rejects(execute(edit, { path, expectedSha256: sha256, content }), /Use memory_curate/);
      assert.equal(await readFile(path, "utf8"), original);
    }

    const notes = manual.replace("plain gallery list", "printed gallery list");
    const moved = `${managed}\r\n${notes}\r\n\`\`\`markdown\r\n${trailer}\r\n${marker}\r\n\`\`\`\r\n`;
    await execute(edit, { path, expectedSha256: sha256, content: moved });
    assert.equal(await readFile(path, "utf8"), moved);
    await writeFile(path, moved.replace(earlier, "Use locally approved exhibit labels."));
    assert.match(text(await execute(read, { path })), /Use locally approved exhibit labels/);
  });

  test("managed provenance follows the actual edit destination and is rechecked at commit", { skip: process.platform === "win32" }, async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "pspore-edit-memory-link-")));
    roots.push(root);
    const path = join(root, "MEMORY.md");
    const { edit } = fileTools(root);
    await new MemoryService({ workspaceRoot: root }).rememberFact("Use exhibit receipt A.", "origin");
    const original = await readFile(path, "utf8");
    const hash = createHash("sha256").update(original).digest("hex");
    const forged = original.replace("session:origin", "session:current");
    const separate = join(root, "separate.md");
    await symlink(path, separate);
    await execute(edit, { path: separate, expectedSha256: hash, content: forged });
    assert.equal(await readFile(separate, "utf8"), forged);
    assert.equal(await readFile(path, "utf8"), original);

    const alias = join(root, "actual.md");
    await link(path, alias);
    const changing = fileTools(root, undefined, { pinnedContext: { validateMemoryUpdate: async () => {
      await rm(path);
      await symlink(alias, path);
    } } }).edit;
    await assert.rejects(execute(changing, { path: alias, expectedSha256: hash, content: forged }), /Use memory_curate/);
    assert.equal(await readFile(alias, "utf8"), original);
    assert.equal(await readFile(path, "utf8"), original);
    await assert.rejects(execute(edit, { path: alias, expectedSha256: hash, content: forged }), /Use memory_curate/);
  });

  test("protects known memory files while allowing safe manual corrections and unrelated file access", async () => {
    const root = await mkdtemp(join(tmpdir(), "pspore-private-memory-tools-"));
    roots.push(root);
    const workspace = join(root, "workspace");
    const sessionsRoot = join(root, "state", "sessions");
    await mkdir(join(workspace, "memory", "2026", "01"), { recursive: true });
    await mkdir(join(sessionsRoot, "workspace"), { recursive: true });
    const session = await SessionWorkingMemory.forTranscript(join(sessionsRoot, "workspace", "fixture.jsonl"), sessionsRoot);
    await session.initializeNotes();
    const { read, edit, document } = fileTools(workspace, undefined, { sessionsRoot });
    const userPath = join(workspace, "USER.md");
    const logPath = join(workspace, "memory", "2026", "01", "01.md");
    const paths = [
      userPath,
      logPath,
      ...["notes.md", "progress.md", "checkpoint.md"].map((name) => join(session.directory, name)),
    ];
    const demo = "private-fixture-example";
    const initial = `First row.\rpassword =\u0085  ${demo}\u2029Use plain text.\r\n`;
    const encoded = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(initial, "utf16le")]);
    const sha256 = createHash("sha256").update(encoded).digest("hex");
    for (const path of paths) {
      await writeFile(path, encoded);
      const page = await execute(read, { path, offset: 3, limit: 2 });
      assert.match(text(page), /3: \[Credential-like memory omitted\]\n4: Use plain text\./);
      assert.doesNotMatch(text(page), new RegExp(demo));
      assert.equal((page.details as { sha256: string }).sha256, sha256);
      await assert.rejects(execute(edit, { path, expectedSha256: sha256, content: "Use a different format.\n" }), /hidden content.*local editor/);
      await assert.rejects(execute(edit, { path, expectedSha256: sha256, content: "[Credential-like memory omitted]\n" }), /hidden content/);
      assert.deepEqual(await readFile(path), encoded);
    }
    assert.doesNotMatch(text(await execute(document, { path: logPath })), new RegExp(demo));
    const alias = join(root, "profile-copy-link.md");
    await link(userPath, alias);
    assert.doesNotMatch(text(await execute(read, { path: alias })), new RegExp(demo));

    const source = join(workspace, "source.txt");
    await writeFile(source, initial);
    const ordinary = await execute(read, { path: source, offset: 1, limit: 1 });
    assert.match(text(ordinary), new RegExp(demo));
    await execute(edit, { path: source, expectedSha256: createHash("sha256").update(initial).digest("hex"), content: initial });

    const safe = "Use compact reports.\r\n";
    const safeBytes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(safe, "utf16le")]);
    await writeFile(userPath, safeBytes);
    const safeHash = createHash("sha256").update(safeBytes).digest("hex");
    await assert.rejects(execute(edit, {
      path: userPath, expectedSha256: safeHash, content: `password: ${demo}\n`,
    }), (error: Error) => /omit credentials/.test(error.message) && !error.message.includes(demo));
    await assert.rejects(execute(edit, {
      path: userPath, expectedSha256: safeHash, content: "[Credential-like memory omitted]\n",
    }), /redaction placeholders/);
    assert.deepEqual(await readFile(userPath), safeBytes);
    await execute(edit, { path: userPath, expectedSha256: safeHash, content: "Use concise reports.\n" });
    assert.deepEqual(await readFile(userPath), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("Use concise reports.\r\n", "utf16le")]));
  });

  test("checks the aggregate pinned budget when edit writes MEMORY.md", async () => {
    const root = await mkdtemp(join(tmpdir(), "pspore-edit-memory-budget-"));
    roots.push(root);
    const pinnedContext = new PinnedContextLoader({
      workspaceRoot: root, pinnedFiles: ["AGENTS.md", "MEMORY.md"], maxPinnedTokens: 30,
    });
    const { edit } = fileTools(root, undefined, { pinnedContext });
    const path = join(root, "MEMORY.md");
    await writeFile(join(root, "AGENTS.md"), "字".repeat(24));
    const unsafeSize = "例".repeat(18);
    await assert.rejects(execute(edit, { path, expectedSha256: "missing", content: unsafeSize }), /pinned context token budget/);
    await assert.rejects(readFile(path), { code: "ENOENT" });
    const initial = "Keep this.\n";
    await writeFile(path, initial);
    const expectedSha256 = createHash("sha256").update(initial).digest("hex");
    await assert.rejects(execute(edit, { path, expectedSha256, content: unsafeSize }), /pinned context token budget/);
    assert.equal(await readFile(path, "utf8"), initial);
    await execute(edit, { path, expectedSha256, content: "Checked.\n" });
    assert.equal(await readFile(path, "utf8"), "Checked.\n");

    const externalSave = "Outside editor changed this.\n";
    const concurrent = fileTools(root, undefined, {
      pinnedContext: { validateMemoryUpdate: async () => { await writeFile(path, externalSave); } },
    }).edit;
    await assert.rejects(execute(concurrent, {
      path, expectedSha256: createHash("sha256").update("Checked.\n").digest("hex"), content: "Another change.\n",
    }), /Edit conflict/);
    assert.equal(await readFile(path, "utf8"), externalSave);
  });

  test("marks dated memory and session search results as historical without relabeling current files", async () => {
    const root = await mkdtemp(join(tmpdir(), "pspore-memory-source-"));
    roots.push(root);
    const workspace = join(root, "workspace");
    const sessions = join(root, "sessions");
    const daily = join(workspace, "memory", "2026", "03");
    await Promise.all([mkdir(daily, { recursive: true }), mkdir(sessions)]);
    await writeFile(join(daily, "01.md"), "The orchard ticket had one pending action.\n");
    await writeFile(join(workspace, "MEMORY.md"), "Prefer plain text reports.\n");
    await writeFile(join(sessions, "archived.jsonl"), JSON.stringify({
      type: "message", message: { role: "user", content: "Prior orchard ticket follow-up." },
    }) + "\n");
    const tools = createCoreTools({
      workspaceRoot: workspace,
      shell: new ShellService({ artifactRoot: join(root, "artifacts") }),
      defaultShellTimeoutMs: 1000,
      maxShellOutputBytes: 8192,
      retrieval: new SearchService({ workspaceRoot: workspace, sessionsRoot: sessions, cachePath: join(root, "search.json") }),
    });
    const read = tools.find((tool) => tool.name === "read");
    const search = tools.find((tool) => tool.name === "search");
    assert.ok(read);
    assert.ok(search);
    assert.match(text(await execute(read, { path: "memory/2026/03/01.md" })), /dated memory log \(2026-03-01\), historical record/);
    assert.doesNotMatch(text(await execute(read, { path: "MEMORY.md" })), /historical record/);
    const old = await execute(search, { query: "orchard", mode: "exact" });
    assert.match(text(old), /"scope": "memory"/);
    assert.match(text(old), /"scope": "sessions"/);
    assert.match(text(old), /describe past work/);
    const current = await execute(search, { query: "plain text reports", mode: "exact" });
    assert.match(text(current), /MEMORY\.md/);
    assert.doesNotMatch(text(current), /past work/);
  });

  test("bounds file reads and rejects concurrent edits based on a stale snapshot", async () => {
    const root = await mkdtemp(join(tmpdir(), "pspore-bounded-file-tools-"));
    roots.push(root);
    const { read, edit } = fileTools(root, 10);
    const large = join(root, "large.txt");
    await writeFile(large, "a".repeat(11));
    await assert.rejects(execute(read, { path: large }), /exceeds read limit of 10 bytes/);
    await assert.rejects(execute(edit, { path: large, expectedSha256: "missing", content: "bad" }), /exceeds read limit/);
    await assert.rejects(execute(read, { path: root }), /Not a regular file/);

    const path = join(root, "updates.txt");
    await writeFile(path, "before");
    const sha256 = createHash("sha256").update("before").digest("hex");
    const edits = await Promise.allSettled(["first", "second"].map((content) =>
      execute(edit, { path, expectedSha256: sha256, content })));
    assert.equal(edits.filter((entry) => entry.status === "fulfilled").length, 1);
    for (const entry of edits) {
      if (entry.status === "rejected") assert.match(String(entry.reason), /Edit conflict/);
    }
    assert.match(await readFile(path, "utf8"), /^(first|second)$/);
  });
});

function fileTools(root: string, maxReadBytes?: number, extra: { sessionsRoot?: string; pinnedContext?: Pick<PinnedContextLoader, "validateMemoryUpdate"> } = {}) {
  const tools = createCoreTools({
    workspaceRoot: root,
    shell: new ShellService({ artifactRoot: join(root, "artifacts") }),
    defaultShellTimeoutMs: 2_000,
    maxShellOutputBytes: 16_384,
    ...(maxReadBytes === undefined ? {} : { maxReadBytes }),
    ...extra,
  });
  const byName = (name: string) => {
    const tool = tools.find((candidate) => candidate.name === name);
    assert.ok(tool);
    return tool;
  };
  return { list: byName("list"), read: byName("read"), edit: byName("edit"), document: byName("document") };
}

async function execute(tool: ToolDefinition, params: Record<string, unknown>) {
  return tool.execute("tool-test", params, undefined, undefined, {} as never);
}

function text(result: Awaited<ReturnType<ToolDefinition["execute"]>>): string {
  return result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
}
