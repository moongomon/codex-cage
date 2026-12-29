import { createServer } from 'node:net';
import { chromium } from 'playwright';
import { artifact, launchOptions } from './browser-runtime.mjs';

const root=new URL('..',import.meta.url).pathname;
async function freePort(){return await new Promise((resolve,reject)=>{const probe=createServer();probe.once('error',reject);probe.listen(0,'127.0.0.1',()=>{const address=probe.address();if(!address||typeof address==='string')return reject(new Error('Could not allocate composer test port'));probe.close(error=>error?reject(error):resolve(address.port))})})}
async function waitFor(check,timeout=20_000){const started=Date.now();while(Date.now()-started<timeout){try{if(await check())return}catch{}await Bun.sleep(50)}throw new Error('Timed out waiting for composer test server')}

const port=await freePort(),base=`http://127.0.0.1:${port}`;
const server=Bun.spawn(['bun','run','server.ts'],{cwd:root,env:{...process.env,HOST:'127.0.0.1',PORT:String(port)},stdout:'ignore',stderr:'ignore'});
let browser;
try{
  await waitFor(async()=>(await fetch(`${base}/api/health`)).ok);
  browser=await chromium.launch(launchOptions());
  const context=await browser.newContext({viewport:{width:1018,height:760},colorScheme:'dark'});
  await context.addInitScript(()=>{if(window===window.top)localStorage.setItem('codex-webui-locale','en')});
  const page=await context.newPage(),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(base,{waitUntil:'domcontentloaded'});
  // Do not inject a fake active turn while the initial bridge connection is
  // still loading models and threads. Startup RPCs would enter the test log.
  await page.waitForFunction(()=>{
    const state=globalThis.__codexWebuiDebug?.state;
    return state?.connected&&state.pending.size===0&&!document.querySelector('#composer').inert;
  });
  await page.evaluate(()=>{
    const api=globalThis.__codexWebuiDebug;
    api.state.active={id:'composer-thread',name:'Composer thread',cwd:api.state.config.defaultCwd,turns:[]};
    api.syncTurnSnapshot({id:'composer-turn',status:'inProgress',itemsView:'full',items:[]});
    api.notify('turn/started',{threadId:'other-thread',turn:{id:'other-turn'}});
    window.__composerRpcCalls=[];
    window.__composerOriginalFetch=window.fetch;
    window.__composerOriginalTransport=api.state.transport;
    api.state.transport='sse';
    window.fetch=async(resource,options={})=>{
      const url=new URL(typeof resource==='string'?resource:resource.url,location.href);
      if(url.pathname==='/api/files/upload'&&window.__composerUploadHold){
        window.__composerUploadStarted=(window.__composerUploadStarted||0)+1;
        return await new Promise((resolve,reject)=>{
          window.__failUpload=()=>reject(new TypeError('Offline'));
          window.__composerResolveUpload=()=>resolve(new Response(JSON.stringify({path:'/tmp/codex-webui-upload/shot.png'}),{status:200,headers:{'content-type':'application/json'}}));
          options.signal?.addEventListener('abort',()=>reject(new DOMException('The user aborted a request.','AbortError')),{once:true});
        });
      }
      if(url.pathname==='/api/rpc'){
        const payload=JSON.parse(options.body||'{}');
        window.__composerRpcCalls.push(payload);
        if(payload.method==='thread/read'&&payload.params.threadId==='upload-thread')
          return Response.json({type:'rpc/result',result:{thread:{id:'upload-thread',cwd:api.state.config.defaultCwd,turns:[],canAcceptDirectInput:true}}});
        if(payload.method==='turn/start'&&window.__holdStart)await new Promise(resolve=>window.__acceptStart=resolve);
        if(window.__composerConflictMode&&payload.method==='thread/resume')return new Response(JSON.stringify({type:'rpc/error',id:payload.id,error:'thread external-thread already has an active writer',code:'thread_active_writer'}),{status:200,headers:{'content-type':'application/json'}});
        if(window.__composerStaleMode){
          if(payload.method==='turn/steer'&&window.__composerSteerGate){window.__composerSteerGate=false;window.__composerStaleSteerAttempted=true;return await new Promise(resolve=>{window.__composerRejectSteer=()=>resolve(new Response(JSON.stringify({type:'rpc/error',id:payload.id,error:'No active turn to steer',code:'no_active_turn'}),{status:200,headers:{'content-type':'application/json'}}))})}
          if(payload.method==='turn/steer'&&payload.params?.expectedTurnId===window.__composerStaleTurnId){window.__composerStaleSteerAttempted=true;return new Response(JSON.stringify({type:'rpc/error',id:payload.id,error:'No active turn to steer',code:'no_active_turn'}),{status:200,headers:{'content-type':'application/json'}})}
          if(payload.method==='turn/interrupt')return new Response(JSON.stringify({type:'rpc/error',id:payload.id,error:'No active turn to interrupt',code:'no_active_turn'}),{status:200,headers:{'content-type':'application/json'}});
          if(payload.method==='host/thread/live')return new Response(JSON.stringify({type:'rpc/result',result:{active:false,turn:null}}),{status:200,headers:{'content-type':'application/json'}});
          if(payload.method==='thread/turns/list'&&window.__composerSyncGate){window.__composerSyncGate=false;window.__composerSyncStarted=true;await new Promise(resolve=>setTimeout(resolve,500));return new Response(JSON.stringify({type:'rpc/result',result:{data:[{id:'sync-new-turn',status:'inProgress',itemsView:'full',items:[]}]}}),{status:200,headers:{'content-type':'application/json'}})}
          if(payload.method==='thread/turns/list')return new Response(JSON.stringify({type:'rpc/result',result:{data:[{id:window.__composerStaleTurnId,status:window.__composerStaleSteerAttempted?'completed':'inProgress',itemsView:'full',items:[]}]}}),{status:200,headers:{'content-type':'application/json'}});
        }
        return new Response(JSON.stringify({type:'rpc/result',result:{turnId:payload.params?.expectedTurnId||payload.params?.turnId||'ok'}}),{status:200,headers:{'content-type':'application/json'}});
      }
      return window.__composerOriginalFetch(resource,options);
    };
  });
  const status=page.locator('#composerProgress');
  const expectProgress=async text=>{
    if(await status.isVisible()!==Boolean(text)||await status.textContent()!==text)
      throw Error('Unexpected composer progress '+JSON.stringify(await status.textContent())+' expected '+text);
  };
  const pause=await page.evaluate(()=>({mode:document.querySelector('#sendButton')?.dataset.submitMode,title:document.querySelector('#sendButton')?.title,turnId:document.querySelector('#sendButton')?.dataset.turnId,bars:document.querySelectorAll('#sendButton rect').length}));
  await page.screenshot({path:artifact('composer-submit-pause.png'),fullPage:false});
  await page.locator('#prompt').fill('Change direction while this task is running.');
  const steer=await page.evaluate(()=>({mode:document.querySelector('#sendButton')?.dataset.submitMode,title:document.querySelector('#sendButton')?.title,paused:Boolean(document.querySelector('#sendButton rect')),arrow:Boolean(document.querySelector('#sendButton path[d="M12 19V5"]'))}));
  const composing = await page.evaluate(()=>{
    const prompt = document.querySelector('#prompt');
    const callsBefore = window.__composerRpcCalls.length;
    const value = prompt.value;
    const events = [{isComposing:true}, {keyCode:229}].map(options=>{
      const event = new KeyboardEvent('keydown', {key:'Enter', bubbles:true, cancelable:true, ...options});
      prompt.dispatchEvent(event);
      return event.defaultPrevented;
    });
    return {events, valuePreserved: prompt.value===value, submitted:window.__composerRpcCalls.length!==callsBefore};
  });
  if(composing.events.some(Boolean)||!composing.valuePreserved||composing.submitted){
    throw new Error('IME confirmation was intercepted: '+JSON.stringify(composing));
  }
  await page.locator('#prompt').press('Shift+Enter');
  if(!(await page.locator('#prompt').inputValue()).includes('\n'))throw new Error('Shift+Enter should insert a newline');
  await page.locator('#prompt').fill('Change direction while this task is running.');
  await page.locator('#prompt').press('Enter');
  await page.waitForTimeout(100);
  const afterSteer=await page.evaluate(()=>({input:document.querySelector('#prompt')?.value,mode:document.querySelector('#sendButton')?.dataset.submitMode,call:window.__composerRpcCalls.find(call=>call.method==='turn/steer')}));
  await page.click('#sendButton');
  await page.waitForTimeout(100);
  const interrupt=await page.evaluate(()=>({mode:document.querySelector('#sendButton')?.dataset.submitMode,call:window.__composerRpcCalls.find(call=>call.method==='turn/interrupt')}));
  const send=await page.evaluate(()=>{const api=globalThis.__codexWebuiDebug;api.syncTurnSnapshot({id:'composer-turn',status:'completed',itemsView:'full',items:[]});const button=document.querySelector('#sendButton');return{mode:button?.dataset.submitMode,title:button?.title,paused:Boolean(button?.querySelector('rect')),arrow:Boolean(button?.querySelector('path[d="M12 19V5"]'))}});
  await page.evaluate(()=>{const api=globalThis.__codexWebuiDebug;api.state.active={id:'external-thread',name:'External thread',cwd:api.state.config.defaultCwd,turns:[],canAcceptDirectInput:null};api.syncTurnSnapshot({id:'external-turn',status:'inProgress',itemsView:'full',items:[]});window.__composerConflictMode=true;window.__composerConflictCallStart=window.__composerRpcCalls.length});
  await page.locator('#prompt').fill('Keep this message when the CLI owns the task.');
  await page.click('#sendButton');
  // The CLI can already be showing an unrelated startup warning.
  await page.locator('#toast.show').filter({hasText:'currently running in another Codex app or CLI'}).waitFor();
  const conflict=await page.evaluate(()=>({input:document.querySelector('#prompt')?.value,toast:document.querySelector('#toast')?.textContent?.trim(),activeId:globalThis.__codexWebuiDebug.state.active?.id,calls:window.__composerRpcCalls.slice(window.__composerConflictCallStart).map(call=>call.method),mode:document.querySelector('#sendButton')?.dataset.submitMode}));
  await page.evaluate(()=>{const api=globalThis.__codexWebuiDebug;window.__composerConflictMode=false;api.state.active={id:'stale-thread',name:'Stale thread',cwd:api.state.config.defaultCwd,turns:[],canAcceptDirectInput:true};api.syncTurnSnapshot({id:'stale-turn',status:'inProgress',itemsView:'full',items:[]});window.__composerStaleMode=true;window.__composerStaleTurnId='stale-turn';window.__composerStaleSteerAttempted=false;window.__composerStaleCallStart=window.__composerRpcCalls.length;document.querySelector('#toast')?.classList.remove('show')});
  await page.locator('#prompt').fill('Continue after the previous turn already finished.');
  await page.locator('#prompt').press('Enter');
  await page.waitForFunction(()=>window.__composerRpcCalls.slice(window.__composerStaleCallStart).some(call=>call.method==='turn/start'));
  await page.waitForTimeout(100);
  const staleSteer=await page.evaluate(()=>{const calls=window.__composerRpcCalls.slice(window.__composerStaleCallStart);return{input:document.querySelector('#prompt')?.value,mode:document.querySelector('#sendButton')?.dataset.submitMode,turnId:document.querySelector('#sendButton')?.dataset.turnId,turnCalls:calls.map(call=>call.method).filter(method=>method.startsWith('turn/')),startText:calls.find(call=>call.method==='turn/start')?.params?.input?.[0]?.text,steerTurnId:calls.find(call=>call.method==='turn/steer')?.params?.expectedTurnId}});
  await page.evaluate(()=>{const api=globalThis.__codexWebuiDebug;api.state.active={id:'stale-stop-thread',name:'Stale stop thread',cwd:api.state.config.defaultCwd,turns:[],canAcceptDirectInput:true};api.syncTurnSnapshot({id:'stale-stop-turn',status:'inProgress',itemsView:'full',items:[]});window.__composerStaleTurnId='stale-stop-turn';window.__composerStaleSteerAttempted=true;window.__composerStaleStopCallStart=window.__composerRpcCalls.length});
  await page.locator('#prompt').fill('');
  await page.click('#sendButton');
  await page.waitForFunction(()=>document.querySelector('#sendButton')?.dataset.submitMode==='send'&&document.querySelector('#sendButton')?.dataset.turnId==='');
  const staleStop=await page.evaluate(()=>{const calls=window.__composerRpcCalls.slice(window.__composerStaleStopCallStart);return{mode:document.querySelector('#sendButton')?.dataset.submitMode,turnId:document.querySelector('#sendButton')?.dataset.turnId,interruptTurnId:calls.find(call=>call.method==='turn/interrupt')?.params?.turnId}});
  await page.evaluate(()=>{const api=globalThis.__codexWebuiDebug;api.state.active={id:'origin-thread',name:'Origin thread',cwd:api.state.config.defaultCwd,turns:[],canAcceptDirectInput:true};api.syncTurnSnapshot({id:'origin-turn',status:'inProgress',itemsView:'full',items:[]});window.__composerStaleMode=true;window.__composerStaleTurnId='origin-turn';window.__composerStaleSteerAttempted=false;window.__composerSteerGate=true;window.__composerOriginCallStart=window.__composerRpcCalls.length});
  await page.locator('#prompt').fill('This belongs to the origin thread.');
  await page.locator('#prompt').press('Enter');
  await page.waitForFunction(()=>window.__composerStaleSteerAttempted===true);
  await expectProgress('Sending… Waiting for Codex confirmation');
  await page.evaluate(()=>{const api=globalThis.__codexWebuiDebug;api.state.active={id:'other-thread',name:'Other thread',cwd:api.state.config.defaultCwd,turns:[],canAcceptDirectInput:true};api.state.composerMentions=[];api.syncTurnSnapshot({id:'other-turn',status:'inProgress',itemsView:'full',items:[]});window.__composerRejectSteer()});
  await page.waitForTimeout(200);
  await expectProgress('');
  const crossThread=await page.evaluate(()=>{const calls=window.__composerRpcCalls.slice(window.__composerOriginCallStart);return{originDraft:JSON.parse(localStorage.getItem('draft:thread:origin-thread'))?.text,input:document.querySelector('#prompt')?.value,turnId:document.querySelector('#sendButton')?.dataset.turnId,mode:document.querySelector('#sendButton')?.dataset.submitMode,turnCalls:calls.map(call=>call.method).filter(method=>method.startsWith('turn/')),steerThreadIds:calls.filter(call=>call.method==='turn/steer').map(call=>call.params?.threadId)}});
  await page.evaluate(()=>{const api=globalThis.__codexWebuiDebug;api.state.active={id:'sync-thread',name:'Sync thread',cwd:api.state.config.defaultCwd,turns:[],canAcceptDirectInput:true};api.syncTurnSnapshot({id:'sync-old-turn',status:'inProgress',itemsView:'full',items:[]});window.__composerStaleMode=true;window.__composerStaleTurnId='sync-old-turn';window.__composerStaleSteerAttempted=false;window.__composerSyncGate=true;window.__composerSyncStarted=false;window.__composerSyncCallStart=window.__composerRpcCalls.length;api.notify('turn/completed',{threadId:'sync-thread',turn:{id:'unrelated-turn',items:[]}})});
  await page.waitForFunction(()=>window.__composerSyncStarted===true);
  await page.locator('#prompt').fill('Steer the refreshed turn.');
  await page.locator('#prompt').press('Enter');
  await page.waitForFunction(()=>window.__composerRpcCalls.slice(window.__composerSyncCallStart).filter(call=>call.method==='turn/steer').length===2);
  const syncRace=await page.evaluate(()=>{const calls=window.__composerRpcCalls.slice(window.__composerSyncCallStart);return{input:document.querySelector('#prompt')?.value,turnId:document.querySelector('#sendButton')?.dataset.turnId,steerIds:calls.filter(call=>call.method==='turn/steer').map(call=>call.params?.expectedTurnId),startCount:calls.filter(call=>call.method==='turn/start').length}});
  // Bind the draft to its actual thread so New chat cannot reopen the interrupted upload.
  await page.evaluate(()=>globalThis.__codexWebuiDebug.openThread('upload-thread'));
  await page.evaluate(()=>{const api=globalThis.__codexWebuiDebug;window.__composerConflictMode=false;api.syncTurnSnapshot({id:'upload-turn',status:'inProgress',itemsView:'full',items:[]});window.__composerUploadHold=true;window.__composerUploadStarted=0;window.__composerUploadCallStart=window.__composerRpcCalls.length;document.querySelector('#toast')?.classList.remove('show')});
  const pasteImage=()=>page.evaluate(()=>{const dt=new DataTransfer();dt.items.add(new File([new Uint8Array([137,80,78,71])],'shot.png',{type:'image/png'}));document.querySelector('#prompt').dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}))});
  await page.locator('#prompt').fill('');
  await pasteImage();
  await page.waitForFunction(()=>window.__composerUploadStarted===1);
  await expectProgress('Uploading 1/1  shot.png');
  const uploadStop=await page.evaluate(()=>({mode:document.querySelector('#sendButton')?.dataset.submitMode,sendDisabled:document.querySelector('#sendButton')?.disabled,attachDisabled:document.querySelector('[data-composer-control="add"]')?.disabled}));
  await page.locator('#prompt').fill('Steer after upload.');
  const uploadSteer=await page.evaluate(()=>({mode:document.querySelector('#sendButton')?.dataset.submitMode,sendDisabled:document.querySelector('#sendButton')?.disabled}));
  await page.locator('#prompt').fill('');
  await page.click('#sendButton');
  await page.waitForFunction(()=>window.__composerRpcCalls.slice(window.__composerUploadCallStart).some(call=>call.method==='turn/interrupt'));
  const uploadInterrupt=await page.evaluate(()=>({turnId:window.__composerRpcCalls.slice(window.__composerUploadCallStart).find(call=>call.method==='turn/interrupt')?.params?.turnId}));
  await page.evaluate(()=>{globalThis.__codexWebuiDebug.state.composerMentions=[];window.__composerResolveUpload()});
  await page.waitForFunction(()=>document.querySelector('#composerContextTray .attachment-card'));
  await expectProgress('');
  const uploadDone=await page.evaluate(()=>({prompt:document.querySelector('#prompt')?.value,sendDisabled:document.querySelector('#sendButton')?.disabled,attachDisabled:document.querySelector('[data-composer-control="add"]')?.disabled}));
  await page.locator('#prompt').fill('');
  await pasteImage();
  await page.waitForFunction(()=>window.__composerUploadStarted===2);
  await expectProgress('Uploading 1/1  shot.png');
  await page.evaluate(()=>globalThis.__codexWebuiDebug.startNewTask());
  await page.waitForFunction(()=>document.querySelector('[data-composer-control="add"]')?.disabled===false);
  await expectProgress('');
  const uploadAborted=await page.evaluate(()=>({prompt:document.querySelector('#prompt')?.value,mode:document.querySelector('#sendButton')?.dataset.submitMode,sendDisabled:document.querySelector('#sendButton')?.disabled}));
  await page.evaluate(()=>{
    const api=globalThis.__codexWebuiDebug;
    api.state.active={id:'slow',cwd:api.state.config.defaultCwd,turns:[],canAcceptDirectInput:true};
    window.__holdStart=true;
    window.__composerStaleMode=false;
    window.__composerRpcCalls=[];
  });
  await page.locator('#prompt').fill('Wait for receipt');
  await page.locator('#prompt').press('Enter');
  await page.waitForFunction(()=>Boolean(window.__acceptStart));
  await expectProgress('Sending… Waiting for Codex confirmation');
  await page.evaluate(()=>window.__acceptStart());
  await status.waitFor({state:'hidden'});
  const sent=await page.evaluate(()=>window.__composerRpcCalls.filter(c=>c.method==='turn/start'));
  if(sent.length!==1||sent[0].params.input[0].text!=='Wait for receipt')throw Error('Incorrect delivery');
  const files=['first.txt','中文 file.txt','x'.repeat(120)+'.txt'];
  await page.setViewportSize({width:375,height:760});
  await page.locator('#composerFileInput').setInputFiles(files.map(name=>({name,mimeType:'text/plain',buffer:Buffer.from('a')})));
  for(const [i,name] of files.entries()){
    await page.waitForFunction(n=>window.__composerUploadStarted===n,3+i);
    await expectProgress('Uploading '+(i+1)+'/3  '+name);
    const values=await status.locator('.ui-value').allTextContents();
    if(JSON.stringify(values)!==JSON.stringify([String(i+1),'3',name]))throw Error('Upload data not isolated');
    if(await status.evaluate(el=>el.getBoundingClientRect().right>innerWidth))throw Error('Upload status overflows');
    await page.evaluate(last=>last?window.__composerResolveUpload():window.__failUpload(),i===2);
  }
  await expectProgress('Retry or remove failed attachments before sending.');
  const failed=page.locator('#composerContextTray [data-upload=failed]');
  if(await failed.count()!==2||!await page.locator('#sendButton').isDisabled())
    throw Error('Partial uploads must not be sent');
  for(let i=0;i<2;i++)await failed.first().locator('.attachment-remove').click();
  await status.waitFor({state:'hidden'});
  if(await page.locator('#composerContextTray .attachment-card').count()!==1||await page.locator('#sendButton').isDisabled())
    throw Error('Removing failed files lost the successful upload');
  const result={pause,steer,afterSteer,interrupt,send,conflict,staleSteer,staleStop,crossThread,syncRace,uploadStop,uploadSteer,uploadInterrupt,uploadDone,uploadAborted,errors};
  console.log(JSON.stringify(result,null,2));
  if(errors.length||pause.mode!=='pause'||pause.title!=='Pause task'||pause.turnId!=='composer-turn'||pause.bars!==2||steer.mode!=='steer'||steer.title!=='Steer'||steer.paused||!steer.arrow||afterSteer.input!==''||afterSteer.mode!=='pause'||afterSteer.call?.params?.threadId!=='composer-thread'||afterSteer.call?.params?.expectedTurnId!=='composer-turn'||afterSteer.call?.params?.input?.[0]?.text!=='Change direction while this task is running.'||interrupt.mode!=='pause'||interrupt.call?.params?.threadId!=='composer-thread'||interrupt.call?.params?.turnId!=='composer-turn'||send.mode!=='send'||send.title!=='Send message'||send.paused||!send.arrow||conflict.input!=='Keep this message when the CLI owns the task.'||conflict.toast!=='This task is currently running in another Codex app or CLI. Close it there, then try again.'||conflict.activeId!=='external-thread'||JSON.stringify(conflict.calls)!==JSON.stringify(['thread/resume'])||conflict.mode!=='steer'||staleSteer.input!==''||staleSteer.mode!=='send'||staleSteer.turnId!==''||JSON.stringify(staleSteer.turnCalls)!==JSON.stringify(['turn/steer','turn/start'])||staleSteer.steerTurnId!=='stale-turn'||staleSteer.startText!=='Continue after the previous turn already finished.'||staleStop.mode!=='send'||staleStop.turnId!==''||staleStop.interruptTurnId!=='stale-stop-turn'||crossThread.input!==''||crossThread.originDraft!=='This belongs to the origin thread.'||crossThread.turnId!=='other-turn'||crossThread.mode!=='pause'||JSON.stringify(crossThread.turnCalls)!==JSON.stringify(['turn/steer'])||JSON.stringify(crossThread.steerThreadIds)!==JSON.stringify(['origin-thread'])||syncRace.input!==''||syncRace.turnId!=='sync-new-turn'||JSON.stringify(syncRace.steerIds)!==JSON.stringify(['sync-old-turn','sync-new-turn'])||syncRace.startCount!==0||uploadStop.mode!=='pause'||uploadStop.sendDisabled!==false||uploadStop.attachDisabled!==true||uploadSteer.mode!=='steer'||uploadSteer.sendDisabled!==true||uploadInterrupt.turnId!=='upload-turn'||uploadDone.prompt!==''||uploadDone.sendDisabled!==false||uploadDone.attachDisabled!==false||uploadAborted.prompt!==''||uploadAborted.mode!=='send'||uploadAborted.sendDisabled!==false)process.exitCode=1;
}finally{
  await browser?.close();
  server.kill();
  await server.exited;
}

