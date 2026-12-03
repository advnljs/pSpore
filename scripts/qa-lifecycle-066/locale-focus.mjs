import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as pause } from "node:timers/promises";
import { promisify } from "node:util";
import { desktop, waitFor } from "./desktop.mjs";

const run = promisify(execFile);
const [bundle, evidence] = process.argv.slice(2).map(value => resolve(value));
const scratch = await mkdtemp("/tmp/p66focus.");
const home = join(scratch, "home"), binary = join(bundle, "pspore-desktop");
const distribution = join(bundle, "resources/app.asar/dist");
const entry = join(distribution, "cli/main.js");
const endpointPath = join(home, "run/endpoint.json");
const witnessText = join(scratch, "external-readback.txt");
const model = "qa-066-keyboard-focus";
const seed = { prompt: "QA initialize main before the focus test", reply: "QA main remained independent." };
const samples = [
  { prefix: "QA focus first ", old: "old", suffix: " tail one", replacement: "native-a", reply: "QA first native selection replaced and received." },
  { prefix: "QA focus second ", old: "erase", suffix: " tail two", replacement: "native-b", reply: "QA second native selection replaced and received." },
];
const expected = sample => sample.prefix + sample.replacement + sample.suffix;
const responses = new Map([[seed.prompt, seed.reply], ...samples.map(sample => [expected(sample), sample.reply])]);
const actualModel = [], nativeTimeline = [];
const report = { result: "fail", stage: "configuration", baseVersion: "0.1.66", candidateCommit: "0a2a7cfb83af45db71a3cfd00d2aafb6f14971d1", actualModel, nativeTimeline, directions: [],
  environment: "Ubuntu 24.04 x64, official 0.1.66 Electron and Agent with one candidate ASAR member, 1920x1080 Xvfb/Openbox",
  inputMethod: "X11 pointer and keys, including selection and Return. Behavioral verdict comes from actual input text and model receipts.",
  baselineRun: "https://github.com/advnljs/pSpore/actions/runs/47109848941" };
let app, witness, monitor, backend, modelError;
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const text = value => typeof value === "string" ? value : (value ?? []).map(item => item.text ?? "").join("");
const provider = createServer((request, response) => {
  void (async () => {
    if (request.method === "GET" && request.url === "/v1/models") {
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: [{ id: model }] }));
      return;
    }
    assert.equal(request.method, "POST");
    assert.equal(request.url, "/v1/chat/completions");
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks));
    assert.equal(payload.model, model);
    assert.equal(payload.stream, true);
    const users = payload.messages.filter(item => item.role === "user").map(item => text(item.content));
    const latest = users.at(-1);
    actualModel.push({ latest, users, receivedAt: new Date().toISOString() });
    const reply = responses.get(latest);
    assert.ok(reply, "Unexpected test input reached the model");
    assert.equal(actualModel.filter(item => item.latest === latest).length, 1, "Duplicate model execution");
    response.writeHead(200, { "content-type": "text/event-stream" });
    const emit = (delta, finish_reason) => response.write("data: " + JSON.stringify({
      id: "chatcmpl-qa-066-focus-" + actualModel.length, object: "chat.completion.chunk", created: 1, model,
      choices: [{ index: 0, delta, finish_reason }],
    }) + "\n\n");
    emit({ role: "assistant", content: reply }, null);
    emit({}, "stop");
    response.end("data: [DONE]\n\n");
  })().catch(error => {
    modelError ??= error;
    if (!response.headersSent) response.writeHead(400);
    response.end();
  });
});

