import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

import { assertExplorerPaths, downloadsPrefix, shortenDependencyPaths } from "./explorer-paths.mjs";

const pi = "node_modules/@earendil-works/pi-coding-agent";
const sdk = "@mistralai/mistralai";
const installed = `${pi}/node_modules/${sdk}`;
const lock = { [installed]: { version: "2.2.6" } };
const prefix = `${downloadsPrefix("windows-x64-pspore-desktop-0.1.57-overlay")}upgrade/payload/resources/app/`;

async function fixture(t, files) {
  const app = await mkdtemp(join(tmpdir(), "pspore-explorer-"));
  t.after(() => rm(app, { recursive: true, force: true }));
  for (const [relative, text] of Object.entries(files)) {
    const file = join(app, relative);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, text);
  }
  return app;
}

test("Explorer path shortening preserves exports, relative references and one dependency instance", async (t) => {
  const legacy = `models/operations/${"very-long-operation".repeat(4)}`;
  const source = `packages/azure/src/models/${"very-long-source".repeat(5)}`;
  const app = await fixture(t, {
    [`${installed}/package.json`]: JSON.stringify({ name: sdk, version: "2.2.6", type: "module", exports: {
      ".": "./esm/index.js",
      "./*.js": { node: "./esm/*.js", default: "./other/*.js" },
      "./*": { node: "./esm/*.js", default: "./other/*.js" },
      "./exact": `./esm/${legacy}.js`,
      "./preserved": "./esm/sibling.js",
    } }),
    [`${installed}/esm/index.js`]: `export { identity, dependency, sibling } from "./${legacy}.js";`,
    [`${installed}/esm/${legacy}.js`]: 'export { default as dependency } from "shared-sdk"; export const identity = {}; export { sibling } from "../../sibling.js";',
    [`${installed}/esm/sibling.js`]: 'export const sibling = "preserved";',
    [`${installed}/other/${legacy}.js`]: 'export const other = "other condition";',
    [`${installed}/${source}.ts`]: 'export const source = true;',
    [`${installed}/packages/azure/src/models/index.ts`]: `export { source } from "./${source.split("/").at(-1)}.js";`,
    [`${pi}/node_modules/shared-sdk/package.json`]: '{"type":"module","exports":"./index.js"}',
    [`${pi}/node_modules/shared-sdk/index.js`]: 'export default {};',
    "node_modules/shared-sdk/package.json": '{"type":"module","exports":"./index.js"}',
    "node_modules/shared-sdk/index.js": 'export default { wrong: true };',
    [`${pi}/probe.mjs`]: `import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { identity, dependency, sibling } from "${sdk}";
import shared from "shared-sdk";
const a = await import("${sdk}/${legacy}");
const b = await import("${sdk}/${legacy}.js");
const c = await import("${sdk}/exact");
assert.equal(identity, a.identity);
assert.equal(dependency, shared);
assert.equal(a, b);
assert.equal(a, c);
assert.equal(sibling, "preserved");
const require = createRequire(import.meta.url);
assert.equal(require.resolve("${sdk}/${legacy}.js"), require.resolve("${sdk}/exact"));
console.log(require.resolve("${sdk}/exact"));`,
  });
  await assert.rejects(assertExplorerPaths(app, prefix), /too long/);
  assert.match((await promisify(execFile)(process.execPath, [join(app, pi, "probe.mjs")])).stdout, /very-long-operation/);

  assert.equal(await shortenDependencyPaths(app, lock, prefix), 3);
  await assertExplorerPaths(app, prefix);
  const result = await promisify(execFile)(process.execPath, [join(app, pi, "probe.mjs")]);
  assert.match(result.stdout, /[/\\]_p[/\\][a-f0-9]+\.js/);
  const manifest = JSON.parse(await readFile(join(app, installed, "package.json"), "utf8"));
  assert.match(manifest.exports[`./${legacy}.js`].default, /_p\/[a-f0-9]+\.js/);
  assert.equal(manifest.exports["./*"].node, "./esm/*.js");
  const sourceIndex = await readFile(join(app, installed, "packages/azure/src/models/index.ts"), "utf8");
  assert.match(sourceIndex, /\.\.\/.*_p\/[a-f0-9]+\.js/);
  assert.equal(await shortenDependencyPaths(app, lock, prefix), 0);
});

