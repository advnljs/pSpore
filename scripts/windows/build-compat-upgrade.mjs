// Generate a self-contained command file that works without a PowerShell UI.
// The pinned Node runtime is verified by the CMD before any Node code runs.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { WINDOWS_DIAGNOSTIC_NODE_SHA256 } from "../../dist/shell/windows-protected-process-node.js";

const source = file => readFileSync(join(import.meta.dirname, file), "utf8").replaceAll("\r\n", "\n");

export function buildConsoleUpgrade() {
  // runtimes.json pins the download ZIP. certutil checks the unpacked executable.
  const launcher = source("compat-console.cmd").replace("__NODE_SHA256__", WINDOWS_DIAGNOSTIC_NODE_SHA256);
  assert.match(launcher, /^[\x00-\x7f]+$/);
  assert.ok(launcher.includes(WINDOWS_DIAGNOSTIC_NODE_SHA256));
  const updater = source("apply-overlay.mjs");
  const root = "runInstallation(import.meta.dirname, target,";
  assert.equal(updater.split(root).length, 2);
  const files = [
    updater.replace(root, "runInstallation(process.env.PSPORE_COMPAT_ROOT, target,"),
    source("overlay-layout.mjs"), source("compat-processes.mjs"), source("compat-idle.js"),
  ];
  return [launcher, ...files].join("\n@@PSPORE-FILE@@\n").replaceAll("\n", "\r\n");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3) throw new Error("Usage: node scripts/windows/build-compat-upgrade.mjs OUTPUT.cmd");
  writeFileSync(process.argv[2], buildConsoleUpgrade(), { flag: "wx" });
}
