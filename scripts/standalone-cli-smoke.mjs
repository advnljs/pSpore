import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { access, copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { javascriptDaemonBuildId } from "../dist/service/daemon-build-id.js";
import { systemdQuote } from "../dist/service/system-service.js";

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
  const control = join(root, "systemd-control");
  await mkdir(tools);
  await mkdir(control);
  // The mock models Type=simple: the unit can be active as soon as the child
  // exists, independently of whether its endpoint or protocol is ready.
  await writeFile(join(tools, "systemctl"), `#!/bin/sh
state="$PSPORE_SEA_SYSTEMD_FIXTURE"
[ "$1" = --user ] || exit 1
running() {
  IFS= read -r pid < "$state/pid" || return 1
  case "$pid" in ''|*[!0-9]*) return 1 ;; esac
  kill -0 "$pid" 2>/dev/null
}
case "$2" in
  is-active)
    if [ -s "$state/pid" ] && running; then printf 'active\\n'; else printf 'inactive\\n'; exit 3; fi ;;
  is-enabled)
    if [ -f "$state/enabled" ]; then printf 'enabled\\n'; else printf 'disabled\\n'; exit 1; fi ;;
  is-failed) exit 1 ;;
  daemon-reload) ;;
  enable)
    [ "$3" = --now ] || exit 1
    : > "$state/start"
    attempts=0
    until [ -s "$state/pid" ] && running; do
      [ "$attempts" -lt 500 ] || exit 1
      attempts=$((attempts + 1))
      /bin/sleep 0.02
    done
    : > "$state/enabled" ;;
  show)
    if [ -s "$state/pid" ] && running; then
      printf 'MainPID=%s\\nActiveState=active\\nResult=success\\n' "$pid"
    else
      printf 'MainPID=0\\nActiveState=inactive\\nResult=exit-code\\n'
    fi ;;
  *) exit 1 ;;
esac
`, { mode: 0o700 });
  await writeFile(join(tools, "loginctl"), "#!/bin/sh\nprintf 'yes\\n'\n", { mode: 0o700 });
  const units = join(config, "systemd", "user");
  const build = await javascriptDaemonBuildId(fileURLToPath(new URL("../dist", import.meta.url)));
  assert.ok(build, "The checkout provides a complete dist build");
  const daemonArgs = ["--home", home, "daemon"];
  const serviceEnv = { ...process.env, PATH: tools, XDG_CONFIG_HOME: config, PSPORE_SEA_SYSTEMD_FIXTURE: control };
  let serviceFinished = false;
  const started = run(["service", "start"], undefined, serviceEnv).finally(() => { serviceFinished = true; });
  const startAgent = async () => {
    while (!(await access(join(control, "start")).then(() => true, (error) => {
      if (error.code !== "ENOENT") throw error;
      return false;
    }))) {
      assert.ok(!serviceFinished, "The service command must request an Agent start");
      await delay(20);
    }
    const [name, ...otherUnits] = await readdir(units);
    assert.ok(name && otherUnits.length === 0, "The standalone executable wrote one isolated user unit");
    const unit = await readFile(join(units, name), "utf8");
    assert.equal(unit.split("\n", 1)[0], `# pSpore JavaScript build ${build}`);
    assert.ok(unit.split("\n").includes(`ExecStart=${[executable, ...daemonArgs].map(systemdQuote).join(" ")}`));
    daemon = spawn(executable, daemonArgs, { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
    daemonExit = once(daemon, "close").catch(() => undefined);
    for (const stream of [daemon.stdout, daemon.stderr]) {
      stream.setEncoding("utf8").on("data", (chunk) => { daemonOutput += chunk; });
    }
    await once(daemon, "spawn");
    await writeFile(join(control, "pid"), `${daemon.pid}\n`);
  };
  try {
    const [status] = await Promise.all([started, startAgent()]);
    assert.match(status, /^Active: yes$/m);
    const endpoint = JSON.parse(await readFile(join(home, "run", "endpoint.json"), "utf8"));
    assert.equal(endpoint.pid, daemon.pid);
    assert.equal(endpoint.state, "ready");
  } catch (error) {
    throw new Error(`Standalone user service did not become ready\n${error.message}\n${daemonOutput}`, { cause: error });
  }
}

let daemon;
let daemonExit;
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
  console.log("    Isolated user unit matches the compiled JavaScript build and Agent PID: OK");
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
