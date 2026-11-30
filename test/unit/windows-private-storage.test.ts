import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

import { initializePsporeHome, loadConfig } from "../../src/storage/home.js";

const nativeWindows = process.platform === "win32";
const runFile = promisify(execFile);

test("Windows initialization creates a private home and rejects shared configuration", {
  skip: !nativeWindows,
  timeout: 25_000,
}, async () => {
  const root = await mkdtemp(join(homedir(), "pspore-private-"));
  try {
    const home = join(root, "home 空间");
    const { paths } = await initializePsporeHome(home);
    assert.equal((await loadConfig(home)).version, 1);
    assert.equal(paths.socket, join(paths.run, "daemon.transport.json"));

    const icacls = join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "icacls.exe");
    await runFile(icacls, [paths.config, "/grant", "*S-1-1-0:(R)"], { windowsHide: true });
    await assert.rejects(loadConfig(home), /DACL permits access by another Windows account/);
    await assert.rejects(initializePsporeHome(home), /DACL permits access by another Windows account/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Windows initialization rejects a credential directory junction", {
  skip: !nativeWindows,
  timeout: 25_000,
}, async () => {
  const root = await mkdtemp(join(homedir(), "pspore-reparse-"));
  try {
    const home = join(root, "home");
    const { paths } = await initializePsporeHome(home);
    const redirected = join(root, "redirected");
    await mkdir(redirected);
    await rm(paths.credentials, { recursive: true });
    await symlink(redirected, paths.credentials, "junction");
    await assert.rejects(initializePsporeHome(home), /reparse point/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
