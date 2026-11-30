import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { OnDemandService } from "../../src/service/on-demand-service.js";
import { initializePsporeHome } from "../../src/storage/home.js";

test("on-demand clients share a daemon and restart through its protocol", {
  skip: process.platform !== "linux" && process.platform !== "win32",
  timeout: 120_000,
}, async () => {
  const scratch = await mkdtemp(join(tmpdir(), "ps-ondemand-"));
  const home = join(scratch, "home");
  const { paths } = await initializePsporeHome(home);
  const spec = {
    executable: process.execPath,
    args: ["--import", import.meta.resolve("tsx"), fileURLToPath(new URL("../../src/cli/main.ts", import.meta.url)), "--home", home, "daemon"],
    workingDirectory: paths.workspace,
  };
  const manager = new OnDemandService(home, spec);
  const instance = async () => JSON.parse(await readFile(paths.endpoint, "utf8")).instanceId as string;
  try {
    assert.equal((await manager.status()).active, false);
    assert.equal((await manager.ensureRunning(spec)).active, true);
    const first = await instance();
    const other = new OnDemandService(home, spec);
    await other.ensureRunning(spec);
    assert.equal(await instance(), first);
    assert.match(await manager.logs(), /pSpore service process/);
    await manager.restart();
    assert.notEqual(await instance(), first);
    await manager.stop();
    assert.equal((await manager.status()).active, false);
    await manager.uninstall();
    assert.equal((await manager.status()).installed, false);
  } finally {
    await manager.stop();
    await rm(scratch, { recursive: true, force: true });
  }
});
