import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders, type RequestListener } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";

import type { LlmSettingsUpdate } from "../../src/settings/llm-settings.js";
import { LlmSettingsService } from "../../src/settings/llm-settings-service.js";
import { createPsporeModelRuntime } from "../../src/settings/managed-model-credentials.js";
import { initializePsporeHome } from "../../src/storage/home.js";
import { finishCompletion, textChunk } from "../fixtures/article-api.js";

const apiKey = "synthetic-catalog-key";
const cookie = "session=synthetic-catalog-cookie";
const requestHeader = "synthetic-catalog-route";
const baseSettings = {
  thinking: "off", customModel: false, permissionMode: "ask_risky", clearApiKey: false, clearCookie: false,
} as const;

async function settingsFixture(t: TestContext) {
  const offline = process.env["PI_OFFLINE"];
  delete process.env["PI_OFFLINE"];
  t.after(() => {
    if (offline === undefined) delete process.env["PI_OFFLINE"];
    else process.env["PI_OFFLINE"] = offline;
  });
  const home = await mkdtemp(join(tmpdir(), "pspore-model-discovery-"));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 3 }));
  const { paths } = await initializePsporeHome(home);
  return { paths, service: new LlmSettingsService(home, paths) };
}

async function listen(t: TestContext, handler: RequestListener): Promise<string> {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve, reject) => {
    server.closeAllConnections();
    server.close(error => error ? reject(error) : resolve());
  }));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return `http://127.0.0.1:${address.port}`;
}