import {workbench} from './offline-workbench.mjs';
const gate=Promise.withResolvers();
const alpha={id:'a',name:'Alpha',cwd:'/workspace',status:{type:'idle'},turns:[]};
const beta={...alpha,id:'b',name:'Beta'};
await workbench({locale:'zh-CN',thread:alpha,handle:async(method,params)=>{
  if(method==='thread/list')return {data:[alpha,beta]};
  if(['thread/read','thread/resume'].includes(method))return {thread:params.threadId==='b'?beta:alpha};
  if(method==='turn/start')await gate.promise;
}},async({page,calls})=>{
  const pending=page.locator('#composerProgress',{hasText:'等待 Codex 确认接收'});
  await page.fill('#prompt','Wait through navigation');
  await page.click('#sendButton');
  try{
    await pending.waitFor();
    for(const name of ['Beta','Alpha']){
      await page.locator('.thread-item').filter({hasText:name}).first().click();
      await pending.waitFor({state:name==='Alpha'?'visible':'hidden'});
    }
  }finally{gate.resolve()}
  await pending.waitFor({state:'hidden'});
  const sent=calls.filter(call=>call.method==='turn/start');
  if(sent.length!==1||sent[0].params.threadId!=='a')throw Error('Navigation changed delivery');
});

async function expectCenteredIcon(button){
  const offset=await button.evaluate(node=>{
    const box=node.getBoundingClientRect();
    const icon=node.querySelector('svg').getBoundingClientRect();
    return {
      x:(icon.left+icon.right-box.left-box.right)/2,
      y:(icon.top+icon.bottom-box.top-box.bottom)/2,
    };
  });
  assert.ok(Math.abs(offset.x)<=0.5&&Math.abs(offset.y)<=0.5,'Off-center composer icon '+JSON.stringify(offset));
}

