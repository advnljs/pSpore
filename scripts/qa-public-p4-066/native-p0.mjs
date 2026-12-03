import assert from 'node:assert/strict';
import { action, cli, clickGui, delay, external, finish, focus, gui, read, renderer, sendTui, snap, state, term, until, waitConnected, write, x } from './native-controls.mjs';
const start=performance.now();
try {
  await waitConnected();
  await external('wmctrl','-i','-r',gui,'-b','remove,maximized_vert,maximized_horz');
  await delay(200);
  await x('windowsize','--sync',gui,'1920','1080');
  await x('windowmove','--sync',gui,'35','65');
  const visible=await until(async()=>{const current=await state();return current.viewport.join('x')==='1920x1080'&&current;},'1920×1080 GUI');
  assert.equal((await read('tui-pty.txt')).trim(),'45 160');
  const commandOutput=await cli('status');
  assert.match(commandOutput,/^Daemon: ready$/m);
  const instance=commandOutput.match(/^Instance: ([0-9a-f-]+)$/m)?.[1];
  assert.ok(instance);
  const rows=JSON.parse(await cli('sessions'));
  const main=rows.find(item=>item.id==='main');
  const other=rows.find(item=>item.title==='QA-053 · Other');
  assert.ok(main?.messages===2&&other&&rows.length===2);
  const statusHint=await renderer.evaluate('document.body.innerText.includes('+JSON.stringify(instance.slice(0,7)+'…'+instance.slice(-5))+')');
  assert.ok(statusHint,'GUI does not show the same Agent');
  await clickGui('#session-list .session-item','QA-053 · Other');
  const b=await until(async()=>{const current=await state();return current.selected.includes('QA-053 · Other')&&current;},'other GUI session');
  await snap(gui,'p0-gui-other-1920x1080');
  await clickGui('#session-list .session-item','QA_P0_INITIALIZE');
  const a=await until(async()=>{const current=await state();return current.selected.includes('QA_P0_INITIALIZE')&&current;},'main GUI session');
  assert.ok(await renderer.evaluate('document.body.innerText.includes("QA_P0_MAIN_READY")'));
  await snap(gui,'p0-gui-main-1920x1080');
  await sendTui('/select main');
  await until(async()=> (await read('tui.raw')).includes('QA_P0_MAIN_READY'),'TUI main transcript');
  await snap(term,'p0-tui-main-160x45');
  await write('p0-report.json',{status:'pass', elapsedMs:Math.round(performance.now()-start), instance, main, other, viewport:visible.viewport, term:[160,45], selectedSequence:[b.selected,a.selected], sharedInstance:true, bootstrapDurable:true});
  await action('P0-pass',{instance});
  console.log('P0 PASS: native GUI and xterm reflect '+instance+' and both real conversations.');
} finally {
  finish();
}
