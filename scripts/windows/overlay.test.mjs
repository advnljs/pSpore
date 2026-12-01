import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, win32 } from "node:path";
import test from "node:test";
import { contains, updateInstallation } from "./apply-overlay.mjs";
import { OVERLAY_ENTRIES } from "./overlay-layout.mjs";

const electronVersion = "43.3.0";
const idle = async () => {};
const executablePaths = ["pSpore.exe", "resources/node/node.exe"];
const newVersion = "0.1.52-rc.2";
const oldVersion = "0.1.51";
const pendingName = ".pspore-overlay-pending.json";
const omitted = "Create Desktop Shortcut.cmd";

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

async function put(root, path, text) {
  const destination = join(root, path);
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, text);
}

function appFiles(version) {
  const files = Object.fromEntries(OVERLAY_ENTRIES.filter(path => !["resources/app", "resources/test"].includes(path))
    .map(path => [path, `${path}: ${version}\n`]));
  return {
    ...files,
    "resources/app/package.json": JSON.stringify({ name: "p-spore", version, main: "dist/desktop/main.js",
      devDependencies: { electron: electronVersion } }),
    "resources/app/dist/desktop/main.js": `desktop ${version}\n`,
    "resources/app/dist/cli/main.js": `cli ${version}\n`,
    "resources/test/windows-smoke.mjs": `smoke ${version}\n`,
  };
}

async function makeOverlay(root, runtimeSha256, version = newVersion) {
  const files = appFiles(version);
  for (const [path, value] of Object.entries(files)) await put(root, `payload/${path}`, value);
  const manifest = {
    schemaVersion: 1, platform: "win32", arch: "x64", appVersion: version,
    electronVersion, nodeVersion: process.versions.node, runtimeSha256,
    files: Object.fromEntries(Object.entries(files).map(([path, value]) => [path, sha256(value)])),
  };
  await put(root, "overlay-manifest.json", JSON.stringify(manifest));
  return manifest;
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "pspore-overlay-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = join(root, "已有 pSpore & !");
  const overlay = join(root, "解压升级包 & !");
  const original = appFiles(oldVersion);
  for (const [path, value] of Object.entries(original)) if (path !== omitted) await put(target, path, value);
  const runtimes = Object.fromEntries(executablePaths.map(path => [path, `fixed runtime: ${path}\n`]));
  for (const [path, value] of Object.entries(runtimes)) await put(target, path, value);
  await put(target, "outside.txt", "keep beside the installation");
  await put(target, "resources/outside.txt", "keep beside application resources");
  await put(target, "user-data/state/sessions/transcript.jsonl", "keep conversation");
  await put(target, "user-data/config.json", "keep configuration");
  await put(target, "resources/app/old-extra.txt", "keep original managed tree in backup");
  const runtimeSha256 = Object.fromEntries(Object.entries(runtimes).map(([path, value]) => [path, sha256(value)]));
  const manifest = await makeOverlay(overlay, runtimeSha256);
  return { root, target, overlay, manifest, runtimes };
}

async function version(target) {
  return JSON.parse(await readFile(join(target, "resources/app/package.json"), "utf8")).version;
}

async function backupNames(target) {
  return (await readdir(target)).filter(name => name.startsWith(".pspore-backup-")).sort();
}

async function assertUnmanaged(target, runtimes) {
  for (const [path, value] of Object.entries(runtimes)) assert.equal(await readFile(join(target, path), "utf8"), value);
  assert.equal(await readFile(join(target, "outside.txt"), "utf8"), "keep beside the installation");
  assert.equal(await readFile(join(target, "resources/outside.txt"), "utf8"), "keep beside application resources");
  assert.equal(await readFile(join(target, "user-data/state/sessions/transcript.jsonl"), "utf8"), "keep conversation");
  assert.equal(await readFile(join(target, "user-data/config.json"), "utf8"), "keep configuration");
}

test("rejects false program-directory containment across Windows drives or sibling directories", () => {
  assert.equal(contains("D:\\升级", "C:\\Program Files\\pSpore", win32), false);
  assert.equal(contains("C:\\pSpore", "c:\\PSPORE\\resources\\app", win32), true);
  assert.equal(contains("C:\\pSpore", "C:\\pSpore-Beta", win32), false);
});

test("applies, checks repeated installs, refuses downgrades and restores the previous version", async t => {
  const { root, target, overlay, runtimes, manifest } = await fixture(t);
  const backup = await updateInstallation(overlay, target, false, idle);
  assert.equal(await version(target), newVersion);
  assert.deepEqual(await backupNames(target), [basename(backup)]);
  await assert.rejects(readFile(join(target, "resources/app/old-extra.txt")), { code: "ENOENT" });
  assert.equal(await readFile(join(backup, "old/resources/app/old-extra.txt"), "utf8"), "keep original managed tree in backup");
  assert.equal(await readFile(join(target, omitted), "utf8"), `${omitted}: ${newVersion}\n`);
  await assertUnmanaged(target, runtimes);

  assert.equal(await updateInstallation(overlay, target, false, idle), undefined);
  assert.deepEqual(await backupNames(target), [basename(backup)]);
  const older = join(root, "older prerelease");
  await makeOverlay(older, manifest.runtimeSha256, "0.1.52-rc.1");
  await assert.rejects(updateInstallation(older, target, false, idle), /older than the installed version/);
  const newer = join(root, "same release without prerelease");
  await makeOverlay(newer, manifest.runtimeSha256, "0.1.52");
  await updateInstallation(newer, target, false, idle);
  assert.equal(await version(target), "0.1.52");
  await assert.rejects(updateInstallation(overlay, target, false, idle), /older than the installed version/);
  await updateInstallation(newer, target, true, idle);
  assert.equal(await version(target), newVersion);

  await put(target, "resources/desktop-shortcut.mjs", "broken after previous upgrade");
  await updateInstallation(overlay, target, false, idle);
  assert.equal(await readFile(join(target, "resources/desktop-shortcut.mjs"), "utf8"), appFiles(newVersion)["resources/desktop-shortcut.mjs"]);
  await updateInstallation(overlay, target, true, idle);
  assert.equal(await version(target), oldVersion);
  assert.equal(await readFile(join(target, "resources/app/old-extra.txt"), "utf8"), "keep original managed tree in backup");
  await assert.rejects(readFile(join(target, omitted)), { code: "ENOENT" });
  await assertUnmanaged(target, runtimes);
});