for(const outcome of ['resume','newer','stop','finished','disconnect']){
  const turn={id:'busy',status:'inProgress',items:[]};
  const thread={id:'pause-test',cwd:'/workspace',status:{type:'active'},turns:[turn]};
  const held=Promise.withResolvers();
  await workbench({thread,viewport:{width:390,height:800},handle:async method=>{
    if(method==='turn/interrupt'&&outcome==='disconnect')await new Promise(()=>{});
    if(method==='turn/start')await held.promise;
  }},async({page,calls,notify})=>{
    const button=page.locator('#sendButton');
    const resume=page.locator('#sendButton[data-submit-mode="continue"]');
    const menu=async label=>{
      await page.click('#toggleSidebar');
      await page.click('.thread-item[data-id="pause-test"] .thread-options');
      await page.locator('dialog[open]').getByRole('button',{name:label,exact:true}).click();
      if(await page.locator('#toggleSidebar').getAttribute('aria-expanded')!=='false')throw Error('Sidebar still open');
    };
    const count=method=>calls.filter(c=>c.method===method).length;
    await page.locator('#sendButton[data-submit-mode="pause"]').waitFor();
    await expectCenteredIcon(button);
    if(await page.locator('#pauseTurn,#continueTurn').count()||await button.getAttribute('aria-label')!=='暂停任务')
      throw Error('Pause must replace send');
    if(outcome==='stop')await menu('停止');
    else await button.click();
    await waitFor(()=>count('turn/interrupt')===1);
    if(await resume.isVisible())throw Error('Unconfirmed pause');
    thread.status.type='idle';
    turn.status=outcome==='finished'?'completed':'interrupted';
    if(outcome==='disconnect'){
      await page.evaluate(()=>window.__codexWebuiDebug.state.ws.close());
      await page.waitForFunction(()=>window.__codexWebuiDebug.state.transport==='sse');
      await page.reload();
      await resume.waitFor();
      if(count('turn/start'))throw Error('Reconnect dispatched a turn');
      return;
    }
    notify('turn/completed',{threadId:thread.id,turn});
    await page.waitForFunction(()=>!document.querySelector('#sendButton').dataset.turnId);
    if(['stop','finished'].includes(outcome)){
      if(await resume.isVisible()||count('turn/start'))throw Error('Unexpected continuation');
      return;
    }
    await resume.waitFor();
    await page.reload();
    await resume.waitFor();
    await expectCenteredIcon(resume);
    if(await resume.getAttribute('aria-label')!=='继续任务'||!await resume.locator('path').count())throw Error('Missing resume action');
    await page.fill('#prompt','unsent draft');
    if(await button.getAttribute('data-submit-mode')!=='send')throw Error('User input takes priority');
    if(outcome==='newer'){
      await page.fill('#prompt','');
      await resume.waitFor();
    }
    if(outcome==='newer')thread.turns.push({id:'other',status:'completed',items:[]});
    try{
      if(outcome==='resume'){
        await menu('继续任务');
        await waitFor(()=>count('turn/start')===1);
      }else{
        await resume.evaluate(button=>{button.click();button.click()});
        await resume.waitFor({state:'hidden'});
      }
    }finally{held.resolve()}
    await resume.waitFor({state:'hidden'});
    if(await page.inputValue('#prompt')!==(outcome==='resume'?'unsent draft':'')||count('turn/start')!==(outcome==='resume'?1:0))throw Error('Wrong continuation '+outcome);
    const start=calls.find(c=>c.method==='turn/start');
    if(start&&(start.params.threadId!==thread.id||!start.params.input[0].text.includes('继续')))throw Error('Incorrect continuation request');
  });
}

