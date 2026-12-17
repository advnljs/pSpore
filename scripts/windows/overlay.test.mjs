import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, win32 } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { contains, parseOverlayArguments, updateInstallation } from "./apply-overlay.mjs";
import { LEGACY_OVERLAY_ENTRIES, OVERLAY_ENTRIES, WINDOWS_LOCALE_PACKS } from "./overlay-layout.mjs";

const electronVersion = "43.3.0";
const idle = async () => {};
const executablePaths = ["pSpore.exe", "resources/node/node.exe"];
const newVersion = "0.1.52-rc.2";
const oldVersion = "0.1.51";
const pendingName = ".pspore-overlay-pending.json";
const omitted = "Create Desktop Shortcut.cmd";

test("force-close requires the GUI confirmation and the exact legacy process instances", () => {
  const id = "4431:134406773499537975";
  const force = "--force-legacy-desktop=" + id;
  const target = "D:\\Apps\\pSpore";
  const parse = (...options) => parseOverlayArguments([...options, target]);
  assert.deepEqual(parse("--gui", "--close-running", force).confirmedLegacyProcesses, [id]);
  assert.deepEqual(parse("--rollback").confirmedLegacyProcesses, []);
  assert.throws(() => parse(force), /Usage/);
  assert.throws(() => parse("--gui", force), /Usage/);
  assert.throws(() => parse("--gui", "--close-running", "--force-legacy-desktop"), /Usage/);
  assert.throws(() => parse("--gui", "--close-running", force + ",old"), /Usage/);
  assert.throws(() => parse("--gui", "--close-running", force, force + "1"), /Usage/);
});

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

async function put(root, path, text) {
  const destination = join(root, path);
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, text);
}