async function command(program, args) { return (await run(program, args, { timeout: 8000 })).stdout.trim(); }
async function cli(args, stdin) {
  const invocation = run(binary, [entry, "--home", home, ...args], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", PI_OFFLINE: "1" }, cwd: scratch, timeout: 45_000,
  });
  invocation.child.stdin.end(stdin);
  return (await invocation).stdout.trim();
}
const focus = id => command("xdotool", ["windowactivate", "--sync", id]);
const focused = () => command("xdotool", ["getactivewindow"]);
const key = (...keys) => command("xdotool", ["key", "--clearmodifiers", ...keys]);
const type = value => command("xdotool", ["type", "--clearmodifiers", "--delay", "12", "--", value]);
const photo = name => command("scrot", ["--overwrite", join(evidence, name + ".png")]);
const state = () => app.query(`(() => {
  const composer = document.getElementById('composer-input');
  const session = document.querySelector('.session-item.selected strong');
  return { language: document.documentElement.lang, ready: document.documentElement.dataset.ready === 'true',
    selected: session?.firstChild?.textContent, draft: composer?.value, visible: composer && getComputedStyle(composer).visibility === 'visible',
    start: composer?.selectionStart, end: composer?.selectionEnd,
    renderInitAt: window.__qaLocaleReadyAt ?? null, navigationAt: performance.timeOrigin };
})()`);
const contains = value => app.query(`document.body.innerText.includes(${JSON.stringify(value)})`);
const settled = () => app.query("document.querySelector('.session-item.selected')?.classList.contains('idle')");
const otherLanguage = initial => initial === "en" ? "zh-CN" : "en";
async function writeSelect(prefix, selection, suffix) {
  await app.click("#composer-input");
  await type(prefix + selection + suffix);
  await key("Home");
  await key("--repeat", String(prefix.length), "Right");
  await key("--repeat", String(selection.length), "shift+Right");
  const before = await state();
  assert.equal(before.draft, prefix + selection + suffix);
  assert.deepEqual([before.start, before.end], [prefix.length, prefix.length + selection.length]);
  assert.equal(await focused(), app.window);
  return before;
}
async function switched(before, selected) {
  const restored = await waitFor(async () => {
    const value = await state();
    return value.language === otherLanguage(before.language) && value.ready && value.visible ? value : false;
  }, "ready language " + otherLanguage(before.language));
  assert.equal(restored.selected, selected);
  assert.equal(restored.draft, before.draft);
  assert.deepEqual([restored.start, restored.end], [before.start, before.end]);
  return restored;
}
async function transcript(id) {
  const catalog = JSON.parse(await readFile(join(home, "state/session-catalog.json"), "utf8"));
  const row = catalog.sessions.find(item => item.id === id);
  const within = relative(home, row.sessionFile);
  assert.ok(within && !within.startsWith(".."));
  return readFile(row.sessionFile);
}
async function languagePoint() {
  const button = await app.query(`(() => {
    const r = document.getElementById('language-toggle').getBoundingClientRect();
    return {x: r.x + r.width / 2, y: r.y + r.height / 2};
  })()`);
  const geometry = await command("xwininfo", ["-id", "0x" + Number(app.window).toString(16)]);
  const x = Number(/Absolute upper-left X:\s*(-?\d+)/.exec(geometry)?.[1]);
  const y = Number(/Absolute upper-left Y:\s*(-?\d+)/.exec(geometry)?.[1]);
  assert.ok(Number.isInteger(x) && Number.isInteger(y));
  return { x: Math.round(x + button.x), y: Math.round(y + button.y) };
}

