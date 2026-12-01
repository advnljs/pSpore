import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import type { ModelValidation } from "../../src/settings/llm-model-validation.js";
import { createProcessModelValidator } from "../../src/settings/llm-model-validator-process.js";
import { LlmSettingsService } from "../../src/settings/llm-settings-service.js";
import { initializePsporeHome } from "../../src/storage/home.js";

interface Receipt {
  id: number;
  model: string;
  pid: number;
}

const testLoader = new URL("../fixtures/model-validator-ipc.mjs", import.meta.url).href;

async function fixture(t: TestContext, timing?: Parameters<typeof createProcessModelValidator>[1]) {
  const root = await mkdtemp(join(process.platform === "win32" ? homedir() : tmpdir(), ".pspore-validator-test-"));
  const log = join(root, "received.jsonl");
  const release = join(root, "release");
  const validator = createProcessModelValidator({
    executable: process.execPath,
    environment: {
      NODE_OPTIONS: `--import=${testLoader}`, PSPORE_TEST_VALIDATION_LOG: log, PSPORE_TEST_VALIDATION_RELEASE: release,
    },
  }, timing);
  t.after(async () => {
    await validator.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  async function receipts(): Promise<Receipt[]> {
    try {
      return (await readFile(log, "utf8")).trim().split("\n").map(line => JSON.parse(line) as Receipt);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
      throw error;
    }
  }
  const input: ModelValidation = {
    authPath: join(root, "auth.json"), modelsPath: join(root, "models.json"),
    provider: "custom-openai", model: "fixture-ok",
  };
  async function waitForReceipts(count: number): Promise<void> {
    const until = performance.now() + 9_000;
    while ((await receipts()).length < count && performance.now() < until) await delay(10);
    assert.equal((await receipts()).length, count);
  }
  return { root, validator, receipts, waitForReceipts, input, release };
}

test("expired idle validator is replaced before sending in the same turn", async (t) => {
  const idleMs = 30_000;
  let clock = 0;
  const { validator, receipts, input } = await fixture(t, { idleMs, idleClock: () => clock });
  await validator.validate(input);
  clock = idleMs - 1;
  await validator.validate(input);
  clock += idleMs;
  // Advance the idle clock without dispatching the real timer or IPC events.
  await validator.validate(input);
  const received = await receipts();
  assert.deepEqual(received.map(row => row.id), [1, 2, 3]);
  assert.equal(received[0]?.pid, received[1]?.pid);
  assert.notEqual(received[1]?.pid, received[2]?.pid);
});

test("a delayed success does not extend the validator's reuse deadline", async (t) => {
  const idleMs = 30_000;
  let clock = 0;
  const { validator, receipts, waitForReceipts, input, release } = await fixture(t, { idleMs, idleClock: () => clock });
  await validator.validate(input);
  clock += 10;
  const delayed = validator.validate({ ...input, model: "fixture-delayed" });
  await waitForReceipts(2);
  clock += idleMs;
  await writeFile(release, "");
  await delayed;
  await validator.validate(input);
  const received = await receipts();
  assert.deepEqual(received.map(row => row.id), [1, 2, 3]);
  assert.equal(received[0]?.pid, received[1]?.pid);
  assert.notEqual(received[1]?.pid, received[2]?.pid);
});

test("a helper exit after receiving a validation reports the failure without replaying it", async (t) => {
  const { validator, receipts, input } = await fixture(t);
  await assert.rejects(validator.validate({ ...input, model: "fixture-crash" }), /before confirming validation/);
  assert.deepEqual((await receipts()).map(row => row.model), ["fixture-crash"]);
  await validator.validate(input);
  const received = await receipts();
  assert.deepEqual(received.map(row => row.id), [1, 2]);
  assert.notEqual(received[0]?.pid, received[1]?.pid);
});

test("an SDK catalog miss is returned as a normal result and the helper remains reusable", async (t) => {
  const { validator, receipts, input } = await fixture(t);
  assert.equal(await validator.validate({ ...input, model: "fixture-missing" }), false);
  assert.equal(await validator.validate(input), true);
  const received = await receipts();
  assert.equal(received[0]?.pid, received[1]?.pid);
});

for (const reason of ["timeout", "close"] as const) {
  test(`${reason} during model validation leaves settings and credentials untouched`, async (t) => {
    const { root, validator, receipts, waitForReceipts } = await fixture(t, { validationMs: reason === "timeout" ? 4_000 : 10_000 });
    const home = join(root, "home");
    const { paths } = await initializePsporeHome(home);
    const original = await readFile(paths.config, "utf8");
    const settings = new LlmSettingsService(home, paths, process.platform, validator.validate);
    const error = reason === "timeout" ? "Model validation timed out" : "Model validator closed";
    const saved = assert.rejects(settings.save({
      provider: "custom-openai", model: "fixture-wait",
      baseUrl: "http://127.0.0.1:1/v1", api: "openai-completions",
      customModel: true, thinking: "low", permissionMode: "ask_risky",
      apiKey: "synthetic-value", clearApiKey: false, clearCookie: false,
    }), { message: error });

    if (reason === "close") {
      await waitForReceipts(1);
      await validator.close();
    }

    await saved;
    assert.equal((await receipts()).length, 1);
    assert.equal(await readFile(paths.config, "utf8"), original);
    await assert.rejects(readFile(join(paths.agentDir, "models.json")), { code: "ENOENT" });
    await assert.rejects(readFile(join(paths.credentials, "custom-openai.api-key")), { code: "ENOENT" });
    assert.equal((await readdir(paths.agentDir)).some(name => name.startsWith(".settings-validate-")), false);
  });
}