function appFiles(version) {
  const files = Object.fromEntries(OVERLAY_ENTRIES.filter(path => !["resources/app", "resources/test", "locales"].includes(path))
    .map(path => [path, `${path}: ${version}\n`]));
  return {
    ...files,
    ...Object.fromEntries(WINDOWS_LOCALE_PACKS.map(pack => [`locales/${pack}`, `Chromium: ${pack}\n`])),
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
  await put(target, "locales/ja.pak", "previous Japanese Chromium pack");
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

async function markDirectory(target) {
  const old = new Date("2000-01-01T00:00:00Z");
  await utimes(target, old, old);
  return (await stat(target)).mtimeMs;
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

test("reports completed hashes and atomic exchange units across upgrade, no-op and rollback", async t => {
  const { overlay, target, manifest } = await fixture(t);
  const files = Object.keys(manifest.files).length;
  const events = [];
  const completed = (phase, total) => assert.ok(events.some(event =>
    event.phase === phase && event.completed === total && event.total === total));
  const report = event => events.push(event);

  const backup = await updateInstallation(overlay, target, false, idle, report);
  assert.deepEqual(events[0], { type: "progress", phase: "check" });
  completed("check", executablePaths.length);
  completed("verify", files);
  completed("apply", OVERLAY_ENTRIES.length);
  assert.deepEqual(events.at(-1), { type: "progress", phase: "complete", outcome: "updated", path: basename(backup) });
  assert.equal(events.filter(event => event.phase === "complete").length, 1);
  assert.ok(events.every(event => event.path === undefined || !win32.isAbsolute(event.path)));

  events.length = 0;
  assert.equal(await updateInstallation(overlay, target, false, idle, report), undefined);
  completed("verify", files * 2);
  assert.equal(events.some(event => event.phase === "apply"), false);
  assert.deepEqual(events.at(-1), { type: "progress", phase: "complete", outcome: "already-current" });

  events.length = 0;
  await updateInstallation(overlay, target, true, idle, report);
  completed("rollback", OVERLAY_ENTRIES.length * 2 - 1);
  assert.equal(events.at(-1).outcome, "restored");
});

test("emits a heartbeat during a slow close and checks the payload before passing it to the closing step", async t => {
  const { overlay, target } = await fixture(t);
  const events = [];
  const assertVerifiedBeforeClose = async (directory, progress, { prepareOnly, verifiedPayload }) => {
    assert.equal(directory, await realpath(target));
    if (prepareOnly) return;
    const payload = await verifiedPayload();
    assert.equal(await version(payload), newVersion);
    assert.equal(await version(target), oldVersion);
    progress.begin("close", 1, 0, { path: "pSpore.exe" });
    await delay(1_450);
    progress.advance();
  };

  await updateInstallation(overlay, target, false, assertVerifiedBeforeClose, event => events.push(event));
  const close = events.filter(event => event.phase === "close");
  assert.equal(close[0].path, "pSpore.exe");
  assert.deepEqual(close[1], close[0]);
  assert.equal(close.at(-1).completed, 1);
  assert.equal(events.at(-1).phase, "complete");
});

test("a same-version confirmation reaches the closing guard only after verification and makes no file exchange", async t => {
  const { overlay, target, manifest } = await fixture(t);
  await updateInstallation(overlay, target, false, idle);
  const modified = await markDirectory(target);
  const backups = await backupNames(target);
  const events = [];
  let closed = false;
  const closeIfConfirmed = async (_directory, progress, { prepareOnly, unchanged, verifiedPayload }) => {
    if (prepareOnly) return;
    assert.equal(unchanged, true);
    assert.equal(await verifiedPayload(), join(await realpath(overlay), "payload"));
    assert.equal(progress.completed, Object.keys(manifest.files).length * 2);
    progress.begin("close", 1, 0, { path: "pSpore.exe" });
    closed = true;
    progress.advance();
  };

  assert.equal(await updateInstallation(overlay, target, false, closeIfConfirmed, event => events.push(event)), undefined);
  assert.equal(closed, true);
  assert.equal(events.some(event => event.phase === "close" && event.completed === 1), true);
  assert.equal(events.some(event => event.phase === "apply"), false);
  assert.equal(events.at(-1).phase, "complete");
  assert.equal((await stat(target)).mtimeMs, modified);
  assert.deepEqual(await backupNames(target), backups);
});

test("staged hash failures emit no exchange or completion and leave the installed app untouched", async t => {
  const { overlay, target } = await fixture(t);
  const events = [];
  const corrupted = "resources/app/dist/desktop/main.js";
  await put(overlay, `payload/${corrupted}`, "damaged overlay payload");
  await assert.rejects(updateInstallation(overlay, target, false, idle, event => events.push(event)), /payload hash mismatch/);
  assert.equal(events.at(-1).phase, "verify");
  assert.equal(events.some(event => ["apply", "complete"].includes(event.phase)), false);
  assert.equal(await version(target), oldVersion);
  assert.deepEqual(await backupNames(target), []);
});

test("applies, checks repeated installs, refuses downgrades and restores the previous version", async t => {
  const { root, target, overlay, runtimes, manifest } = await fixture(t);
  const backup = await updateInstallation(overlay, target, false, idle);
  assert.match(basename(backup), /^\.pspore-backup-v2-[A-Za-z0-9]{6}$/);
  assert.equal(await version(target), newVersion);
  assert.deepEqual((await readdir(join(target, "locales"))).sort(), [...WINDOWS_LOCALE_PACKS]);
  assert.equal(await readFile(join(backup, "old/locales/ja.pak"), "utf8"), "previous Japanese Chromium pack");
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
  assert.equal(await readFile(join(target, "locales/ja.pak"), "utf8"), "previous Japanese Chromium pack");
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

test("an identical installed version needs no staging and preserves an unregistered partial backup", async t => {
  const { target, overlay, runtimes } = await fixture(t);
  await updateInstallation(overlay, target, false, idle);
  const partial = ".pspore-backup-abc123/new/resources/app/partial.js";
  await put(target, partial, "unregistered interrupted copy");
  const backups = await backupNames(target);
  const modified = await markDirectory(target);

  assert.equal(await updateInstallation(overlay, target, false, idle), undefined);
  // Creating a temporary backup and deleting it also changes the parent time.
  assert.equal((await stat(target)).mtimeMs, modified, "the updater must not create a staging directory");
  assert.deepEqual(await backupNames(target), backups);
  assert.equal(await readFile(join(target, partial), "utf8"), "unregistered interrupted copy");
  await assertUnmanaged(target, runtimes);
});

test("a same-version payload still rejects corrupt, missing and extra source entries", async t => {
  const { target, overlay, runtimes } = await fixture(t);
  await updateInstallation(overlay, target, false, idle);
  const backups = await backupNames(target);
  const modified = await markDirectory(target);
  const file = "pspore.cmd";
  const original = appFiles(newVersion)[file];
  await put(overlay, `payload/${file}`, "x".repeat(original.length));
  await assert.rejects(updateInstallation(overlay, target, false, idle), /payload hash mismatch/);
  await rm(join(overlay, "payload", file));
  await assert.rejects(updateInstallation(overlay, target, false, idle), /missing from the payload/);
  await put(overlay, `payload/${file}`, original);
  const extra = join(overlay, "payload", "resources", "app", "unexpected");
  await mkdir(extra);
  await assert.rejects(updateInstallation(overlay, target, false, idle), /unexpected or unsafe item/i);
  await rm(extra, { recursive: true });
  await writeFile(extra, "not in the manifest");
  await assert.rejects(updateInstallation(overlay, target, false, idle), /unexpected or unsafe item/i);

  assert.equal((await stat(target)).mtimeMs, modified);
  assert.equal(await version(target), newVersion);
  assert.deepEqual(await backupNames(target), backups);
  await assertUnmanaged(target, runtimes);
});

test("repairs missing, modified or extra managed files even when the package version is unchanged", async t => {
  const { target, overlay, runtimes } = await fixture(t);
  await updateInstallation(overlay, target, false, idle);
  const changed = "resources/app/dist/desktop/main.js";
  const extra = "resources/test/extra.txt";
  await rm(join(target, omitted));
  await put(target, changed, "modified installed file");
  await put(target, extra, "extra managed file");
  const backup = await updateInstallation(overlay, target, false, idle);

  assert.equal(await version(target), newVersion);
  assert.equal(await readFile(join(target, omitted), "utf8"), appFiles(newVersion)[omitted]);
  assert.equal(await readFile(join(target, changed), "utf8"), appFiles(newVersion)[changed]);
  await assert.rejects(stat(join(target, extra)), { code: "ENOENT" });
  assert.equal(await readFile(join(backup, "old", changed), "utf8"), "modified installed file");
  assert.equal(await readFile(join(backup, "old", extra), "utf8"), "extra managed file");
  await assertUnmanaged(target, runtimes);
});

test("rejects a same-version manifest whose correctly hashed payload declares a different version", async t => {
  const { target, overlay, manifest, runtimes } = await fixture(t);
  await updateInstallation(overlay, target, false, idle);
  const backups = await backupNames(target);
  const metadata = "resources/app/package.json";
  const differentVersion = appFiles(oldVersion)[metadata];
  await put(overlay, `payload/${metadata}`, differentVersion);
  await put(overlay, "overlay-manifest.json", JSON.stringify({
    ...manifest, files: { ...manifest.files, [metadata]: sha256(differentVersion) },
  }));

  await assert.rejects(updateInstallation(overlay, target, false, idle), /application version does not match/);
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

for (const [schemaVersion, entries] of [[1, LEGACY_OVERLAY_ENTRIES], [2, OVERLAY_ENTRIES]]) {
  test(`recovers an interrupted layout ${schemaVersion} swap and safely accepts the upgrade again`, async t => {
    const { target, overlay, runtimes } = await fixture(t);
    const directory = schemaVersion === 1 ? ".pspore-backup-abc123" : ".pspore-backup-v2-abc123";
    const backup = join(target, directory);
    const old = join(backup, "old");
    const next = join(backup, "new");
    await mkdir(join(old, "resources"), { recursive: true });
    await cp(join(overlay, "payload"), next, { recursive: true });
    if (schemaVersion === 1) await rm(join(next, "locales"), { recursive: true });
    await put(target, pendingName, JSON.stringify({
      schemaVersion, directory, createdAt: Date.now(), fromVersion: oldVersion, toVersion: newVersion,
      units: entries.map(path => ({ path, before: path !== omitted, after: true })),
    }));
    await rename(join(target, "resources/app"), join(old, "resources/app"));
    await rename(join(next, "resources/app"), join(target, "resources/app"));
    await rename(join(target, "resources/test"), join(old, "resources/test"));
    await rename(join(next, omitted), join(target, omitted));
    assert.equal(await version(target), newVersion);

    await updateInstallation(overlay, target, true, idle);
    assert.equal(await version(target), oldVersion);
    assert.equal(await readFile(join(target, "locales/ja.pak"), "utf8"), "previous Japanese Chromium pack");
    await assert.rejects(readFile(join(target, pendingName)), { code: "ENOENT" });
    await assert.rejects(readFile(join(target, omitted)), { code: "ENOENT" });
    assert.equal(await readFile(join(target, "resources/test/windows-smoke.mjs"), "utf8"), `smoke ${oldVersion}\n`);
    assert.deepEqual(await backupNames(target), []);
    await updateInstallation(overlay, target, false, idle);
    assert.equal(await version(target), newVersion);
    await assertUnmanaged(target, runtimes);
  });
}

test("rolls back a committed legacy transaction without moving its unmanaged locales", async t => {
  const { target, overlay } = await fixture(t);
  const generated = await updateInstallation(overlay, target, false, idle);
  const backup = join(target, ".pspore-backup-abc123");
  await rename(generated, backup);
  // Recreate the previous updater's layout: its journal and backup owned no locale files.
  const plan = JSON.parse(await readFile(join(backup, "committed.json"), "utf8"));
  await rm(join(target, "locales"), { recursive: true });
  await rename(join(backup, "old/locales"), join(target, "locales"));
  await put(backup, "committed.json", JSON.stringify({
    ...plan, directory: basename(backup), schemaVersion: 1, units: plan.units.filter(unit => unit.path !== "locales"),
  }));
  const stamp = await markDirectory(join(target, "locales"));
  await updateInstallation(overlay, target, true, idle);
  assert.equal(await version(target), oldVersion);
  assert.equal((await stat(join(target, "locales"))).mtimeMs, stamp);
  assert.equal(await readFile(join(target, "locales/ja.pak"), "utf8"), "previous Japanese Chromium pack");
});

test("requires every supported locale and rejects non-language entries in the overlay manifest", async t => {
  const { target, overlay, manifest } = await fixture(t);
  const missing = { ...manifest.files };
  delete missing["locales/zh-TW.pak"];
  await put(overlay, "overlay-manifest.json", JSON.stringify({ ...manifest, files: missing }));
  await assert.rejects(updateInstallation(overlay, target, false, idle), /complete portable application/);
  for (const path of ["locales/fr.pak", "locales/extra/readme.txt", "icudtl.dat"]) {
    await put(overlay, "overlay-manifest.json", JSON.stringify({ ...manifest, files: { ...manifest.files, [path]: sha256(path) } }));
    await assert.rejects(updateInstallation(overlay, target, false, idle), /invalid or duplicate managed path/i);
  }
  assert.deepEqual(await backupNames(target), []);
});

test("reads BOM-prefixed UTF-8 metadata but refuses extra data and names the damaged file before replacing anything", async t => {
  const { overlay, target, runtimes } = await fixture(t);
  const installed = join(target, "resources/app/package.json");
  const text = await readFile(installed, "utf8");
  for (const suffix of ["\0", "{}", Buffer.from([255])]) {
    await writeFile(installed, Buffer.concat([Buffer.from(text), Buffer.from(suffix)]));
    await assert.rejects(updateInstallation(overlay, target, false, idle), /package\.json/);
    assert.deepEqual(await backupNames(target), []);
    await assertUnmanaged(target, runtimes);
  }
  await writeFile(installed, "\ufeff" + text);
  await updateInstallation(overlay, target, false, idle);
  assert.equal(await version(target), newVersion);
});