test("long directories count separately and unexpected dynamic references stop before relocation", async (t) => {
  const parent = "d".repeat(248 - `${prefix}${installed}/esm/`.length);
  const longFile = `esm/${parent}/x.js`;
  const app = await fixture(t, {
    [`${installed}/package.json`]: JSON.stringify({ name: sdk, version: "2.2.6", type: "module", exports: { ".": "./index.js" } }),
    [`${installed}/index.js`]: 'export async function load(name) { return import(name); }',
    [`${installed}/${longFile}`]: 'export const value = 1;',
  });
  await assert.rejects(shortenDependencyPaths(app, lock, prefix), /dynamic module specifier/);
  assert.deepEqual(await readdir(join(app, installed, "esm", parent)), ["x.js"]);
  await writeFile(join(app, installed, "index.js"), `export * from "./${longFile}";`);
  assert.equal(await shortenDependencyPaths(app, lock, prefix), 1);
  await assertExplorerPaths(app, prefix);
  await assert.rejects(readdir(join(app, installed, "esm", parent)), { code: "ENOENT" });
});

test("shortening follows omitted Node extensions and indexes and keeps network URLs and declaration kinds", async (t) => {
  const leaf = `lib/${"long-require-target-".repeat(5)}`;
  const directory = `lib/${"d".repeat(248 - `${prefix}${installed}/lib/`.length)}`;
  const declaration = `lib/${"long-declaration-target-".repeat(5)}.d.mts`;
  const app = await fixture(t, {
    [`${installed}/package.json`]: JSON.stringify({ name: sdk, version: "2.2.6", type: "commonjs", exports: {
      ".": { types: `./${declaration}`, default: "./main.cjs" },
    } }),
    [`${installed}/${leaf}.js`]: 'module.exports = "file";',
    [`${installed}/${directory}/index.js`]: 'module.exports = "index";',
    [`${installed}/${declaration}`]: 'export declare const value: number;',
    [`${installed}/main.cjs`]: `module.exports = [require("./${leaf}"), require("./${directory}")];`,
    [`${installed}/urls.mjs`]: `export const moduleUrl = new URL("./${leaf}.js?one=1#two", import.meta.url);
export const networkUrl = new URL("./${leaf}.js", "https://example.invalid/");`,
    [`${pi}/probe.mjs`]: `import assert from "node:assert/strict";
import results from "${sdk}";
import { moduleUrl, networkUrl } from "./node_modules/${sdk}/urls.mjs";
assert.deepEqual(results, ["file", "index"]);
assert.ok(moduleUrl.pathname.includes("/_p/") && moduleUrl.pathname.endsWith(".js"));
assert.equal(moduleUrl.search + moduleUrl.hash, "?one=1#two");
assert.equal(networkUrl.href, "https://example.invalid/${leaf}.js");`,
  });
  assert.equal(await shortenDependencyPaths(app, lock, prefix), 3);
  await assertExplorerPaths(app, prefix);
  await promisify(execFile)(process.execPath, [join(app, pi, "probe.mjs")]);
  const manifest = JSON.parse(await readFile(join(app, installed, "package.json"), "utf8"));
  assert.match(manifest.exports["."].types, /_p\/[a-f0-9]+\.d\.mts$/);
  assert.match(await readFile(join(app, installed, manifest.exports["."].types), "utf8"), /declare/);
});

test("a different locked release is left intact and cannot escape the archive budget check", async (t) => {
  const app = await fixture(t, {
    [`${installed}/package.json`]: JSON.stringify({ name: sdk, version: "3.0.0", exports: { ".": "./index.js" } }),
    [`${installed}/${"unsupported-long-name-".repeat(6)}.js`]: "// file",
  });
  assert.equal(await shortenDependencyPaths(app, { [installed]: { version: "3.0.0" } }, prefix), 0);
  await assert.rejects(assertExplorerPaths(app, prefix), /too long/);
});
