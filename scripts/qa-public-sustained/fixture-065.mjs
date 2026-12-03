import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, appendFile, readFile, stat, writeFile, mkdir, mkdtemp, realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { release } from 'node:os';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const [entryArg, outputArg, scratchArg] = process.argv.slice(2);
assert.ok(entryArg && outputArg && scratchArg, 'Usage: node sustained-service.mjs PRODUCTION_CLI_JS_OR_SEA NEW_OUTPUT_DIR SHORT_SCRATCH_DIR');
const windows = process.platform === 'win32';
assert.ok(windows || process.platform === 'linux');
if (windows) assert.match(release(), /^10\.0\.19045/);
const enabledLine = windows ? /^Enabled: no$/m : /^Enabled: yes$/m;
const entry = resolve(entryArg);
const out = resolve(outputArg);
await mkdir(out, { recursive: false });
const home = await mkdtemp(join(resolve(scratchArg), 'h-'));
const endpointFile = join(home, 'run', 'endpoint.json');
const first = 'QA_SUSTAINED_START';
const next = 'QA_SUSTAINED_VERIFY';
const afterRestart = 'QA_SUSTAINED_VERIFY_RESTART';
const sideFirst = 'QA_OTHER_SESSION_DURING_ACTIVE_A';
const sideAfter = 'QA_OTHER_SESSION_VERIFY_OWN_HISTORY_AFTER_RESTART';
const sideTitle = 'QA Parallel Session B';
const sideReply = 'QA_SESSION_B_FINDING：木星有卫星。\nQA_SESSION_B_COMPLETE';
const sideRestartReply = 'QA_SESSION_B_RESTORED_OWN_HISTORY';
const sideParts = ['QA_SESSION_B_FINDING：木星有卫星。\n', 'QA_SESSION_B_COMPLETE'];
const model = 'pspore-qa-sustained';
const scheduledJobId = 'qa-sustained-scheduled-write';
const scheduledPrompt = 'QA_SUSTAINED_SCHEDULED_WRITE';
const scheduledName = 'qa-sustained-实测.txt';
const scheduledContent = 'QA_SCHEDULED_DISK_PROOF\n定时任务实际写入。\n';
const scheduledReply = 'QA_SUSTAINED_SCHEDULED_WRITE_COMPLETE';
const scheduledPath = join(home, 'workspace', scheduledName);
const count = 121;
const interval = 10_000;
const row = index => 'QA_SUSTAINED_ROW_' + String(index).padStart(3, '0') + ' 核对完成\n';
const entire = Array.from({ length: count }, (_, i) => row(i + 1)).join('') + 'QA_SUSTAINED_END';
const sha = text => createHash('sha256').update(text).digest('hex');
const report = { mode: windows ? 'windows-on-demand' : 'linux-systemd', home, entry, platform: process.platform, release: release(), arch: process.arch, node: process.version, started: new Date().toISOString(), expectedSha256: sha(entire), targetDurationSec: (count - 1) * interval / 1000, calls: [], samples: [] };
const dist = dirname(dirname(entry));
const moduleUrl = name => pathToFileURL(join(dist, name));
const { ProtocolClient } = await import(moduleUrl('protocol/client.js'));
const { ACTIVE_TRANSCRIPTS_CAPABILITY } = await import(moduleUrl('protocol/active-transcripts.js'));
const { TuiStore } = await import(moduleUrl('ui/tui/store.js'));
report.build = {};
for (const name of ['daemon/daemon.js', 'gateway/local-gateway.js', 'protocol/active-transcripts.js', 'desktop/daemon-bridge.js', 'ui/tui/tui-app.js']) {
  report.build[name] = sha(await readFile(moduleUrl(name)));
}
report.harnessSha256 = sha(await readFile(new URL(import.meta.url)));
report.schedule = { id: scheduledJobId, expectedFileSha256: sha(scheduledContent), modelRequests: [] };
const store = () => writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
const asText = m => typeof m?.content === 'string' ? m.content : (m?.content ?? []).map(x => x.text ?? '').join('');
let client, server, activeResponse, fixtureFailure, identity, observer, restartedIdentity, serviceTouched = false;
const fixtureStop = new AbortController();
let ticks = 0, start, end, resumedObserver, sideSessionId, sideProviderStarted, sideProviderFinished;
const cliArgs = /\.[cm]?js$/i.test(entry) ? [process.env.PSPORE_TEST_CLI_NODE || process.execPath, [entry]] : [entry, []];
const cliEnvironment = { ...process.env, PI_OFFLINE: '1', GIO_USE_VFS: 'local' };
for (const name of ['ELECTRON_RUN_AS_NODE', 'NPM_TOKEN', 'NODE_AUTH_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN']) delete cliEnvironment[name];
if (!windows && /\.asar[\\/]/.test(entry)) {
  assert.ok(process.versions.electron, 'Run this fixture using the packaged Linux Electron runtime in Node mode');
  cliEnvironment.ELECTRON_RUN_AS_NODE = '1';
}
function launch(args, input = '') {
  const child = spawn(cliArgs[0], [...cliArgs[1], '--home', home, ...args], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: cliEnvironment });
  const capture = { stdout: '', stderr: '' };
  for (const stream of ['stdout', 'stderr']) child[stream].setEncoding('utf8').on('data', value => { capture[stream] += value; });
  child.stdin.on('error', () => {});
  child.stdin.end(input);
  const done = new Promise((yes, no) => { child.once('error', no); child.once('close', (code, signal) => yes({ code, signal, ...capture })); });
  return { child, capture, done };
}
async function call(args, input) {
  const executing = launch(args, input);
  const serviceTimeout = process.platform !== 'win32' ? 30_000 : args[0] !== 'service' ? 420_000
    : args[1] === 'enable' ? 620_000
    : ['stop', 'uninstall'].includes(args[1]) ? 180_000 : 180_000;
  const timeout = setTimeout(() => executing.child.kill('SIGTERM'), serviceTimeout);
  const r = await executing.done.finally(() => clearTimeout(timeout));
  if (r.code !== 0) throw Error(args.join(' ') + ' failed (' + (r.code ?? r.signal) + '): ' + r.stderr.slice(-350));
  return r.stdout;
}
async function until(check, limit, label) {
  const deadline = Date.now() + limit;
  for (;;) {
    if (fixtureFailure) throw fixtureFailure;
    const value = await check();
    if (value) return value;
    if (Date.now() >= deadline) throw Error('Timed out waiting for ' + label);
    await delay(500);
  }
}
async function sample(tag, afterRestarting = false) {
  const snap = { tag, utc: new Date().toISOString(), ticks };
  const [status, serviceStatus, endpoint, sessions] = await Promise.all([
    call(['status']), call(['service', 'status']), readFile(endpointFile, 'utf8').then(JSON.parse),
    call(['sessions']).then(JSON.parse),
  ]);
  const pid = endpoint.pid;
  assert.ok(Number.isSafeInteger(pid) && pid > 1);
  snap.pid = pid;
  snap.instance = status.match(/^Instance: (.+)$/m)?.[1];
  assert.ok(snap.instance && snap.instance !== 'unknown');
  assert.equal(endpoint.instanceId, snap.instance);
  assert.equal(endpoint.version, 1);
  assert.equal(endpoint.scheduled ?? false, false);
  assert.match(serviceStatus, /^Active: yes$/m);
  assert.match(serviceStatus, /^Installed: yes$/m);
  assert.match(serviceStatus, enabledLine);
  if (windows) assert.match(serviceStatus, /^Unit: .*on-demand\.service$/m);
  else {
    const { stdout } = await exec('systemctl', ['--user', 'show', report.unit, '-p', 'MainPID', '-p', 'ActiveState', '-p', 'NRestarts']);
    assert.match(stdout, /^ActiveState=active$/m);
    assert.match(stdout, /^NRestarts=0$/m);
    assert.ok(stdout.split('\n').includes('MainPID=' + pid));
    await writeFile(join(out, tag + '-systemd.txt'), stdout);
  }
  if (afterRestarting) {
    assert.notEqual(pid, identity.pid);
    assert.notEqual(snap.instance, identity.instance);
    restartedIdentity = { pid, instance: snap.instance };
  } else if (identity) assert.deepEqual({ pid, instance: snap.instance }, identity);
  else identity = { pid, instance: snap.instance };
  await writeFile(join(out, tag + '-cli-status.txt'), status);
  await writeFile(join(out, tag + '-service-status.txt'), serviceStatus);
  const { version, instanceId, state, startedAt, scheduled } = endpoint;
  await writeFile(join(out, tag + '-endpoint.json'), JSON.stringify({ version, instanceId, pid, state, startedAt, scheduled }, null, 2) + '\n');
  snap.sessionStatus = sessions.find(item => item.id === 'main')?.status;
  snap.sideSessionStatus = sessions.find(item => item.id === sideSessionId)?.status;
  snap.observedRows = observerRows.filter(record => record.delta.includes('QA_SUSTAINED_ROW_')).length;
  const resource = await getProcessInfo(pid);
  assert.equal(resource.pid, pid);
  assert.equal(await realpath(resource.path), await realpath(cliArgs[0]));
  await writeFile(join(out, tag + '-resources.json'), JSON.stringify(resource, null, 2) + '\n');
  snap.rssBytes = resource.rss;
  snap.peakRssBytes = resource.peakRss;
  snap.privateBytes = resource.privateBytes;
  snap.cpuMilliseconds = resource.cpu;
  snap.processStarted = resource.start;
  assert.ok(Number.isFinite(snap.rssBytes) && snap.rssBytes > 0);
  report.samples.push(snap);
  await store();
  console.log(JSON.stringify({ sample: tag, ticks, sessionStatus: snap.sessionStatus, instance: snap.instance, servicePid: pid, rssBytes: snap.rssBytes }));
}
async function powershell(command) {
  const exe = join(process.env.SystemRoot ?? 'C:/Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const utf8 = '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); ' + command;
  const { stdout } = await exec(exe, ['-NoProfile', '-NonInteractive', '-Command', utf8], {
    env: cliEnvironment, timeout: 30_000, windowsHide: true,
  });
  return stdout;
}
async function getProcessInfo(pid) {
  assert.ok(Number.isSafeInteger(pid) && pid > 1);
  if (!windows) {
    try {
      const proc = '/proc/' + pid;
      const state = await readFile(join(proc, 'status'), 'utf8');
      if (/^State:\s+Z\b/m.test(state)) return null;
      const kib = key => Number(state.match(new RegExp('^' + key + ':\\s+(\\d+) kB$', 'm'))?.[1]) * 1024;
      const tail = (await readFile(join(proc, 'stat'), 'utf8')).split(') ').at(-1).split(' ');
      const { stdout } = await exec('getconf', ['CLK_TCK']);
      return { pid, path: await realpath(join(proc, 'exe')), rss: kib('VmRSS'), peakRss: kib('VmHWM'),
        cpu: (Number(tail[11]) + Number(tail[12])) * 1000 / Number(stdout), start: tail[19] };
    } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }
  const raw = await powershell([
    '$p = Get-Process -Id ' + pid + ' -ErrorAction SilentlyContinue',
    'if ($null -eq $p) { Write-Output "null"; exit 0 }',
    '[ordered]@{ pid = $p.Id; path = $p.Path; rss = $p.WorkingSet64; peakRss = $p.PeakWorkingSet64; privateBytes = $p.PrivateMemorySize64; cpu = $p.TotalProcessorTime.TotalMilliseconds; start = $p.StartTime.ToUniversalTime().ToString("o") } | ConvertTo-Json -Compress',
  ].join('; '));
  return JSON.parse(raw);
}
const observerRows = [];
const sideObserverRows = [];
async function startObserver() {
  const endpoint = JSON.parse(await readFile(endpointFile, 'utf8'));
  observer = new ProtocolClient({ socketPath: endpoint.socket, clientId: 'sustained-continuous-observer-' + process.pid, connectTimeoutMs: 8_000 });
  observer.subscribe(event => {
    if (event.type !== 'transcript.delta' || event.payload?.kind !== 'text') return;
    const rows = event.payload.sessionId === 'main' ? observerRows : event.payload.sessionId === sideSessionId ? sideObserverRows : undefined;
    rows?.push({ seq: event.seq, utc: new Date().toISOString(), elapsedMs: Math.round(performance.now() - start), delta: event.payload.delta });
  });
  const hello = await observer.connect();
  report.observer = { startedAt: new Date().toISOString(), clientId: 'sustained-continuous-observer-' + process.pid, streamId: hello.streamId };
}
async function stopVerified(tag, pid) {
  const stopped = await call(['service', 'stop']);
  await writeFile(join(out, tag + '.txt'), stopped);
  assert.match(stopped, /^Active: no$/m);
  assert.match(stopped, enabledLine);
  await assert.rejects(readFile(endpointFile), { code: 'ENOENT' });
  if (pid !== undefined) await until(async () => (await getProcessInfo(pid)) === null, 30_000, 'owned Agent process exits');
}

