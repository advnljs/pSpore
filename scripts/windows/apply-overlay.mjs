import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createReadStream, createWriteStream } from "node:fs";
import { cp, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { homedir } from "node:os";
import path, { basename, dirname, join, relative, resolve, sep } from "node:path";
import { finished, pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { LEGACY_OVERLAY_ENTRIES, OVERLAY_ENTRIES, WINDOWS_LOCALE_PACKS } from "./overlay-layout.mjs";

const pendingName = ".pspore-overlay-pending.json";
const backupPrefix = ".pspore-backup-";
const backupName = /^\.pspore-backup-(?:v2-)?[a-zA-Z0-9]{6}$/;
const treeEntries = new Set(["resources/app", "resources/test", "locales"]);
const runtimeEntries = ["pSpore.exe", "resources/node/node.exe"];
const sha256Pattern = /^[0-9a-f]{64}$/;
const runtimeVersion = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9a-z-]+(?:\.[0-9a-z-]+)*))?(?:\+[0-9a-z-]+(?:\.[0-9a-z-]+)*)?$/i;
const chinese = Intl.DateTimeFormat().resolvedOptions().locale.toLowerCase().startsWith("zh");
const runFile = promisify(execFile);
const progressInterval = 250;
const heartbeatInterval = 1_000;
const hashConcurrency = 4;

class OverlayProgress {
  #report;
  #event;
  #last = -Infinity;
  #dirty = false;
  #timer;

  constructor(report) {
    this.#report = report;
    if (report) this.#timer = setInterval(() => this.#emit(heartbeatInterval), progressInterval).unref();
  }

