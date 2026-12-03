import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { resolve, join, sep, extname } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

const [distArgument, reportPath, expected] = process.argv.slice(2);
const dist = resolve(distArgument);
const root = await mkdtemp(join(tmpdir(), "pspore-renderer-focus-"));
const { initialKernelState } = await import(pathToFileURL(join(dist,"kernel/state.js")));
const approval = {
  id:"approval-marker", requestedAt:"2026-01-01T00:00:00Z", display:{summary:"QA approval stays focused"},
  sessionId:"main", capability:"fs.write", riskReasons:[], agentPath:["main"], allowedScopes:["once"]
};

const responseType = {".js":"text/javascript",".html":"text/html",".css":"text/css",".svg":"image/svg+xml",".woff2":"font/woff2"};
let preloadScript;
const server = createServer(async (request, response) => {
  const requested = resolve(dist, "."+new URL(request.url,"http://localhost/").pathname);
  if (!requested.startsWith(dist + sep)) return response.writeHead(403).end();
  try {
    let body = requested === join(dist,"qa-preload.js") ? preloadScript : await readFile(requested);
    if (requested.endsWith("/renderer/index.html")) body=body.toString().replace("</head>",'<script src="/qa-preload.js"></script></head>');
    response.writeHead(200,{"Content-Type":responseType[extname(requested)] ?? "application/octet-stream"}).end(body);
  } catch { response.writeHead(404).end(); }
});
await new Promise((accept,reject)=>server.listen(0,"127.0.0.1",accept).once("error",reject));

const chrome = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ["--headless=new","--no-first-run","--no-default-browser-check","--remote-debugging-port=0","--disable-background-networking",
   "--no-proxy-server","--user-data-dir="+root,"--window-size=1920,1080","about:blank"],{stdio:"ignore"});
