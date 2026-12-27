// Self-contained page and RPC fixtures. No live model, account or deployment.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {launchOptions} from './browser-runtime.mjs';

const browser=await chromium.launch(launchOptions());
try{
  const page=await browser.newPage();
  page.setDefaultTimeout(8000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  let turn={id:'original',status:'inProgress',startedAt:1800000000,items:[]};
  let live,extra;
  const thread={id:'thread',name:'Working test',cwd:'/workspace',status:{type:'active'}};
  await page.addInitScript(()=>{
    if(window!==window.top)return;
    if('serviceWorker' in navigator)navigator.serviceWorker.register=async()=>({});
    localStorage.setItem('codex-webui-locale','zh-CN');
    localStorage.setItem('codex-webui-active-thread','thread');
    Date.now=()=>Number(sessionStorage.getItem('test-now')||1800000042000);
  });
  await page.routeWebSocket('**/ws',ws=>{
    ws.onMessage(raw=>{
      const {id,method}=JSON.parse(raw);
      const result={
        'thread/list':{data:[thread]},
        'thread/read':{thread:{...thread,turns:extra?[turn,extra]:[turn]}},
        'thread/turns/list':{data:extra?[extra]:[turn]},
        'host/thread/live':live??{active:turn.status==='inProgress',turn},
        'host/queue':{items:[]},
        'model/list':{data:[{id:'model',model:'model',isDefault:true}]},
      }[method]||{data:[]};
      ws.send(JSON.stringify({id,type:'rpc/result',result}));
    });
    ws.send(JSON.stringify({type:'bridge/status',status:'connected'}));
  });
  await page.route('**/*',async route=>{
    const path=new URL(route.request().url()).pathname;
    if(path==='/api/auth/status')return route.fulfill({json:{authenticated:true}});
    if(path==='/api/config')return route.fulfill({json:{home:'/home/dev',defaultCwd:'/workspace'}});
    if(path.startsWith('/api/'))return route.fulfill({json:{}});
    if(!/^\/[a-z.0-9-]*$/.test(path))return route.fulfill({status:404});
    const file=path==='/'?'index.html':path.slice(1);
    const body=await readFile(new URL('../public/'+file,import.meta.url)).catch(()=>null);
    return route.fulfill({body:body||'',contentType:file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html'});
  });
  const indicator=page.locator('#conversation .turn-working');
  async function check(seconds){
    await indicator.waitFor();
    assert.equal(await page.locator('#productModeButton').getAttribute('aria-label'),'Codex 快捷操作');
    assert.equal(await indicator.count(),1);
    assert.equal(await indicator.textContent(),'正在工作...');
    assert.equal(await indicator.getAttribute('data-elapsed'),seconds+'s');
    assert.equal(await indicator.evaluate(el=>getComputedStyle(el,'::after').content),'"'+seconds+'s"');
  }
  const clock=ms=>page.evaluate(value=>sessionStorage.setItem('test-now',value),String(ms));
  await page.goto('https://clock-fixture.test/');
  await check(42);
  await clock(1800000045000);
  await page.waitForFunction(()=>document.querySelector('.turn-working')?.dataset.elapsed==='45s');
  await clock(1800000105000);
  await page.reload();
  await check(105);
  delete turn.startedAt;
  await clock(1800000108000);
  await page.reload();
  await check(108);
  turn={...turn,id:'next',startedAt:1800000107};
  await page.reload();
  await check(1);
  // Native notification and rollout use distinct item ids for one preamble.
  await page.addInitScript(()=>{
    document.hasFocus=()=>false;
    window.alerts=[];
    window.Notification=class{
      static permission='granted';
      constructor(title,{tag}){window.alerts.push(tag)}
    };
  });
  const preamble={type:'agentMessage',id:'item-before',text:'Checking',phase:null};
  const spawn={id:'spawn',type:'subAgentActivity',kind:'started',agentThreadId:'leaf',agentPath:'/fixture'};
  turn.items=[preamble,spawn];
  live={active:true,turn:{...turn,items:[{...preamble,id:'msg_before'}]}};
  const notify=(method,p)=>page.evaluate(([method,p])=>window.__codexWebuiDebug.notify(method,p),[method,p]);
  const sync=()=>page.evaluate(()=>window.__codexWebuiDebug.syncActiveThread());
  const ongoing=async()=>{
    await check(1);
    assert.equal(await page.locator('#sendButton').getAttribute('data-submit-mode'),'pause');
    assert.equal(await page.locator('.turn-final-slot .message-text').count(),0);
    assert.equal(await page.locator('.turn-event-stream .message-text').count(),1);
    assert.equal(await page.locator('[data-worked-for-divider]:visible').count(),0);
    assert.deepEqual(await page.evaluate(()=>window.alerts),[]);
  };
  await page.reload();
  await check(1);
  await sync();
  await ongoing();
  const item=async child=>notify('item/completed',{threadId:'thread',turnId:turn.id,item:child});
  const child={threadId:'leaf',turn:{id:'child-turn',status:'completed'}};
  await notify('turn/started',{threadId:'leaf',turn:{id:'child-turn',status:'inProgress'}});
  await notify('item/completed',{threadId:'leaf',turnId:'child-turn',item:{
    type:'collabAgentToolCall',tool:'sendMessage',receiverThreadIds:['thread']}});
  await notify('turn/completed',child);
  await notify('turn/completed',child);
  await item({...spawn,id:'result',kind:'completed'});
  await item(spawn);
  await ongoing();
  assert.equal(await page.locator('#sideTaskList .side-task-status.completed').textContent(),'已完成');
  assert.equal(await page.locator('[data-item-id="result"] .activity-label').textContent(),'子任务已完成');
  // Active root, trailing linked activity and no rollout after a reconnect.
  live={active:false};
  extra={id:'aux',rootTurnId:turn.id,status:'completed',items:[{...spawn,id:'aux-spawn'}]};
  await page.reload();
  await check(1);
  await sync();
  await ongoing();
  extra={...extra,id:'legacy',status:'inProgress',items:[{type:'collabAgentToolCall',
    tool:'spawnAgent',id:'older',receiverThreadIds:['leaf'],status:'completed'}]};
  await sync();
  await ongoing();
  assert.equal(await page.locator('#sideTaskList .side-task-status.running').textContent(),'运行中');
  extra=null;
  live=null;
  thread.status={type:'idle'};
  turn={...turn,status:'completed',items:[...turn.items,{type:'agentMessage',id:'answer',
    phase:'final_answer',text:'子任务已启动'}]};
  for(let n=0;n<2;n++)await notify('turn/completed',{threadId:'thread',turn});
  assert.equal(await indicator.count(),0);
  assert.equal(await page.locator('.turn-final-slot .message-text').count(),1);
  assert.equal((await page.locator('.turn-final-slot .message-text').textContent()).trim(),'子任务已启动');
  assert.deepEqual(await page.evaluate(()=>window.alerts),['codex-turn-next']);
  assert.deepEqual(errors,[]);
  console.log('PASS child lifecycle, clock, linked history, preamble and single main notification');
  console.log('PASS working clock 42s → 45s → reload 105s → missing timestamp 108s → new turn 1s');
}finally{await browser.close()}
