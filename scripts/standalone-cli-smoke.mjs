import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { javascriptDaemonBuildId } from "../dist/service/daemon-build-id.js";

assert.ok(process.argv[2], "Usage: node scripts/standalone-cli-smoke.mjs STANDALONE_BINARY");
const source = resolve(process.argv[2]);
const root = await mkdtemp(join(tmpdir(), "pspore-sea-"));
const executable = join(root, "pspore");
const home = join(root, "home");
const model = "standalone-fixture";
const key = "standalone-loopback-placeholder";
const prompt = "Send a standalone test reply";
const answer = "Standalone CLI reply";
const timeoutMs = 30_000;
let requests = 0;
let fixtureError;

const server = createServer((request, response) => {
  void (async () => {
    assert.equal(request.method, "POST");
    assert.equal(request.url, "/v1/chat/completions");
    assert.ok(request.headers.authorization === `Bearer ${key}`, "The daemon read the fixture credential");
    let input = "";
    for await (const chunk of request) input += chunk;
    const body = JSON.parse(input);
    assert.equal(body.model, model);
    assert.match(JSON.stringify(body.messages.findLast((message) => message.role === "user")), /Send a standalone test reply/);
    requests += 1;
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const [delta, finishReason] of [[{ content: answer }, null], [{}, "stop"]]) {
      response.write(`data: ${JSON.stringify({
        id: "standalone-reply", object: "chat.completion.chunk", created: 1, model,
        choices: [{ index: 0, delta, finish_reason: finishReason }],
      })}\n\n`);
    }
    response.end("data: [DONE]\n\n");
  })().catch((error) => {
    fixtureError = error;
    response.writeHead(400).end("Standalone test fixture rejected the request");
  });
});

function run(args, input, env) {
  return new Promise((resolveOutput, reject) => {
    const child = execFile(executable, ["--home", home, ...args], { cwd: root, timeout: timeoutMs, env }, (error, stdout, stderr) => {
      if (fixtureError) reject(fixtureError);
      else if (error) reject(new Error(`${args.join(" ")} failed\n${stderr.trim() || error.message}`, { cause: error }));
      else resolveOutput(stdout);
    });
    child.stdin.on("error", reject);
    child.stdin.end(input);
  });
}

async function verifyServiceBuild() {
  const tools = join(root, "system-tools");
  const config = join(root, "service-config");
  await mkdir(tools);
  await writeFile(join(tools, "systemctl"), `#!/bin/sh
case "$2" in
  is-active) printf 'active\\n' ;;
  is-enabled) printf 'enabled\\n' ;;
  daemon-reload|restart) ;;
  *) exit 1 ;;
esac
`, { mode: 0o700 });
  await writeFile(join(tools, "loginctl"), "#!/bin/sh\nprintf 'yes\\n'\n", { mode: 0o700 });
  await run(["service", "start"], undefined, { ...process.env, PATH: tools, XDG_CONFIG_HOME: config });
  const units = join(config, "systemd", "user");
  const [name, ...otherUnits] = await readdir(units);
  assert.ok(name && otherUnits.length === 0, "The standalone executable wrote one isolated user unit");
  const build = await javascriptDaemonBuildId(fileURLToPath(new URL("../dist", import.meta.url)));
  assert.ok(build, "The checkout provides a complete dist build");
  const unit = await readFile(join(units, name), "utf8");
  assert.equal(unit.split("\n", 1)[0], `# pSpore JavaScript build ${build}`);
}

let daemon;
let daemonExit;
let daemonFailure;
let daemonOutput = "";
try {
  // Copy the executable outside the checkout so an adjacent package or
  // node_modules directory can't mask missing standalone resources.
  await copyFile(source, executable);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  await run(["init"]);
  await run(["config", "set", "custom-openai", model, baseUrl, "chat", "off"]);
  await run(["config", "key"], `${key}\n`);
  const config = await run(["config", "show"]);
  assert.match(config, /^Provider: custom-openai$/m);
  assert.match(config, /^Model: standalone-fixture$/m);
  assert.match(config, /^API key: configured \(hidden\)/m);
  assert.ok(!config.includes(key), "The CLI does not print the fixture credential");
  await verifyServiceBuild();
  console.log("    Isolated user unit matches the compiled JavaScript build: OK");

  daemon = spawn(executable, ["--home", home, "daemon"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  daemonExit = once(daemon, "close").catch((error) => { daemonFailure = error; });
  for (const stream of [daemon.stdout, daemon.stderr]) {
    stream.setEncoding("utf8").on("data", (chunk) => { daemonOutput += chunk; });
  }
  const deadline = Date.now() + timeoutMs;
  while (!daemonOutput.includes("Socket:")) {
    if (daemonFailure || daemon.exitCode !== null || daemon.signalCode !== null || Date.now() >= deadline) {
      throw new Error(`Standalone daemon did not start\n${daemonOutput}`, { cause: daemonFailure });
    }
    await delay(50);
  }
  assert.match(await run(["status"]), /^Daemon: ready$/m);
  assert.equal(await run(["prompt", prompt]), `${answer}\n`);
  assert.equal(requests, 1);
  assert.match(await run(["status"]), /^Sessions: 1 \(0 running\)$/m);
  console.log("    Isolated model configuration, daemon, status and prompt: OK");
} finally {
  if (daemon && daemon.exitCode === null && daemon.signalCode === null) {
    const forceStop = setTimeout(() => daemon.kill("SIGKILL"), 5_000);
    daemon.kill("SIGTERM");
    await daemonExit;
    clearTimeout(forceStop);
  }
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  await rm(root, { recursive: true, force: true });
}