test("an OpenAI preset model absent from the SDK is verified at the provider endpoint and saved for offline reuse", async t => {
  const { paths, service } = await settingsFixture(t);
  const update = {
    ...baseSettings, provider: "openai", model: "gpt-6-luna", api: "provider-default", baseUrl: "", apiKey,
  } satisfies LlmSettingsUpdate;
  const modelList = t.mock.method(globalThis, "fetch", async (...[url, init]: Parameters<typeof fetch>) => {
    assert.equal(String(url), "https://api.openai.com/v1/models");
    assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${apiKey}`);
    assert.equal(init?.redirect, "manual");
    return Response.json({ data: [{ id: update.model }] });
  });

  await service.get();
  assert.equal(modelList.mock.callCount(), 0);
  const saved = await service.save(update);
  assert.equal(modelList.mock.callCount(), 1);
  assert.equal(saved.customModel, false);
  assert.equal(saved.api, "provider-default");
  assert.equal(saved.baseUrl, "");
  const runtime = await createPsporeModelRuntime(paths.agentDir, paths.credentials);
  const model = runtime.getModel(update.provider, update.model);
  assert.ok(model);
  assert.equal(model.api, "openai-responses");
  assert.equal(model.baseUrl, "https://api.openai.com/v1");
  const text = "verified preset uses Responses";
  const result = await runtime.completeSimple(model, { messages: [{ role: "user", content: "Hello", timestamp: 0 }] }, {
    fetch: async (url, request) => {
      assert.equal(String(url), "https://api.openai.com/v1/responses");
      assert.equal(new Headers(request?.headers).get("authorization"), `Bearer ${apiKey}`);
      assert.equal(JSON.parse(String(request?.body)).model, update.model);
      const events = [
        { type: "response.output_item.done", output_index: 0,
          item: { id: "msg-fixture", type: "message", content: [{ type: "output_text", text }] } },
        { type: "response.completed", response: { id: "resp-fixture", status: "completed" } },
      ];
      return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(""), {
        headers: { "Content-Type": "text/event-stream" },
      });
    },
  });
  assert.equal(result.stopReason, "stop", result.errorMessage);
  assert.equal(result.content[0]?.type === "text" && result.content[0].text, text);
  assert.doesNotMatch(await readFile(saved.modelsPath, "utf8"), new RegExp(apiKey));
  assert.doesNotMatch(await readFile(saved.configPath, "utf8"), new RegExp(apiKey));

  const offline = process.env["PI_OFFLINE"];
  process.env["PI_OFFLINE"] = "1";
  try {
    await service.save({ ...update, thinking: "low" });
    await service.save({ ...update, model: "gpt-5.6-terra" });
    await assert.rejects(service.save({ ...update, model: "unknown-offline-model" }), /offline mode is enabled/);
  } finally {
    if (offline === undefined) delete process.env["PI_OFFLINE"];
    else process.env["PI_OFFLINE"] = offline;
  }
  assert.equal(modelList.mock.callCount(), 1);
});

test("an OpenAI-compatible endpoint lists and runs the same model and receives only its own credentials", async t => {
  const { paths, service } = await settingsFixture(t);
  const modelId = "route-gated-model";
  const requests: Array<{ url: string | undefined; method: string | undefined; headers: IncomingHttpHeaders }> = [];
  let requestedModel: unknown;
  const baseUrl = await listen(t, (request, response) => {
    requests.push({ url: request.url, method: request.method, headers: request.headers });
    if (request.url === "/fixture/v1/models") {
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ data: [{ id: modelId }] }));
      return;
    }
    assert.equal(request.url, "/fixture/v1/chat/completions");
    let payload = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => { payload += chunk; });
    request.on("end", () => {
      requestedModel = JSON.parse(payload).model;
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      textChunk(response, "catalog model works");
      finishCompletion(response);
    });
  });
  const fetchLoopback = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (...[input, init]: Parameters<typeof fetch>) => {
    const url = new URL(input instanceof Request ? input.url : input);
    assert.equal(url.origin, baseUrl);
    return fetchLoopback(input, init);
  });
  const update = {
    ...baseSettings, provider: "custom-openai", model: modelId,
    api: "openai-completions", baseUrl: `${baseUrl}/fixture/v1/`,
  } satisfies LlmSettingsUpdate;

  const saved = await service.save({ ...update, customModel: true, apiKey, cookie,
    customHeaders: [{ name: "X-Route", value: requestHeader }] });
  assert.equal(requests.length, 0);
  await service.save(update);
  await service.save({ ...update, thinking: "low" });

  const otherBaseUrl = await listen(t, (request, response) => {
    requests.push({ url: request.url, method: request.method, headers: request.headers });
    response.writeHead(404).end();
  });
  await assert.rejects(service.save({ ...update, baseUrl: otherBaseUrl }), /replace or clear the stored credentials/);
  assert.equal((await service.get()).baseUrl, update.baseUrl);

  const runtime = await createPsporeModelRuntime(paths.agentDir, paths.credentials);
  const model = runtime.getModel(update.provider, modelId);
  assert.ok(model);
  assert.equal(model.baseUrl, update.baseUrl);
  assert.equal(model.api, update.api);
  const result = await runtime.completeSimple(model, { messages: [{ role: "user", content: "Hello", timestamp: 0 }] }, {
    signal: AbortSignal.timeout(8_000),
  });
  assert.equal(result.stopReason, "stop", result.errorMessage);
  assert.equal(result.content[0]?.type === "text" && result.content[0].text, "catalog model works");
  assert.equal(requestedModel, modelId);
  assert.deepEqual(requests.map(request => [request.method, request.url]), [
    ["GET", "/fixture/v1/models"], ["POST", "/fixture/v1/chat/completions"],
  ]);
  for (const request of requests) {
    assert.equal(request.headers.authorization, `Bearer ${apiKey}`);
    assert.equal(request.headers.cookie, cookie);
    assert.equal(request.headers["x-route"], requestHeader);
  }
  for (const value of [apiKey, cookie, requestHeader]) {
    assert.ok(!(await readFile(saved.modelsPath, "utf8")).includes(value));
  }
});

test("failed, redirected or mismatched model lists leave settings and credentials untouched", async t => {
  const { paths, service } = await settingsFixture(t);
  const update = {
    ...baseSettings, provider: "custom-openai", model: "wanted-model", api: "openai-responses",
    baseUrl: "http://127.0.0.1:1/v1", apiKey,
  } satisfies LlmSettingsUpdate;
  const originalConfig = await readFile(paths.config, "utf8");
  let nextResponse: Response | undefined;
  t.mock.method(globalThis, "fetch", async (url: Parameters<typeof fetch>[0]) => {
    assert.equal(String(url), `${update.baseUrl}/models`);
    if (nextResponse) return nextResponse;
    throw new Error(`Network details: ${apiKey}`);
  });
  const expectFailure = async (reason: RegExp) => {
    await assert.rejects(service.save(update), error => {
      assert.ok(error instanceof Error);
      assert.match(error.message, reason);
      assert.ok(!error.message.includes(apiKey));
      return true;
    });
    assert.equal(await readFile(paths.config, "utf8"), originalConfig);
    await assert.rejects(readFile(join(paths.agentDir, "models.json")), { code: "ENOENT" });
    await assert.rejects(readFile(join(paths.credentials, "custom-openai.api-key")), { code: "ENOENT" });
  };
  await expectFailure(/could not be reached/);
  for (const status of [401, 404]) {
    nextResponse = new Response(apiKey, { status });
    await expectFailure(new RegExp(`HTTP ${status}`));
  }
  nextResponse = Response.redirect("http://127.0.0.1:2/capture");
  await expectFailure(/redirected/);
  nextResponse = Response.json({ data: [{ id: "wanted-model-other" }] });
  await expectFailure(/does not contain custom-openai\/wanted-model/);
  nextResponse = Response.json({ data: "wanted-model" });
  await expectFailure(/invalid model list/);
});
