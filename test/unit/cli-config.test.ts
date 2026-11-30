import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

import { isEntrypoint, resolveInvokedName, runCli } from "../../src/cli/main.js";
import { LlmSettingsService } from "../../src/settings/llm-settings-service.js";
import { parseConfig } from "../../src/config/config.js";
import { psporePaths } from "../../src/storage/home.js";
import { PI_VERSION, PSPORE_VERSION } from "../../src/version.js";

test("CLI config supports the same provider presets and custom OpenAI settings as the GUI", async () => {
  const home = await mkdtemp(join(tmpdir(), "pspore-cli-config-"));
  try {
    const initial = await captureStdout(() => runCli(["--home", home, "config", "show"]));
    assert.match(initial, /Provider: deepseek/);
    assert.match(initial, /API key: not configured/);
    assert.match(initial, /Cookie: not configured/);

    await captureStdout(() => runCli(["--home", home, "config", "set", "openai", "gpt-5.6-terra", "low"]));
    const service = new LlmSettingsService(home, psporePaths(home));
    assert.deepEqual(await service.get(), {
      version: 1,
      provider: "openai",
      model: "gpt-5.6-terra",
      baseUrl: "",
      api: "provider-default",
      thinking: "low",
      customModel: false,
      permissionMode: "ask_risky",
      autoCompactionEnabled: true,
      autoCompactionTriggerTokens: 100_000,
      autoCompactionReserveTokens: 16_384,
      autoCompactionKeepRecentTokens: 20_000,
      hasApiKey: false,
      hasCookie: false,
      configPath: join(home, "config.json"),
      apiKeyPath: join(home, "credentials", "openai.api-key"),
      cookiePath: join(home, "credentials", "openai.cookie"),
      customHeaders: [],
      modelsPath: join(home, "state", "pi", "models.json"),
    });

    await captureStdout(() => runCli(["--home", home, "config", "compact", "off", "24576", "12288", "80000"]));
    const compact = await service.get();
    assert.equal(compact.autoCompactionEnabled, false);
    assert.equal(compact.autoCompactionTriggerTokens, 80_000);
    assert.equal(compact.autoCompactionReserveTokens, 24_576);
    assert.equal(compact.autoCompactionKeepRecentTokens, 12_288);

    await captureStdout(() => runCli([
      "--home",
      home,
      "config",
      "set",
      "custom-openai",
      "gateway-model",
      "https://gateway.example.com/v1",
      "responses",
      "off",
    ]));
    const custom = await service.get();
    assert.equal(custom.provider, "custom-openai");
    assert.equal(custom.model, "gateway-model");
    assert.equal(custom.api, "openai-responses");
    assert.equal(custom.customModel, true);
    const modelsSource = await readFile(join(home, "state", "pi", "models.json"), "utf8");
    assert.match(modelsSource, /gateway-model/);
    // config.json is authoritative: the endpoint override must round-trip there,
    // not only through the derived Pi catalog.
    const storedConfig = JSON.parse(await readFile(join(home, "config.json"), "utf8"));
    assert.equal(storedConfig.model.baseUrl, "https://gateway.example.com/v1");
    assert.equal(storedConfig.model.api, "openai-responses");
    assert.equal(storedConfig.model.customModel, true);
    assert.equal(storedConfig.model.apiKeyFile, join(home, "credentials", "custom-openai.api-key"));

    await assert.rejects(
      () => captureStdout(() => runCli(["--home", home, "config", "set", "anthropic"])),
      /deepseek, openai, or custom-openai/,
    );
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("CLI can bypass approvals and restore an asking policy", async () => {
  const home = await mkdtemp(join(tmpdir(), "pspore-cli-permissions-"));
  try {
    const initial = await captureStdout(() => runCli(["--home", home, "config", "show"]));
    assert.match(initial, /Permissions: ask_risky/);

    const bypassed = await captureStdout(() => runCli(["--home", home, "config", "permissions", "bypass"]));
    assert.match(bypassed, /Permissions: allow_all — bypass all approvals/);
    const configPath = join(home, "config.json");
    assert.equal(JSON.parse(await readFile(configPath, "utf8")).permissions.mode, "allow_all");

    await captureStdout(() => runCli(["--home", home, "config", "permissions", "ask_all"]));
    assert.equal(JSON.parse(await readFile(configPath, "utf8")).permissions.mode, "ask_all");
    // The model settings must survive a permission-only change.
    assert.equal(JSON.parse(await readFile(configPath, "utf8")).permissions.rules.length, 0);

    await assert.rejects(
      () => captureStdout(() => runCli(["--home", home, "config", "permissions", "yolo"])),
      /Permission mode must be one of/,
    );
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("CLI entrypoint recognizes the symlink created by npm", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pspore-cli-entrypoint-"));
  const target = fileURLToPath(import.meta.url);
  const link = join(directory, "pspore");
  try {
    await symlink(target, link);
    assert.equal(isEntrypoint(link, pathToFileURL(target).href), true);
    assert.equal(isEntrypoint(undefined, pathToFileURL(target).href), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("npm package installs both the package name and the short pspore command", async () => {
  const manifestPath = fileURLToPath(new URL("../../package.json", import.meta.url));
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
    name?: string;
    version?: string;
    bin?: Record<string, string>;
  };
  assert.equal(manifest.name, "p-spore");
  assert.equal(manifest.version, PSPORE_VERSION);
  // `npm install --global p-spore` must expose a command matching the package name.
  assert.equal(manifest.bin?.["p-spore"], "dist/cli/main.js");
  assert.deepEqual(manifest.bin, {
    pspore: "dist/cli/main.js",
    "p-spore": "dist/cli/main.js",
  });
});

test("a fresh home reports no configured model until settings are saved", async () => {
  const home = await mkdtemp(join(tmpdir(), "pspore-first-run-"));
  try {
    // The TUI always initializes the home before asking, so mirror that order here.
    await captureStdout(() => runCli(["--home", home, "init"]));
    const service = new LlmSettingsService(home, psporePaths(home));
    // Matches the daemon gate that answers prompts with model_not_configured.
    assert.equal(await service.isModelConfigured(), false);

    await captureStdout(() => runCli(["--home", home, "config", "set", "deepseek", "deepseek-v4-flash", "off"]));
    assert.equal(await service.isModelConfigured(), true);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("version aliases use the CLI entry point without loading the agent runtime or opening a home", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "pspore-cli-version-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const home = join(directory, "uninitialized home");
  const cli = fileURLToPath(new URL("../../src/cli/main.ts", import.meta.url));
  const hook = `data:text/javascript,${encodeURIComponent(`
    import { registerHooks } from "node:module";
    registerHooks({
      load(url, context, next) {
        if (url.includes("/node_modules/@earendil-works/") ||
            /\\/(?:daemon\\/daemon|ui\\/tui\\/tui-app)\\.(?:js|ts)$/.test(url)) {
          throw new Error("Version loaded a runtime module: " + url);
        }
        return next(url, context);
      },
    });
  `)}`;
  const invocation = ["--import", "tsx", "--import", hook, cli];
  const expected = `pSpore ${PSPORE_VERSION} (Pi ${PI_VERSION}, Node ${process.versions.node})\n`;
  for (const args of [
    ["--home", home, "version"],
    ["--version", `--home=${home}`],
    ["-v", "--home", home, "unused positional argument"],
  ]) {
    const result = await execFileAsync(process.execPath, [...invocation, ...args]);
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, "");
  }
  await assert.rejects(execFileAsync(process.execPath, [...invocation, "-v", "--home"]), {
    code: 1,
    stdout: "",
    stderr: "pSpore: --home requires a path\n",
  });
  await assert.rejects(access(home), { code: "ENOENT" });
});

// Importing the module cannot catch initialization-order faults that only surface when the
// file is executed directly, the way both npm bin symlinks execute it.
test("running the CLI as an entrypoint renders help without initialization errors", async () => {
  const home = await mkdtemp(join(tmpdir(), "pspore-help-"));
  try {
    // An unconfigured home leads with the setup pointer, then still prints the full help.
    const unconfigured = await runCliProcess(["--home", home, "--help"]);
    assert.equal(unconfigured.stderr, "");
    assert.match(unconfigured.stdout, /^No model is configured yet/);
    assert.match(unconfigured.stdout, /pspore setup/);
    assert.match(unconfigured.stdout, /Usage: pspore \[--home PATH\] <command>/);
    assert.match(unconfigured.stdout, /^\s*setup\s+Guided model setup/m);

    await captureStdout(() => runCli(["--home", home, "config", "set", "deepseek", "deepseek-v4-flash", "off"]));

    // Once configured the pointer disappears and help leads with the banner again.
    const configured = await runCliProcess(["--home", home, "--help"]);
    assert.equal(configured.stderr, "");
    assert.doesNotMatch(configured.stdout, /No model is configured yet/);
    assert.match(configured.stdout, /^pSpore \d+\.\d+\.\d+ — Linux local agent core/);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

async function runCliProcess(args: readonly string[]): Promise<{ stdout: string; stderr: string }> {
  const cli = fileURLToPath(new URL("../../src/cli/main.ts", import.meta.url));
  const tsx = fileURLToPath(new URL("../../node_modules/.bin/tsx", import.meta.url));
  return execFileAsync(tsx, [cli, ...args]);
}

test("help and hints echo back whichever bin alias was invoked", () => {
  assert.equal(resolveInvokedName("/usr/local/bin/p-spore"), "p-spore");
  assert.equal(resolveInvokedName("/usr/local/bin/pspore"), "pspore");
  assert.equal(resolveInvokedName("/opt/app/dist/cli/main.js"), "pspore");
  assert.equal(resolveInvokedName(undefined), "pspore");
});

async function captureStdout(run: () => Promise<number>): Promise<string> {
  const original = process.stdout.write;
  let output = "";
  process.stdout.write = ((chunk: string | Uint8Array) => {
    output += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    return true;
  }) as typeof process.stdout.write;
  try {
    assert.equal(await run(), 0);
    return output;
  } finally {
    process.stdout.write = original;
  }
}

test("CLI configures continuous indexing and keeps config.json daemon-readable", async () => {
  const home = await mkdtemp(join(tmpdir(), "pspore-cli-indexing-"));
  const documents = await mkdtemp(join(tmpdir(), "pspore-cli-docs-"));
  try {
    await captureStdout(() => runCli(["--home", home, "init"]));

    // Indexing is off with no directories until the user opts in: scanning a
    // home directory uninvited would be slow and presumptuous.
    const initial = await captureStdout(() => runCli(["--home", home, "config", "indexing", "show"]));
    assert.match(initial, /Indexing: off/);
    assert.match(initial, /Directories: none configured/);

    await captureStdout(() => runCli(["--home", home, "config", "indexing", "add", documents]));
    await captureStdout(() => runCli(["--home", home, "config", "indexing", "interval", "15"]));
    await captureStdout(() => runCli(["--home", home, "config", "indexing", "ext", "txt,md"]));
    const enabled = await captureStdout(() => runCli(["--home", home, "config", "indexing", "on"]));
    assert.match(enabled, /Indexing: on/);
    assert.match(enabled, /every 15 minutes/);
    assert.match(enabled, /txt, md/);
    assert.match(enabled, new RegExp(escapeRegex(documents)));

    // The daemon reads the file through parseConfig, so the edit must survive it.
    const stored = JSON.parse(await readFile(join(home, "config.json"), "utf8"));
    assert.deepEqual(parseConfig(stored, home).indexing, {
      enabled: true,
      directories: [documents],
      intervalMinutes: 15,
      extensions: ["txt", "md"],
    });

    // Adding the same directory twice must not duplicate it.
    await captureStdout(() => runCli(["--home", home, "config", "indexing", "add", documents]));
    const twice = JSON.parse(await readFile(join(home, "config.json"), "utf8"));
    assert.deepEqual(parseConfig(twice, home).indexing.directories, [documents]);

    const removed = await captureStdout(() => runCli(["--home", home, "config", "indexing", "remove", documents]));
    assert.match(removed, /Directories: none configured/);

    // A typo here would silently index nothing, so it is rejected up front.
    await assert.rejects(
      () => captureStdout(() => runCli(["--home", home, "config", "indexing", "add", join(documents, "missing")])),
      /Directory does not exist/,
    );
    await assert.rejects(
      () => captureStdout(() => runCli(["--home", home, "config", "indexing", "interval", "0"])),
      /between 1 and 10080/,
    );
    await assert.rejects(
      () => captureStdout(() => runCli(["--home", home, "config", "indexing", "bogus"])),
      /config indexing usage/,
    );
  } finally {
    await rm(home, { recursive: true, force: true });
    await rm(documents, { recursive: true, force: true });
  }
});

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
