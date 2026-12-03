import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const { qa_evidence: out, qa_home: home, qa_cli: executable, qa_node: node, qa_fixture: fixture, qa_port: port } = process.env;
assert.ok(out && home && executable && node && fixture && port);
const path = name => join(out, name);
const read = name => readFile(path(name), 'utf8');
const write = (name, value) => writeFile(path(name), JSON.stringify(value, null, 2) + '\n');
const action = (kind, value) => appendFile(path('native-actions.jsonl'), JSON.stringify({ time: new Date().toISOString(), kind, value }) + '\n');
async function until(fn, name, ms = 12_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const seen = await fn();
    if (seen) return seen;
    await delay(90);
  }
  throw Error('Timed out: ' + name);
}
async function cli(...args) {
  return (await exec(executable, ['--home', home, ...args], { timeout: 15000, maxBuffer: 5_000_000 })).stdout;
}
function background(args, name) {
  const child = spawn(args[0], args.slice(1), { stdio: ['ignore', 'pipe', 'pipe'] });
  const log = createWriteStream(path(name), { flags: 'wx' });
  child.stdout.pipe(log,{end:false});
  child.stderr.pipe(log,{end:false});
  const done = new Promise((ok, no) => {
    child.once('error', no);
    child.once('close', (code, signal) => { log.end(); ok({code,signal}); });
  });
  return {child, done};
}
const auto = (name, secs=90) => background([node,fixture,'auto',port,name,String(secs)], 'auto-'+name+'.jsonl');
const prompt = (session, text, name) => background([executable,'--home',home,'prompt','--session',session,text], name+'.txt');
async function pending() { return (await (await fetch('http://127.0.0.1:'+port+'/pending')).json()); }
async function waitPending(tag) {
  return until(async () => (await pending()).find(x => x.latestUserTags.includes(tag)), 'model request '+tag, 20000);
}
async function external(command, ...args) {
  return (await exec(command,args,{timeout:6500})).stdout.trim();
}
const x = (...args) => external('xdotool', ...args);
const native = async () => {
  const listed = await external('wmctrl', '-lp').catch(error => {
    if (error.stderr?.includes('BadWindow')) return '';
    throw error;
  });
  return listed.split('\n').filter(Boolean).map(row => ({ id: row.split(/\s+/)[0], title: row.trim() }));
};
const findWindow = async name => (await native()).find(row => row.title.endsWith(name))?.id;
async function focus(id) { await x('windowactivate','--sync',id); }
async function snap(id, name) { await external('import','-window',id,path(name+'.png')); }
async function focusTitle() { return x('getwindowfocus','getwindowname'); }

