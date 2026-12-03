import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { release, tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const version = "0.1.66";
const commit = "d2ab0bdd52d0cb44941a68aa58b82ac0c0096cd1";
const expectedSha = "f8a9fca4fca1efe85b248be17fe2989d891a05bd0205e09a1ce1d8c73a16ab30";
const [archiveArg, evidenceArg] = process.argv.slice(2);
assert.ok(archiveArg && evidenceArg);
assert.equal(process.platform, "win32");
assert.equal(process.arch, "x64");
const archive = await realpath(archiveArg);
const evidence = resolve(evidenceArg);
const actualSha = digest(await readFile(archive));
assert.equal(actualSha, expectedSha);

const scratch = await realpath(await mkdtemp(join(tmpdir(), "pspore-npm-")));
const prefix = join(scratch, "prefix");
const cache = join(scratch, "cache");
const home = join(scratch, "home");
const cwd = join(scratch, "outside");
const temp = join(scratch, "temp");
const userConfig = join(scratch, "user.npmrc");
const globalConfig = join(scratch, "global.npmrc");
const windows = process.env.SystemRoot;
assert.ok(windows);
const system = join(windows, "System32");
const cmd = join(system, "cmd.exe");
const node = await realpath(process.execPath);
const npmEntry = join(dirname(node), "node_modules", "npm", "bin", "npm-cli.js");
const env = Object.fromEntries(["APPDATA", "LOCALAPPDATA", "USERPROFILE", "USERNAME", "USERDOMAIN", "SystemDrive"]
  .flatMap((key) => process.env[key] === undefined ? [] : [[key, process.env[key]]]));
Object.assign(env, { SystemRoot: windows, windir: windows, ComSpec: cmd, PATHEXT: ".COM;.EXE;.BAT;.CMD",
  Path: [prefix, dirname(node), system, windows, join(system, "WindowsPowerShell", "v1.0")].join(";"),
  TEMP: temp, TMP: temp, PI_OFFLINE: "1", NPM_CONFIG_USERCONFIG: userConfig, NPM_CONFIG_GLOBALCONFIG: globalConfig,
  NPM_CONFIG_REGISTRY: "https://registry.npmjs.org/" });

const report = { commit, version, archiveSha256: actualSha, validation: "failed",
  windowsBuild: release(), arch: process.arch, nodeVersion: process.version, commands: {}, steps: [] };
let started = false;
let failure;
let fixtureError;
const firstPrompt = "QA_WINDOWS_NPM_FIRST";
const secondPrompt = "QA_WINDOWS_NPM_RESUMED";
const answer = (prompt) => "QA_REPLY_" + prompt;
const requests = [];
const fixture = createServer(async (req, res) => {
  try {
    if (req.method === "GET" && req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: [{ id: "qa-windows-npm" }] }));
      return;
    }
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/v1/chat/completions");
    const pieces = [];
    for await (const piece of req) pieces.push(piece);
    const body = JSON.parse(Buffer.concat(pieces).toString("utf8"));
    assert.equal(body.model, "qa-windows-npm");
    const chat = body.messages.filter((item) => item.role === "user" || item.role === "assistant")
      .map(({role, content}) => [role, typeof content === "string" ? content : content.map((item) => item.text ?? "").join("")]);
    const index = requests.length;
    assert.ok(index < 2);
    const prompt = index ? secondPrompt : firstPrompt;
    assert.deepEqual(chat, index ? [["user", firstPrompt], ["assistant", answer(firstPrompt)], ["user", secondPrompt]] : [["user", firstPrompt]]);
    requests.push(chat.length);
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const [delta, finish_reason] of [[{ role: "assistant", content: answer(prompt) }, null], [{}, "stop"]]) {
      res.write("data: " + JSON.stringify({ id: "qa-windows-npm-" + index, object: "chat.completion.chunk", created: 1,
        model: "qa-windows-npm", choices: [{ index: 0, delta, finish_reason }] }) + "\n\n");
    }
    res.end("data: [DONE]\n\n");
  } catch (error) {
    fixtureError = error.message;
    res.end();
  }
});

