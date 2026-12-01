import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { LlmSettingsService } from "../../src/settings/llm-settings-service.js";
import { createPsporeModelRuntime } from "../../src/settings/managed-model-credentials.js";
import { initializePsporeHome } from "../../src/storage/home.js";
import { finishCompletion, textChunk } from "../fixtures/article-api.js";

const SAMPLE_KEY = "!fixture-key-${MISSING_FIXTURE_VAR}-$$";
const SAMPLE_COOKIE = "!fixture-cookie=$MISSING_FIXTURE_VAR";
const SAMPLE_HEADER = "!fixture-header-$!-$$";
const modelSettings = {
  provider: "custom-openai",
  model: "article-fixture",
  api: "openai-completions",
  thinking: "off",
  permissionMode: "ask_risky",
  customModel: true,
  clearApiKey: false,
  clearCookie: false,
} as const;

test("Windows managed credentials stay on disk as references and reach the actual SDK request literally", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "pSpore Windows 凭据 ' "));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 3 }));
  const { paths } = await initializePsporeHome(home);
  const requests: IncomingHttpHeaders[] = [];
  const server = createServer((request, response) => {
    requests.push(request.headers);
    request.resume();
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    textChunk(response, "received");
    finishCompletion(response);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const address = server.address();
  assert.ok(address && typeof address === "object");

  const settings = new LlmSettingsService(home, paths, "win32");
  const stored = await settings.save({
    ...modelSettings,
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    apiKey: SAMPLE_KEY,
    cookie: SAMPLE_COOKIE,
    customHeaders: [{ name: "X-Fixture-Token", value: SAMPLE_HEADER }],
  });
  const modelsSource = await readFile(stored.modelsPath, "utf8");
  const configSource = await readFile(stored.configPath, "utf8");
  for (const value of [SAMPLE_KEY, SAMPLE_COOKIE, SAMPLE_HEADER]) {
    assert.ok(!modelsSource.includes(value));
    assert.ok(!configSource.includes(value));
  }
  assert.doesNotMatch(modelsSource, /!cat/);
  assert.match(modelsSource, /\$\{PSPORE_MANAGED_CREDENTIAL\}:custom-openai\.api-key/);
  assert.equal(stored.hasApiKey, true);
  assert.equal(stored.hasCookie, true);
  assert.deepEqual(stored.customHeaders.map(({ name, hasValue }) => ({ name, hasValue })), [
    { name: "X-Fixture-Token", hasValue: true },
  ]);

  const runtime = await createPsporeModelRuntime(paths.agentDir, paths.credentials, "win32");
  const model = runtime.getModel(modelSettings.provider, modelSettings.model);
  assert.ok(model);
  const auth = await runtime.getAuth(model);
  assert.equal(auth?.auth.apiKey, SAMPLE_KEY);
  assert.equal(auth?.auth.headers?.["Cookie"], SAMPLE_COOKIE);
  assert.equal(auth?.auth.headers?.["X-Fixture-Token"], SAMPLE_HEADER);

  const result = await runtime.completeSimple(model, { messages: [{ role: "user", content: "Hello", timestamp: 0 }] }, {
    signal: AbortSignal.timeout(8_000),
  });
  assert.equal(result.stopReason, "stop", result.errorMessage);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.authorization, `Bearer ${SAMPLE_KEY}`);
  assert.equal(requests[0]?.cookie, SAMPLE_COOKIE);
  assert.equal(requests[0]?.["x-fixture-token"], SAMPLE_HEADER);
});

test("Windows resolves existing managed cat references and migrates them on save without reentering credentials", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "pSpore upgrade ' "));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 3 }));
  const { paths } = await initializePsporeHome(home);
  const legacy = new LlmSettingsService(home, paths, "linux");
  const update = { ...modelSettings, baseUrl: "http://127.0.0.1:50123/v1" };
  const stored = await legacy.save({
    ...update,
    apiKey: SAMPLE_KEY,
    cookie: SAMPLE_COOKIE,
    customHeaders: [{ name: "X-Fixture-Token", value: SAMPLE_HEADER }],
  });
  const legacySource = await readFile(stored.modelsPath, "utf8");
  assert.match(legacySource, /!cat/);
  await writeFile(stored.modelsPath, `// Pi-compatible model catalog\n${legacySource.trimEnd().slice(0, -1)},\n}\n`);

  const runtime = await createPsporeModelRuntime(paths.agentDir, paths.credentials, "win32");
  const auth = await runtime.getAuth(modelSettings.provider);
  assert.equal(auth?.auth.apiKey, SAMPLE_KEY);
  assert.equal(auth?.auth.headers?.["Cookie"], SAMPLE_COOKIE);
  assert.equal(auth?.auth.headers?.["X-Fixture-Token"], SAMPLE_HEADER);

  await writeFile(stored.modelsPath, legacySource);
  const settings = new LlmSettingsService(home, paths, "win32");
  await settings.save(update);
  assert.doesNotMatch(await readFile(stored.modelsPath, "utf8"), /!cat/);
  await settings.save({
    ...update,
    provider: "deepseek",
    model: "deepseek-v4-flash",
    api: "provider-default",
    customModel: false,
    baseUrl: "",
    apiKey: SAMPLE_KEY,
  });
  const builtIn = await createPsporeModelRuntime(paths.agentDir, paths.credentials, "win32");
  assert.equal((await builtIn.getAuth("deepseek"))?.auth.apiKey, SAMPLE_KEY);
  assert.equal((await builtIn.getAuth("custom-openai"))?.auth.headers?.["X-Fixture-Token"], SAMPLE_HEADER);

  await unlink(stored.apiKeyPath);
  await settings.save(update);
  assert.equal((await settings.get()).hasApiKey, false);

  const absent = await createPsporeModelRuntime(paths.agentDir, paths.credentials, "win32");
  assert.equal(await absent.checkAuth(modelSettings.provider), undefined);
  await mkdir(stored.apiKeyPath);
  await assert.rejects(
    createPsporeModelRuntime(paths.agentDir, paths.credentials, "win32"),
    /Managed credential must be a regular file/,
  );
});