const exited=once(chrome,"exit");
async function waitFor(sample,label) {
  const end=Date.now()+8000;
  let last;
  while(Date.now()<end) {
    try { if (last=await sample()) return last; } catch (error) { last=error; }
    await sleep(20);
  }
  throw Error("Timed out: "+label,{cause:last});
}
const port=await waitFor(async()=> (await readFile(join(root,"DevToolsActivePort"),"utf8")).split("\n")[0],"Chrome port");
const endpoint="http://127.0.0.1:"+port;
const sockets=[];
async function session(address) {
  const ws = new WebSocket(address);
  sockets.push(ws);
  await once(ws,"open");
  let id=0;
  const pending=new Map();
  ws.addEventListener("message",({data})=>{
    const frame=JSON.parse(data);
    if(frame.method==="Runtime.exceptionThrown") console.error(frame.params.exceptionDetails.exception?.description??frame.params.exceptionDetails.text);
    if(frame.method==="Log.entryAdded"&&frame.params.entry.level==="error") console.error(frame.params.entry.text);
    const call=pending.get(frame.id);
    if(!call) return;
    pending.delete(frame.id);
    clearTimeout(call.timer);
    if(frame.error)call.reject(Error(frame.error.message));else call.resolve(frame.result);
  });
  return (method,params={})=>new Promise((resolve,reject)=>{
    const next=++id, timer=setTimeout(()=>{pending.delete(next);reject(Error(method));},5000);
    pending.set(next,{resolve,reject,timer});
    ws.send(JSON.stringify({id:next,method,params}));
  });
}
const browser=await session((await (await fetch(endpoint+"/json/version")).json()).webSocketDebuggerUrl);
const target=(await (await fetch(endpoint+"/json/list")).json()).find(t=>t.type==="page");
const page=await session(target.webSocketDebuggerUrl);
await page("Runtime.enable");
await page("Log.enable");
async function evaluate(expression) {
  const result=await page("Runtime.evaluate",{expression,returnByValue:true});
  if(result.exceptionDetails)throw Error(JSON.stringify(result.exceptionDetails));
  return result.result.value;
}
const preload=(() => {
  const pending=sessionStorage.getItem("qaLanguageReload");
  const mode=new URLSearchParams(location.search).get("mode");
  window.qaDispatches=[];
  window.qaKeyboard=[];
  document.addEventListener("keydown", (event)=>{
    window.qaKeyboard.push({key:event.key, trusted:event.isTrusted, target:event.target.id||event.target.tagName});
  },true);
  window.pspore={
    subscribe:()=>()=>{}, reportSelectedSession:async()=>{}, dispatch:async (command)=>{window.qaDispatches.push(command.action);return[];},
    bootstrap:async()=>{
      if(pending && mode==="background") await new Promise(accept=>setTimeout(accept,650));
      sessionStorage.removeItem("qaLanguageReload");
      const snapshot=structuredClone(window.qaInitialKernel);
      if(pending && mode==="modal") snapshot.approvals={qa:window.qaApproval};
      return { version:1, connection:{phase:"connected",attempt:0,instanceId:"qa-instance"}, cursors:{},snapshot,
        versions:{pspore:"0.1.66",pi:"qa",electron:"host-Chrome",node:"qa"},
        ...(pending ? {languageReload:JSON.parse(pending)} : {})};
    },
    reloadLanguage:async (draft)=> { sessionStorage.setItem("qaLanguageReload",JSON.stringify(draft));location.reload(); }
  };
}).toString();
preloadScript="window.qaInitialKernel="+JSON.stringify(initialKernelState())+";window.qaApproval="+JSON.stringify(approval)+";("+preload+")();";
await page("Emulation.setDeviceMetricsOverride",{width:1920,height:1080,deviceScaleFactor:1,mobile:false});
await page("Emulation.setEmulatedMedia",{features:[{name:"prefers-reduced-motion",value:"no-preference"}]});
const state=() => evaluate(`(() => {
  const i=document.querySelector('#composer-input');
  return i && {lang:document.documentElement.lang, ready:document.documentElement.dataset.ready,
    text:i.value, range:[i.selectionStart,i.selectionEnd,i.selectionDirection], focus:document.activeElement?.id||document.activeElement?.tagName,
    hasFocus:document.hasFocus(), visibility:getComputedStyle(i).visibility,
    dialogFocus:document.querySelector('.approval-dialog')?.contains(document.activeElement),
    approval:document.documentElement.dataset.approval, inert:document.querySelector('#app-shell').inert,
    panelOpacity:getComputedStyle(document.querySelector('.conversation')).opacity,
    autoSent:window.qaDispatches?.filter(action=>action==='prompt'||action==='steer'||action==='followUp').length,
    viewport:[innerWidth,innerHeight]};
})()`);
async function click(selector) {
  const point=await waitFor(async()=>evaluate(`(() => {const e=document.querySelector(${JSON.stringify(selector)});const r=e.getBoundingClientRect();const x=r.x+r.width/2,y=r.y+r.height/2;return document.elementFromPoint(x,y)?.closest(${JSON.stringify(selector)})===e&&{x,y};})()`),"clickable "+selector);
  for(const type of ["mousePressed","mouseReleased"]) await page("Input.dispatchMouseEvent",{type,...point,button:"left",clickCount:1});
}
async function type(character) {
  const key={key:character,text:character,unmodifiedText:character,windowsVirtualKeyCode:character.toUpperCase().charCodeAt(0)};
  await page("Input.dispatchKeyEvent",{type:"keyDown",...key});
  await page("Input.dispatchKeyEvent",{type:"keyUp",key:character,windowsVirtualKeyCode:key.windowsVirtualKeyCode});
}
async function fresh(mode) {
  await browser("Target.activateTarget",{targetId:target.id});
  await page("Page.navigate",{url:"http://127.0.0.1:"+server.address().port+"/desktop/renderer/index.html?mode="+mode});
  return waitFor(async()=>{let v=await state();return v?.ready==="true"&&v;},"fresh workspace");
}
const rows=[];
let coldAnimation;
try {
  for(const mode of ["normal","modal","background"]){
    const first=await fresh(mode);
    assert.deepEqual(first.viewport,[1920,1080]);
    if(mode==="normal") coldAnimation=Boolean(await waitFor(async()=>{
      const value=await state();
      return value.visibility==="hidden"||Number(value.panelOpacity)<1;
    },"cold workspace intro"));
    const turns=mode==="normal"?2:1;
    for(let index=0;index<turns;index++){
      await click("#composer-input");
      // Host-only rig prepares test selection by DOM range. The hosted X11 case uses Shift+Left.
      await evaluate("document.querySelector('#composer-input').value='original 066 draft';document.querySelector('#composer-input').setSelectionRange(1,4,'backward')");
      const before=await state();
      const next=before.lang==="en"?"zh-CN":"en";
      await click("#language-toggle");
      let external;
      if(mode==="background"){
        external=await browser("Target.createTarget",{url:"about:blank"});
        await browser("Target.activateTarget",{targetId:external.targetId});
      }
      const restored=await waitFor(async()=>{let v=await state();return v?.lang===next&&v.ready==="true"&&v;},"language reload");
      assert.equal(restored.text,before.text);
      assert.deepEqual(restored.range,before.range);
      if(mode==="normal"){
        await sleep(700);
        const beforeKey=await state();
        const marker=index===0?"x":"y";
        await type(marker);
        const after=await state();
        const keyboard=await evaluate("window.qaKeyboard");
        const expectedFocus=expected==="fixed" ? "composer-input" : "BODY";
        assert.equal(after.autoSent,0);
        assert.equal(after.text,expected==="fixed" ? "o"+marker+"inal 066 draft" : before.text);
        assert.equal(beforeKey.focus,expectedFocus);
        assert.deepEqual(keyboard,[{key:marker,trusted:true,target:expectedFocus}]);
        rows.push({mode,before,restored,beforeKey,marker,keyboard,after});
      }else if(mode==="modal"){
        await sleep(450);
        const after=await state();
        assert.equal(after.approval,"visible");
        assert.equal(after.inert,true);
        assert.equal(after.dialogFocus,true);
        assert.equal(after.autoSent,0);
        rows.push({mode,before,restored,after});
      }else{
        const after=await state();
        assert.equal(after.hasFocus,false);
        assert.equal(after.text,before.text);
        assert.equal(after.autoSent,0);
        rows.push({mode,before,restored,after,externalTargetRetained:!after.hasFocus});
        await browser("Target.closeTarget",{targetId:external.targetId});
      }
    }
  }
  assert.equal(coldAnimation,true);
  const rendererSha256=createHash("sha256").update(await readFile(join(dist,"desktop/renderer/renderer.js"))).digest("hex");
  const report={result:"pass",scope:"host macOS Chrome real renderer and trusted keys; desktop preload and Agent snapshot injected",rendererSha256,coldAnimation,rows};
  await writeFile(reportPath,JSON.stringify(report,null,2)+"\n");
  console.log(JSON.stringify({result:report.result,coldAnimation,rows:rows.map(r=>({mode:r.mode,focus:r.after.focus,text:r.after.text,hasFocus:r.after.hasFocus}))}));
}finally{
  for(const ws of sockets) ws.close();
  chrome.kill("SIGTERM");
  await Promise.race([exited,sleep(4000)]);
  server.closeAllConnections();
  server.close();
  await rm(root,{recursive:true,force:true,maxRetries:3});
}