try {
  const candidateBytes = await readFile(join(distribution, "desktop/renderer/renderer.js"));
  report.runtimeRendererSha256 = sha(candidateBytes);
  assert.equal(report.runtimeRendererSha256, "3f2a7a71ac80384289b037345c343e10a1b79242f0d1656929d97d83c8c05925");
  report.cliVersion = await cli(["version"]);
  assert.match(report.cliVersion, /^pSpore 0\.1\.66\b/);
  await new Promise((yes, no) => provider.listen(0, "127.0.0.1", yes).once("error", no));
  await cli(["init"]);
  await cli(["config", "set", "custom-openai", model, "http://127.0.0.1:" + provider.address().port + "/v1", "chat", "off"]);
  await cli(["config", "key"], "local-synthetic-focus-only\n");
  await cli(["service", "start"]);
  assert.match(await cli(["service", "status"]), /^Active: yes$/m);
  backend = JSON.parse(await readFile(endpointPath, "utf8"));
  assert.equal(backend.state, "ready");
  assert.equal(await cli(["prompt", "--session", "main", seed.prompt]), seed.reply);
  const mainBefore = await transcript("main");
  app = await desktop(binary, home, scratch, evidence, { maximize: true, nativeInput: true });
  report.dimensions = await app.query("({ desktop: [screen.width, screen.height], browserContent: [innerWidth, innerHeight] })");
  assert.deepEqual(report.dimensions.desktop, [1920, 1080]);
  await app.call("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
    const observation = new MutationObserver(() => {
      if (document.documentElement?.dataset.ready === 'true') {
        window.__qaLocaleReadyAt = Date.now();
        observation.disconnect();
      }
    });
    observation.observe(document, {attributes: true, subtree: true, childList: true, attributeFilter: ['data-ready']});
  })()` });
  const [side] = (await cli(["session", "new", "Synthetic native focus side"])).split(/\s+/);
  assert.match(side, /^session-[a-f0-9-]+$/);
  const sideLabel = `session…${side.slice(-5)}`;
  await app.click(".session-item:not(.selected)");
  await waitFor(async () => (await state()).selected === sideLabel, "side conversation selected");

  for (const [i, sample] of samples.entries()) {
    report.stage = "native-selection-replacement-direction-" + (i + 1);
    const before = await writeSelect(sample.prefix, sample.old, sample.suffix);
    await photo(`0${i * 3 + 1}-original-selection`);
    await app.click("#language-toggle");
    const restored = await switched(before, sideLabel);
    // Let transient entry animation complete, as in the public baseline.
    await pause(950);
    assert.equal(await focused(), app.window);
    await type(sample.replacement);
    const typed = await state();
    assert.equal(typed.draft, expected(sample));
    assert.equal(typed.selected, sideLabel);
    await photo(`0${i * 3 + 2}-native-replacement-without-clicking-composer`);
    await key("Return");
    await waitFor(() => contains(sample.reply), "reply to native Return in original conversation");
    await waitFor(async () => await settled() && (await state()).draft === "", "same conversation settled and composer empty");
    assert.equal(actualModel.filter(item => item.latest === expected(sample)).length, 1);
    assert.equal((await state()).selected, sideLabel);
    await pause(700);
    await photo(`0${i * 3 + 3}-native-return-submitted-once`);
    report.directions.push({ before, restored, typed, reply: sample.reply, modelExecutions: 1 });
  }

  report.stage = "keep-external-window-focused-through-language-reload";
  witness = spawn("xterm", ["-fa", "DejaVu Sans Mono", "-fs", "12", "-geometry", "55x9+140+140", "-title", "QA locale focus witness",
    "-e", "bash", fileURLToPath(new URL("./locale-witness.sh", import.meta.url)), witnessText], { stdio: "ignore" });
  const witnessId = await waitFor(async () => (await command("xdotool", ["search", "--onlyvisible", "--name", "^QA locale focus witness$"])).split("\n")[0], "native external window");
  await focus(app.window);
  const beforeExternal = await writeSelect("QA external ", "keep", " draft");
  monitor = spawn("stdbuf", ["-oL", "xprop", "-root", "-spy", "_NET_ACTIVE_WINDOW"], { stdio: ["ignore", "pipe", "ignore"] });
  const lines = createInterface({ input: monitor.stdout });
  lines.on("line", line => {
    const last = /window id # (0x[0-9a-f]+)$/i.exec(line)?.[1];
    if (last) nativeTimeline.push({ window: String(Number(last)), at: Date.now() });
  });
  await waitFor(() => nativeTimeline.some(item => item.window === app.window), "X11 window manager focus observer attached");
  const button = await languagePoint();
  const gestureAt = Date.now();
  await command("xdotool", ["mousemove", String(button.x), String(button.y), "click", "1", "windowactivate", "--sync", witnessId]);
  const restoredExternal = await switched(beforeExternal, sideLabel);
  const externalFirst = nativeTimeline.find(item => item.window === witnessId && item.at >= gestureAt);
  assert.ok(externalFirst, "External focus event observed around language change");
  assert.ok(restoredExternal.renderInitAt >= externalFirst.at, "External focus was active before renderer initialization completed");
  assert.equal(await focused(), witnessId);
  const marker = "QA witness keyboard stayed outside";
  await type(marker);
  await key("Return");
  await waitFor(async () => (await readFile(witnessText, "utf8")).trim() === marker, "external shell read exact native keys");
  await pause(950);
  assert.equal(await focused(), witnessId);
  assert.ok(nativeTimeline.filter(event => event.at > externalFirst.at).every(event => event.window === witnessId), "Focus returned away from external window");
  const afterExternal = await state();
  assert.equal(afterExternal.draft, beforeExternal.draft);
  assert.equal(afterExternal.selected, sideLabel);
  await photo("07-external-window-captures-keys-with-unsent-draft");
  report.external = { original: beforeExternal, restored: restoredExternal, final: afterExternal, nativeClick: button,
    workspaceWindow: app.window, witnessWindow: witnessId, externalFirst, marker, actual: (await readFile(witnessText, "utf8")).trim() };

  const mainAfter = await transcript("main");
  assert.ok(mainAfter.equals(mainBefore));
  const sideHistory = (await transcript(side)).toString().trim().split("\n").map(line => JSON.parse(line));
  const sideUser = sideHistory.map(row => row.message).filter(message => message?.role === "user").map(message => text(message.content));
  const sideAssistant = sideHistory.map(row => row.message).filter(message => message?.role === "assistant").map(message => text(message.content));
  assert.deepEqual(sideUser, samples.map(expected));
  assert.deepEqual(sideAssistant, samples.map(sample => sample.reply));
  assert.deepEqual(actualModel.map(item => item.latest), [seed.prompt, ...samples.map(expected)]);
  assert.deepEqual(actualModel.map(item => item.users), [[seed.prompt], [expected(samples[0])], samples.map(expected)]);
  assert.equal(JSON.parse(await readFile(endpointPath, "utf8")).instanceId, backend.instanceId);
  if (modelError) throw modelError;
  report.sessions = { originalMainSha256: sha(mainBefore), finalMainSha256: sha(mainAfter), side: sideLabel, sideUser, sideAssistant,
    sameAgent: true, externalDraftSubmitted: false };
  report.stage = "complete";
  report.result = "pass";
} catch (error) {
  report.failure = { kind: error.name, line: /locale-focus\.mjs:(\d+):\d+/.exec(error.stack)?.[1] ?? null,
    message: error.name === "AssertionError" || error.message.startsWith("Timed out waiting for ") ? error.message : "Operation failed" };
  if (modelError) report.modelFailure = { name: modelError.name, message: modelError.message };
  if (app) try { report.lastGui = await state(); } catch { /* preserve original error */ }
  await photo("verification-stopped").catch(() => {});
  console.error(`Locale focus verification stopped at ${report.stage}: ${report.failure.message}`);
  process.exitCode = 1;
} finally {
  monitor?.kill();
  witness?.kill();
  await app?.close();
  try {
    if (backend) {
      await cli(["service", "uninstall"]);
      assert.match(await cli(["service", "status"]), /^Installed: no$/m);
      await assert.rejects(readFile(endpointPath), { code: "ENOENT" });
    }
    await rm(scratch, { recursive: true, force: true });
    report.cleanup = { serviceUninstalled: Boolean(backend), isolatedHomeRemoved: true };
  } catch {
    report.result = "fail";
    process.exitCode = 1;
  }
  provider.closeAllConnections();
  provider.close();
  await writeFile(join(evidence, "report.json"), JSON.stringify(report, null, 2) + "\n");
}
