import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";

import { prepareWindowsPrivateHome } from "../../src/platform/windows-private-storage.js";
import { acquireDaemonLock, DaemonAlreadyRunningError, type DaemonLock } from "../../src/storage/daemon-lock.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true })));
});

describe("daemon lock", () => {
  test("uses PID plus process start identity and releases only its own lock", async () => {
    const root = await lockDirectory("pspore-lock-");
    const path = join(root, "daemon.lock");
    const lock = await acquireDaemonLock(path);
    const record = JSON.parse(await readFile(path, "utf8")) as { instanceId: string };
    assert.equal(record.instanceId, lock.instanceId);
    await assert.rejects(acquireDaemonLock(path), /already running/);
    await lock.release();
    await assert.rejects(readFile(path), /ENOENT/);
  });

  test("recovers a stale or malformed lock", async () => {
    const root = await lockDirectory("pspore-stale-lock-");
    const path = join(root, "daemon.lock");
    await writeFile(path, "not-json", { mode: 0o600 });
    const lock = await acquireDaemonLock(path);
    assert.ok(lock.instanceId);
    await lock.release();
  });

  test("Windows concurrent starts acquire exactly one guard and release only their own metadata", {
    skip: process.platform !== "win32",
    timeout: 25_000,
  }, async () => {
    const root = await lockDirectory("pspore-concurrent-");
    const path = join(root, "daemon.lock");
    const attempts = await Promise.allSettled(Array.from({ length: 4 }, () => acquireDaemonLock(path)));
    const locks = attempts.flatMap((attempt) => attempt.status === "fulfilled" ? [attempt.value] : []);
    try {
      assert.equal(locks.length, 1);
      for (const attempt of attempts) {
        if (attempt.status === "rejected") assert.ok(attempt.reason instanceof DaemonAlreadyRunningError);
      }
      const replacement = JSON.stringify({ version: 1, pid: process.pid, instanceId: "another-owner" });
      await writeFile(path, replacement, "utf8");
      await locks[0]?.release();
      assert.equal(await readFile(path, "utf8"), replacement);
      const next = await acquireDaemonLock(path);
      await next.release();
    } finally {
      await Promise.all(locks.map((lock) => lock.release()));
    }
  });

  test("Windows recovers after the previous daemon process crashes", {
    skip: process.platform !== "win32",
    timeout: 25_000,
  }, async () => {
    const root = await lockDirectory("pspore-guard-crash-");
    const path = join(root, "daemon.lock");
    const moduleUrl = new URL("../../src/storage/daemon-lock.ts", import.meta.url);
    const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
      const { acquireDaemonLock } = await import(${JSON.stringify(moduleUrl.href)});
      await acquireDaemonLock(process.argv[1]);
      process.stdout.write("ready");
    `, path], { stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
    const exited = once(child, "exit");
    let acquired: DaemonLock | undefined;
    try {
      await Promise.race([
        once(child.stdout, "data"),
        exited.then(() => { throw new Error("Daemon lock owner exited before readiness"); }),
      ]);
      await assert.rejects(acquireDaemonLock(path), DaemonAlreadyRunningError);
      child.kill();
      await exited;
      assert.ok(await readFile(path, "utf8"));
      acquired = await acquireDaemonLock(path);
      assert.ok(acquired.instanceId);
    } finally {
      child.kill();
      await exited;
      await acquired?.release();
    }
  });
});

async function lockDirectory(prefix: string): Promise<string> {
  if (process.platform === "win32") {
    const root = join(homedir(), `${prefix}${randomUUID()}`);
    roots.push(root);
    await prepareWindowsPrivateHome(root);
    return root;
  }
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}
