import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { matchesUpgradeQuit, upgradeQuitRequest } from "../../src/desktop/upgrade-quit.js";
import { rememberPortableInstallation } from "../../src/platform/windows-portable-installation.js";

test("an upgrade quit belongs to exactly one running desktop in one installation", () => {
  const exe = "D:\\演示 [A]\\pSpore.exe";
  const request = upgradeQuitRequest(["--quit-for-upgrade=1234"], exe);
  assert.ok(request);
  assert.equal(matchesUpgradeQuit(request, 1234, exe.toUpperCase()), true);
  assert.equal(matchesUpgradeQuit(request, 1235, exe), false);
  assert.equal(matchesUpgradeQuit(request, 1234, "C:\\pSpore.exe"), false);
  assert.equal(upgradeQuitRequest(["--home=foo"], exe), undefined);
  assert.equal(matchesUpgradeQuit(upgradeQuitRequest(["--quit-for-upgrade=1e3"], exe)!, 1000, exe), false);
});

test("remember separate portable copies, including paths with spaces and Unicode", async () => {
  const root = await mkdtemp(join(tmpdir(), "portable-copies-"));
  try {
    const first = "D:\\应用 [A]\\pSpore";
    const second = "E:\\Old builds\\pSpore";
    await Promise.all([first, second, first].map(path => rememberPortableInstallation(root, path)));
    await rememberPortableInstallation(root, first);
    const directory = join(root, "pSpore", "PortableInstallations");
    const files = await readdir(directory);
    assert.equal(files.length, 2);
    const paths = await Promise.all(files.map(async name => JSON.parse(await readFile(join(directory, name), "utf8")).path));
    assert.deepEqual(paths.sort(), [first, second].sort());
  } finally { await rm(root, { recursive: true, force: true }); }
});
