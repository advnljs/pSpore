import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { copyFile, cp, mkdir, mkdtemp, open, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";

import { optimizeAppDependencies } from "./app-dependencies.mjs";
import { buildConsoleUpgrade } from "./build-compat-upgrade.mjs";
import { assertExplorerPaths, downloadsPrefix, shortenDependencyPaths } from "./explorer-paths.mjs";
import { readPrivateStorageAssets } from "./private-storage-assets.mjs";
import { OVERLAY_ENTRIES, WINDOWS_LOCALE_PACKS } from "./overlay-layout.mjs";
import { WINDOWS_DIAGNOSTIC_NODE_SHA256 } from "../../dist/shell/windows-protected-process-node.js";

const root = resolve(import.meta.dirname, "../..");
const output = join(root, "release-dist");
const cache = join(root, ".cache", "windows-runtimes");
const readJson = async (file) => JSON.parse(await readFile(file, "utf8"));
const runtimes = await readJson(join(import.meta.dirname, "runtimes.json"));
const metadata = await readJson(join(root, "package.json"));
const lock = await readJson(join(root, "package-lock.json"));
const { PSPORE_VERSION } = await import("../../dist/version.js");

if (metadata.version !== PSPORE_VERSION || lock.version !== PSPORE_VERSION || lock.packages[""].version !== PSPORE_VERSION) {
  throw new Error("Run npm run build with matching package.json, package-lock.json, and src/version.ts versions.");
}
if (metadata.devDependencies.electron !== runtimes.electron.version) {
  throw new Error("Update scripts/windows/runtimes.json with the SHA-256 for the pinned Windows Electron release.");
}
if (process.argv[2] && process.argv[2] !== PSPORE_VERSION) throw new Error("Package version does not match the requested version.");
await readPrivateStorageAssets(join(root, "dist", "platform", "private-storage"));

const name = `windows-x64-pspore-desktop-${PSPORE_VERSION}`;
const electronAsset = `electron-v${runtimes.electron.version}-win32-x64.zip`;
const nodeFolder = `node-v${runtimes.node.version}-win-x64`;
const nodeAsset = `${nodeFolder}.zip`;

async function sha256(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function download(asset, baseUrl, expected) {
  const file = join(cache, asset);
  try {
    if (await sha256(file) === expected) return file;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  const temporary = await mkdtemp(join(cache, ".download-"));
  try {
    const partial = join(temporary, asset);
    console.log(`Download ${asset}`);
    const response = await fetch(`${baseUrl}/${asset}`, { signal: AbortSignal.timeout(300_000) });
    if (!response.ok || !response.body) throw new Error(`Download failed for ${asset} (HTTP ${response.status}).`);
    await pipeline(response.body, createWriteStream(partial));
    if (await sha256(partial) !== expected) throw new Error(`SHA-256 mismatch for ${asset}.`);
    await rename(partial, file);
    return file;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

function run(command, args, cwd) {
  const result = spawnSync(command, args, {
    cwd, env: { ...process.env, COPYFILE_DISABLE: "1" }, stdio: "inherit", windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed (${result.signal ?? result.status}).`);
}

async function assertWindowsX64(file) {
  const handle = await open(file, "r");
  try {
    const dos = Buffer.alloc(64);
    const pe = Buffer.alloc(6);
    await handle.read(dos, 0, dos.length, 0);
    await handle.read(pe, 0, pe.length, dos.readUInt32LE(60));
    if (dos.readUInt16LE(0) !== 0x5a4d || pe.readUInt32LE(0) !== 0x00004550 || pe.readUInt16LE(4) !== 0x8664) {
      throw new Error(`${file} is not a Windows x64 PE binary.`);
    }
  } finally {
    await handle.close();
  }
}

async function pruneElectronLocales(bundle) {
  const directory = join(bundle, "locales");
  const entries = await readdir(directory, { withFileTypes: true });
  const packs = entries.filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".pak"))
    .map((entry) => entry.name);
  const missing = WINDOWS_LOCALE_PACKS.filter((pack) => !packs.includes(pack));
  if (missing.length > 0) throw new Error(`Missing Windows Electron locale packs: ${missing.join(", ")}`);
  await Promise.all(packs.filter((pack) => !WINDOWS_LOCALE_PACKS.includes(pack)).map((pack) => rm(join(directory, pack))));
}

function supportsTarget(list, target) {
  if (!list) return true;
  if (list.includes(`!${target}`)) return false;
  return list.includes(target) || list.includes("any") || list.every((value) => value.startsWith("!"));
}

async function prepareDependencies(app, directory) {
  for (const entry of await readdir(join(app, directory), { withFileTypes: true })) {
    // npm lockfile paths use forward slashes, including on Windows.
    const relativePath = `${directory}/${entry.name}`;
    const file = join(app, relativePath);
    if (entry.isDirectory()) {
      const dependency = lock.packages[relativePath];
      if (dependency?.optional && (!supportsTarget(dependency.os, "win32") || !supportsTarget(dependency.cpu, "x64"))) {
        await rm(file, { recursive: true });
        continue;
      }
      await prepareDependencies(app, relativePath);
    } else if (entry.name.endsWith(".map")) await rm(file);
    else if (entry.name.endsWith(".node")) await assertWindowsX64(file);
  }
}

function archiveDirectory(directory, archive) {
  if (process.platform === "win32") {
    const args = ["-NoProfile", "-NonInteractive", "-File", join(import.meta.dirname, "create-archive.ps1"), directory, archive];
    try {
      run("pwsh.exe", args, dirname(directory));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      run("powershell.exe", args, dirname(directory));
    }
  } else {
    run("tar", ["-a", "-cf", archive, "-C", dirname(directory), basename(directory)], dirname(directory));
  }
}

async function hashPayload(directory, prefix, files) {
  const entries = await readdir(directory, { withFileTypes: true });
  entries.sort((a, b) => Buffer.from(a.name).compare(Buffer.from(b.name)));
  for (const entry of entries) {
    const path = join(directory, entry.name);
    const relative = prefix + entry.name;
    if (entry.isDirectory()) await hashPayload(path, relative + "/", files);
    else if (entry.isFile()) files[relative] = createHash("sha256").update(await readFile(path)).digest("hex");
    else throw new Error(`Unsupported Windows upgrade payload entry: ${relative}`);
  }
}

async function prepareOverlay(bundle, directory) {
  const payload = join(directory, "payload");
  const runtimeSha256 = {
    "pSpore.exe": await sha256(join(bundle, "pSpore.exe")),
    "resources/node/node.exe": await sha256(join(bundle, "resources/node/node.exe")),
  };
  // The full ZIP is closed. Move its exact app files without copying or reinstalling dependencies.
  for (const entry of OVERLAY_ENTRIES) {
    const destination = join(payload, entry);
    await mkdir(dirname(destination), { recursive: true });
    await rename(join(bundle, entry), destination);
  }
  const files = Object.create(null);
  await hashPayload(payload, "", files);
  const manifest = {
    schemaVersion: 1, platform: "win32", arch: "x64", appVersion: PSPORE_VERSION,
    electronVersion: runtimes.electron.version, nodeVersion: runtimes.node.version, runtimeSha256, files,
  };
  await writeFile(join(directory, "overlay-manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  // The updater must use its own helper before the payload has been verified.
  await mkdir(join(directory, "app"));
  for (const script of ["apply-overlay.mjs", "overlay-layout.mjs", "overlay-processes.mjs", "app/powershell-result.mjs"]) {
    await copyFile(join(import.meta.dirname, script), join(directory, script));
  }
  for (const script of ["overlay-gui.ps1", "overlay-discovery.ps1"]) {
    const source = await readFile(join(import.meta.dirname, script), "utf8");
    // Windows PowerShell 5.1 needs a BOM for UTF-8 text such as the Chinese labels.
    await writeFile(join(directory, script), "\uFEFF" + source.replace(/^\uFEFF/u, ""));
  }
  const template = await readFile(join(import.meta.dirname, "apply-overlay.cmd"), "utf8");
  const marker = "__PSPORE_EMBEDDED_NODE_SHA256__";
  if (!template.includes(marker)) throw new Error("Missing Node runtime hash placeholder in the upgrade launcher.");
  const launcher = template.replace(marker, runtimeSha256["resources/node/node.exe"]).replace(/\r?\n/g, "\r\n");
  for (const label of ["覆盖升级.cmd", "Upgrade pSpore.cmd"]) await writeFile(join(directory, label), launcher);
  await writeFile(join(directory, "Win10 Console Upgrade.cmd"), buildConsoleUpgrade());
}

await mkdir(output, { recursive: true });
await mkdir(cache, { recursive: true });
const staging = await mkdtemp(join(tmpdir(), "pspore-win-"));
const outputStaging = await mkdtemp(join(output, ".win-"));
try {
  const [electronZip, nodeZip] = await Promise.all([
    download(electronAsset, `https://github.com/electron/electron/releases/download/v${runtimes.electron.version}`, runtimes.electron.sha256),
    download(nodeAsset, `https://nodejs.org/dist/v${runtimes.node.version}`, runtimes.node.sha256),
  ]);
  // Keep the extraction root short for Windows Explorer and nested npm paths.
  const bundleDirectory = "pSpore";
  const bundle = join(staging, bundleDirectory);
  await mkdir(bundle);
  run("tar", ["-xf", electronZip, "-C", bundle], staging);
  await pruneElectronLocales(bundle);
  run("tar", ["-xf", nodeZip, "-C", staging, `${nodeFolder}/node.exe`, `${nodeFolder}/LICENSE`], staging);

  const gui = join(bundle, "pSpore.exe");
  await rename(join(bundle, "electron.exe"), gui);
  await assertWindowsX64(gui);
  const resource = join(bundle, "resources");
  const app = join(resource, "app");
  const embeddedNode = join(resource, "node");
  await mkdir(app, { recursive: true });
  await mkdir(embeddedNode);
  await rm(join(resource, "default_app.asar"), { force: true });
  await copyFile(join(staging, nodeFolder, "node.exe"), join(embeddedNode, "node.exe"));
  await copyFile(join(staging, nodeFolder, "LICENSE"), join(embeddedNode, "LICENSE"));
  await assertWindowsX64(join(embeddedNode, "node.exe"));
  if (await sha256(join(embeddedNode, "node.exe")) !== WINDOWS_DIAGNOSTIC_NODE_SHA256) {
    throw new Error("The bundled node.exe does not match the Windows process diagnostic runtime pin.");
  }

  // Install a frozen production tree for the target, even if packaging on a Mac.
  await copyFile(join(root, "package.json"), join(app, "package.json"));
  await copyFile(join(root, "package-lock.json"), join(app, "package-lock.json"));
  const npmCli = process.env.npm_execpath ?? (process.platform === "win32"
    ? join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js") : undefined);
  const ciArgs = ["ci", "--omit=dev", "--ignore-scripts", "--os=win32", "--cpu=x64", "--no-bin-links", "--no-audit", "--no-fund"];
  run(npmCli ? process.execPath : "npm", npmCli ? [npmCli, ...ciArgs] : ciArgs, app);
  const clipboardPackage = join(app, "node_modules", "@earendil-works", "pi-coding-agent", "node_modules", "@mariozechner", "clipboard-win32-x64-msvc");
  const clipboard = await readJson(join(clipboardPackage, "package.json"));
  const clipboardLock = lock.packages["node_modules/@earendil-works/pi-coding-agent/node_modules/@mariozechner/clipboard-win32-x64-msvc"];
  if (clipboard.version !== clipboardLock.version) throw new Error("The target clipboard dependency does not match the lockfile.");
  await assertWindowsX64(join(clipboardPackage, clipboard.main));
  for (const packageScope of [
    join(app, "node_modules", "@earendil-works"),
    join(app, "node_modules", "@earendil-works", "pi-coding-agent", "node_modules", "@earendil-works"),
  ]) {
    // Pi TUI includes several prebuilds in its main JS package, not as npm optionals.
    const native = join(packageScope, "pi-tui", "native");
    const prebuilds = join(native, "win32", "prebuilds");
    await rm(join(native, "darwin"), { recursive: true, force: true });
    await rm(join(prebuilds, "win32-arm64"), { recursive: true, force: true });
    await assertWindowsX64(join(prebuilds, "win32-x64", "win32-console-mode.node"));
  }
  await prepareDependencies(app, "node_modules");
  const optimized = await optimizeAppDependencies(app, lock.packages);
  console.log(`Windows dependencies: removed ${optimized.removed} files and added ${optimized.bundleFiles} shared TypeBox chunks`);
  const shortened = await shortenDependencyPaths(app, lock.packages, `${downloadsPrefix(`${name}-overlay`)}upgrade/payload/resources/app/`);
  console.log(`Windows dependencies: shortened ${shortened} paths for Explorer extraction`);
  await writeFile(join(app, "package.json"), `${JSON.stringify({ ...metadata, main: "dist/desktop/main.js" }, null, 2)}\n`);
  await copyFile(join(import.meta.dirname, "app/powershell-result.mjs"), join(app, "powershell-result.mjs"));
  await copyFile(join(import.meta.dirname, "desktop-shortcut.mjs"), join(resource, "desktop-shortcut.mjs"));
  await copyFile(join(import.meta.dirname, "shortcut-shell-link.cs"), join(resource, "shortcut-shell-link.cs"));
  await copyFile(join(import.meta.dirname, "pspore.ico"), join(resource, "pSpore.ico"));
  await rm(join(app, "package-lock.json"));
  await rm(join(app, "node_modules", ".package-lock.json"), { force: true });

  const dist = join(app, "dist");
  await cp(join(root, "dist"), dist, {
    recursive: true,
    filter: (source) => basename(source) !== "bundled-skills" && !source.endsWith(".map"),
  });
  // Only public, platform-neutral skill files are carried over from this source tree.
  for (const file of ["README.md", "binaries.json", "aegis-search/SKILL.md", "article-canvas/SKILL.md", "doc-extract/SKILL.md"]) {
    const destination = join(dist, "bundled-skills", file);
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(join(root, "dist", "bundled-skills", file), destination);
  }
  await copyFile(join(root, "LICENSE"), join(bundle, "LICENSE-pSpore.txt"));
  const launcher = [
    "@echo off",
    "setlocal DisableDelayedExpansion",
    '"%~dp0resources\\node\\node.exe" "%~dp0resources\\app\\dist\\cli\\main.js" %*',
    "",
  ].join("\r\n");
  for (const alias of ["pspore.cmd", "p-spore.cmd"]) await writeFile(join(bundle, alias), launcher);
  const shortcutLauncher = await readFile(join(import.meta.dirname, "create-desktop-shortcut.cmd"), "utf8");
  for (const alias of ["创建桌面快捷方式.cmd", "Create Desktop Shortcut.cmd"]) {
    await writeFile(join(bundle, alias), shortcutLauncher.replace(/\r?\n/g, "\r\n"));
  }
  const testDirectory = join(resource, "test");
  await mkdir(testDirectory);
  const clientSmoke = await readFile(join(import.meta.dirname, "client-smoke.cmd"), "utf8");
  await writeFile(join(bundle, "client-smoke.cmd"), clientSmoke.replace(/\r?\n/g, "\r\n"));
  for (const script of ["smoke", "sandbox"]) {
    const name = `windows-${script}`;
    await copyFile(join(import.meta.dirname, `${script}.mjs`), join(testDirectory, `${name}.mjs`));
    await writeFile(join(bundle, `${name}.cmd`), [
      "@echo off",
      "setlocal DisableDelayedExpansion",
      `"%~dp0resources\\node\\node.exe" "%~dp0resources\\test\\${name}.mjs" %*`,
      "",
    ].join("\r\n"));
  }
  await writeFile(join(bundle, "README-Windows.txt"), [
    `pSpore ${PSPORE_VERSION} for 64-bit Windows 10 (22H2) and Windows 11`,
    "",
    "Extract this ZIP into a short path such as D:\\Apps to keep nested file paths short.",
    "Keep all included files together in the extracted pSpore folder.",
    "Desktop: open pSpore.exe.",
    "Desktop shortcut: double-click Create Desktop Shortcut.cmd or 创建桌面快捷方式.cmd.",
    "After moving the extracted folder, run it again to update the pSpore shortcut.",
    "For a later compatible release, extract its windows-x64 desktop overlay ZIP separately.",
    "Open Upgrade pSpore.cmd from the overlay and confirm this installation. The updater can close this installation before applying the upgrade.",
    "Terminal: run .\\pspore.cmd tui or .\\pspore.cmd --help from this folder.",
    "Desktop and terminal share the same background Agent and user data.",
    "Check the Agent with .\\pspore.cmd status and stop it with .\\pspore.cmd service stop.",
    "Node.js is included. No separate Node.js or npm installation is needed.",
    "",
    "Optional acceptance test: run .\\windows-smoke.cmd in an interactive Windows session.",
    "It uses an isolated Agent home and writes pSpore window captures and a report to a printed directory under %TEMP%.",
    "Use .\\windows-smoke.cmd --cli-only to check the Agent and CLI without opening a window.",
    "On a slow test VM, pass --timeout-scale 8 to give the acceptance steps more time.",
    "For an interactive desktop and terminal check, run client-smoke.cmd from this folder.",
    "If Windows Sandbox is enabled, run .\\windows-sandbox.cmd to test there instead.",
    "The package is shared read-only and only a new sibling Evidence directory is writable from Sandbox.",
    "",
  ].join("\r\n"));

  const fullArchive = `${name}.zip`;
  const overlayArchive = `${name}-overlay.zip`;
  await assertExplorerPaths(bundle, `${downloadsPrefix(name)}${bundleDirectory}/`);
  archiveDirectory(bundle, join(outputStaging, fullArchive));
  const overlay = join(staging, "upgrade");
  await prepareOverlay(bundle, overlay);
  await assertExplorerPaths(overlay, `${downloadsPrefix(`${name}-overlay`)}upgrade/`);
  archiveDirectory(overlay, join(outputStaging, overlayArchive));
  for (const archive of [fullArchive, overlayArchive]) {
    const checksum = await sha256(join(outputStaging, archive));
    await writeFile(join(outputStaging, `${archive}.sha256`), `${checksum}  ${archive}\n`);
    await rename(join(outputStaging, archive), join(output, archive));
    await rename(join(outputStaging, `${archive}.sha256`), join(output, `${archive}.sha256`));
    console.log(`Created ${join(output, archive)}\nSHA-256 ${checksum}`);
  }
} finally {
  await rm(staging, { recursive: true, force: true, maxRetries: 4 });
  await rm(outputStaging, { recursive: true, force: true, maxRetries: 4 });
}