// Pressing the same spot must not act on a replacement turn or a draft
// that arrived after the press. Reopening a cached pause must show Continue.
import {ExpectedRejection,expectRequests} from './fixture-outcomes.mjs';
import assert from 'node:assert/strict';
{
  const first={id:'first',status:'inProgress',items:[]};
  const a={...alpha,status:{type:'active'},turns:[first]};
  const b={...beta,status:{type:'active'},turns:[{...first,id:'peer'}]};
  const threads={a,b};
  let starts=0,receipt;
  const ack=Promise.withResolvers();
  await workbench({thread:a,locale:'en',handle(method,params,message){
    if(method==='turn/interrupt'){receipt=message.id;return ack.promise}
    if(method==='thread/list')return {data:[a,b]};
    const thread=threads[params?.threadId];
    if(method==='thread/read'||method==='thread/resume')return {thread};
    if(method==='thread/turns/list')return {data:[thread.turns.at(-1)]};
    if(method==='turn/start'){
      if(++starts===1)throw new ExpectedRejection('Permission denied');
      if(starts===2)throw new ExpectedRejection('Codex request timed out: turn/start');
    }
  }},async({page,calls,notify})=>{
    const button=page.locator('#sendButton');
    const mode=name=>page.locator('#sendButton:enabled[data-submit-mode="'+name+'"]').waitFor();
    await mode('pause');
    await expectCenteredIcon(button);
    const rect=await button.boundingBox();
    await page.mouse.move(rect.x+3,rect.y+rect.height/2);
    await page.mouse.down();
    await page.fill('#prompt','Late draft');
    await mode('steer');
    await page.mouse.up();
    assert.equal(await page.inputValue('#prompt'),'Late draft');
    await page.fill('#prompt','');
    await button.focus();
    await page.keyboard.down('Space');
    first.status='completed';
    notify('turn/completed',{threadId:'a',turn:first});
    const turn={id:'second',status:'inProgress',items:[]};
    a.turns.push(turn);
    notify('turn/started',{threadId:'a',turn});
    await page.locator('#sendButton[data-turn-id="second"]').waitFor();
    await page.keyboard.up('Space');
    await page.click('.thread-item[data-id="a"] .thread-options');
    const menu=page.locator('dialog[open]');
    assert.equal(await menu.getByRole('button',{name:'Stop',exact:true}).count(),1);
    await page.keyboard.press('Escape');
    assert.deepEqual(calls.filter(c=>c.method?.startsWith('turn/')),[]);
    await button.click();
    await waitFor(()=>receipt!==undefined);
    await page.click('.thread-item[data-id="b"] .thread-name');
    await mode('pause');
    ack.resolve({});
    await page.waitForFunction(id=>!window.__codexWebuiDebug.state.pending.has(id),receipt);
    await page.click('.thread-item[data-id="a"] .thread-name');
    await page.locator('#sendButton[data-turn-id="second"]').waitFor();
    assert.equal(await button.isDisabled(),true);
    await button.evaluate(b=>b.click());
    turn.status='interrupted';
    a.status.type='idle';
    notify('turn/completed',{threadId:'a',turn});
    await mode('continue');
    notify('turn/started',{threadId:'a',turn:{...turn,status:'inProgress'}});
    await page.click('.thread-item[data-id="b"] .thread-name');
    await mode('pause');
    await page.click('.thread-item[data-id="a"] .thread-name');
    await mode('continue');
    await button.click();
    await page.locator('#toast',{hasText:'Permission denied'}).waitFor();
    await mode('continue');
    await button.click();
    await mode('send');
    await page.reload();
    await mode('send');
    await page.locator('#prompt').press('Enter');
    expectRequests(calls,'turn/interrupt',[{threadId:'a',turnId:'second'}]);
    expectRequests(calls,'turn/start',[{threadId:'a'},{threadId:'a'}]);
    expectRequests(calls,'turn/steer',[]);
    assert.equal(new URL(page.url()).searchParams.get('thread'),'a');
  });
}
