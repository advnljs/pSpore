import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const { qa_home: home, qa_evidence: evidence, qa_cli: binary, qa_node: node, qa_fixture: fixture, qa_port: port } = process.env;
const exec = promisify(execFile);
const cli = async (...args) => (await exec(binary,['--home', home, ...args],{ timeout:30_000 })).stdout;
const json = async file => JSON.parse(await readFile(file, 'utf8'));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const history = home => join(home, 'state', 'session-catalog.json');
const markers = ['QA_AGGREGATE_DONE', 'QA_CHILD_DELIVERY_A_ACK', 'QA_CHILD_DELIVERY_B_ACK'];
const instance = status => status.match(/^Instance: ([a-f0-9-]+)$/m)?.[1];
const current = async () => {
  try {
    const status = await cli('status');
    return /^Daemon: ready$/m.test(status) ? instance(status) : undefined;
  } catch { return undefined; }
};
const report={result:'running'};
const save = (name, data) => writeFile(join(evidence,name),data);
try {
  report.version=(await cli('version')).trim();
  assert.match(report.version,/^pSpore 0\.1\.66\b/);
  report.fixtureSha256=hash(await readFile(fixture));
  assert.equal(report.fixtureSha256,'d4499a6827fd745b04da2f3440ec479818230b1e72c068df4397820b7b39e0b5');
  const prior = await json(join(evidence,'p4-report.json'));
  assert.equal(prior.status,'pass');
  assert.equal(prior.cliExit.code,0);
  assert.deepEqual(prior.approvalRecords.map(record => [record.capability,record.toolId]),
    [['agent.spawn','call_qa_spawn_a'],['agent.spawn','call_qa_spawn_b'],['agent.message','call_qa_join']]);
  assert.deepEqual(prior.children.map(child => child.result.summary).sort(),['QA_CHILD_A=78','QA_CHILD_B=222']);
  const endpoint = join(home,'run','endpoint.json');
  const before=await current();
  assert.ok(before);
  const existing=(await json(history(home))).sessions.find(row=>row.id==='main');
  const priorFile=await readFile(existing.sessionFile);
  for(const marker of markers) assert.ok(priorFile.toString('utf8').includes(marker),marker);
  await save('parent-before-restart.jsonl',priorFile);
  await save('restart-service.txt',await cli('service','restart'));
  let now;
  for(const deadline=Date.now()+50_000; Date.now()<deadline; ) {
    try {
      const currentEndpoint=await json(endpoint);
      if (currentEndpoint.state==='ready' && currentEndpoint.instanceId!==before && currentEndpoint.instanceId===await current()) {
        now=currentEndpoint.instanceId;
        break;
      }
    } catch (error) {
      if(error.code!=='ENOENT')throw error;
    }
    await delay(100);
  }
  assert.ok(now, 'different Agent did not become ready');
  const restored=(await json(history(home))).sessions.find(row=>row.id==='main');
  assert.equal(restored.sessionFile,existing.sessionFile);
  const restoredBytes=await readFile(restored.sessionFile);
  assert.deepEqual(restoredBytes,priorFile);
  assert.deepEqual(JSON.parse(await cli('agents')),[]);
  await save('parent-after-restart-before-new-turn.jsonl',restoredBytes);
  const [release, newPrompt]=await Promise.all([
    exec(node,[fixture,'auto',port,'restored','30'],{timeout:35_000}),
    cli('prompt','--session','main','QA_AFTER_RESTART'),
  ]);
  assert.equal(newPrompt.trim(),'QA_AFTER_RESTART_DONE');
  await save('post-restart-cli.txt',newPrompt);
  await save('post-restart-fixture.txt',release.stdout);
  const finalFile=await readFile(restored.sessionFile);
  assert.deepEqual(finalFile.subarray(0,priorFile.length),priorFile);
  const events=(await readFile(join(evidence,'fixture/model.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
  const restoreRequest=events.filter(event=>event.kind==='request'&&event.latestUserTags.includes('QA_AFTER_RESTART'));
  assert.equal(restoreRequest.length,1);
  for(const marker of markers) assert.ok(restoreRequest[0].tags.includes(marker),marker);
  await save('parent-after-restart-and-followup.jsonl',finalFile);
  const result={
    result:'pass', beforeInstance:before, afterInstance:now, parentSession:'main',
    parentBeforeSha256:hash(priorFile), parentAfterSha256:hash(restoredBytes),
    receiptsInRealModelContext:markers, followupOutput:newPrompt.trim(),
    approvals:prior.approvalRecords, childSummaries:prior.children.map(child=>child.result.summary).sort(),
    total:300, liveChildrenAfterRestart:0, restoreRequests:restoreRequest.length,
  };
  Object.assign(report,result);
} catch(error) {
  report.result='fail';report.error=error.stack;process.exitCode=1;
} finally {
  await save('p4-restart-report.json',JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify(report));
}
