import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { test } from "node:test";

import { contentText as piContentText, getOverflowPatterns, isContextOverflow, type AssistantMessage } from "@earendil-works/pi-ai";

import { CONTEXT_OVERFLOW_PATTERNS, contentText, isContextOverflowError } from "../../src/pi/pi-ai-helpers.js";

const root = join(import.meta.dirname, "..", "..");

function failed(errorMessage: string): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: "openai-completions",
    provider: "fixture",
    model: "fixture",
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "error",
    errorMessage,
    timestamp: 0,
  };
}

test("the copied overflow patterns match the installed pi-ai", () => {
  const describe = (patterns: readonly RegExp[]) => patterns.map(({ source, flags }) => `/${source}/${flags}`);
  assert.deepEqual(describe(CONTEXT_OVERFLOW_PATTERNS), describe(getOverflowPatterns()));
});

test("failed assistant messages are classified exactly as pi-ai does", () => {
  const errors = [
    "Requested token count exceeds the model's maximum context length of 8192 tokens",
    "prompt is too long: 213462 tokens > 200000 maximum",
    "Input length (265330) exceeds model's maximum context length (262144).",
    "413 (no body)",
    "ThrottlingException: Too many tokens, please wait before trying again.",
    "Throttling error: Too many tokens, please wait before trying again.",
    "429 rate limit reached for requests",
    "Too many requests",
    "Service unavailable: the context window exceeds limit",
    "connection reset by peer",
    "",
  ];
  for (const error of errors) {
    assert.equal(isContextOverflowError(failed(error)), isContextOverflow(failed(error)), error);
  }
  assert.equal(isContextOverflowError({ ...failed("prompt is too long"), stopReason: "stop" }), false);
});

test("content text joins text blocks as pi-ai does", () => {
  const content = [
    { type: "text" as const, text: "first" },
    { type: "thinking" as const, thinking: "hidden" },
    { type: "text" as const, text: "second" },
  ];
  for (const separator of [undefined, "", " | "]) {
    assert.equal(contentText(content, separator), piContentText(content, separator));
  }
  assert.equal(contentText("plain"), piContentText("plain"));
});

// pi-ai and other transitive packages may sit inside a dependency's own
// node_modules in production installs, so runtime code may import only
// packages that package.json declares as dependencies.
test("runtime imports in src name only Node built-ins, declared dependencies or Electron", async () => {
  const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as { dependencies: Record<string, string> };
  const allowed = new Set([...Object.keys(manifest.dependencies), "electron"]);
  const imports = /(?:^|\n)\s*(?:import|export)\s+(?!type\b)[^;]*?\sfrom\s+["']([^"'.][^"']*)["']|\bimport\(\s*["']([^"'.][^"']*)["']\s*\)|(?:^|\n)\s*import\s+["']([^"'.][^"']*)["']/g;
  const undeclared: string[] = [];
  const files: string[] = [];
  for (const entry of await readdir(join(root, "src"), { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith(".ts")) files.push(join(entry.parentPath, entry.name));
  }
  assert.ok(files.length > 100);
  for (const file of files) {
    const text = await readFile(file, "utf8");
    for (const match of text.matchAll(imports)) {
      const specifier = match[1] ?? match[2] ?? match[3];
      if (!specifier || specifier.startsWith("node:")) continue;
      const parts = specifier.split("/");
      const name = specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
      if (!allowed.has(name!)) undeclared.push(`${relative(root, file)}: ${specifier}`);
    }
  }
  assert.deepEqual(undeclared, []);
});