function emit(res, id, delta, reason = null) {
  res.write('data: ' + JSON.stringify({ id, object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta, finish_reason: reason }] }) + '\n\n');
}
async function handleScheduledRequest(body, res) {
  assert.ok(start !== undefined && end === undefined, 'Scheduled Agent must execute inside stream A');
  const result = body.messages.findLast(message => message.role === 'tool');
  const step = result ? 'tool-receipt' : 'edit-request';
  const parentRows = ticks;
  const requests = report.schedule.modelRequests;
  assert.deepEqual(requests.map(request => request.step), result ? ['edit-request'] : [], 'Unexpected extra scheduled model request');
  requests.push({ step, rowsFromA: parentRows, elapsedMs: Math.round(performance.now() - start), utc: new Date().toISOString() });
  await appendFile(join(out, 'provider.jsonl'), JSON.stringify({ event: 'schedule-model', ...requests.at(-1) }) + '\n');
  const id = 'chatcmpl-qa-schedule-' + requests.length;
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  emit(res, id, { role: 'assistant' });
  if (result) {
    const output = asText(result);
    assert.match(output, /Updated /);
    assert.ok(output.includes(scheduledName) && output.includes(report.schedule.expectedFileSha256), output);
    assert.equal((await readFile(scheduledPath)).toString('utf8'), scheduledContent);
    report.schedule.toolReceipt = output;
    emit(res, id, { content: scheduledReply });
  } else {
    await assert.rejects(access(scheduledPath), { code: 'ENOENT' });
    assert.ok(body.tools.some(tool => tool.function.name === 'edit'));
    emit(res, id, { tool_calls: [{ index: 0, id: 'call_scheduled_edit_once', type: 'function',
      function: { name: 'edit', arguments: JSON.stringify({ path: scheduledName, expectedSha256: 'missing', content: scheduledContent }) } }] });
  }
  emit(res, id, {}, result ? 'stop' : 'tool_calls');
  res.end('data: [DONE]\n\n');
}
async function handle(req, res) {
  if (req.method === 'GET' && req.url === '/v1/models') {
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ object: 'list', data: [{ id: model, object: 'model' }] })); return;
  }
  if (req.url !== '/v1/chat/completions' || req.method !== 'POST') { res.writeHead(404).end(); return; }
  const pieces = []; for await (const b of req) pieces.push(b);
  const body = JSON.parse(Buffer.concat(pieces));
  assert.equal(body.model, model);
  const user = asText(body.messages.findLast(m => m.role === 'user'));
  if (user.includes(scheduledPrompt)) return handleScheduledRequest(body, res);
  const tag = [sideAfter, afterRestart, sideFirst, next, first].find(marker => user.includes(marker));
  assert.ok(tag, 'Unexpected synthetic request');
  assert.ok(!report.calls.includes(tag), 'Duplicate synthetic request ' + tag);
  report.calls.push(tag);
  await appendFile(join(out, 'provider.jsonl'), JSON.stringify({ event: 'request', tag, utc: new Date().toISOString() }) + '\n');
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const id = 'chatcmpl-sustained-' + report.calls.length;
  if (tag === first) {
    start = performance.now(); activeResponse = res;
    report.streamStartedAt = new Date().toISOString();
    report.streamTargetEndAt = new Date(Date.now() + (count - 1) * interval).toISOString();
    await store();
    console.log(JSON.stringify({ started: report.streamStartedAt, targetEnd: report.streamTargetEndAt }));
    for (let i = 0; i < count; i++) {
      if (i) await delay(Math.max(0, start + interval * i + (i === count - 1 ? 100 : 0) - performance.now()), undefined, { signal: fixtureStop.signal });
      assert.ok(!res.destroyed, 'Provider stream disconnected at row ' + (i + 1));
      emit(res, id, { content: row(i + 1) }); ticks++;
      await appendFile(join(out, 'provider.jsonl'), JSON.stringify({ event: 'row', row: ticks,
        elapsedMs: Math.round(performance.now() - start), utc: new Date().toISOString() }) + '\n');
    }
    emit(res, id, { content: 'QA_SUSTAINED_END' }); end = performance.now();
    report.streamFinishedAt = new Date().toISOString();
  } else {
    const assistants = body.messages.filter(m => m.role === 'assistant').map(asText);
    const users = body.messages.filter(m => m.role === 'user').map(asText);
    if (tag === sideFirst) {
      assert.deepEqual(assistants, []);
      assert.deepEqual(users, [sideFirst]);
      assert.ok(start !== undefined && end === undefined && ticks >= 6);
      sideProviderStarted = performance.now();
      for (const part of sideParts) {
        emit(res, id, { content: part });
        await delay(125);
      }
      sideProviderFinished = performance.now();
      assert.ok(end === undefined);
      await appendFile(join(out, 'provider.jsonl'), JSON.stringify({ event: 'parallel-b-emitted', tag, rowsFromA: ticks,
        elapsedMs: Math.round(sideProviderFinished - start), utc: new Date().toISOString() }) + '\n');
      emit(res, id, {}, 'stop');
      res.end('data: [DONE]\n\n');
      return;
    }
    if (tag === sideAfter) {
      assert.deepEqual(assistants, [sideReply]);
      assert.deepEqual(users, [sideFirst, sideAfter]);
      report.restartedSideModelSha256 = sha(assistants[0]);
      emit(res, id, { content: sideRestartReply });
      emit(res, id, {}, 'stop');
      res.end('data: [DONE]\n\n');
      return;
    }
    assert.deepEqual(users, tag === afterRestart ? [first, next, afterRestart] : [first, next]);
    const prior = assistants[0];
    assert.equal(sha(prior), sha(entire), 'Reconnected client did not recover exact prior model output');
    if (tag === afterRestart) {
      assert.deepEqual(assistants, [entire, 'QA_SUSTAINED_RECOVERED_OK']);
      report.restartedModelSha256 = sha(prior);
      await writeFile(join(out, 'model-seen-after-restart.txt'), prior);
      emit(res, id, { content: 'QA_SUSTAINED_RESTART_OK' });
    } else {
      assert.deepEqual(assistants, [entire]);
      report.recoveredSha256 = sha(prior);
      await writeFile(join(out, 'model-seen-prior-reply.txt'), prior);
      emit(res, id, { content: 'QA_SUSTAINED_RECOVERED_OK' });
    }
  }
  emit(res, id, {}, 'stop'); res.end('data: [DONE]\n\n');
}
try {
  server = createServer((req, res) => handle(req, res).catch(e => { fixtureFailure = e; if (!res.headersSent) res.writeHead(500); res.end(); }));
  await new Promise((yes, no) => server.listen(0, '127.0.0.1', yes).once('error', no));
  const port = server.address().port;
  report.appVersion = (await call(['version'])).trim(); assert.match(report.appVersion, /^pSpore 0\.1\.65(?:\s|$)/);
  await call(['init']); await call(['config', 'set', 'custom-openai', model, 'http://127.0.0.1:' + port + '/v1', 'chat', 'off']);
  await call(['config', 'key'], 'qa-loopback-placeholder\n');
  await call(['config', 'permissions', 'ask_all']);
  serviceTouched = true;
  const started = await call(['service', 'start']);
  report.startOperation = 'service start';
  await writeFile(join(out, 'service-start.txt'), started);
  assert.match(started, enabledLine);
  report.unit = started.match(/^Service: (.+)$/m)?.[1];
  assert.ok(report.unit);
  await until(async () => {
    try {
      const endpoint = JSON.parse(await readFile(endpointFile, 'utf8'));
      return endpoint.state === 'ready' && /^Daemon: ready$/m.test(await call(['status']));
    } catch { return false; }
  }, 480_000, 'production-managed service');
  const newSession = (await call(['session', 'new', sideTitle])).trim().split('\t');
  sideSessionId = newSession[0];
  assert.equal(newSession[1], sideTitle);
  assert.match(sideSessionId, /^session-[a-f0-9-]+$/);
  report.sessions = { a: 'main', b: sideSessionId };
  const due = process.env.PSPORE_QA_DUE_UTC
    ? new Date(process.env.PSPORE_QA_DUE_UTC) : new Date((Math.floor(Date.now() / 60_000) + 3) * 60_000);
  assert.equal(due.getTime() % 60_000, 0, 'The scheduled time must be an exact UTC minute');
  assert.ok(due.getTime() - Date.now() > 70_000 && due.getTime() - Date.now() <= 420_000, 'Choose a UTC schedule slot between 70 and 420 seconds away');
  const schedule = { cron: [due.getUTCMinutes(), due.getUTCHours(), due.getUTCDate(), due.getUTCMonth() + 1, '*'].join(' '), timezone: 'UTC' };
  const job = { version: 1, id: scheduledJobId, kind: 'agent', payload: { prompt: scheduledPrompt },
    enabled: true, schedule, cwd: '.', policyRef: 'default', concurrency: 'allow', misfire: 'skip', timeoutMs: 90_000,
    budget: { maxTurns: 3, maxToolCalls: 2, maxInputTokens: 24_000, maxOutputTokens: 2_000, maxChildren: 0 },
    delivery: { kind: 'none' } };
  const jobFile = join(out, 'scheduled-job.json');
  await writeFile(jobFile, JSON.stringify(job) + '\n');
  const added = (await call(['schedule', 'put', jobFile])).trim();
  assert.match(added, new RegExp('^' + scheduledJobId + ' created [a-f0-9]{64}$'));
  const findJob = jobs => jobs.find(item => item.id === scheduledJobId);
  const jobRecord = findJob(JSON.parse(await call(['jobs'])));
  assert.ok(jobRecord?.sourceSha256);
  report.schedule.dueUtc = due.toISOString();
  report.schedule.jobDigest = jobRecord.sourceSha256;
  await assert.rejects(access(scheduledPath), { code: 'ENOENT' });
  await sample('initial');
  await startObserver();
  const origStore = new TuiStore();
  const resumeOptions = { socketPath: JSON.parse(await readFile(endpointFile, 'utf8')).socket,
    connectTimeoutMs: 8_000, capabilities: [ACTIVE_TRANSCRIPTS_CAPABILITY] };
  const orig = new ProtocolClient({ ...resumeOptions, clientId: 'sustained-original-' + process.pid });
  orig.subscribe(event => { if (orig.hello) origStore.applyEvent(event); });
  origStore.applyHello(await orig.connect());
  const text = tui => tui.snapshot().streamingText.main ?? '';
  const settled = tui => tui.snapshot().kernel.sessions.main.messages.filter(message => message.role === 'assistant').map(message => message.text);
  resumedObserver = orig;
  client = launch(['prompt', '--session', 'main', first]);
  await until(() => client.capture.stdout.includes(row(2).trim()), 480_000, 'two visible streamed lines');
  report.firstClientVisibleTicks = ticks;
  assert.equal(ticks, 2, 'The first client must close at the second row');
  assert.equal(client.child.kill('SIGTERM'), true);
  const cut = await client.done;
  report.clientClose = { pid: client.child.pid, code: cut.code, signal: cut.signal };
  if (process.platform === 'linux') assert.equal(cut.signal, 'SIGTERM');
  else assert.ok(client.child.killed && (cut.signal === 'SIGTERM' || cut.code !== 0));
  assert.notEqual(client.child.pid, identity.pid);
  assert.ok(!cut.stdout.includes(row(3).trim()));
  await writeFile(join(out, 'initial-client-stdout.txt'), cut.stdout);
  await writeFile(join(out, 'initial-client-stderr.txt'), cut.stderr);
  const prefix = n => Array.from({ length: n }, (_, i) => row(i + 1)).join('');
  await until(() => text(origStore) === prefix(2), 4_000, 'two text rows in original TUI store');
  const oldCursors = orig.cursors;
  const disconnectedAt = new Date().toISOString();
  await orig.close();
  assert.equal(ticks, 2);
  await sample('client-closed');
  await until(() => observerRows.some(record => record.delta.includes(row(5))), 60_000, 'row five delivered during disconnect');
  assert.equal(ticks, 5);
  const recoveredStore = new TuiStore();
  const resumed = new ProtocolClient({ ...resumeOptions, clientId: 'sustained-resumed-' + process.pid, cursors: oldCursors });
  const resumedDeltas = [];
  resumedObserver = resumed;
  resumed.subscribe(event => {
    if (!resumed.hello) return;
    recoveredStore.applyEvent(event);
    if (event.type === 'transcript.delta' && event.payload?.sessionId === 'main' && event.payload.kind === 'text') {
      resumedDeltas.push({ seq: event.seq, utc: new Date().toISOString(), delta: event.payload.delta });
    }
  });
  const hello = await resumed.connect();
  recoveredStore.applyHello(hello);
  const backfill = hello.snapshot.activeTranscripts?.find(item => item.sessionId === 'main')?.text;
  assert.equal(backfill, prefix(5));
  assert.equal(text(recoveredStore), prefix(5));
  assert.deepEqual(settled(recoveredStore), []);
  assert.equal(hello.instanceId, identity.instance);
  assert.ok(hello.latestSeq > oldCursors[hello.streamId]);
  const recoveredAt = new Date().toISOString();
  report.activeReconnect = { initialRows: 2, disconnectedRows: [3, 4, 5], restoredRows: 5, disconnectedAt, recoveredAt,
    durationMs: Date.parse(recoveredAt) - Date.parse(disconnectedAt), sameDaemon: true, beforeSettlement: true,
    previousSeq: oldCursors[hello.streamId], resumeSeq: hello.latestSeq, prefixSha256: sha(backfill) };
  await writeFile(join(out, 'active-restored-prefix.txt'), backfill);
  await sample('active-reconnected');
  await until(() => observerRows.some(record => record.delta.includes(row(6))), 60_000, 'row six reaches observer before starting B');
  assert.equal(end, undefined);
  const sideCliStarted = performance.now();
  const sideAAtLaunch = ticks;
  const sideOutput = await call(['prompt', '--session', sideSessionId, sideFirst]);
  const sideCliFinished = performance.now();
  assert.equal(sideOutput.trim(), sideReply);
  assert.ok(sideProviderStarted >= sideCliStarted && sideProviderFinished >= sideProviderStarted && sideCliFinished >= sideProviderFinished);
  assert.ok(sideCliFinished < start + (count - 1) * interval && end === undefined);
  const sideAAtFinish = ticks;
  await writeFile(join(out, 'parallel-b-cli-stdout.txt'), sideOutput);
  await until(() => sideObserverRows.map(record => record.delta).join('') === sideReply, 30_000, 'parallel B arrives on its own protocol session');
  const sideCatalog = JSON.parse(await readFile(join(home, 'state', 'session-catalog.json'), 'utf8'));
  const sideFile = sideCatalog.sessions.find(record => record.id === sideSessionId).sessionFile;
  const messages = buffer => buffer.toString('utf8').trim().split('\n').map(JSON.parse)
    .filter(line => line.type === 'message').map(line => line.message);
  const bHistoryAtCompletion = await readFile(sideFile);
  assert.deepEqual(messages(bHistoryAtCompletion).map(message => [message.role, asText(message)]),
    [['user', sideFirst], ['assistant', sideReply]]);
  const sideBeforeRestartSha256 = sha(bHistoryAtCompletion);
  report.parallel = {
    providerStartedElapsedMs: Math.round(sideProviderStarted - start), providerFinishedElapsedMs: Math.round(sideProviderFinished - start),
    clientStartedElapsedMs: Math.round(sideCliStarted - start), clientFinishedElapsedMs: Math.round(sideCliFinished - start),
    aRowsAtClientLaunch: sideAAtLaunch, aRowsAtClientFinish: sideAAtFinish, bSessionId: sideSessionId,
    concludedBeforeA: true, replySha256: sha(sideReply), historyBeforeRestartSha256: sideBeforeRestartSha256,
    uniqueBModelExecutionsDuringA: report.calls.filter(marker => marker === sideFirst).length,
  };
  await writeFile(join(out, 'parallel-b-events.jsonl'), sideObserverRows.map(record => JSON.stringify(record)).join('\n') + '\n');
  await writeFile(join(out, 'parallel-b-transcript.jsonl'), bHistoryAtCompletion);
  await sample('parallel-b-settled');
  assert.equal(report.samples.at(-1).sessionStatus, 'running');
  assert.equal(report.samples.at(-1).sideSessionStatus, 'idle');
  const scheduledRun = async current => {
    const runs = (await current.command('runs.list', {})).filter(item => item.jobId === scheduledJobId);
    assert.ok(runs.length <= 1, 'Scheduled job ran more than once');
    return runs[0];
  };
  const pending = await until(async () => {
    const active = await scheduledRun(resumed);
    if (!active || active.status !== 'running') return false;
    const state = await resumed.command('status.get', {});
    const request = Object.values(state.approvals).find(item => item.runId === active.id || item.sessionId === 'run:' + active.id);
    return request && { active, request };
  }, Math.max(30_000, due.getTime() - Date.now() + 95_000), 'scheduled edit asks for authorization');
  assert.equal(pending.active.source, 'cron');
  assert.equal(pending.active.scheduledFor, due.toISOString());
  assert.equal(pending.request.capability, 'fs.write');
  const expectedPath = join(await realpath(dirname(scheduledPath)), scheduledName);
  const normalized = path => windows ? resolve(path).toLowerCase() : resolve(path);
  assert.equal(normalized(pending.request.canonicalTarget), normalized(expectedPath));
  assert.equal(end, undefined);
  await assert.rejects(access(scheduledPath), { code: 'ENOENT' });
  await resumed.command('approval.resolve', { approvalId: pending.request.id, approved: true, scope: 'once' });
  report.schedule.approval = { runId: pending.active.id, id: pending.request.id, capability: pending.request.capability,
    markerMissingBeforeDecision: true, approvedOnce: true, rowsFromA: ticks, utc: new Date().toISOString() };
  const scheduledSettled = await until(async () => {
    const record = await scheduledRun(resumed);
    return record?.status === 'succeeded' && record;
  }, 95_000, 'scheduled job and write settle');
  assert.equal(scheduledSettled.id, pending.active.id);
  assert.equal(end, undefined);
  const scheduledBytesAtSettle = await readFile(scheduledPath);
  assert.equal(scheduledBytesAtSettle.toString('utf8'), scheduledContent);
  const scheduledStat = await stat(scheduledPath);
  report.schedule.settled = { record: scheduledSettled, rowsFromA: ticks, beforeAEnd: true,
    bytes: scheduledBytesAtSettle.length, sha256: sha(scheduledBytesAtSettle), mtimeMs: scheduledStat.mtimeMs };
  await writeFile(join(out, 'scheduled-file-before-restart.txt'), scheduledBytesAtSettle);
  await store();
  for (const gate of [31, 61, 91]) {
    await until(() => ticks >= gate, 420_000, 'row ' + gate);
    await sample('in-flight-' + gate);
  }
  await until(() => end !== undefined && activeResponse?.writableEnded, 420_000, 'stream finished');
  report.streamDurationMs = Math.round(end - start); report.emittedRows = ticks;
  assert.ok(report.streamDurationMs >= (count - 1) * interval);
  await until(() => observerRows.at(-1)?.delta.includes('QA_SUSTAINED_END'), 30_000, 'final live protocol delta');
  const liveText = observerRows.map(record => record.delta).join('');
  report.observer.sha256 = sha(liveText);
  report.observer.rows = (liveText.match(/QA_SUSTAINED_ROW_/g) ?? []).length;
  report.observer.firstToLastMs = observerRows.at(-1).elapsedMs - observerRows[0].elapsedMs;
  assert.equal(report.observer.sha256, report.expectedSha256);
  assert.equal(report.observer.rows, count);
  await writeFile(join(out, 'live-protocol-deltas.jsonl'), observerRows.map(record => JSON.stringify(record)).join('\n') + '\n');
  await observer.close();
  observer = undefined;
  await until(() => settled(recoveredStore).at(-1) === entire, 30_000, 'exact settled text in recovered TUI store');
  assert.deepEqual(settled(recoveredStore), [entire]);
  assert.equal(text(recoveredStore), '');
  assert.deepEqual(resumedDeltas.map(change => change.seq),
    [...new Set(resumedDeltas.map(change => change.seq))].sort((a, b) => a - b));
  assert.ok(resumedDeltas.every(change => change.seq > hello.latestSeq));
  const resumedSuffix = resumedDeltas.map(change => change.delta).join('');
  assert.equal(backfill + resumedSuffix, entire);
  report.activeReconnect.postResumeRows = (resumedSuffix.match(/QA_SUSTAINED_ROW_/g) ?? []).length;
  report.activeReconnect.reassembledSha256 = sha(backfill + resumedSuffix);
  report.activeReconnect.singleFinalReply = true;
  report.activeReconnect.clearedActiveStore = true;
  await writeFile(join(out, 'after-live-reconnect-deltas.jsonl'), resumedDeltas.map(change => JSON.stringify(change)).join('\n') + '\n');
  await resumed.close();
  resumedObserver = undefined;
  const idleLimit = Date.now() + 180_000;
  for (;;) {
    const sessions = JSON.parse(await call(['sessions']));
    const main = sessions.find(item => item.id === 'main');
    if (main && main.status === 'idle') break;
    assert.ok(Date.now() < idleLimit, 'First turn did not visibly settle');
    await delay(1000);
  }
  const fresh = launch(['prompt', '--session', 'main', next]);
  assert.notEqual(fresh.child.pid, client.child.pid);
  assert.notEqual(fresh.child.pid, identity.pid);
  report.freshClientPid = fresh.child.pid;
  const freshTimeout = setTimeout(() => fresh.child.kill('SIGTERM'), 60_000);
  const reopened = await fresh.done.finally(() => clearTimeout(freshTimeout));
  await writeFile(join(out, 'fresh-client-stdout.txt'), reopened.stdout);
  await writeFile(join(out, 'fresh-client-stderr.txt'), reopened.stderr);
  assert.equal(reopened.code, 0);
  report.reopenedOutput = reopened.stdout.trim();
  await until(() => report.recoveredSha256 !== undefined, 180_000, 'actual follow-up model request');
  const catalog = JSON.parse(await readFile(join(home, 'state', 'session-catalog.json'), 'utf8'));
  const session = catalog.sessions.find(record => record.id === 'main');
  assert.ok(session);
  const byRole = rows => rows.filter(row => row.type === 'message').map(row => row.message);
  const deadline = Date.now() + 180_000;
  for (;;) {
    const rows = (await readFile(session.sessionFile, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    const history = byRole(rows);
    const assistant = history.filter(m => m.role === 'assistant').map(asText);
    if (assistant.at(-1) === 'QA_SUSTAINED_RECOVERED_OK') {
      report.persistedSha256 = sha(assistant.at(-2));
      await writeFile(join(out, 'main-transcript.jsonl'), await readFile(session.sessionFile));
      await writeFile(join(out, 'persisted-first-reply.txt'), assistant.at(-2));
      report.userTurns = history.filter(m => m.role === 'user').length;
      break;
    }
    assert.ok(Date.now() < deadline, 'Follow-up answer was not persisted');
    await delay(500);
  }
  await sample('after-reconnect');
  assert.equal(report.userTurns, 2);
  assert.equal(report.persistedSha256, report.expectedSha256);
  report.backgroundAndHistoryPass = report.emittedRows === count && report.recoveredSha256 === report.persistedSha256;
  assert.equal(report.reopenedOutput, 'QA_SUSTAINED_RECOVERED_OK', 'Fresh CLI did not print its actual reply');
  assert.equal(new Set(report.samples.map(s => s.instance)).size, 1);
  assert.deepEqual(report.calls, [first, sideFirst, next]);
  assert.equal(report.recoveredSha256, report.expectedSha256);
  assert.equal(new Set(report.samples.map(s => s.pid)).size, 1);
  assert.equal(new Set(report.samples.map(s => s.processStarted)).size, 1);
  const beforeRestart = await readFile(session.sessionFile);
  report.beforeRestartTranscriptSha256 = sha(beforeRestart);
  await stopVerified('service-stop-before-restart', identity.pid);
  const restarted = await call(['service', 'start']);
  await writeFile(join(out, 'service-start-after-restart.txt'), restarted);
  assert.match(restarted, enabledLine);
  await until(async () => {
    try {
      const e = JSON.parse(await readFile(endpointFile, 'utf8'));
      return e.state === 'ready' && e.instanceId !== identity.instance && /^Daemon: ready$/m.test(await call(['status']));
    } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  }, 60_000, 'replacement endpoint before sampling');
  await sample('after-agent-restart', true);
  assert.equal(report.samples.at(-1).sideSessionStatus, 'idle');
  assert.equal(sha(await readFile(sideFile)), sideBeforeRestartSha256);
  assert.equal(report.samples.at(-1).sessionStatus, 'idle');
  report.afterRestartTranscriptSha256 = sha(await readFile(session.sessionFile));
  assert.equal(report.afterRestartTranscriptSha256, report.beforeRestartTranscriptSha256);
  const afterRestartOutput = await call(['prompt', '--session', 'main', afterRestart]);
  await writeFile(join(out, 'restart-client-stdout.txt'), afterRestartOutput);
  assert.equal(afterRestartOutput.trim(), 'QA_SUSTAINED_RESTART_OK');
  const finalTranscript = await readFile(session.sessionFile);
  const finalRows = byRole(finalTranscript.toString('utf8').trim().split('\n').map(line => JSON.parse(line)));
  assert.deepEqual(finalRows.filter(m => m.role === 'user').map(asText), [first, next, afterRestart]);
  assert.deepEqual(finalRows.filter(m => m.role === 'assistant').map(asText), [entire, 'QA_SUSTAINED_RECOVERED_OK', 'QA_SUSTAINED_RESTART_OK']);
  await writeFile(join(out, 'after-restart-transcript.jsonl'), finalTranscript);
  report.finalUserTurns = 3;
  const bRestoredReply = await call(['prompt', '--session', sideSessionId, sideAfter]);
  assert.equal(bRestoredReply.trim(), sideRestartReply);
  const bRestoredHistory = await readFile(sideFile);
  assert.deepEqual(bRestoredHistory.subarray(0, bHistoryAtCompletion.length), bHistoryAtCompletion);
  assert.deepEqual(messages(bRestoredHistory).map(message => [message.role, asText(message)]),
    [['user', sideFirst], ['assistant', sideReply], ['user', sideAfter], ['assistant', sideRestartReply]]);
  assert.equal(report.restartedSideModelSha256, sha(sideReply));
  report.parallel.afterRestartSha256 = report.restartedSideModelSha256;
  report.parallel.historyUnchangedOnRestart = true;
  report.parallel.finalUserTurns = 2;
  await writeFile(join(out, 'parallel-b-after-restart-transcript.jsonl'), bRestoredHistory);
  await writeFile(join(out, 'parallel-b-restart-client-stdout.txt'), bRestoredReply);
  await delay(3500);
  assert.deepEqual(findJob(JSON.parse(await call(['jobs']))), jobRecord);
  const finalScheduledRows = JSON.parse(await call(['runs'])).filter(record => record.jobId === scheduledJobId);
  assert.deepEqual(finalScheduledRows, [scheduledSettled]);
  const scheduledBytesAfterRestart = await readFile(scheduledPath);
  assert.deepEqual(scheduledBytesAfterRestart, scheduledBytesAtSettle);
  assert.equal((await stat(scheduledPath)).mtimeMs, scheduledStat.mtimeMs);
  assert.deepEqual(report.schedule.modelRequests.map(request => request.step), ['edit-request', 'tool-receipt']);
  report.schedule.afterRestart = { sameJobAndRun: true, sameFileBytesAndMtime: true,
    sha256: sha(scheduledBytesAfterRestart), executions: finalScheduledRows.length, modelCalls: report.schedule.modelRequests.length };
  await writeFile(join(out, 'scheduled-file-final.txt'), scheduledBytesAfterRestart);
  assert.deepEqual(report.calls, [first, sideFirst, next, afterRestart, sideAfter]);
  assert.equal(report.restartedModelSha256, report.expectedSha256);
  report.restartPass = true;
  report.result = 'pass';
} catch (e) {
  report.result = 'fail'; report.error = e.stack; process.exitCode = 1;
} finally {
  report.finished = new Date().toISOString();
  if (client?.child.exitCode === null && !client.child.killed) client.child.kill('SIGTERM');
  if (observer) await observer.close().catch(() => undefined);
  if (resumedObserver) await resumedObserver.close().catch(() => undefined);
  if (observerRows.length) await writeFile(join(out, 'live-protocol-deltas.jsonl'), observerRows.map(record => JSON.stringify(record)).join('\n') + '\n');
  if (serviceTouched) {
    try {
      await stopVerified('service-final-stop', (restartedIdentity ?? identity)?.pid);
      if (!windows) await writeFile(join(out, 'service-final-uninstall.txt'), await call(['service', 'uninstall']));
      report.cleanupVerified = true;
    } catch (error) {
      report.cleanupError = error.message;
      report.result = 'fail';
      process.exitCode = 1;
    }
  }
  report.finished = new Date().toISOString();
  fixtureStop.abort();
  if (server) { server.closeAllConnections(); server.close(); }
  await store(); console.log(JSON.stringify({ result: report.result, output: out, error: report.error, durationMs: report.streamDurationMs }));
}
