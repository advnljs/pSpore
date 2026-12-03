import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { action, auto, cli, clickGui, finish, focus, gui, home, pending, prompt, read, renderer, sendTui, snap, state, term, until, write } from './native-controls.mjs';
const started=performance.now();
const entry=process.env.qa_protocol;
const {ProtocolClient}=await import(pathToFileURL(entry).href);
const observer=new ProtocolClient({socketPath:join(home,'run/daemon.sock'),clientId:'qa-p4-observer',connectTimeoutMs:3500});
await observer.connect();
const approvalRecords=[];
const readStatus=()=>observer.command('status.get',{});
try {
  await clickGui('#session-list .session-item','QA_P0_INITIALIZE');
  const releasing=auto('aggregate',240);
  const main=prompt('main','QA_AGGREGATE','p4-aggregate-cli');
  for (const [toolId,capability,picture] of [
    ['call_qa_spawn_a','agent.spawn','spawn-a'],
    ['call_qa_spawn_b','agent.spawn','spawn-b'],
    ['call_qa_join','agent.message','join'],
  ]) {
    const actual=await until(async()=>{
      const snapshot=await readStatus();
      const decision=Object.values(snapshot.approvals).find(item=>item.toolCallId===toolId);
      const visible=(await state()).approval;
      return decision?.capability===capability&&visible?.capability===capability?decision:false;
    },'native approval '+toolId,30000);
    assert.equal(actual.sessionId,'main');
    assert.ok(actual.allowedScopes.includes('once'));
    approvalRecords.push({id:actual.id,toolId,capability,target:actual.canonicalTarget,agentPath:actual.agentPath});
    await focus(gui);
    await snap(gui,'p4-approval-'+picture+'-1920x1080');
    await clickGui('#approval-actions button','仅此一次');
    await until(async()=> !(await readStatus()).approvals[actual.id], 'approved '+toolId);
  }
  assert.equal((await releasing.done).code,0);
  const cliExit=await main.done;
  const records=await until(async()=>{
    const snapshot=await readStatus();
    const items=Object.values(snapshot.agents).filter(x=>x.parentId==='main' || x.parentAgentId==='main');
    if(items.length===2 && items.every(x=>x.status==='succeeded')) return items;
    const derived=Object.values(snapshot.agents).filter(x=>x.workspaceMode==='shared-read'&&x.status==='succeeded');
    return derived.length===2&&derived;
  },'two succeeded child records',30000);
  for(const row of records) { assert.equal(row.workspaceMode,'shared-read'); assert.deepEqual(row.result?.changedFiles,[]); }
  assert.equal(new Set(records.map(x=>x.id)).size,2);
  const summaries=records.map(x=>x.result.summary).sort();
  assert.deepEqual(summaries,['QA_CHILD_A=78','QA_CHILD_B=222']);
  const cliAgents=await cli('agents');
  const cliRecords=JSON.parse(cliAgents);
  assert.equal(cliRecords.length,2);
  assert.deepEqual(cliRecords.map(row=>row.result.summary).sort(),summaries);
  await writeFile(join(process.env.qa_evidence,'p4-cli-agents.json'),cliAgents);
  await sendTui('/agents');
  await until(async()=>{
    const terminalOutput=await read('tui.raw');
    return summaries.every(summary=>terminalOutput.includes(summary));
  },'both child results in real TUI');
  await focus(term);
  await snap(term,'p4-tui-child-status-160x45');
  await focus(gui);
  await until(async()=> (await state()).selected.includes('QA_P0_INITIALIZE') &&
    (await renderer.evaluate('document.body.innerText.includes("QA_AGGREGATE_DONE|A=78|B=222|TOTAL=300")')),
  'aggregate visible in the real desktop',20000);
  await snap(gui,'p4-gui-parent-history-1920x1080');
  const catalog=JSON.parse(await readFile(join(home,'state/session-catalog.json'),'utf8'));
  const mainRecord=catalog.sessions.find(row=>row.id==='main');
  const transcript=await until(async()=>{
    const raw=await readFile(mainRecord.sessionFile,'utf8');
    return ['QA_AGGREGATE_DONE|A=78|B=222|TOTAL=300','QA_CHILD_DELIVERY_A_ACK','QA_CHILD_DELIVERY_B_ACK'].every(x=>raw.includes(x))&&raw;
  },'persisted aggregate and two delivery acknowledgements',20000);
  assert.ok(approvalRecords.length===3);
  await write('p4-report.json',{status:'pass',elapsedMs:Math.round(performance.now()-started),approvalRecords,
    children:records.map(r=>({id:r.id,parent:r.parentId??r.parentAgentId,workspaceMode:r.workspaceMode,result:r.result})),cliExit,persistentAggregate:true,transcriptLines:transcript.trim().split('\n').length});
  await action('P4-pass',{childIds:records.map(x=>x.id)});
  console.log('P4 PASS: approved two spawns and one join via GUI, two genuine child reads and two delivery acknowledgements.');
} catch(error) {
  await write('p4-debug.json',{error:String(error),approvalRecords,state:await state().catch(()=>null),pending:await pending().catch(()=>null)});
  throw error;
} finally {await observer.close(); finish();}
