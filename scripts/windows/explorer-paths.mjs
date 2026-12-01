import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rename, rmdir, writeFile } from "node:fs/promises";
import { join, posix } from "node:path";

import ts from "typescript";

// Win32 MAX_PATH includes the terminator. Directory creation also needs room
// for an 8.3 filename. Budget against Explorer's default Downloads location.
const fileLimit = 259;
const directoryLimit = 247;
const knownPackages = new Map([
  ["@mistralai/mistralai", "2.2.6"],
  ["@smithy/core", "3.24.3"],
  ["@aws-sdk/core", "3.974.11"],
  ["@aws-sdk/nested-clients", "3.997.9"],
]);

export function downloadsPrefix(archiveStem) {
  // Bedrock's published tree has no exports map. Preserve its accessible deep
  // imports, with a 16-character account name budget for the longer overlay.
  const userName = "u".repeat(archiveStem.endsWith("-overlay") ? 16 : 20);
  return `C:/Users/${userName}/Downloads/${archiveStem}/`;
}

function fits(path, directory) {
  return path.length <= (directory ? directoryLimit : fileLimit);
}

export async function assertExplorerPaths(directory, archivePrefix) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = archivePrefix + entry.name;
    if (!fits(path, entry.isDirectory())) throw new Error(`Windows Explorer extraction path is too long: ${path}`);
    if (entry.isDirectory()) await assertExplorerPaths(join(directory, entry.name), `${path}/`);
  }
}