async function run(label, executable, args, {expectedExit = 0, extra, verbatim = false, input, timeout = 80_000} = {}) {
  const before = performance.now();
  const invocation = exec(executable, args, { cwd, env: { ...env, ...extra }, timeout, windowsHide: true,
    windowsVerbatimArguments: verbatim, maxBuffer: 1024 * 1024 });
  invocation.child.stdin?.on("error", () => {});
  invocation.child.stdin?.end(input);
  const result = await invocation.then(
    ({stdout, stderr}) => ({code: 0, stdout, stderr}),
    (error) => ({code: error.code, stdout: error.stdout ?? "", stderr: error.stderr ?? ""}),
  );
  report.steps.push({ label, exitCode: result.code, elapsedMs: Math.round(performance.now() - before) });
  if (result.code !== expectedExit) {
    throw new Error(label + " exited with " + result.code + ": " + result.stderr.trim().slice(-1000));
  }
  return result.stdout.trim();
}

function cli(alias, args, options = {}) {
  assert.ok(alias === "p-spore" || alias === "pspore");
  assert.ok(args.every((arg) => !/["%!&|<>^\r\n]/u.test(arg)));
  const command = '""%PSPORE_TEST_SHIM%" --home "%PSPORE_TEST_HOME%" ' + args.map((arg) => '"' + arg + '"').join(" ") + '"';
  return run(alias + " " + args.slice(0, 2).join(" "), cmd, ["/d", "/s", "/c", command], {
    ...options, verbatim: true, extra: { PSPORE_TEST_SHIM: join(prefix, alias + ".cmd"), PSPORE_TEST_HOME: home },
  });
}
function instance(status) {
  assert.match(status, /^Daemon: ready\r?$/mu);
  const id = /^Instance: (\S+)\r?$/mu.exec(status)?.[1];
  assert.ok(id && id !== "unknown");
  return id;
}
function active(status, value) {
  assert.match(status, new RegExp("^Active: " + (value ? "yes" : "no") + "\\r?$", "mu"));
  assert.match(status, /^Enabled: no\r?$/mu);
  assert.match(status, /^Boot without login: no\r?$/mu);
  assert.match(status, /^Unit: .*on-demand\.service\r?$/mu);
}
async function transcript(id) {
  const catalog = JSON.parse(await readFile(join(home, "state", "session-catalog.json"), "utf8"));
  const item = catalog.sessions.find((entry) => entry.id === id);
  assert.ok(item);
  const path = await realpath(item.sessionFile);
  const inside = relative(home, path);
  assert.ok(inside && !inside.startsWith("..") && !isAbsolute(inside), "Transcript must be inside the synthetic home.");
  return readFile(path);
}

try {
  await Promise.all([prefix, cache, cwd, temp].map((path) => mkdir(path)));
  await Promise.all([userConfig, globalConfig].map((path) => writeFile(path, "", {flag: "wx"})));
  const groups = await run("read local token integrity", join(system, "whoami.exe"), ["/groups", "/fo", "csv", "/nh"]);
  const rid = /"S-1-16-(\d+)"/u.exec(groups)?.[1];
  assert.ok(rid, "Windows integrity SID missing");
  report.tokenIntegritySid = "S-1-16-" + rid;
  report.npmVersion = await run("npm version", node, [npmEntry, "--version"]);
  await run("install frozen tarball into an empty prefix and cache", node, [npmEntry, "install", "--global", "--prefix", prefix, "--cache", cache,
    "--ignore-scripts", "--no-audit", "--no-fund", "--no-update-notifier", archive], { timeout: 240_000 });
  const pkgDir = join(prefix, "node_modules", "p-spore");
  const pkg = JSON.parse(await readFile(join(pkgDir, "package.json"), "utf8"));
  assert.equal(pkg.version, version);
  assert.deepEqual(pkg.bin, {pspore: "dist/cli/main.js", "p-spore": "dist/cli/main.js"});
  const extracted = join(scratch, "expected");
  await mkdir(extracted);
  await run("extract the verified package for installed-byte checks", join(system, "tar.exe"), ["-xf", archive, "-C", extracted]);
  async function compare(folder = "") {
    let count = 0;
    for (const entry of await readdir(join(extracted, "package", folder), {withFileTypes: true})) {
      const name = join(folder, entry.name);
      if (entry.isDirectory()) count += await compare(name);
      else {
        assert.ok(entry.isFile());
        assert.equal(digest(await readFile(join(pkgDir, name))), digest(await readFile(join(extracted, "package", name))), name);
        count++;
      }
    }
    return count;
  }
  report.installedArchiveFiles = await compare();
  assert.equal(report.installedArchiveFiles, 704);
  for (const alias of ["p-spore", "pspore"]) {
    const shim = join(prefix, alias + ".cmd");
    assert.match(await readFile(shim, "utf8"), /node_modules[\\/]p-spore[\\/]dist[\\/]cli[\\/]main\.js/iu);
    const located = await run("resolve isolated " + alias + " shim", join(system, "where.exe"), [alias + ".cmd"]);
    assert.equal(located.toLowerCase(), shim.toLowerCase());
    report.commands[alias] = await cli(alias, ["version"]);
    assert.match(report.commands[alias], /^pSpore 0\.1\.66\b/u);
  }
  await new Promise((success, reject) => fixture.listen(0, "127.0.0.1", success).once("error", reject));
  assert.equal(fixture.address().address, "127.0.0.1");
  await cli("p-spore", ["config", "set", "custom-openai", "qa-windows-npm", "http://127.0.0.1:" + fixture.address().port + "/v1", "chat", "off"]);
  await cli("pspore", ["config", "key"], { input: "synthetic-qa-placeholder\n" });
  started = true;
  active(await cli("pspore", ["service", "start"]), true);
  const first = instance(await cli("p-spore", ["status"]));
  const title = "Windows frozen npm QA";
  const session = (await cli("p-spore", ["session", "new", title])).split("\t")[0];
  assert.match(session, /^session-[a-f0-9-]+$/u);
  assert.equal(await cli("pspore", ["prompt", "--session", session, firstPrompt]), answer(firstPrompt), fixtureError);
  const saved = await transcript(session);
  assert.ok(saved.includes(Buffer.from(answer(firstPrompt))));
  active(await cli("p-spore", ["service", "restart"]), true);
  const second = instance(await cli("pspore", ["status"]));
  assert.notEqual(second, first);
  const sessions = JSON.parse(await cli("pspore", ["sessions"]));
  assert.ok(sessions.some((item) => item.id === session && item.title === title));
  assert.deepEqual(await transcript(session), saved);
  assert.equal(await cli("p-spore", ["prompt", "--session", session, secondPrompt]), answer(secondPrompt), fixtureError);
  assert.deepEqual(requests, [1, 3]);
  const finished = await transcript(session);
  assert.ok(finished.includes(Buffer.from(answer(secondPrompt))));
  assert.deepEqual(finished.subarray(0, saved.length), saved);
  report.daemon = { started: true, restartChangedInstance: true, sessionIdRetained: true,
    transcriptBytesUnchangedAtRestart: true, retainedHistorySeenByLoopbackModel: true,
    originalTranscriptSha256: digest(saved), persistedTranscriptSha256: digest(finished),
    loopbackRequestMessageCounts: requests, registeredLogonTask: false };
  report.validation = "passed";
} catch (error) {
  failure = error;
} finally {
  try {
    if (started) {
      active(await cli("pspore", ["service", "stop"]), false);
      await assert.rejects(readFile(join(home, "run", "endpoint.json")), { code: "ENOENT" });
      report.agentStopped = true;
    }
  } catch (error) {
    report.agentStopped = false;
    failure ??= error;
  }
  fixture.closeAllConnections();
  fixture.close();
  try {
    await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    report.scratchRemoved = true;
  } catch (error) {
    report.scratchRemoved = false;
    failure ??= error;
  }
  if (failure) {
    report.validation = "failed";
    report.failure = failure.message;
  }
  await mkdir(dirname(evidence), { recursive: true });
  await writeFile(evidence, JSON.stringify(report, null, 2) + "\n");
  process.stdout.write(JSON.stringify(report) + "\n");
}
if (failure) process.exitCode = 1;
