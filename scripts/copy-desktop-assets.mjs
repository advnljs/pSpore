import { cp, copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { readPrivateStorageAssets } from "./windows/private-storage-assets.mjs";
import { windowsProcessDiagnosticsWorkerScript } from "../dist/shell/windows-process-diagnostics.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const assets = [
  ["src/desktop/preload.cjs", "dist/desktop/preload.cjs"],
  ["src/desktop/renderer/index.html", "dist/desktop/renderer/index.html"],
  ["src/desktop/renderer/styles.css", "dist/desktop/renderer/styles.css"],
  ["src/desktop/assets/pspore.svg", "dist/desktop/assets/pspore.svg"],
  ["src/desktop/assets/pspore.png", "dist/desktop/assets/pspore.png"],
  // Twemoji as a COLR font for hosts without a colour emoji font; part of the app payload, so overlays carry it.
  ["src/desktop/assets/fonts/twemoji.woff2", "dist/desktop/assets/fonts/twemoji.woff2"],
  ["src/desktop/assets/fonts/TWEMOJI-LICENSE.md", "dist/desktop/assets/fonts/TWEMOJI-LICENSE.md"],
  ["src/desktop/splash/index.html", "dist/desktop/splash/index.html"],
  ["src/desktop/splash/styles.css", "dist/desktop/splash/styles.css"],
  ["src/desktop/notification/index.html", "dist/desktop/notification/index.html"],
  ["src/desktop/notification/styles.css", "dist/desktop/notification/styles.css"],
  ["src/desktop/notification/preload.cjs", "dist/desktop/notification/preload.cjs"],
  // GSAP is vendored as a self-contained UMD build; the sandboxed renderer loads
  // it as a classic script (CSP `script-src 'self'`) before the ES module entry.
  ["node_modules/gsap/dist/gsap.min.js", "dist/desktop/renderer/vendor/gsap.min.js"],
];

for (const [source, target] of assets) {
  const destination = resolve(root, target);
  await mkdir(dirname(destination), { recursive: true });
  await copyFile(resolve(root, source), destination);
}

// A fixed file lets enterprise execution policy and administrator-controlled ACLs
// apply to the worker that Windows starts after consent.
await writeFile(resolve(root, "dist/shell/windows-process-diagnostic.ps1"), windowsProcessDiagnosticsWorkerScript().trimEnd() + "\n");

const privateStorageSource = resolve(root, "src/platform/private-storage");
const privateStorageTarget = resolve(root, "dist/platform/private-storage");
const privateStorageAssets = await readPrivateStorageAssets(privateStorageSource);
await mkdir(privateStorageTarget, { recursive: true });
for (const [name, content] of privateStorageAssets) {
  await writeFile(resolve(privateStorageTarget, name), content);
}

// Skills that ship with the release. They land inside dist/ so `files: dist/**/*`
// carries them into the npm package and electron-builder into the app payload;
// the daemon links them into the workspace on startup.
const bundledSkills = resolve(root, "dist/bundled-skills");
await rm(bundledSkills, { recursive: true, force: true });
await cp(resolve(root, "bundled-skills"), bundledSkills, { recursive: true });
