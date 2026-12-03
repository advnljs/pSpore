import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const { qa_evidence: evidence, qa_home: home } = process.env;
const read = (name) => readFile(join(evidence, name), 'utf8');
const jsonl = (text) => text.trim().split('\n').map(JSON.parse);
const p4 = JSON.parse(await read('p4-report.json'));
const events = jsonl(await read('fixture/model.jsonl'));
const approvals = jsonl(await readFile(join(home, 'state/audit/approvals.jsonl'), 'utf8'));
const desktopPid = Number((await read('client-pids.txt')).match(/^GUI PID (\d+),/)?.[1]);
assert.ok(Number.isSafeInteger(desktopPid) && desktopPid > 0);
const records = p4.approvalRecords.map((pending) => {
  assert.deepEqual(pending.agentPath, ['main']);
  assert.equal(pending.target, 'main');
  const matches = approvals.filter(({ approvalId }) => approvalId === pending.id);
  assert.equal(matches.length, 1, pending.toolId);
  const [audit] = matches;
  assert.equal(audit.sessionId, 'main');
  assert.equal(audit.capability, pending.capability);
  assert.equal(audit.canonicalTarget, pending.target);
  assert.equal(audit.resolution.approved, true);
  assert.equal(audit.resolution.scope, 'once');
  assert.match(audit.resolution.actor, new RegExp(`^electron-${desktopPid}-[0-9a-f-]+$`));
  return { ...pending, sessionId: audit.sessionId, resolution: audit.resolution };
});
assert.equal(approvals.length, 3);
assert.equal(records.length, 3);
assert.equal(events.filter(({ kind }) => kind === 'fixture-error' || kind === 'connection-closed').length, 0);

const stages = ['bootstrap', 'spawn', 'child-read-a', 'child-read-b', 'child-a', 'child-b',
  'join', 'aggregate', 'ack-child-a', 'ack-child-b', 'restored'];
const releases = events.filter(({ kind }) => kind === 'released');
assert.deepEqual(releases.map(({ stage }) => stage).sort(), [...stages].sort());
const requests = events.filter(({ kind }) => kind === 'request');
const completions = events.filter(({ kind }) => kind === 'completed');
const releasedIds = releases.map(({ id }) => id).sort();
assert.equal(new Set(releasedIds).size, stages.length);
assert.deepEqual(requests.map(({ id }) => id).sort(), releasedIds);
assert.deepEqual(completions.map(({ id }) => id).sort(), releasedIds);

const parentBefore = jsonl(await read('parent-before-restart.jsonl'));
const aggregateText = 'QA_AGGREGATE_DONE|A=78|B=222|TOTAL=300';
assert.equal((await read('p4-aggregate-cli.txt')).trim(), aggregateText);
for (const marker of [aggregateText, 'QA_CHILD_DELIVERY_A_ACK', 'QA_CHILD_DELIVERY_B_ACK']) {
  assert.equal(parentBefore.filter(({ type, message }) =>
    type === 'message' && message?.role === 'assistant' &&
    message.content.some(({ text }) => text === marker)).length, 1, marker);
}
const inputManifest = await read('inputs.json');
const inputSha256 = createHash('sha256').update(inputManifest).digest('hex');
const children = p4.children.slice().sort((left, right) => left.result.summary.localeCompare(right.result.summary));
const childExecutions = children.map((child, index) => {
  const group = ['a', 'b'][index];
  const tag = `QA_CHILD_${group.toUpperCase()}`;
  assert.equal(child.parent, 'main');
  const execution = (stage) => {
    const released = releases.find((event) => event.stage === stage);
    const request = requests.find((event) => event.id === released.id);
    assert.deepEqual(request.latestUserTags, [tag]);
    return request;
  };
  const readRequest = execution(`child-read-${group}`);
  const resultRequest = execution(`child-${group}`);
  const receipt = execution(`ack-child-${group}`);
  assert.equal(receipt.latestChildResultTag, tag);
  assert.deepEqual(resultRequest.recentToolResults, [`call_qa_read_${group}`]);
  assert.equal(requests.filter((request) => request.latestUserTags.includes(tag)).length, 3);
  return { id: child.id, parent: child.parent, summary: child.result.summary, reads: 1, completed: 1,
    parentReceipts: 1, requestIds: [readRequest.id, resultRequest.id, receipt.id] };
});
const report = { result: 'pass', channel: 'native electron/cmdline/xterm',
  inputSha256, desktopPid, approvalRecords: records, children: childExecutions,
  aggregateText, stageCount: stages.length, fixtureErrors: 0 };
await writeFile(join(evidence, 'p4-executions.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report));
