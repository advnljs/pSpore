import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { link, mkdir, mkdtemp, readFile, rename, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";

import { rankBm25 } from "../../src/memory/bm25.js";
import { PinnedContextLoader } from "../../src/memory/context-loader.js";
import { estimateTokens, tokenize } from "../../src/memory/tokenizer.js";

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true }))));

describe("memory tokenizer and BM25", () => {
  test("normalizes English and segments Chinese with a deterministic bigram fallback", () => {
    assert.deepEqual(tokenize("Hello HELLO_cache 42"), ["hello", "hello_cache", "42"]);
    assert.deepEqual(tokenize("持久记忆", { forceCjkBigramFallback: true }), ["持久", "久记", "记忆"]);
    assert.ok(estimateTokens("四个中文") >= 4);
  });

  test("tokenizes a long uninterrupted Chinese segment in order in both modes", () => {
    const continuous = "甲乙丙丁戊己庚辛壬癸".repeat(18_000);
    if (typeof Intl.Segmenter === "function") {
      const segmented = tokenize(`BEFORE ${continuous} AFTER`);
      assert.equal(segmented[0], "before");
      assert.equal(segmented.at(-1), "after");
      assert.equal(segmented.slice(1, -1).join(""), continuous);
    }
    const fallback = tokenize(continuous, { forceCjkBigramFallback: true });
    assert.equal(fallback.length, continuous.length - 1);
    assert.deepEqual(fallback.slice(8, 11), ["壬癸", "癸甲", "甲乙"]);
    assert.equal(fallback.at(-1), "壬癸");
  });

  test("ranks the document containing the rarer relevant terms first", () => {
    const scores = rankBm25("durable approval", [
      { id: "a", text: "durable approval is persisted before publish" },
      { id: "b", text: "approval approval approval user interface" },
      { id: "c", text: "unrelated scheduler state" },
    ]);
    assert.equal(scores[0]?.id, "a");
    assert.ok((scores[0]?.score ?? 0) > (scores[1]?.score ?? 0));
  });
});

