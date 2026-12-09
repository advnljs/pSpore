import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { constants } from "node:fs";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";

import { searchStandaloneText } from "../../src/memory/standalone-search.js";
import { localPathKey, matchesLocalPathGlob, readOnlyOpenFlags } from "../../src/platform/local-filesystem.js";
import { pipeShellSyntaxGuidelines } from "../../src/shell/shell-service.js";

test("uses the native spelling, glob dialect and read flags for both supported platforms", () => {
  const upper = String.raw`C:\Work\配置\NOTE.TXT`;
  const lower = String.raw`c:\work\配置\note.txt`;
  assert.equal(localPathKey(upper, "win32"), localPathKey(lower, "win32"));
  assert.notEqual(localPathKey("/work/配置/NOTE.TXT", "linux"), localPathKey("/work/配置/note.txt", "linux"));
  assert.equal(matchesLocalPathGlob(upper, String.raw`c:\work\配置\*.txt`, "win32"), true);
  assert.equal(matchesLocalPathGlob(upper, "配置/*.txt", "win32"), true);
  assert.equal(matchesLocalPathGlob("/work/配置/NOTE.TXT", "/work/配置/*.txt", "linux"), false);
  assert.equal(matchesLocalPathGlob("/work/配置/note.txt", "/work/配置/*.txt", "linux"), true);
  assert.equal(readOnlyOpenFlags("nonblocking", "win32"), constants.O_RDONLY);
  assert.equal(readOnlyOpenFlags("no-follow", "win32"), constants.O_RDONLY);
  assert.equal(readOnlyOpenFlags("nonblocking", "linux"), constants.O_RDONLY | constants.O_NONBLOCK);
  assert.equal(readOnlyOpenFlags("no-follow", "linux"), constants.O_RDONLY | constants.O_NOFOLLOW);
  assert.deepEqual(pipeShellSyntaxGuidelines("linux"), []);
  const windowsShellGuidelines = pipeShellSyntaxGuidelines("win32").join(" ");
  assert.match(windowsShellGuidelines, /For custom general-purpose processing, pass JavaScript ES module source directly to the bundled Node runtime/);
  assert.match(windowsShellGuidelines, /Start Windows-specific work with the matching Windows-native tool/);
  assert.match(windowsShellGuidelines, /fall back for that step only: run an existing local \.ps1, \.bat or \.cmd file with interpreter host-shell/);
  assert.match(windowsShellGuidelines, /Say which layer stopped a step: pSpore preflight, approval denied or cancelled, Windows refused/);
});

test("the Windows standalone adapter retains the Node search text, limits and aborts", async (context) => {
  const options = await fixture(context);
  const result = await searchStandaloneText(options, undefined, "win32");
  assert.equal(result.output, `${options.path}:2:匹配 甲\n${options.path}:3:匹配 乙`);
  assert.equal(result.matchCount, 2);
  assert.equal(result.truncated, false);
  const limited = await searchStandaloneText({ ...options, maxOutputBytes: 5 }, undefined, "win32");
  assert.equal(limited.capturedBytes, 5);
  assert.equal(limited.truncated, true);
  assert.equal((await searchStandaloneText({ ...options, maxResults: 1 }, undefined, "win32")).matchCount, 1);
  await assert.rejects(searchStandaloneText(options, AbortSignal.abort("canceled"), "win32"), { message: "Search aborted" });
});

const hasRipgrep = process.platform !== "win32" && spawnSync("rg", ["--version"], { stdio: "ignore" }).status === 0;
test("the POSIX standalone adapter retains ripgrep limits and pre-launch versus running abort errors", { skip: !hasRipgrep }, async (context) => {
  const options = await fixture(context);
  const result = await searchStandaloneText({ ...options, maxResults: 1 }, undefined, "linux");
  assert.equal(result.output, `${options.path}:2:匹配 甲\n[pSpore: search output truncated]`);
  assert.equal(result.matchCount, 1);
  assert.equal(result.capturedBytes, Buffer.byteLength(`${options.path}:2:匹配 甲\n`));
  assert.equal(result.truncated, true);
  const limited = await searchStandaloneText({ ...options, maxOutputBytes: 5 }, undefined, "linux");
  assert.equal(limited.capturedBytes, 5);
  assert.equal(limited.truncated, true);
  await assert.rejects(searchStandaloneText(options, AbortSignal.abort("canceled"), "linux"), { message: "Operation aborted" });
  const controller = new AbortController();
  const pending = searchStandaloneText(options, controller.signal, "linux");
  controller.abort("canceled");
  await assert.rejects(pending, { message: "Search aborted" });
});

async function fixture(context: TestContext) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "pspore-host-files-")));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "配置 文件.txt");
  await writeFile(path, "header\n匹配 甲\n匹配 乙\n");
  return { path, query: "匹配", glob: "*.txt", maxResults: 10, maxOutputBytes: 1024 };
}
