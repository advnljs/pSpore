import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {dirname,isAbsolute,join,relative} from 'node:path';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {submitDesktopTask} from './gui-task.mjs';

const [entry, root, mode, expectedModulesArg] = process.argv.slice(2);
assert.ok(['seed', 'full', 'overlay'].includes(mode));
const seedOnly = mode === 'seed';
const upgraded = mode === 'overlay';
const home=join(root,'h');
const evidence=join(root,seedOnly?'prior-evidence':'evidence');
const endpointFile=join(home,'run','endpoint.json');
const dist=dirname(dirname(entry));
const {ProtocolClient}=await import(pathToFileURL(join(dist,'protocol/client.js')));
const run=promisify(execFile);
const env={...process.env,PI_OFFLINE:'1'};
const report={platform:process.platform,entry,home,runtime:process.execPath,cases:{},modelRequests:[],started:new Date().toISOString()};
const cli=(args,input)=>{
  const invokedAt=performance.now();
  const invocation=run(process.execPath,[entry,'--home',home,...args],{env,windowsHide:true,timeout:80000,maxBuffer:1<<20});
  if(input!==undefined)invocation.child.stdin.end(input);
  return invocation.then(
    ({stdout,stderr})=>({code:0,stdout:stdout.trim(),stderr:stderr.trim(),elapsedMs:performance.now()-invokedAt}),
    error=>({code:error.code??null,stdout:error.stdout?.trim(),stderr:error.stderr?.trim(),elapsedMs:performance.now()-invokedAt}),
  );
};
const check=async(args,input)=>{
  const result=await cli(args,input);
  assert.equal(result.code,0,JSON.stringify(result));
  return result.stdout;
};
const endpoint=async()=>{
  try{
    const state=JSON.parse(await readFile(endpointFile,'utf8'));
    return {pid:state.pid,instanceId:state.instanceId,phase:state.state,socket:state.socket};
  }catch(error){
    if(error.code==='ENOENT')return null;
    throw error;
  }
};
const info=stdout=>({
  phase:/^Daemon: (.+)$/m.exec(stdout??'')?.[1]?.trim()??null,
  instanceId:/^Instance: (.+)$/m.exec(stdout??'')?.[1]?.trim()??null,
});
async function eventually(previousInstanceId){
  const deadline=performance.now()+30000;
  while(performance.now()<deadline){
    const state=await endpoint();
    if(state&&state.phase==='ready'&&state.instanceId!==previousInstanceId){
      const relativePath=relative(home,state.socket);
      assert.ok(relativePath&&!relativePath.startsWith('..')&&!isAbsolute(relativePath));
      const client=new ProtocolClient({socketPath:state.socket,clientId:'qa-service-ready',connectTimeoutMs:8000});
      try{
        const hello=await client.connect();
        if(hello.instanceId===state.instanceId&&hello.snapshot.daemon.phase==='ready')return state;
      }finally{await client.close();}
    }
    await delay(50);
  }
  throw Error('No authenticated new instance reached ready');
}
const legacyPrompt = 'QA_065_UPGRADE_PERSISTED 存档';
const firstPrompt = seedOnly ? legacyPrompt : 'QA_066_READY_FIRST 中文档案';
const secondPrompt = 'QA_066_READY_AFTER_RESTART';
const desktopPrompt = 'QA_066_普通桌面任务';
const sideTitles = ['QA stored session A','QA stored session B','QA stored session C'];
const sidePrompts = sideTitles.map(title => title + ' 中文存档');
const expectedPrompts = seedOnly ? [legacyPrompt, ...sidePrompts] : [firstPrompt, secondPrompt, desktopPrompt];
const earlierPrompts = upgraded ? [legacyPrompt] : [];
const model = 'qa-066-release-readiness';
const answer = input => '已收到：' + input;
const asText = input => typeof input === 'string' ? input : (input ?? []).map(part => part.text ?? '').join('');
const fixture = createServer((request,response) => {
  void(async() => {
    if (request.method === 'GET' && request.url === '/v1/models') {
      response.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({data:[{id:model}]}));
      return;
    }
    assert.equal(request.method,'POST');
    assert.equal(request.url,'/v1/chat/completions');
    const body=[];
    for await(const part of request)body.push(part);
    const requestBody=JSON.parse(Buffer.concat(body));
    assert.equal(requestBody.model,model);
    const messages=requestBody.messages.filter(message=>['user','assistant'].includes(message.role))
      .map(message=>({role:message.role,text:asText(message.content)}));
    report.modelRequests.push(messages);
    assert.ok(report.modelRequests.length<=expectedPrompts.length);
    const index=report.modelRequests.length-1;
    const prompt=expectedPrompts[index];
    const expected=(seedOnly ? [] : [...earlierPrompts, ...expectedPrompts.slice(0,index)]).flatMap(previous=>[{role:'user',text:previous},{role:'assistant',text:answer(previous)}]);
    assert.deepEqual(messages,[...expected,{role:'user',text:prompt}]);
    response.writeHead(200,{'content-type':'text/event-stream'});
    const emit = (delta,finish_reason) => response.write('data: '+JSON.stringify({
      id:'qa-066-early-'+report.modelRequests.length,object:'chat.completion.chunk',created:1,model,
      choices:[{index:0,delta,finish_reason}],
    })+'\n\n');
    emit({role:'assistant',content:answer(prompt)},null);
    emit({},'stop');
    response.end('data: [DONE]\n\n');
  })().catch(error => {
    report.fixtureError=error.message;
    if(!response.headersSent)response.writeHead(500);
    response.end();
  });
});
async function transition(label,verb,previous,prompt,beforePrompt){
  const event = report.cases[label] = {verb, previousInstanceId:previous??null};
  event.service=await cli(['service',verb]);
  const returned=performance.now();
  const firstStatus=cli(['status']);
  const endpointAtReturn=endpoint();
  const [status, earlyEndpoint]=await Promise.all([firstStatus,endpointAtReturn]);
  event.immediateStatus={...status,...info(status.stdout)};
  event.endpointAtReturn=earlyEndpoint;
  assert.equal(event.service.code,0);
  assert.equal(status.code,0,JSON.stringify(status));
  assert.equal(event.immediateStatus.phase,'ready');
  assert.equal(earlyEndpoint?.phase,'ready');
  assert.equal(earlyEndpoint.instanceId,event.immediateStatus.instanceId);
  assert.notEqual(earlyEndpoint.instanceId,previous);
  await beforePrompt?.();
  event.firstPrompt=await cli(['prompt','--session','main',prompt]);
  assert.equal(event.firstPrompt.code,0,JSON.stringify(event.firstPrompt));
  assert.equal(event.firstPrompt.stdout,answer(prompt));
  event.eventual=await eventually(previous);
  event.elapsedFromServiceReturnToAuthenticatedReadyMs=performance.now()-returned;
  event.eventualStatus=info(await check(['status']));
  assert.equal(event.eventualStatus.phase,'ready');
  assert.equal(event.eventualStatus.instanceId,event.eventual.instanceId);
  event.immediateNewInstanceReady=event.immediateStatus.code===0&&event.immediateStatus.phase==='ready'
    &&event.immediateStatus.instanceId===event.eventual.instanceId;
  return event.eventual.instanceId;
}
const sha = value => createHash('sha256').update(value).digest('hex');
async function transcriptBytes() {
  const catalog = JSON.parse(await readFile(join(home,'state','session-catalog.json'),'utf8'));
  const entries = await Promise.all(catalog.sessions.map(async row => [row.id, await readFile(row.sessionFile)]));
  return Object.fromEntries(entries);
}
async function transcripts() {
  return Object.fromEntries(Object.entries(await transcriptBytes()).map(([id, body]) => [id, sha(body)]));
}
const sessionIdentities = async () => JSON.parse(await check(['sessions']))
  .map(({id,title})=>({id,title})).sort((a,b)=>a.id.localeCompare(b.id));

