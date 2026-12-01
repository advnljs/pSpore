import { access, mkdir, readFile, readdir, rmdir, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { build } from "esbuild";

// These pinned SDKs publish compiled twins for their own TypeScript sources.
// Source-only files, including Pi's examples and other upstream package data,
// are outside this list.
const sourceLayouts = new Map([
  ["@anthropic-ai/sdk@0.91.1", { source: "src/", compiled: "" }],
  ["@mistralai/mistralai@2.2.6", { source: "src/", compiled: "esm/", condition: "source" }],
  ["ajv@8.20.0", { source: "lib/", compiled: "dist/" }],
  ["grok-mermaid@0.2.2", { source: "src/", compiled: "dist/" }],
  ["openai@6.26.0", { source: "src/", compiled: "" }],
  ["zod@3.25.76", { source: "src/", compiled: "", condition: "@zod/source" }],
  ["zod@4.4.3", { source: "src/", compiled: "", condition: "@zod/source" }],
]);

export async function optimizeAppDependencies(app, packages) {
  let removed = 0;
  let bundleFiles = 0;
  for (const [path, dependency] of Object.entries(packages)) {
    if (!path.startsWith("node_modules/")) continue;
    const directory = join(app, path);
    const manifest = join(directory, "package.json");
    let metadata;
    try {
      metadata = JSON.parse(await readFile(manifest, "utf8"));
    } catch (error) {
      // The target install and earlier platform filtering omit optional packages.
      if (error.code === "ENOENT") continue;
      throw error;
    }
    const layout = metadata.version === dependency.version
      ? sourceLayouts.get(`${metadata.name}@${metadata.version}`) : undefined;
    const typebox = metadata.name === "typebox" && metadata.version === "1.3.7";
    const legacyPdf = metadata.name === "pdfjs-dist" && metadata.version === "6.3.289" && metadata.main === "build/pdf.mjs";
    if (legacyPdf) {
      // The document extractor loads this entry and the worker adjacent to it.
      await access(join(directory, "legacy/build/pdf.mjs"));
      await access(join(directory, "legacy/build/pdf.worker.mjs"));
      metadata.main = "legacy/build/pdf.mjs";
    }
    const files = new Set();
    if (layout || typebox) await collectPackageFiles(directory, "", files);
    const redirected = layout?.condition && removeSourceCondition(metadata.exports, layout.condition, layout.source, files);
    const runtimeTargets = [
      ...targets([metadata.main, metadata.module, metadata.bin, metadata.browser]),
      ...targets([metadata.exports, metadata.imports], true),
    ];
    const result = typebox ? await bundleTypeBox(directory, metadata, files) : undefined;
    const bundled = new Set(result?.inputs ?? []);
    const outputs = new Set(result?.outputs ?? []);
    const drop = (path) => !outputs.has(path) && !matchesTarget(path, runtimeTargets) && (
      bundled.has(path) || /\.d\.[cm]?ts$/.test(path) || (layout && hasCompiledTwin(path, files, layout)) ||
      (legacyPdf && unusedPdfArtifact(path))
    );
    removed += (await prunePackage(directory, "", drop)).removed;
    if (redirected || legacyPdf) await writeFile(manifest, `${JSON.stringify(metadata, null, 2)}\n`);
    if (result) bundleFiles += result.outputs.filter((file) => !files.has(file)).length;
  }
  return { removed, bundleFiles };
}

function unusedPdfArtifact(path) {
  return /^(?:build|(?:legacy\/)?(?:image_decoders|web))\//.test(path) ||
    /^(?:legacy\/)?webpack\.mjs$/.test(path) ||
    /^legacy\/build\/pdf\.(?:sandbox(?:\.min)?|(?:worker\.)?min)\.mjs$/.test(path);
}

function removeSourceCondition(value, condition, source, files) {
  if (!value || typeof value !== "object") return false;
  let changed = false;
  if (typeof value[condition] === "string" && value[condition].startsWith(`./${source}`) &&
      hasCompiledTargets(value[condition], value.default === undefined ? [value.import, value.require] : [value.default], files)) {
    delete value[condition];
    changed = true;
  }
  for (const child of Object.values(value)) {
    if (removeSourceCondition(child, condition, source, files)) changed = true;
  }
  return changed;
}

function hasCompiledTargets(source, targets, files) {
  if (targets.some((path) => typeof path !== "string" || !path.startsWith("./") || !/\.[cm]?js$/.test(path))) return false;
  const pattern = source.slice(2);
  const star = pattern.indexOf("*");
  if (star === -1) return files.has(pattern) && targets.every((path) => files.has(path.slice(2)));
  const left = pattern.slice(0, star);
  const right = pattern.slice(star + 1);
  const sources = [...files].filter((file) => file.startsWith(left) && file.endsWith(right));
  return sources.length > 0 && sources.every((file) => {
    const name = file.slice(left.length, file.length - right.length);
    return targets.every((path) => files.has(path.slice(2).replaceAll("*", name)));
  });
}

function targets(value, ignoreTypeCondition = false) {
  if (typeof value === "string") return [value.replace(/^\.\//, "")];
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, child]) => (
    ignoreTypeCondition && key === "types" ? [] : targets(child, ignoreTypeCondition)
  ));
}