const cdpPort = (await read('desktop.log')).match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//)?.[1];
assert.ok(cdpPort, 'Native Electron did not publish a local debug observer');
async function targets() {
  return (await (await fetch('http://127.0.0.1:'+cdpPort+'/json/list')).json());
}
async function openCdp(entry) {
  const socket = new WebSocket(entry.webSocketDebuggerUrl);
  await once(socket,'open');
  let last=0;
  const listeners=new Map();
  socket.addEventListener('message',event=>{
    const reply=JSON.parse(event.data);
    listeners.get(reply.id)?.(reply);
  });
  function request(method,params={}) {
    const id=++last;
    return new Promise((yes,no)=>{
      const timer=setTimeout(()=>{listeners.delete(id);no(new Error(method+' timed out'));},4000);
      listeners.set(id,res=>{
        clearTimeout(timer); listeners.delete(id);
        if(res.error) no(new Error(res.error.message)); else yes(res.result);
      });
      socket.send(JSON.stringify({id,method,params}));
    });
  }
  return {
    async evaluate(expression) {
      const reply = await request('Runtime.evaluate',{expression,returnByValue:true});
      if(reply.exceptionDetails) throw Error(reply.exceptionDetails.exception?.description ?? 'Observer expression failed');
      return reply.result.value;
    },
    close:()=>socket.close(),
  };
}
const renderer=await openCdp(await until(async()=> (await targets()).find(item=>item.url.endsWith('/renderer/index.html')),'desktop renderer'));
const gui=await until(()=>findWindow(' pSpore'),'native pSpore window');
const term=await until(()=>findWindow(' pSpore QA real TUI'),'native xterm');
async function state() {
  return renderer.evaluate(`(() => {
    const e=id=>document.getElementById(id);
    const text=id=>e(id)?.textContent.trim() ?? '';
    const visible=id=>!!e(id)?.getClientRects().length && getComputedStyle(e(id)).visibility==='visible';
    const sessions=[...document.querySelectorAll('#session-list .session-item')].map(x=>({id:x.querySelector('strong')?.textContent.trim(),label:x.textContent.trim(),selected:x.classList.contains('selected')}));
    return {viewport:[innerWidth,innerHeight],visibility:document.visibilityState,focused:document.hasFocus(),ready:document.documentElement.dataset.ready,
      connection:document.querySelector('.connection-badge')?.className, connectionLabel:document.querySelector('.connection-badge')?.textContent.trim(),
      sessions, selected:sessions.find(x=>x.selected)?.label ?? '', queue:visible('message-queue')?text('message-queue'):'',
      approval:visible('approval-overlay') ? {capability:text('approval-capability'),target:text('approval-target'),summary:text('approval-summary'),buttons:[...e('approval-actions').querySelectorAll('button')].map(b=>b.textContent.trim())}:null,
      compaction:visible('compaction-panel')?text('compaction-panel'):'', draft:e('composer-input')?.value ?? '',
      sendDisabled:e('send-button')?.disabled
    };
  })()`);
}
async function clickObserved(session, id, selector, filter) {
  const location = await until(()=>session.evaluate(`(() => {
    const items=[...document.querySelectorAll(${JSON.stringify(selector)})];
    const target=items.find(element=>${filter ?? 'true'});
    const rect=target?.getBoundingClientRect();
    if (!rect?.width || !rect.height || getComputedStyle(target).visibility!=='visible') return;
    return [Math.round(rect.x+rect.width/2),Math.round(rect.y+rect.height/2)];
  })()`),'native-control '+selector, 8000);
  await x('mousemove','--window',id,String(location[0]),String(location[1]),'click','1');
  await action('click',{id,selector});
}
async function clickGui(selector, substring) {
  await focus(gui);
  return clickObserved(renderer,gui,selector,substring===undefined?'true':`element.textContent.includes(${JSON.stringify(substring)})`);
}
async function sendText(id,text,enter=true) {
  await focus(id);
  await x('type','--clearmodifiers','--delay','0','--',text);
  if(enter) await x('key','--clearmodifiers','Return');
  await action('typing',{id,text,enter});
}
async function sendTui(text) { return sendText(term,text); }
async function guiDraft(text) { await clickGui('#composer-input'); return sendText(gui,text,false); }
async function waitConnected(expect=true) {
  return until(async()=>{
    const guiState=await state();
    const connected=guiState.connection?.split(/\s+/).includes('connected');
    return connected===expect?guiState:false;
  },expect?'online GUI':'offline GUI',20000);
}
async function popup() {
  const windows=await native();
  const id=windows.find(w=>w.title.includes(' · Notification'))?.id;
  if(!id) return null;
  const visibility=await external('xwininfo','-id',id);
  if(!visibility.includes('IsViewable')) return null;
  const page=(await targets()).find(t=>t.url.endsWith('/notification/index.html'));
  if(!page) return null;
  const observer=await openCdp(page);
  try {
    const text=await observer.evaluate("document.body.innerText");
    return {id,text};
  }finally{observer.close()}
}
async function usePopupOpen(info) {
  const page=(await targets()).find(t=>t.url.endsWith('/notification/index.html'));
  assert.ok(page);
  const observer=await openCdp(page);
  try{await clickObserved(observer,info.id,'#open');}finally{observer.close();}
}
async function closeGui() {
  await focus(gui); await x('key','alt+F4');
}
const finish = () => renderer.close();
export { action, auto, background, cli, clickGui, closeGui, delay, executable, external, finish, focus, focusTitle,
  gui, guiDraft, home, native, out, path, pending, popup, prompt, read, renderer, sendText, sendTui, snap, state,
  term, until, usePopupOpen, waitConnected, waitPending, write, x };
