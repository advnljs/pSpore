// Run with the extracted portable package's resources/node/node.exe.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { promises as fs } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

assert.equal(process.platform, "win32");
assert.equal(process.arch, "x64");
assert.equal(process.argv.length, 3, "Pass the extracted pSpore directory.");
const installation = await fs.realpath(process.argv[2]);
const embeddedNode = await fs.realpath(join(installation, "resources", "node", "node.exe"));
assert.equal((await fs.realpath(process.execPath)).toLowerCase(), embeddedNode.toLowerCase());
const app = join(installation, "resources", "app");
const pi = join(app, "node_modules", "@earendil-works", "pi-coding-agent");
const requireFrom = (root) => createRequire(join(root, "package.json"));
const load = async (path) => import(pathToFileURL(path).href);

async function checkPdf() {
  const { extractDocument } = await load(join(app, "dist", "documents", "extract.js"));
  const fixtures = join(import.meta.dirname, "fixtures");
  const readFile = fs.readFile;
  const assets = new Set();
  fs.readFile = async function (path, ...options) {
    const bytes = await readFile.call(this, path, ...options);
    const name = String(path).replaceAll("\\", "/").split("/pdfjs-dist/")[1];
    if (name?.startsWith("standard_fonts/") || name?.startsWith("cmaps/")) assets.add(name);
    return bytes;
  };
  try {
    // Synthetic Helvetica has no embedded font. The synthetic Type0 PDF has no
    // ToUnicode map and requires both Adobe-GB1-UCS2 and UniGB-UCS2-H.
    const samples = [
      ["portable-standard-font.pdf", "Portable standard font 589"],
      ["portable-chinese-cmap.pdf", "中文归档测试"],
    ];
    for (const [file, text] of samples) {
      const result = await extractDocument(join(fixtures, file));
      assert.equal(result.format, "pdf");
      assert.deepEqual(result.sections.map((section) => section.text), [text]);
    }
  } finally {
    fs.readFile = readFile;
  }
  for (const name of ["standard_fonts/LiberationSans-Regular.ttf", "cmaps/Adobe-GB1-UCS2.bcmap", "cmaps/UniGB-UCS2-H.bcmap"]) {
    assert.ok(assets.has(name), `The bundled PDF engine did not read ${name}`);
  }
  return [...assets].sort();
}

async function checkTypeBox(root) {
  const require = requireFrom(root);
  const manifest = JSON.parse(await fs.readFile(join(root, "node_modules", "typebox", "package.json"), "utf8"));
  const modules = new Map();
  for (const entry of Object.keys(manifest.exports)) {
    const name = entry === "." ? "typebox" : `typebox${entry.slice(1)}`;
    const exports = await load(require.resolve(name));
    assert.ok(Object.keys(exports).length, `${name} has no runtime exports`);
    modules.set(name, exports);
  }
  const { Type } = modules.get("typebox");
  const { Value } = modules.get("typebox/value");
  const { Compile } = modules.get("typebox/compile");
  const { Format } = modules.get("typebox/format");
  Format.Set("pspore-portable-test", (value) => value === "expected");
  const schema = Type.String({ format: "pspore-portable-test" });
  assert.ok(Value.Check(schema, "expected"));
  assert.ok(!Compile(schema).Check("wrong"));
  return modules.size;
}

async function checkSdkExports() {
  // Evaluate ESM and CommonJS exports with the bundled Node resolving from Pi.
  const script = `
    import assert from "node:assert/strict";
    import { createRequire } from "node:module";
    const require = createRequire(import.meta.url);
    const entries = {
      "@mistralai/mistralai": "Mistral",
      "@mistralai/mistralai/models/operations": "getChatCompletionFieldOptionsCountsV1ObservabilityChatCompletionFieldsFieldNameOptionsCountsPostRequestToJSON",
      "@smithy/core/config": "loadConfig",
      "@smithy/core/endpoints": "resolveEndpoint",
      "@aws-sdk/core/client": "getRecursionDetectionPlugin",
      "@aws-sdk/nested-clients/cognito-identity": "GetCredentialsForIdentityCommand",
    };
    for (const [specifier, member] of Object.entries(entries)) {
      assert.equal(typeof (await import(specifier))[member], "function", specifier + " ESM " + member);
      assert.equal(typeof require(specifier)[member], "function", specifier + " CommonJS " + member);
    }
    const operation = "@mistralai/mistralai/models/operations/getchatcompletionfieldoptionscountsv1observabilitychatcompletionfieldsfieldnameoptionscountspost";
    const explicit = operation + ".js";
    const member = entries["@mistralai/mistralai/models/operations"];
    const namespace = await import(explicit);
    assert.equal(typeof namespace[member], "function");
    assert.equal(namespace, await import(operation));
    assert.equal(import.meta.resolve(explicit), import.meta.resolve(operation));
    assert.equal(typeof require(explicit)[member], "function");
    assert.equal(require(explicit), require(operation));
    assert.equal(require.resolve(explicit), require.resolve(operation));
    console.log(JSON.stringify({ publicEntries: Object.keys(entries), mistralAliasesShareModule: true }));
  `;
  const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script], {
    cwd: pi, timeout: 20_000, windowsHide: true,
  });
  return JSON.parse(stdout);
}

async function checkProvider() {
  const require = requireFrom(pi);
  for (const dependency of ["@anthropic-ai/sdk", "@mistralai/mistralai"]) {
    assert.ok(Object.keys(await load(require.resolve(dependency))).length, `${dependency} has no runtime exports`);
  }
  const { default: OpenAI } = await load(require.resolve("openai"));
  const server = createServer((request, response) => {
    request.resume();
    if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(`data: ${JSON.stringify({ choices: [{ delta: { content: "本地模型流" } }] })}\n\ndata: [DONE]\n\n`);
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const baseURL = `http://127.0.0.1:${server.address().port}/v1`;
    const sdk = new OpenAI({ baseURL, apiKey: "loopback-fixture", maxRetries: 0, timeout: 10_000 });
    const stream = await sdk.chat.completions.create({ model: "portable-fixture", messages: [{ role: "user", content: "中文演示" }], stream: true });
    let reply = "";
    for await (const chunk of stream) reply += chunk.choices[0]?.delta?.content ?? "";
    assert.equal(reply, "本地模型流");
    return reply;
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
}

const canvas = requireFrom(app)("@napi-rs/canvas").createCanvas(3, 2);
assert.deepEqual([canvas.width, canvas.height], [3, 2]);
const clipboard = requireFrom(pi)("@mariozechner/clipboard");
for (const name of ["getText", "setText", "getImageBinary", "setImageBinary"]) {
  assert.equal(typeof clipboard[name], "function");
}
for (const root of [app, pi]) {
  const consoleMode = join(root, "node_modules", "@earendil-works", "pi-tui", "native", "win32", "prebuilds", "win32-x64", "win32-console-mode.node");
  assert.equal(typeof requireFrom(root)(consoleMode).enableVirtualTerminalInput, "function");
}

console.log(JSON.stringify({
  platform: process.platform,
  embeddedNode: process.version,
  pdfAssetsRead: await checkPdf(),
  typeBoxPublicExports: { app: await checkTypeBox(app), pi: await checkTypeBox(pi) },
  sdkExports: await checkSdkExports(),
  providerStreamingReply: await checkProvider(),
  loadedNative: ["canvas", "clipboard", "app TUI console", "Pi TUI console"],
}, null, 2));
