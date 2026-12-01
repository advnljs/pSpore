import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { optimizeAppDependencies } from "./app-dependencies.mjs";

async function fixture(t, name, version, metadata, files) {
  const app = await mkdtemp(join(tmpdir(), "pspore-app-deps-"));
  t.after(() => rm(app, { recursive: true, force: true }));
  const path = `node_modules/${name}`;
  const directory = join(app, path);
  for (const [entry, content] of Object.entries({ "package.json": JSON.stringify({ name, version, type: "module", ...metadata }), ...files })) {
    const file = join(directory, entry);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content);
  }
  return { directory, optimize: () => optimizeAppDependencies(app, { [path]: { version } }) };
}

test("retains runtime paths and notices while pruning declarations and proven compiled TypeScript twins", async (t) => {
  const { directory, optimize } = await fixture(t, "@mistralai/mistralai", "2.2.6", {
    exports: {
      ".": { source: "./src/index.ts", types: "./esm/index.d.ts", default: "./esm/index.js" },
      "./helpers/*": { source: "./src/helpers/*.ts", default: "./esm/helpers/*.js" },
      "./worker": "./src/worker.mts",
      "./literal": "./esm/literal.d.ts",
    },
  }, {
    "src/index.ts": "export const useful = 1;",
    "src/helpers/only-source.ts": "export const direct = 1;",
    "src/helpers/compiled.ts": "export const direct = 2;",
    "src/worker.mts": "export const worker = true;",
    "esm/index.js": "export const useful = 1;",
    "esm/index.d.ts": "export declare const useful: number;",
    "esm/literal.d.ts": "export {};",
    "esm/helpers/compiled.js": "export const direct = 2;",
    "licenses/vendor.d.ts": "Vendor license notice",
    "documents/cmap.bcmap": "PDF runtime data",
    "native/target.node": "native fixture data",
  });
  assert.deepEqual(await optimize(), { removed: 2, bundleFiles: 0 });
  for (const entry of ["src/index.ts", "esm/index.d.ts"]) {
    await assert.rejects(readFile(join(directory, entry)), { code: "ENOENT" });
  }
  for (const entry of ["src/helpers/only-source.ts", "src/helpers/compiled.ts", "src/worker.mts", "esm/literal.d.ts",
    "licenses/vendor.d.ts", "documents/cmap.bcmap", "native/target.node"]) {
    assert.ok((await readFile(join(directory, entry))).length);
  }
  const { exports } = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
  assert.equal(exports["."].source, undefined);
  assert.equal(exports["./helpers/*"].source, "./src/helpers/*.ts", "a source-only target keeps the source condition intact");
});

test("TypeBox bundles shared public entry points and removes only input modules it replaced", async (t) => {
  const { directory, optimize } = await fixture(t, "typebox", "1.3.7", {
    exports: {
      ".": { import: "./build/index.mjs", default: "./build/index.mjs" },
      "./registry": { import: "./build/registry/index.mjs", default: "./build/registry/index.mjs" },
    },
  }, {
    "build/index.mjs": "export { formats } from './internals/store.mjs';",
    "build/registry/index.mjs": "export { formats } from '../internals/store.mjs';",
    "build/internals/store.mjs": "export const formats = new Map();",
    "build/unbundled.worker.mjs": "// dynamically resolved resource",
    "LICENSE": "license remains",
  });
  assert.deepEqual(await optimize(), { removed: 1, bundleFiles: 1 });
  await assert.rejects(readFile(join(directory, "build/internals/store.mjs")), { code: "ENOENT" });
  assert.equal(await readFile(join(directory, "LICENSE"), "utf8"), "license remains");
  assert.equal(await readFile(join(directory, "build/unbundled.worker.mjs"), "utf8"), "// dynamically resolved resource");
  const [{ formats: root }, { formats: registry }] = await Promise.all(
    ["build/index.mjs", "build/registry/index.mjs"].map((entry) => import(pathToFileURL(join(directory, entry)).href)),
  );
  assert.equal(root, registry);
});

test("PDF.js keeps the legacy entry, worker, data and notices while trimming browser artifacts", async (t) => {
  const omitted = ["build/pdf.mjs", "build/pdf.worker.mjs", "legacy/build/pdf.min.mjs", "legacy/build/pdf.worker.min.mjs",
    "legacy/build/pdf.sandbox.mjs", "legacy/build/pdf.sandbox.min.mjs", "web/pdf_viewer.mjs", "legacy/web/pdf_viewer.mjs",
    "image_decoders/pdf.image_decoders.mjs", "legacy/image_decoders/pdf.image_decoders.mjs", "webpack.mjs", "legacy/webpack.mjs"];
  const retained = ["legacy/build/pdf.mjs", "legacy/build/pdf.worker.mjs", "cmaps/UniGB-UCS2-H.bcmap",
    "standard_fonts/FoxitSerif.pfb", "wasm/image.wasm", "iccs/sRGB.icc", "build/NOTICE", "standard_fonts/LICENSE_FOXIT"];
  const { directory, optimize } = await fixture(t, "pdfjs-dist", "6.3.289", { main: "build/pdf.mjs" },
    Object.fromEntries([...omitted, ...retained].map((path) => [path, path])));
  assert.deepEqual(await optimize(), { removed: omitted.length, bundleFiles: 0 });
  for (const path of omitted) await assert.rejects(readFile(join(directory, path)), { code: "ENOENT" });
  for (const path of retained) assert.equal(await readFile(join(directory, path), "utf8"), path);
  const { main } = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
  assert.equal(main, "legacy/build/pdf.mjs");
});