  begin(phase, total, completed = 0, details = {}) {
    if (this.#dirty) this.#emit(0);
    this.#event = { type: "progress", phase, ...details, ...(total === undefined ? {} : { completed, total }) };
    this.#emit(0);
  }

  get completed() { return this.#event.completed; }

  update(fields) {
    Object.assign(this.#event, fields);
    if (!this.#report) return;
    this.#dirty = true;
    this.#emit(progressInterval);
  }

  track(path) { this.update({ path }); }

  advance() { this.update({ completed: this.completed + 1 }); }

  stop() {
    clearInterval(this.#timer);
    if (this.#dirty) this.#emit(0);
  }

  #emit(interval) {
    const now = performance.now();
    if (!this.#report || !this.#event || now - this.#last < interval) return;
    this.#last = now;
    this.#dirty = false;
    const { path, ...event } = this.#event;
    try {
      this.#report(path === undefined ? event : { ...event, path });
    } catch (error) {
      // A failing status display must not interrupt a file exchange or recovery.
      this.#report = undefined;
      clearInterval(this.#timer);
      console.warn(`Could not report overlay progress: ${error.message}`);
    }
  }
}

async function optionalEntry(path) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

async function statEntry(path, kind) {
  const entry = await optionalEntry(path);
  if (entry && !entry[kind === "directory" ? "isDirectory" : "isFile"]()) {
    throw new Error(`Expected a regular ${kind}: ${path}`);
  }
  return entry;
}

async function readJson(path) {
  if (!await statEntry(path, "file")) throw new Error(`Required file is missing: ${path}`);
  const bytes = await readFile(path);
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Error(chinese ? `文件不是有效的 UTF-8 JSON：${path}` : `Invalid UTF-8 JSON file: ${path}`);
  }
}

async function digest(path) {
  if (!await statEntry(path, "file")) throw new Error(`Required file is missing: ${path}`);
  return hashFile(path, undefined, 1024 * 1024);
}

async function hashFile(path, destination, highWaterMark) {
  const hash = createHash("sha256");
  const input = createReadStream(path, { highWaterMark });
  if (destination === undefined) {
    const read = finished(input);
    input.on("data", chunk => hash.update(chunk));
    await read;
  } else {
    input.on("data", chunk => hash.update(chunk));
    await pipeline(input, createWriteStream(destination, { flags: "wx" }));
  }
  return hash.digest("hex");
}

async function verifyBatch(paths, progress, verify) {
  const remaining = new Set(paths);
  progress.track(paths[0]);
  const results = await Promise.allSettled(paths.map(async path => {
    try {
      const matches = await verify(path);
      if (matches !== false) progress.advance();
      return matches;
    } finally {
      remaining.delete(path);
      if (remaining.size > 0) progress.track(remaining.values().next().value);
    }
  }));
  // Never remove the staging directory until every writer in this batch closes.
  const failure = results.find(result => result.status === "rejected");
  if (failure) throw failure.reason;
  return results.every(result => result.value !== false);
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function matches(pattern, value) {
  return typeof value === "string" && pattern.test(value);
}

function versionParts(value) {
  const parsed = typeof value === "string" && value.length <= 128 ? semver.exec(value) : null;
  if (!parsed) return undefined;
  const prerelease = parsed[4]?.split(".") ?? [];
  if (prerelease.some(part => /^0\d+$/.test(part))) return undefined;
  return { numbers: parsed.slice(1, 4).map(BigInt), prerelease };
}

function compareVersions(first, second) {
  const a = versionParts(first);
  const b = versionParts(second);
  for (let index = 0; index < a.numbers.length; index++) {
    if (a.numbers[index] !== b.numbers[index]) return a.numbers[index] < b.numbers[index] ? -1 : 1;
  }
  if (!a.prerelease.length || !b.prerelease.length) return Math.sign(b.prerelease.length - a.prerelease.length);
  for (let index = 0; index < Math.min(a.prerelease.length, b.prerelease.length); index++) {
    const left = a.prerelease[index];
    const right = b.prerelease[index];
    if (left === right) continue;
    const leftNumber = /^\d+$/.test(left);
    const rightNumber = /^\d+$/.test(right);
    if (leftNumber !== rightNumber) return leftNumber ? -1 : 1;
    return (leftNumber ? BigInt(left) < BigInt(right) : left < right) ? -1 : 1;
  }
  return Math.sign(a.prerelease.length - b.prerelease.length);
}

function isPathPart(part) {
  return part.length > 0 && !/[<>:"\\|?*\x00-\x1f]/u.test(part) && !/[. ]$/u.test(part) &&
    !/^(?:con|conin\$|conout\$|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(part);
}

async function readManifest(root) {
  const manifest = await readJson(join(root, "overlay-manifest.json"));
  if (!isRecord(manifest) || manifest.schemaVersion !== 1 || manifest.platform !== "win32" || manifest.arch !== "x64" ||
      !versionParts(manifest.appVersion) || ![manifest.electronVersion, manifest.nodeVersion].every(value => matches(runtimeVersion, value)) ||
      !isRecord(manifest.runtimeSha256) || Object.keys(manifest.runtimeSha256).length !== runtimeEntries.length ||
      !runtimeEntries.every(path => matches(sha256Pattern, manifest.runtimeSha256[path])) || !isRecord(manifest.files)) {
    throw new Error("Invalid Windows x64 overlay manifest. Extract an official upgrade ZIP again.");
  }
  const seen = new Set();
  const directories = new Set();
  const units = new Set();
  const files = new Map(Object.entries(manifest.files));
  for (const [path, hash] of files) {
    const parts = path.split("/");
    const unit = OVERLAY_ENTRIES.find(entry => treeEntries.has(entry) ? path.startsWith(`${entry}/`) : path === entry);
    if (!unit || (unit === "locales" && !WINDOWS_LOCALE_PACKS.includes(path.slice("locales/".length))) ||
        !parts.every(isPathPart) || !matches(sha256Pattern, hash) || seen.has(path.toLowerCase())) {
      throw new Error(`Invalid or duplicate managed path in the overlay manifest: ${path}`);
    }
    seen.add(path.toLowerCase());
    units.add(unit);
    for (let index = 1; index < parts.length; index++) directories.add(parts.slice(0, index).join("/"));
  }
  if (units.size !== OVERLAY_ENTRIES.length || !files.has("resources/app/package.json") ||
      !WINDOWS_LOCALE_PACKS.every(pack => files.has(`locales/${pack}`)) ||
      !files.has("resources/app/dist/desktop/main.js") || !files.has("resources/app/dist/cli/main.js") ||
      [...directories].some(path => seen.has(path.toLowerCase()))) {
    throw new Error("The overlay manifest does not describe a complete portable application.");
  }
  return { ...manifest, files, directories };
}

// Stage the same bytes that are hashed when a replacement is needed.
async function verifyPayload(source, manifest, stage, progress) {
  if (!await statEntry(source, "directory")) throw new Error("The upgrade payload directory is missing.");
  let checked = 0;
  const paths = [];
  async function flush() {
    await verifyBatch(paths.splice(0), progress, async path => {
      const to = stage === undefined ? undefined : join(stage, path);
      if (await hashFile(join(source, path), to) !== manifest.files.get(path)) throw new Error(`Upgrade payload hash mismatch: ${path}`);
      checked++;
    });
  }
  async function walk(parent, prefix) {
    for (const entry of await readdir(parent, { withFileTypes: true })) {
      const from = join(parent, entry.name);
      const path = `${prefix}${entry.name}`;
      if (entry.isDirectory() && manifest.directories.has(path)) {
        progress.track(path);
        if (stage !== undefined) await mkdir(join(stage, path));
        await walk(from, `${path}/`);
      } else if (entry.isFile() && manifest.files.has(path)) {
        paths.push(path);
        if (paths.length === hashConcurrency) await flush();
      } else {
        throw new Error(`Unexpected or unsafe item in the upgrade payload: ${path}`);
      }
    }
  }
  await walk(source, "");
  if (paths.length > 0) await flush();
  if (checked !== manifest.files.size) throw new Error("Files listed in the upgrade manifest are missing from the payload.");
}

async function appPackage(root) {
  const app = join(root, "resources", "app");
  const metadata = await readJson(join(app, "package.json"));
  if (metadata?.name !== "p-spore" || metadata.main !== "dist/desktop/main.js" || !versionParts(metadata.version) ||
      !await statEntry(join(app, "dist", "desktop", "main.js"), "file") ||
      !await statEntry(join(app, "dist", "cli", "main.js"), "file")) {
    throw new Error(`A complete pSpore portable application was not found at ${root}`);
  }
  return metadata;
}

async function verifyAppVersion(root, version, electronVersion) {
  const metadata = await appPackage(root);
  if (metadata.version !== version || metadata.devDependencies?.electron !== electronVersion) {
    throw new Error("The application version does not match the upgrade metadata.");
  }
}

async function verifyRuntime(target, manifest, progress) {
  await statEntry(join(target, "resources"), "directory");
  await statEntry(join(target, "resources", "node"), "directory");
  progress.begin("check", runtimeEntries.length);
  for (const path of runtimeEntries) {
    progress.track(path);
    if (await digest(join(target, path)) !== manifest.runtimeSha256[path]) {
      throw new Error(`Incompatible Windows runtime (${path}). Download the full portable ZIP for this version.`);
    }
    progress.advance();
  }
}

export function contains(directory, target, pathApi = path) {
  const local = pathApi.relative(directory, target);
  return local === "" || (!pathApi.isAbsolute(local) && local !== ".." && !local.startsWith(`..${pathApi.sep}`));
}

async function assertSafeLocations(packageRoot, target) {
  const managed = [...treeEntries].map(path => join(target, path));
  if (contains(packageRoot, target) || managed.some(path => contains(path, packageRoot))) {
    throw new Error("Extract the upgrade outside the managed application folders before running it.");
  }
  const configured = process.env.PSPORE_HOME;
  if (!configured) return;
  const home = resolve(configured === "~" ? homedir() : configured.startsWith("~/") ? join(homedir(), configured.slice(2)) : configured);
  let existing = home;
  while (dirname(existing) !== existing && !await optionalEntry(existing)) existing = dirname(existing);
  const canonical = await optionalEntry(existing) ? join(await realpath(existing), relative(existing, home)) : home;
  if (managed.some(path => contains(path, home) || contains(path, canonical))) {
    throw new Error("PSPORE_HOME is inside a managed application folder. Move the user data outside that folder before upgrading.");
  }
}

async function installedMatches(target, manifest, progress) {
  const paths = [];
  let checked = 0;
  async function flush() {
    return verifyBatch(paths.splice(0), progress, async path => {
      const file = join(target, path);
      if (!(await optionalEntry(file))?.isFile()) return false;
      return await hashFile(file) === manifest.files.get(path);
    });
  }
  async function enqueue(path) {
    if (!manifest.files.has(path)) return false;
    checked++;
    paths.push(path);
    return paths.length < hashConcurrency || await flush();
  }
  async function matchesTree(path) {
    progress.track(path);
    if (!manifest.directories.has(path) || !(await optionalEntry(join(target, path)))?.isDirectory()) return false;
    for (const entry of await readdir(join(target, path), { withFileTypes: true })) {
      const child = `${path}/${entry.name}`;
      if (!(entry.isDirectory() ? await matchesTree(child) : entry.isFile() && await enqueue(child))) return false;
    }
    return true;
  }
  for (const path of OVERLAY_ENTRIES) {
    if (!(treeEntries.has(path) ? await matchesTree(path) : await enqueue(path))) return false;
  }
  return checked === manifest.files.size && (paths.length === 0 || await flush());
}

function entryKind(path) {
  return treeEntries.has(path) ? "directory" : "file";
}

class InstallationInUse extends Error {
  constructor(processes = []) {
    super(chinese
      ? "请退出该安装目录中正在运行的 pSpore 桌面（含托盘）、终端和命令行，运行 pspore.cmd service stop 停止后台 Agent 后重试。"
      : "Close pSpore desktop (including the tray), terminals and CLI for this installation. Run pspore.cmd service stop, then retry.");
    this.processes = processes;
  }
}

async function assertIdle(target, _progress, { unchanged } = {}) {
  if (unchanged) return;
  const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const command = `
    $ErrorActionPreference = 'Stop'
    $gui = Join-Path $env:PSPORE_OVERLAY_CHECK_TARGET 'pSpore.exe'
    $node = Join-Path $env:PSPORE_OVERLAY_CHECK_TARGET 'resources\\node\\node.exe'
    $list = Get-CimInstance Win32_Process -Filter "Name = 'pSpore.exe' OR Name = 'node.exe'"
    if ($list | Where-Object { $_.ProcessId -ne [uint32]$env:PSPORE_OVERLAY_CHECK_PID -and
        ($_.ExecutablePath -eq $gui -or $_.ExecutablePath -eq $node) }) { exit 10 }
  `;
  try {
    await runFile(powershell, ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(command, "utf16le").toString("base64")], {
      env: { ...process.env, PSPORE_OVERLAY_CHECK_TARGET: target, PSPORE_OVERLAY_CHECK_PID: String(process.pid) },
      windowsHide: true, timeout: 30_000,
    });
  } catch (error) {
    if (error.code === 10) throw new InstallationInUse();
    throw new Error("Windows could not check whether this installation is in use. Retry after closing pSpore.", { cause: error });
  }
}

async function processCheck(closeRunning, confirmedLegacyProcesses) {
  const helper = new URL("./overlay-processes.mjs", import.meta.url);
  if (!await statEntry(fileURLToPath(helper), "file")) {
    if (closeRunning) throw new Error("This upgrade cannot close the running application. Close pSpore and retry.");
    return assertIdle;
  }
  const { inspectOverlayProcesses, closeOverlayProcesses } = await import(helper.href);
  return async (target, progress, { prepareOnly, interrupted, unchanged, verifiedPayload }) => {
    if (unchanged && !closeRunning) return;
    const { gui, agents, blockers } = await inspectOverlayProcesses(target, { excludePid: process.pid });
    const processes = [...gui, ...agents, ...blockers];
    if (processes.length === 0) return;
    if (!closeRunning) throw new InstallationInUse(processes);
    if (prepareOnly) {
      if (interrupted) throw new Error("Close pSpore normally before recovering the interrupted upgrade.");
      return;
    }
    const payload = await verifiedPayload();
    progress.begin("close");
    const { remaining } = await closeOverlayProcesses(target, { excludePid: process.pid, verifiedPayload: payload,
      forceLegacyDesktop: confirmedLegacyProcesses.length > 0, confirmedLegacyProcesses,
      onProgress: event => progress.update(event) });
    if (remaining.length > 0) throw new InstallationInUse(remaining);
  };
}

async function lockInstallation(target) {
  const key = createHash("sha256").update(target.toLowerCase()).digest("hex");
  const guard = createServer(connection => connection.destroy());
  try {
    guard.listen({ path: `\\\\.\\pipe\\pspore-overlay-${key}`, exclusive: true });
    await once(guard, "listening");
  } catch (error) {
    if (error.code === "EADDRINUSE" || error.code === "EACCES") {
      throw new Error("Another upgrade may be running for this installation. Wait for it to finish and retry.");
    }
    throw error;
  }
  return () => new Promise((resolve, reject) => guard.close(error => error ? reject(error) : resolve()));
}

async function readPlan(file, expectedDirectory) {
  const plan = await readJson(file);
  const entries = plan?.schemaVersion === 1 ? LEGACY_OVERLAY_ENTRIES : OVERLAY_ENTRIES;
  if (!isRecord(plan) || ![1, 2].includes(plan.schemaVersion) || !matches(backupName, plan.directory) ||
      (expectedDirectory && plan.directory !== expectedDirectory) || !Number.isSafeInteger(plan.createdAt) ||
      ![plan.fromVersion, plan.toVersion].every(versionParts) ||
      (plan.source !== undefined && !matches(backupName, plan.source)) ||
      !Array.isArray(plan.units) || plan.units.length !== entries.length ||
      !plan.units.every((unit, index) => unit?.path === entries[index] &&
        typeof unit.before === "boolean" && typeof unit.after === "boolean")) {
    throw new Error(`Cannot safely use the upgrade journal: ${file}`);
  }
  return plan;
}

async function recover(target, progress) {
  const journal = join(target, pendingName);
  if (!await statEntry(journal, "file")) return false;
  const plan = await readPlan(journal);
  progress.begin("rollback", plan.units.length);
  const backup = join(target, plan.directory);
  for (const directory of [backup, join(backup, "old"), join(backup, "new"),
    join(backup, "old", "resources"), join(backup, "new", "resources")]) {
    if (!await statEntry(directory, "directory")) throw new Error(`Upgrade recovery directory is missing: ${directory}`);
  }
  // A move from target to before, or from after to target, is atomic on this volume.
  // The presence of each copy identifies progress even if the updater was killed.
  for (const unit of [...plan.units].reverse()) {
    progress.track(unit.path);
    const live = join(target, unit.path);
    const before = join(backup, "old", unit.path);
    const after = join(backup, "new", unit.path);
    const kind = entryKind(unit.path);
    const saved = await statEntry(before, kind);
    const staged = await statEntry(after, kind);
    const installed = await statEntry(live, kind);
    if (saved && !unit.before) throw new Error(`Unexpected file in the upgrade backup: ${before}`);
    if (saved || (!unit.before && unit.after && !staged && installed)) {
      if (installed) {
        if (!unit.after || staged) throw new Error(`Cannot safely recover an unexpected replacement: ${live}`);
        await rename(live, after);
      }
      if (saved) await rename(before, live);
    } else if (unit.before && !installed) {
      throw new Error(`Neither the installed file nor its backup is present: ${live}`);
    }
    progress.advance();
  }
  await rename(journal, join(backup, "recovered.json"));
  await rm(backup, { recursive: true, force: true }).catch(error => console.warn(error.message));
  return true;
}

async function latestBackup(target, version) {
  const plans = [];
  for (const entry of await readdir(target, { withFileTypes: true })) {
    if (!backupName.test(entry.name) || !entry.isDirectory()) continue;
    const file = join(target, entry.name, "committed.json");
    if (await statEntry(file, "file")) plans.push(await readPlan(file, entry.name));
  }
  const used = new Set(plans.flatMap(plan => plan.source ? [plan.source] : []));
  const latest = plans.filter(plan => !plan.source && plan.fromVersion !== plan.toVersion && !used.has(plan.directory))
    .sort((first, second) => second.createdAt - first.createdAt)[0];
  if (!latest || latest.toVersion !== version) throw new Error("No completed upgrade backup matches the installed application.");
  return latest;
}

async function switchFiles(target, backup, plan, progress) {
  const journal = join(target, pendingName);
  if (await optionalEntry(journal)) throw new Error(`An upgrade journal already exists: ${journal}`);
  if (!await statEntry(join(target, "resources"), "directory")) throw new Error("The installation resources directory is missing.");
  const temporary = join(backup, "plan.json");
  const file = await open(temporary, "wx");
  try {
    await file.writeFile(JSON.stringify(plan) + "\n");
    await file.sync();
  } finally {
    await file.close();
  }
  await rename(temporary, journal);
  try {
    for (const unit of plan.units) {
      progress.track(unit.path);
      const current = join(target, unit.path);
      if (Boolean(await statEntry(current, entryKind(unit.path))) !== unit.before) {
        throw new Error(`The installation changed during the upgrade: ${current}`);
      }
      if (unit.before) await rename(current, join(backup, "old", unit.path));
      if (unit.after) await rename(join(backup, "new", unit.path), current);
      progress.advance();
    }
    await rename(journal, join(backup, "committed.json"));
  } catch (error) {
    try {
      await recover(target, progress);
    } catch (recovery) {
      throw new Error(`Upgrade interrupted: ${error.message}. Automatic recovery could not finish (${recovery.message}). Close pSpore and run this upgrade again. The backup is at ${backup}.`, { cause: recovery });
    }
    throw new Error(`Upgrade failed and was rolled back: ${error.message}. Close pSpore and retry.`, { cause: error });
  }
}

/** Build and verify the complete replacement before moving any installed file. */
export async function updateInstallation(packageRoot, target, rollback, checkIdle = assertIdle, report) {
  return (await runInstallation(packageRoot, target, rollback, checkIdle, report)).backup;
}

async function runInstallation(packageRoot, target, rollback, checkIdle, report) {
  const progress = new OverlayProgress(report);
  try {
    progress.begin("check");
    const result = await update(packageRoot, target, rollback, checkIdle, progress);
    const outcome = rollback ? "restored" : result.backup ? "updated" : "already-current";
    progress.begin("complete", undefined, 0, { outcome, path: result.backup ? basename(result.backup) : undefined });
    return result;
  } finally {
    progress.stop();
  }
}

async function update(packageRoot, target, rollback, checkIdle, progress) {
  [packageRoot, target] = await Promise.all([realpath(packageRoot), realpath(target)]);
  progress.track("overlay-manifest.json");
  const manifest = await readManifest(packageRoot);
  await assertSafeLocations(packageRoot, target);
  if (process.versions.node !== manifest.nodeVersion) {
    throw new Error("The installed Node version does not match. Download the full portable ZIP.");
  }
  await verifyRuntime(target, manifest, progress);
  progress.track(undefined);
  await checkIdle(target, progress, { prepareOnly: true, interrupted: Boolean(await optionalEntry(join(target, pendingName))) });
  if (await recover(target, progress) && rollback) return {};
  await statEntry(join(target, "resources", "app"), "directory");
  const installed = await appPackage(target);
  if (installed.devDependencies?.electron !== manifest.electronVersion) {
    throw new Error("The installed Electron version does not match. Download the full portable ZIP.");
  }
  if (!rollback && compareVersions(manifest.appVersion, installed.version) < 0) {
    throw new Error("This package is older than the installed version. Use --rollback to restore a previous upgrade backup.");
  }
  const payload = join(packageRoot, "payload");
  if (!rollback) {
    const sameVersion = installed.version === manifest.appVersion;
    progress.begin("verify", manifest.files.size * (sameVersion ? 2 : 1));
    if (sameVersion) {
      if (await installedMatches(target, manifest, progress)) {
        await verifyPayload(payload, manifest, undefined, progress);
        await verifyAppVersion(payload, manifest.appVersion, manifest.electronVersion);
        await checkIdle(target, progress, { unchanged: true, verifiedPayload: () => payload });
        return { version: installed.version };
      }
      progress.update({ total: progress.completed + manifest.files.size });
    }
  }
  const source = rollback ? await latestBackup(target, installed.version) : undefined;
  const copies = source?.units.filter(unit => unit.before).length ?? 0;
  if (source) progress.begin("rollback", copies + source.units.length);
  // Older launchers can still read their own backups after a rollback. They
  // skip v2 directories, whose transactions also own the Chromium locales.
  const schemaVersion = source?.schemaVersion ?? 2;
  const backup = await mkdtemp(join(target, schemaVersion === 1 ? backupPrefix : `${backupPrefix}v2-`));
  const after = join(backup, "new");
  const before = join(backup, "old");
  const nextVersion = source?.fromVersion ?? manifest.appVersion;
  try {
    await mkdir(after);
    await mkdir(join(before, "resources"), { recursive: true });
    if (source) {
      const saved = join(target, source.directory, "old");
      for (const directory of [join(target, source.directory), saved, join(saved, "resources")]) {
        if (!await statEntry(directory, "directory")) throw new Error(`Backup directory is missing: ${directory}`);
      }
      await mkdir(join(after, "resources"));
      for (const unit of source.units) {
        if (!unit.before) continue;
        progress.track(unit.path);
        const previous = join(saved, unit.path);
        if (!await statEntry(previous, entryKind(unit.path))) throw new Error(`Backup item is missing: ${previous}`);
        await cp(previous, join(after, unit.path), {
          recursive: treeEntries.has(unit.path), force: false, errorOnExist: true, verbatimSymlinks: true,
          filter: from => { progress.track(relative(saved, from).split(sep).join("/")); return true; },
        });
        progress.advance();
      }
    } else {
      await verifyPayload(payload, manifest, after, progress);
    }
    await verifyAppVersion(after, nextVersion, manifest.electronVersion);
    const units = [];
    // A rollback can only restore the paths owned by its original transaction.
    const entries = source ? source.units.map(unit => unit.path) : OVERLAY_ENTRIES;
    for (const path of entries) {
      const kind = entryKind(path);
      units.push({ path, before: Boolean(await statEntry(join(target, path), kind)), after: Boolean(await statEntry(join(after, path), kind)) });
    }
    progress.begin("check");
    await checkIdle(target, progress, { verifiedPayload: async () => {
      if (!source) return after;
      // An explicit rollback normally uses only its saved tree. Authenticate
      // the overlay's protocol client if a running Agent needs a shutdown.
      progress.begin("verify", manifest.files.size);
      await verifyPayload(payload, manifest, undefined, progress);
      await verifyAppVersion(payload, manifest.appVersion, manifest.electronVersion);
      return payload;
    } });
    progress.begin(source ? "rollback" : "apply", copies + units.length, copies);
    await switchFiles(target, backup, {
      schemaVersion, directory: basename(backup), createdAt: Date.now(), source: source?.directory,
      fromVersion: installed.version, toVersion: nextVersion, units,
    }, progress);
  } catch (error) {
    // A pending journal owns its directory until recovery completes.
    if (!await optionalEntry(join(target, pendingName))) {
      await rm(backup, { recursive: true, force: true }).catch(cleanup => console.warn(cleanup.message));
    }
    throw error;
  }
  return { backup, version: nextVersion };
}

const phaseLabels = chinese ? {
  check: "检查安装和运行时", close: "关闭 pSpore", verify: "校验升级文件", apply: "替换应用文件", rollback: "恢复上一版本",
} : {
  check: "Checking installation and runtime", close: "Closing pSpore", verify: "Verifying upgrade files", apply: "Replacing application files", rollback: "Restoring the previous version",
};

function reportText(event) {
  if (event.phase === "complete") return;
  const count = event.total === undefined ? "" : ` ${event.completed}/${event.total}`;
  console.log(`${phaseLabels[event.phase]}${count}${event.path ? `  ${event.path}` : ""}`);
}

function reportSuccess({ backup, version }, rollback) {
  if (!version) {
    console.log(chinese ? "已恢复中断的升级。" : "The interrupted upgrade was rolled back.");
  } else if (!backup) {
    console.log(chinese ? `pSpore ${version} 已是最新版。` : `pSpore ${version} is already up to date.`);
  } else if (rollback) {
    console.log(chinese ? `已恢复到 pSpore ${version}。备份：${backup}` : `Restored pSpore ${version}. Backup: ${backup}`);
  } else {
    console.log(chinese ? `pSpore ${version} 升级成功。回滚备份：${backup}` : `pSpore ${version} was upgraded. Rollback backup: ${backup}`);
  }
}

export function parseOverlayArguments(args) {
  const targetArg = args.at(-1);
  const options = args.slice(0, -1);
  const forcePrefix = "--force-legacy-desktop=";
  const force = options.find(option => option.startsWith(forcePrefix));
  const confirmedLegacyProcesses = force === undefined ? [] : force.slice(forcePrefix.length).split(",");
  const flags = new Set(options);
  const gui = flags.has("--gui");
  const rollback = flags.has("--rollback");
  const closeRunning = flags.has("--close-running");
  if (!targetArg || targetArg.startsWith("--") || flags.size !== options.length ||
      options.some(flag => flag !== force && !["--gui", "--rollback", "--close-running"].includes(flag)) ||
      (closeRunning && !gui) || (force !== undefined && !closeRunning) ||
      confirmedLegacyProcesses.some(identity => !/^[1-9]\d*:[1-9]\d*$/.test(identity))) {
    throw new Error("Usage: node apply-overlay.mjs [--gui [--close-running [--force-legacy-desktop=PID:FILETIME,...]]] [--rollback] <existing installation directory>");
  }
  return { gui, rollback, closeRunning, confirmedLegacyProcesses, targetArg };
}

async function main() {
  const { gui, rollback, closeRunning, confirmedLegacyProcesses, targetArg } = parseOverlayArguments(process.argv.slice(2));
  if (process.platform !== "win32" || process.arch !== "x64") throw new Error("This updater requires Windows x64.");
  const target = await realpath(resolve(targetArg));
  const embedded = join(target, "resources", "node", "node.exe");
  if ((await realpath(process.execPath)).toLowerCase() !== embedded.toLowerCase()) {
    throw new Error("Run this upgrade with the existing installation's embedded Node.");
  }
  const release = await lockInstallation(target);
  try {
    const writeEvent = event => console.log(JSON.stringify(event));
    try {
      const result = await runInstallation(import.meta.dirname, target, rollback, await processCheck(closeRunning, confirmedLegacyProcesses), gui ? writeEvent : reportText);
      if (!gui) reportSuccess(result, rollback);
    } catch (error) {
      if (!(error instanceof InstallationInUse)) throw error;
      if (gui) writeEvent({ type: "running", processes: error.processes });
      else console.error(error.message);
      process.exitCode = 3;
    }
  } finally {
    await release();
  }
}

if (process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  main().catch(error => {
    console.error(chinese ? "pSpore 升级失败。" : "pSpore upgrade failed.");
    console.error(error.message);
    process.exitCode = 1;
  });
}
