import assert from "node:assert/strict";
import { chmod, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

import { decodeOpenLocalPath } from "../../src/desktop/local-path.js";
import { isWindowsLocalPath, localTextParts } from "../../src/ui/shared/local-links.js";

test("assistant prose exposes local file and directory paths without linking web URLs", () => {
  assert.deepEqual(localTextParts("文件 /tmp/report.txt，目录 /tmp/results/。"), [
    { text: "文件 " },
    { text: "/tmp/report.txt", href: "/tmp/report.txt" },
    { text: "，目录 " },
    { text: "/tmp/results/", href: "/tmp/results/" },
    { text: "。" },
  ]);
  assert.deepEqual(localTextParts("见 file:///tmp/a%20b.txt 和 https://example.com/a"), [
    { text: "见 " },
    { text: "file:///tmp/a%20b.txt", href: "file:///tmp/a%20b.txt" },
    { text: " 和 https://example.com/a" },
  ]);
  assert.deepEqual(localTextParts("在 `code` 中的路径由 Markdown code 节点隔离"), [
    { text: "在 `code` 中的路径由 Markdown code 节点隔离" },
  ]);
});

test("drive links are recognized and Windows local paths exclude network, device, and stream syntax", () => {
  assert.deepEqual(localTextParts(String.raw`See C:\Docs\report.txt, D:/logs/run.log and file:///C:/reports/a%20b.pdf.`), [
    { text: "See " },
    { text: String.raw`C:\Docs\report.txt`, href: String.raw`C:\Docs\report.txt` },
    { text: ", " },
    { text: "D:/logs/run.log", href: "D:/logs/run.log" },
    { text: " and " },
    { text: "file:///C:/reports/a%20b.pdf", href: "file:///C:/reports/a%20b.pdf" },
    { text: "." },
  ]);
  assert.ok(isWindowsLocalPath(String.raw`D:\用户目录\a b.txt`));
  for (const path of [
    String.raw`\\server\share\a.txt`, String.raw`\\?\C:\report.txt`, String.raw`\\.\NUL`, String.raw`\report.txt`,
    String.raw`C:relative.txt`, String.raw`C:\report.txt:Zone.Identifier`, String.raw`C:\NUL.txt`, String.raw`C:\COM²`,
    String.raw`C:\edit.cmd.`, String.raw`C:\dir. \report.txt`,
  ]) assert.equal(isWindowsLocalPath(path), false, path);
});

test("open-local-path resolves real files and directories and rejects invalid targets", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pspore-link-"));
  const file = join(directory, "example file.txt");
  const windows = process.platform === "win32";
  const launcher = join(directory, windows ? "open.cmd" : "open.desktop");
  try {
    await writeFile(file, "open me");
    await writeFile(launcher, "launcher fixture");
    const resolved = windows ? await realpath(file) : file;
    assert.equal(await decodeOpenLocalPath(file), resolved);
    assert.equal(await decodeOpenLocalPath(pathToFileURL(file).href), resolved);
    assert.equal(await decodeOpenLocalPath(directory), windows ? await realpath(directory) : directory);
    await assert.rejects(decodeOpenLocalPath("../example file.txt"), /绝对/);
    await assert.rejects(decodeOpenLocalPath("https://example.com/x"), /绝对/);
    await assert.rejects(decodeOpenLocalPath("file://remote-host/tmp/x"), /本机/);
    await assert.rejects(decodeOpenLocalPath(join(directory, "gone.txt")), /不存在/);
    await assert.rejects(decodeOpenLocalPath("/tmp/line\nbreak"), /无效/);
    await assert.rejects(decodeOpenLocalPath(`${pathToFileURL(file).href}%00`), /无效/);
    if (windows) {
      await assert.rejects(decodeOpenLocalPath(String.raw`\\server\share\open.txt`), /绝对/);
      await assert.rejects(decodeOpenLocalPath(`\\\\?\\${file}`), /绝对/);
      await assert.rejects(decodeOpenLocalPath(`${file}:Alternate`), /绝对/);
    } else {
      await chmod(file, 0o700);
      await assert.rejects(decodeOpenLocalPath(file), /可执行/);
    }
    await assert.rejects(decodeOpenLocalPath(launcher), /可执行/);
    assert.equal(await decodeOpenLocalPath({ path: file, action: "reveal" }), resolved);
    assert.equal(await decodeOpenLocalPath({ path: launcher, action: "reveal" }), windows ? await realpath(launcher) : launcher);
    await assert.rejects(decodeOpenLocalPath({ path: launcher, action: "open" }), /可执行/);
    await assert.rejects(decodeOpenLocalPath({ path: file, action: "run" }), /打开方式/);
    await assert.rejects(decodeOpenLocalPath({ path: file, extra: true, action: "reveal" }), /无效/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