// The overlay adds a longer ZIP-relative prefix than the full archive. Edit
// only known packages in the staging tree and leave every package root in place.
export async function shortenDependencyPaths(app, locked, overlayAppPrefix) {
  let renamed = 0;
  for (const [path, dependency] of Object.entries(locked)) {
    const name = path.split("node_modules/").at(-1);
    if (!knownPackages.has(name) || knownPackages.get(name) !== dependency.version) continue;
    const directory = join(app, path);
    const manifest = join(directory, "package.json");
    let metadata;
    try {
      metadata = JSON.parse(await readFile(manifest, "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    if (metadata.name !== name || metadata.version !== dependency.version) throw new Error(`Unexpected package at ${path}`);
    renamed += await shortenPackage(directory, metadata, `${overlayAppPrefix}${path}/`);
  }
  return renamed;
}

async function packageFiles(directory, prefix = "") {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = prefix + entry.name;
    if (entry.isDirectory() && entry.name !== "node_modules") {
      files.push(...await packageFiles(join(directory, entry.name), `${path}/`));
    } else if (entry.isFile()) {
      files.push(path);
    }
  }
  return files;
}

function packageScope(path, files) {
  let directory = posix.dirname(path);
  while (!files.has(posix.join(directory, "package.json"))) directory = posix.dirname(directory);
  return directory;
}

function isScript(path) {
  return /\.[cm]?[jt]s$/.test(path);
}

function scriptSuffix(path) {
  return /\.d\.[cm]?ts$/.exec(path)?.[0] ?? posix.extname(path);
}

async function shortenPackage(directory, metadata, prefix) {
  const files = new Set(await packageFiles(directory));
  const names = new Set([...files].map((file) => file.toLowerCase()));
  const moves = new Map();
  for (const file of files) {
    if (fits(prefix + file, false) && fits(prefix + posix.dirname(file), true)) continue;
    if (!isScript(file) || !metadata.exports || typeof metadata.exports !== "object" || Array.isArray(metadata.exports) ||
        !Object.keys(metadata.exports).every((key) => key === "." || key.startsWith("./"))) {
      throw new Error(`No supported relocation for ${metadata.name}/${file}`);
    }
    const hash = createHash("sha256").update(file).digest("hex").slice(0, 12);
    const target = posix.join(packageScope(file, files), "_p", hash + scriptSuffix(file));
    if (names.has(target.toLowerCase()) || !fits(prefix + target, false) || !fits(prefix + posix.dirname(target), true)) {
      throw new Error(`Invalid compact path for ${metadata.name}/${file}`);
    }
    names.add(target.toLowerCase());
    moves.set(file, target);
  }
  if (moves.size === 0) return 0;

  const changes = new Map();
  for (const file of files) {
    if (!isScript(file)) continue;
    const source = await readFile(join(directory, file), "utf8");
    const rewritten = rewriteReferences(file, source, moves, files);
    if (rewritten !== source) changes.set(file, rewritten);
  }
  const parents = new Set();
  for (const [file, target] of moves) {
    await mkdir(join(directory, posix.dirname(target)), { recursive: true });
    await rename(join(directory, file), join(directory, target));
    for (let parent = posix.dirname(file); parent !== "."; parent = posix.dirname(parent)) parents.add(parent);
  }
  for (const [file, source] of changes) await writeFile(join(directory, moves.get(file) ?? file), source);
  for (const parent of [...parents].sort((a, b) => b.length - a.length)) {
    const path = join(directory, parent);
    if ((await readdir(path)).length === 0) await rmdir(path);
  }

  metadata.exports = remapExports(metadata.exports, moves);
  if (metadata.imports) metadata.imports = remapExports(metadata.imports, moves);
  for (const field of ["main", "module", "types", "typings"]) {
    if (typeof metadata[field] === "string") {
      const original = metadata[field];
      const explicit = original.startsWith("./");
      const moved = moves.get(explicit ? original.slice(2) : original);
      if (moved) metadata[field] = explicit ? `./${moved}` : moved;
    }
  }
  await writeFile(join(directory, "package.json"), JSON.stringify(metadata, null, 2) + "\n");
  return moves.size;
}

function rewriteReferences(file, source, moves, files) {
  const target = moves.get(file) ?? file;
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  if (ast.parseDiagnostics.length > 0) throw new Error(`Cannot parse Windows dependency source: ${file}`);
  const edits = [];
  function visit(node) {
    if (target !== file && (ts.isMetaProperty(node) || (ts.isIdentifier(node) && /^__(?:dirname|filename)$/.test(node.text)))) {
      throw new Error(`Cannot relocate a module with a directory-sensitive expression: ${file}`);
    }
    const ref = reference(node, file);
    const literal = ref?.literal;
    if (literal && (/^\.\.?(?:\/|$)/.test(literal.text) || (ref.fileUrl && !/^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(literal.text)))) {
      const separator = literal.text.search(/[?#]/u);
      const specifier = separator === -1 ? literal.text : literal.text.slice(0, separator);
      const suffix = separator === -1 ? "" : literal.text.slice(separator);
      const resolved = posix.normalize(posix.join(posix.dirname(file), specifier));
      const next = ref.fileUrl ? moves.get(resolved) ?? resolved : relocatedReference(file, resolved, files, moves);
      if (next !== resolved || target !== file) {
        const path = posix.relative(posix.dirname(target), next);
        const relative = path === ".." || path.startsWith("../") ? path : `./${path}`;
        const trailingSlash = specifier.endsWith("/") && !relative.endsWith("/") ? "/" : "";
        edits.push([literal.getStart(ast), literal.end, JSON.stringify(relative + trailingSlash + suffix)]);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  for (const [start, end, text] of edits.reverse()) source = source.slice(0, start) + text + source.slice(end);
  return source;
}

function relocatedReference(file, resolved, files, moves) {
  if (files.has(resolved)) return moves.get(resolved) ?? resolved;
  // Source-only SDK samples use .js in imports of sibling .ts files.
  if (file.endsWith(".ts") && resolved.endsWith(".js")) {
    const source = moves.get(resolved.slice(0, -3) + ".ts");
    if (source) return source.slice(0, -3) + ".js";
  }
  const extensions = [".js", ".json", ".node"];
  const path = extensions.map((extension) => resolved + extension).find((candidate) => files.has(candidate));
  if (path) return moves.get(path) ?? resolved;
  if (files.has(`${resolved}/package.json`)) {
    if ([...moves.keys()].some((candidate) => candidate.startsWith(`${resolved}/`))) {
      throw new Error(`Cannot verify a directory package reference in ${file}: ${resolved}`);
    }
    return resolved;
  }
  const index = extensions.map((extension) => `${resolved}/index${extension}`).find((candidate) => files.has(candidate));
  return moves.get(index) ?? resolved;
}

function reference(node, file) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return { literal: node.moduleSpecifier };
  if (ts.isExternalModuleReference(node)) return { literal: node.expression };
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) return { literal: node.argument.literal };
  const expression = (ts.isCallExpression(node) || ts.isNewExpression(node)) && node.expression;
  if (!expression) return undefined;
  const name = expression.getText();
  const literal = node.arguments?.[0];
  if (name === "URL" && ts.isNewExpression(node) && node.arguments?.[1]?.getText() === "import.meta.url") {
    if (literal && ts.isStringLiteralLike(literal)) return { literal, fileUrl: true };
    throw new Error(`Cannot verify a dynamic module URL in ${file}`);
  }
  if (!["import", "require", "require.resolve", "import.meta.resolve"].includes(name)) return undefined;
  if (literal && ts.isStringLiteralLike(literal)) return { literal };
  throw new Error(`Cannot verify a dynamic module specifier in ${file}`);
}

function remapTargets(value, moves, wildcard) {
  if (typeof value === "string") {
    const target = wildcard === undefined ? value : value.replaceAll("*", wildcard);
    const moved = target.startsWith("./") && moves.get(target.slice(2));
    return moved ? `./${moved}` : target;
  }
  if (Array.isArray(value)) return value.map((child) => remapTargets(child, moves, wildcard));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, remapTargets(child, moves, wildcard)]));
}

function matchPattern(pattern, path) {
  const star = pattern.indexOf("*");
  const start = pattern.slice(0, star);
  const end = pattern.slice(star + 1);
  if (star < 0 || !path.startsWith(start) || !path.endsWith(end) || path.length < start.length + end.length) return undefined;
  return path.slice(start.length, path.length - end.length);
}

function remapExports(exports, moves) {
  const result = remapTargets(exports, moves);
  const patterns = Object.keys(exports).filter((key) => key.includes("*"))
    .sort((a, b) => b.indexOf("*") - a.indexOf("*") || b.length - a.length);
  function aliases(key, value) {
    if (typeof value === "string") {
      for (const file of moves.keys()) {
        const match = matchPattern(value, `./${file}`);
        if (match === undefined) continue;
        const alias = key.replaceAll("*", match);
        if (Object.hasOwn(result, alias)) continue;
        const best = patterns.find((pattern) => matchPattern(pattern, alias) !== undefined);
        result[alias] = remapTargets(exports[best], moves, matchPattern(best, alias));
      }
    } else if (value && typeof value === "object") {
      for (const child of Object.values(value)) aliases(key, child);
    }
  }
  for (const key of patterns) aliases(key, exports[key]);
  return result;
}