function matchesTarget(path, runtimeTargets) {
  return runtimeTargets.some((target) => {
    const star = target.indexOf("*");
    return star === -1 ? path === target : path.startsWith(target.slice(0, star)) && path.endsWith(target.slice(star + 1));
  });
}

function hasCompiledTwin(path, files, { source, compiled }) {
  if (!path.startsWith(source) || !/\.[cm]?tsx?$/.test(path)) return false;
  const stem = compiled + path.slice(source.length).replace(/\.[cm]?tsx?$/, "");
  return [".js", ".mjs", ".cjs"].some((extension) => files.has(stem + extension));
}

async function collectPackageFiles(directory, prefix, files) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = prefix + entry.name;
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules") await collectPackageFiles(join(directory, entry.name), `${path}/`, files);
    } else if (entry.isFile()) {
      files.add(path);
    }
  }
}

async function prunePackage(directory, prefix, drop) {
  let removed = 0;
  let remains = false;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = prefix + entry.name;
    const file = join(directory, entry.name);
    if (entry.isDirectory() && entry.name !== "node_modules") {
      const child = await prunePackage(file, `${path}/`, drop);
      removed += child.removed;
      remains ||= child.remains;
    } else if (entry.isFile() && drop(path) && !/(?:^|\/)(?:licen[sc]es?|notice|copying|copyright|patents|authors|third[-_ ]?party)(?:[._ /-]|$)/i.test(path)) {
      await unlink(file);
      removed++;
    } else {
      remains = true;
    }
  }
  if (prefix && removed > 0 && !remains) await rmdir(directory);
  else remains = true;
  return { removed, remains };
}

// Keep TypeBox's original public paths and build them together so the registry
// singleton stays shared. Only original modules recorded by esbuild as inputs
// can be removed; package metadata and non-code resources stay in place.
async function bundleTypeBox(directory, metadata, files) {
  const entries = Object.values(metadata.exports).map(entry => {
    if (typeof entry.import !== "string" || entry.import !== entry.default || !entry.import.startsWith("./build/") ||
        !entry.import.endsWith(".mjs") || !files.has(entry.import.slice(2))) {
      throw new Error(`Unsupported TypeBox ${metadata.version} export in the Windows bundle`);
    }
    return entry.import;
  });
  const result = await build({
    absWorkingDir: directory,
    entryPoints: entries,
    outbase: "build",
    outdir: "build",
    outExtension: { ".js": ".mjs" },
    chunkNames: "pspore-chunks/[name]-[hash]",
    platform: "node",
    target: "node24",
    format: "esm",
    splitting: true,
    bundle: true,
    keepNames: true,
    legalComments: "inline",
    write: false,
    metafile: true,
  });
  const inputs = Object.keys(result.metafile.inputs).map((file) => file.replaceAll("\\", "/"));
  if (inputs.some((file) => !file.startsWith("build/") || !file.endsWith(".mjs") || !files.has(file))) {
    throw new Error("Unexpected external build input in TypeBox's Windows bundle");
  }
  const outputs = Object.keys(result.metafile.outputs).map((file) => file.replaceAll("\\", "/"));
  if (!entries.every((entry) => outputs.includes(entry.slice(2)))) {
    throw new Error("A TypeBox export is missing from the Windows bundle");
  }
  for (const file of result.outputFiles) {
    await mkdir(dirname(file.path), { recursive: true });
    await writeFile(file.path, file.contents);
  }
  return { inputs, outputs };
}