describe("pinned context loader", () => {
  test("refreshes only configured MEMORY, preserving static files and the aggregate budget", async () => {
    const root = await mkdtemp(join(tmpdir(), "pspore-refresh-memory-"));
    roots.push(root);
    const agents = join(root, "AGENTS.md");
    const memory = join(root, "MEMORY.md");
    await writeFile(agents, "Keep this static workspace convention.");
    const snapshot = await new PinnedContextLoader({
      workspaceRoot: root, pinnedFiles: ["AGENTS.md", "MEMORY.md"], maxPinnedTokens: 35,
    }).load();
    const refresh = snapshot.refreshMemory;
    assert.ok(refresh);
    const missing = await refresh();
    const fixed = snapshot.files[0];
    assert.deepEqual(missing.files, [fixed]);
    await writeFile(agents, "Edited convention that must wait for a new session.");
    const encoded = (text: string) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]);
    await writeFile(memory, encoded("Use the red folder.\r\npassword = fake-fixture-secret\r\n"));
    const first = await refresh();
    assert.equal(first.files[0], fixed);
    assert.equal(first.files[1]?.content, "Use the red folder.\r\n");
    assert.equal((await refresh()).files, first.files, "unchanged pin returns the same snapshot");

    const before = await stat(memory);
    await writeFile(memory, encoded("Use the tan folder.\r\npassword = fake-fixture-secret\r\n"));
    await utimes(memory, before.atimeMs / 1000, before.mtimeMs / 1000);
    assert.equal((await stat(memory)).size, before.size);
    assert.equal((await refresh()).files[1]?.content, "Use the tan folder.\r\n");

    await writeFile(memory, "extra memory ".repeat(21));
    const over = await refresh();
    assert.match(over.warning ?? "", /budget/);
    assert.deepEqual(over.files, [fixed]);
    await writeFile(memory, Buffer.from([0xff, 0xfe, 0x41]));
    const invalid = await refresh();
    assert.match(invalid.warning ?? "", /Unicode/);
    assert.deepEqual(invalid.files, [fixed]);
    await writeFile(memory, "");
    assert.equal((await refresh()).files[1]?.content, "");
    await rm(memory);
    const deleted = await refresh();
    assert.equal(deleted.warning, undefined);
    assert.deepEqual(deleted.files, [fixed]);
  });

  test("does not keep stale hard-link aliases or follow a changed pinned scope", async () => {
    const root = await mkdtemp(join(tmpdir(), "pspore-refresh-alias-"));
    const outside = await mkdtemp(join(tmpdir(), "pspore-refresh-outside-"));
    roots.push(root, outside);
    const memory = join(root, "MEMORY.md");
    const alias = join(root, "memory-alias.md");
    const agents = join(root, "AGENTS.md");
    const outsider = join(outside, "outside.md");
    await writeFile(memory, "Original curated fact.");
    await link(memory, alias);
    await writeFile(agents, "Static policy.");
    await writeFile(outsider, "Outside information.");
    const direct = await new PinnedContextLoader({
      workspaceRoot: root, pinnedFiles: ["AGENTS.md", "memory-alias.md", "MEMORY.md"], maxPinnedTokens: 100,
    }).load();
    const aliasOnly = await new PinnedContextLoader({
      workspaceRoot: root, pinnedFiles: ["memory-alias.md"], maxPinnedTokens: 100,
    }).load();
    assert.ok(direct.refreshMemory && aliasOnly.refreshMemory);
    assert.equal((await direct.refreshMemory()).files, direct.files);
    assert.equal((await aliasOnly.refreshMemory()).files, aliasOnly.files);
    const temp = join(root, "edited.md");
    await writeFile(temp, "Updated curated fact.");
    await rename(temp, memory);
    assert.deepEqual((await direct.refreshMemory()).files.map((file) => file.content), ["Static policy.", "Updated curated fact."]);
    const stale = await aliasOnly.refreshMemory();
    assert.match(stale.warning ?? "", /no longer points to MEMORY/);
    assert.deepEqual(stale.files, []);

    await rm(memory);
    await symlink(outsider, memory);
    const escaped = await direct.refreshMemory();
    assert.match(escaped.warning ?? "", /escapes workspace/);
    assert.deepEqual(escaped.files.map((file) => file.content), ["Static policy."]);
    await rm(memory);
    await link(agents, memory);
    const collision = await direct.refreshMemory();
    assert.match(collision.warning ?? "", /overlaps another fixed context/);
    assert.deepEqual(collision.files.map((file) => file.content), ["Static policy."]);
  });

  test("uses stable order, reports missing files, and rejects traversal/symlink escape", async () => {
    const root = await mkdtemp(join(tmpdir(), "pspore-context-"));
    roots.push(root);
    await writeFile(join(root, "MEMORY.md"), "memory", { mode: 0o600 });
    await writeFile(join(root, "AGENTS.md"), "agents", { mode: 0o600 });
    await writeFile(join(root, "USER.md"), "user", { mode: 0o600 });
    const loader = new PinnedContextLoader({
      workspaceRoot: root,
      pinnedFiles: ["MEMORY.md", "missing.md", "USER.md", "AGENTS.md"],
      maxPinnedTokens: 100,
    });
    const snapshot = await loader.load();
    assert.deepEqual(snapshot.files.map((file) => file.path.split("/").at(-1)), ["AGENTS.md", "USER.md", "MEMORY.md"]);
    assert.equal(snapshot.diagnostics.find((item) => item.path.endsWith("missing.md"))?.status, "missing");
    assert.equal(snapshot.prefixSha256.length, 64);

    const outside = await mkdtemp(join(tmpdir(), "pspore-context-outside-"));
    roots.push(outside);
    await writeFile(join(outside, "secret.md"), "outside", { mode: 0o600 });
    await symlink(join(outside, "secret.md"), join(root, "linked.md"));
    await assert.rejects(
      new PinnedContextLoader({ workspaceRoot: root, pinnedFiles: ["linked.md"], maxPinnedTokens: 100 }).load(),
      /escapes workspace/,
    );
    await assert.rejects(
      new PinnedContextLoader({ workspaceRoot: root, pinnedFiles: ["../secret.md"], maxPinnedTokens: 100 }).load(),
      /without traversal/,
    );
  });

  test("filters pinned user and dated memory before budgeting and keeps original byte hashes", async () => {
    const root = await mkdtemp(join(tmpdir(), "pspore-pinned-private-"));
    roots.push(root);
    const user = join(root, "USER.md");
    const log = join(root, "memory", "2026", "01", "01.md");
    const alias = join(root, "profile-alias.md");
    const agents = join(root, "AGENTS.md");
    const bytes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(
      "Use Markdown.\r\npassword =\r\n  synthetic-pinned-private\r\n‘Credentials’ ：\r\n  imaginary-legacy-value\r\nCredential review is due.\r\n", "utf16le",
    )]);
    await mkdir(join(root, "memory", "2026", "01"), { recursive: true });
    await Promise.all([writeFile(user, bytes), writeFile(log, bytes), writeFile(agents, "password: ordinary-policy-example\n")]);
    await link(user, alias);
    const snapshot = await new PinnedContextLoader({
      workspaceRoot: root, pinnedFiles: ["USER.md", "AGENTS.md", "memory/2026/01/01.md", "profile-alias.md"], maxPinnedTokens: 50,
    }).load();
    assert.equal(snapshot.files[0]?.content, "password: ordinary-policy-example\n");
    for (const file of snapshot.files.slice(1)) {
      assert.equal(file.content, "Use Markdown.\r\nCredential review is due.\r\n");
      assert.equal(snapshot.diagnostics.find((item) => item.path === file.path)?.sha256,
        createHash("sha256").update(bytes).digest("hex"));
    }
    assert.deepEqual(await readFile(user), bytes);
    assert.deepEqual(await readFile(log), bytes);
  });

  test("projects managed facts, keeps handwritten Markdown, and budgets disk metadata", async () => {
    const root = await mkdtemp(join(tmpdir(), "pspore-context-project-"));
    roots.push(root);
    const path = join(root, "MEMORY.md");
    const marker = "a".repeat(64);
    const handwritten = "# Memory\r\n\r\nKeep this paragraph.  \r\n\r\n"
      + `~~~md\r\n- Sample _(sources: \`session:example\`)_\r\n  <!-- pSpore-memory-entry:${marker} -->\r\n~~~\r\n`;
    const first = handwritten
      + `- Use the newer export format. _(sources: \`session:original\`, \`run:correction\`)_\r\n  <!-- pSpore-memory-entry:${marker} -->\r\n`
      + `- Prefer shorter output. _(sources: \`session:current\`)_\r\n  <!-- pSpore-memory-entry:${marker} -->`;
    const projected = handwritten + "- Use the newer export format.\r\n- Prefer shorter output.";
    const options = { workspaceRoot: root, pinnedFiles: ["MEMORY.md"], maxPinnedTokens: 500 };
    const loader = new PinnedContextLoader(options);
    await writeFile(path, first);
    const before = await loader.load();
    assert.equal(before.files[0]?.content, projected);
    assert.equal(before.diagnostics[0]?.sha256, createHash("sha256").update(first).digest("hex"));
    assert.equal(before.estimatedTokens, estimateTokens(first));
    assert.equal(await readFile(path, "utf8"), first);
    assert.ok(estimateTokens(projected) < before.estimatedTokens);
    const limit = estimateTokens(projected) + 1;
    await assert.rejects(new PinnedContextLoader({ ...options, maxPinnedTokens: limit }).load(), /exceeds maxPinnedTokens/);
    await assert.rejects(new PinnedContextLoader({ ...options, maxPinnedTokens: limit })
      .validateMemoryUpdate(Buffer.from(handwritten), Buffer.from(first)), /token budget/);
    const provenanceOnlyEdit = first.replace("session:original", "session:updated-provenance");
    await writeFile(path, provenanceOnlyEdit);
    assert.ok(before.refreshMemory);
    assert.equal((await before.refreshMemory()).files, before.files);
    const after = await loader.load();
    assert.equal(after.prefixSha256, before.prefixSha256);
    assert.notEqual(after.diagnostics[0]?.sha256, before.diagnostics[0]?.sha256);
  });

  test("fails with a per-file budget breakdown instead of truncating", async () => {
    const root = await mkdtemp(join(tmpdir(), "pspore-context-budget-"));
    roots.push(root);
    await mkdir(join(root, "notes"));
    await writeFile(join(root, "notes", "large.md"), "token ".repeat(200), { mode: 0o600 });
    await assert.rejects(
      new PinnedContextLoader({ workspaceRoot: root, pinnedFiles: ["notes/large.md"], maxPinnedTokens: 10 }).load(),
      /notes\/large\.md=.*exceeds|maxPinnedTokens/,
    );
  });
});