test("rejects corrupted payload, occupied installation and in-tree user data before changing the app", async t => {
  const { target, overlay, runtimes } = await fixture(t);
  const app = "resources/app/dist/desktop/main.js";
  await put(overlay, `payload/${app}`, "corrupt content");
  await assert.rejects(updateInstallation(overlay, target, false, idle), /payload hash mismatch/);
  await put(overlay, `payload/${app}`, appFiles(newVersion)[app]);
  let checks = 0;
  const becameBusy = async () => {
    if (++checks === 2) throw new Error("installation became busy");
  };
  await assert.rejects(updateInstallation(overlay, target, false, becameBusy), /installation became busy/);
  assert.equal(checks, 2);
  await put(target, "resources/app/user-home/config.json", "active user home");
  const previousHome = process.env.PSPORE_HOME;
  try {
    process.env.PSPORE_HOME = join(target, "resources/app/user-home");
    await assert.rejects(updateInstallation(overlay, target, false, idle), /PSPORE_HOME is inside/);
  } finally {
    if (previousHome === undefined) delete process.env.PSPORE_HOME;
    else process.env.PSPORE_HOME = previousHome;
  }
  const misplaced = join(target, "resources/app/upgrade");
  await cp(overlay, misplaced, { recursive: true });
  await assert.rejects(updateInstallation(misplaced, target, false, idle), /outside the managed application/);
  assert.equal(await version(target), oldVersion);
  assert.deepEqual(await backupNames(target), []);
  await assertUnmanaged(target, runtimes);
});

test("verifies a same-version payload even if there is already a valid installed copy", async t => {
  const { target, overlay, runtimes } = await fixture(t);
  await updateInstallation(overlay, target, false, idle);
  const backups = await backupNames(target);
  await put(overlay, "payload/pspore.cmd", "changed bytes");
  await assert.rejects(updateInstallation(overlay, target, false, idle), /payload hash mismatch/);
  assert.equal(await version(target), newVersion);
  assert.deepEqual(await backupNames(target), backups);
  await assertUnmanaged(target, runtimes);
});

test("rejects an incompatible runtime and paths that escape or collide in the payload manifest", async t => {
  const { target, overlay, runtimes, manifest } = await fixture(t);
  await put(target, "pSpore.exe", "different Electron runtime");
  await assert.rejects(updateInstallation(overlay, target, false, idle), /incompatible Windows runtime/i);
  await put(target, "pSpore.exe", runtimes["pSpore.exe"]);
  for (const path of ["resources/app/../node/node.exe", "resources/app/CONIN$.js", "resources/app/PACKAGE.JSON"]) {
    await put(overlay, "overlay-manifest.json", JSON.stringify({
      ...manifest, files: { ...manifest.files, [path]: sha256("synthetic") },
    }));
    await assert.rejects(updateInstallation(overlay, target, false, idle), /invalid or duplicate managed path/i);
  }
  assert.equal(await version(target), oldVersion);
  assert.deepEqual(await backupNames(target), []);
  await assertUnmanaged(target, runtimes);
});

test("recovers an interrupted swap between files and safely accepts the upgrade again", async t => {
  const { target, overlay, runtimes } = await fixture(t);
  const directory = ".pspore-backup-abc123";
  const backup = join(target, directory);
  const old = join(backup, "old");
  const next = join(backup, "new");
  await mkdir(join(old, "resources"), { recursive: true });
  await cp(join(overlay, "payload"), next, { recursive: true });
  await put(target, pendingName, JSON.stringify({
    schemaVersion: 1, directory, createdAt: Date.now(), fromVersion: oldVersion, toVersion: newVersion,
    units: OVERLAY_ENTRIES.map(path => ({ path, before: path !== omitted, after: true })),
  }));
  await rename(join(target, "resources/app"), join(old, "resources/app"));
  await rename(join(next, "resources/app"), join(target, "resources/app"));
  await rename(join(target, "resources/test"), join(old, "resources/test"));
  await rename(join(next, omitted), join(target, omitted));
  assert.equal(await version(target), newVersion);

  await updateInstallation(overlay, target, true, idle);
  assert.equal(await version(target), oldVersion);
  await assert.rejects(readFile(join(target, pendingName)), { code: "ENOENT" });
  await assert.rejects(readFile(join(target, omitted)), { code: "ENOENT" });
  assert.equal(await readFile(join(target, "resources/test/windows-smoke.mjs"), "utf8"), `smoke ${oldVersion}\n`);
  assert.deepEqual(await backupNames(target), []);
  await updateInstallation(overlay, target, false, idle);
  assert.equal(await version(target), newVersion);
  await assertUnmanaged(target, runtimes);
});