let serviceUsed=false;
await mkdir(evidence,{recursive:true});
try{
  report.version=await check(['version']);
  assert.match(report.version, seedOnly ? /^pSpore 0\.1\.65\b/ : /^pSpore 0\.1\.66\b/);
  report.serviceModuleHashes={};
  for(const name of ['service/system-service.js','service/on-demand-service.js','cli/main.js']){
    report.serviceModuleHashes[name]=createHash('sha256').update(await readFile(join(dist,name))).digest('hex');
  }
  if (!seedOnly) {
    const {runLinuxProcessDiagnostics} = await import(pathToFileURL(join(dist,'shell/linux-process-diagnostics.js')));
    const sample = await runLinuxProcessDiagnostics('standard');
    assert.equal(sample.scope, 'standard');
    assert.equal(sample.runtime, 'node');
    assert.equal(sample.processes.length, 10);
    assert.ok(sample.processes.every((row, index) => !index || sample.processes[index - 1].workingSetBytes >= row.workingSetBytes));
    const byPid = new Map(sample.processes.map(row => [row.pid, row]));
    assert.ok(sample.permissionDeniedPids.every(pid => byPid.get(pid)?.imagePath === null));
    report.standardProcessDiagnostics={rows:sample.processes.length,workingSetSorted:true,pathDenials:sample.permissionDeniedPids.length};
    const modules = JSON.parse(await readFile(expectedModulesArg, 'utf8'));
    report.tuiV2ModuleHashes = {};
    for (const [name, expected] of Object.entries(modules)) {
      const actual = sha(await readFile(join(dist, 'ui', 'tui', name)));
      assert.equal(actual, expected, name);
      report.tuiV2ModuleHashes[name] = actual;
    }
  }
  let prior;
  if (upgraded) {
    prior = JSON.parse(await readFile(join(root, 'prior-evidence', 'report.json'), 'utf8'));
    assert.equal(prior.status, 'pass');
    assert.deepEqual(await transcripts(), prior.transcripts);
  }
  if(process.platform==='linux'){
    const linger=await run('loginctl',['show-user',String(process.getuid()),'-p','Linger','--value'],{timeout:6000});
    assert.equal(linger.stdout.trim(),'yes','Use an existing linger-enabled QA account');
  }
  await new Promise((resolve,reject)=>fixture.listen(0,'127.0.0.1',resolve).once('error',reject));
  assert.equal(fixture.address().address,'127.0.0.1');
  if (!upgraded) await check(['init']);
  await check(['config','set','custom-openai',model,`http://127.0.0.1:${fixture.address().port}/v1`,'chat','off']);
  await check(['config','key'],'qa-synthetic-placeholder\n');
  serviceUsed=true;
  const instance=await transition(upgraded?'legacy-history-start':'configured-empty-start','start',undefined,firstPrompt,
    async () => {
      if (!upgraded) return;
      const restored = await sessionIdentities();
      assert.deepEqual(restored, prior.seededSessions);
      const records = await transcriptBytes();
      const baseline = JSON.parse(await readFile(join(root, 'prior-evidence', 'transcript-baseline.json'), 'utf8'));
      const empty = restored.find(({title}) => title === 'QA empty session').id;
      assert.deepEqual(Object.keys(records).sort(), Object.keys(baseline).sort());
      const verified = {};
      for (const [id, body] of Object.entries(records)) {
        const original = Buffer.from(baseline[id], 'base64');
        assert.equal(sha(original), prior.transcripts[id]);
        if (id === empty) {
          const originalRecords = original.toString().trim().split('\n').map(line => JSON.parse(line));
          assert.ok(originalRecords.every(record => record.type !== 'message'));
          assert.deepEqual(body.subarray(0, original.length), original);
          const appended = body.subarray(original.length).toString().trim();
          if (appended) {
            const extra = appended.split('\n').map(line => JSON.parse(line));
            assert.deepEqual(extra.map(({type}) => type), ['model_change', 'thinking_level_change']);
            assert.equal(extra[0].provider, 'custom-openai');
            assert.equal(extra[0].modelId, model);
            assert.equal(extra[1].thinkingLevel, 'off');
            report.emptySessionMetadata = extra.map(({type}) => type);
          }
        } else {
          assert.deepEqual(body, original, 'Changed conversation bytes for '+id);
          assert.ok(body.toString().trim().split('\n').map(line => JSON.parse(line)).some(record => record.type === 'message'));
          verified[id] = sha(body);
        }
      }
      report.originalUpgradeSessions = restored;
      report.originalUpgradeTranscripts = verified;
    });
  if (!upgraded) {
    for (const title of [...sideTitles, 'QA empty session']) await check(['session','new',title]);
  }
  report.seededSessions=await sessionIdentities();
  if (seedOnly) {
    for (const [index, title] of sideTitles.entries()) {
      const {id} = report.seededSessions.find(session => session.title === title);
      assert.equal(await check(['prompt','--session',id,sidePrompts[index]]), answer(sidePrompts[index]));
    }
    const original = await transcriptBytes();
    await writeFile(join(evidence,'transcript-baseline.json'), JSON.stringify(
      Object.fromEntries(Object.entries(original).map(([id, body]) => [id, body.toString('base64')]))));
    assert.deepEqual(report.modelRequests.map(request=>request.length),[1,1,1,1]);
  } else {
    const restarted=await transition('saved-sessions-restart','restart',instance,secondPrompt);
    report.gui=await submitDesktopTask({home,root,evidence,previousAnswer:answer(secondPrompt),prompt:desktopPrompt,answer:answer(desktopPrompt)});
    assert.equal((await endpoint())?.instanceId,restarted);
    assert.deepEqual(report.modelRequests.map(request=>request.length),upgraded?[3,5,7]:[1,3,5]);
  }
  report.transcripts=await transcripts();
  assert.ok(!report.fixtureError);
  report.status='pass';
}catch(error){report.status='fail';report.error=error.stack;}
finally{
  if(serviceUsed){
    report.cleanup=await cli(['service','uninstall']);
    report.serviceAfterCleanup=await cli(['service','status']);
    if(report.cleanup.code!==0||!/^Active: no$/m.test(report.serviceAfterCleanup.stdout??''))report.status='fail';
  }
  fixture.closeAllConnections();
  fixture.close();
  report.finished=new Date().toISOString();
  await writeFile(join(evidence,'report.json'),JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify({status:report.status,version:report.version,platform:report.platform,error:report.error,
    immediate:Object.fromEntries(Object.entries(report.cases).map(([label,value])=>[label,{code:value.service?.code,
      phase:value.immediateStatus?.phase,instance:value.immediateStatus?.instanceId,endpoint:value.endpointAtReturn?.phase,
      ready:value.immediateNewInstanceReady,eventual:value.eventual?.instanceId}])),gui:report.gui,cleanup:report.cleanup?.code}));
  process.exitCode=report.status==='pass'?0:1;
}
