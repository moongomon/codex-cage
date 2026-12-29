// Delay replies on a synthetic origin. Neither the worker nor a real account is contacted.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {launchOptions} from './browser-runtime.mjs';

const built=await Bun.build({entrypoints:[new URL('../public/history-preview.js',import.meta.url).pathname],
  target:'browser',format:'esm',minify:true});
assert(built.success);
const early=await built.outputs[0].text();
const base='http://cage-fixture.test/';
const browser=await chromium.launch(launchOptions());
const profiles=[
  {id:'alpha',name:'Alpha',shared:true},
  {id:'beta',name:'Beta',shared:true},
  {id:'solo',name:'Solo',shared:false},
];
const topic={id:'trail',name:'Alpine trail',cwd:'/workspace/demo',updatedAt:1800000000,
  cageRoot:'trail',cageOwner:'alpha',cageShared:true,status:{type:'notLoaded'}};
const other={...topic,id:'lake',cageRoot:'lake',name:'Private lake',cageShared:false};
const personal={id:'trail',name:'Personal log',cwd:'/workspace/demo',updatedAt:1800000000,status:{type:'notLoaded'}};
const reply=(id,text)=>({id,status:'completed',items:[{id:'item-'+id,type:'agentMessage',text}]});
// The server has still earlier turns even though the latest page is already long.
const turns=Array.from({length:20},(_,n)=>reply('step-'+n,'Waypoint '+(100+n)));
turns.forEach((turn,n)=>turn.items.unshift({id:'prompt-'+n,type:'userMessage',content:[{type:'text',text:'Trail question '+n}]}));
turns.at(-1).items.unshift({id:'shell',type:'commandExecution',command:'echo local-only',
  aggregatedOutput:'local-only output',status:'completed'});

async function scenario(run,expected=[]){
  const context=await browser.newContext({locale:'en-US',viewport:{width:1360,height:820}});
  const page=await context.newPage();
  page.setDefaultTimeout(8000);
  const calls=[],errors=[],holds=new Map();
  const fixture={scope:'fixture',directory:structuredClone(profiles),turns:[...turns],personal:'Solo answer'};
  page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(()=>{
    if(window!==top)return;
    // A private row flashed and removed before the server replied is still a leak.
    window.seen=new Set();
    new MutationObserver(records=>{
      for(const record of records)for(const node of record.addedNodes){
        if(!record.target.closest?.('#conversation,#threadList,#threadTitle'))continue;
        for(const marker of ['Private lake','Lake answer','Waypoint 119','Solo answer','Alpine trail']){
          if(node.textContent?.includes(marker))window.seen.add(marker);
        }
      }
    }).observe(document,{childList:true,subtree:true});
  });
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url()),path=url.pathname;
    if(url.origin!==new URL(base).origin)return route.abort();
    const json=data=>route.fulfill({json:data});
    if(path==='/api/auth/status')return json({authenticated:true,multiAccount:true,cacheScope:fixture.scope});
    if(path==='/api/profiles')return route.fulfill({json:fixture.directory,
      headers:{'x-cage-profile-revision':fixture.revision||'verified'}});
    if(path.endsWith('/api/config')&&fixture.offline)return route.fulfill({status:503});
    if(path.endsWith('/api/config'))return json({home:'/workspace',defaultCwd:'/workspace/demo'});
    if(fixture.quotas&&path.endsWith('/api/account'))return json({type:'chatgpt',displayName:'Profile'});
    if(path.endsWith('/api/rpc'))return json({result:{data:[]}});
    if(path.includes('/api/'))return json({});
    if(!/^\/[a-z.0-9-]*$/.test(path))return route.fulfill({status:404});
    const file=path==='/'?'index.html':path.slice(1);
    const body=file==='history-preview.bundle.js'?early:await readFile(new URL('../public/'+file,import.meta.url)).catch(()=>null);
    return route.fulfill({body:body||'',contentType:file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html'});
  });
  function resultFor({method,params,account}){
    switch(method){
      case 'account/rateLimits/read':return {rateLimits:{primary:{windowDurationMins:300,usedPercent:fixture.quotas?.[account]}}};
      case 'model/list':return {data:[{id:'model',model:'model',isDefault:true}]};
      case 'permissionProfile/list':return {data:[{id:'reviewer'}]};
      case 'cage/list':return {data:account==='alpha'?[fixture.topic||topic,other]:[topic]};
      case 'cage/compose':return {thread:{...(params.threadId===other.id?other:topic),canAcceptDirectInput:true}};
      case 'turn/start':{
        const turn=reply('sent','Message received');
        turn.items.unshift({type:'userMessage',id:'outgoing',content:params.input});
        fixture.turns.push(turn);
        return {turn};
      }
      case 'cage/read':return {thread:params.threadId===other.id
        ?{...other,turns:[reply('lake','Lake answer')]}
        :{...(fixture.topic||topic),turns:fixture.turns,olderCursor:'earlier'}};
      case 'thread/list':return {data:[personal]};
      case 'thread/read':return {thread:{...personal,turns:[reply('personal',fixture.personal)]}};
      case 'thread/turns/list':return {data:params.cursor?[reply('early','Earlier waypoint')]:[]};
      case 'host/queue':return {items:[]};
      default:return {data:[]};
    }
  }
  await page.routeWebSocket('**/*',ws=>{
    const account=new URL(ws.url()).pathname.split('/')[2];
    const send=message=>ws.send(JSON.stringify(message));
    ws.onMessage(raw=>{
      const request={...JSON.parse(raw),account};
      const {method,id}=request;
      if(!method)return;
      calls.push(request);
      const respond=error=>send(error?{type:'rpc/error',id,error}:{type:'rpc/result',id,result:resultFor(request)});
      if(holds.has(method))holds.get(method)({request,send,respond});
      else respond();
    });
    send({type:'bridge/status',status:'connected'});
  });
  function hold(method){
    const pending=[],started=Promise.withResolvers();
    holds.set(method,call=>{pending.push(call);started.resolve(call)});
    return {
      async first(){
        let timer;
        try{return await Promise.race([started.promise,new Promise((_,reject)=>{
          timer=setTimeout(()=>reject(Error('No request for '+method)),8000);
        })])}finally{clearTimeout(timer)}
      },
      detach(){holds.delete(method)},
      release(error){
        assert(pending.length,'No pending '+method);
        holds.delete(method);
        pending.splice(0).forEach(call=>call.respond(error));
      }
    };
  }
  const row=id=>page.locator('.thread-item[data-id="'+id+'"]');
  const history=page.locator('#conversation');
  const message=text=>history.getByText(text,{exact:true});
  const open=(account='alpha',thread='trail')=>page.goto(base+'?account='+account+(thread?'&thread='+thread:''));
  const settled=()=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
  async function live(text){
    await message(text).waitFor();
    await page.waitForFunction(()=>!document.querySelector('#composer').inert&&!document.querySelector('.history-preview,[data-waiting-for-history]'));
    await settled();
  }
  async function preview(text){
    await message(text).waitFor();
    await history.locator('.history-preview').waitFor();
    assert.equal(await history.locator('.user-edit,.cage-questions,.command-shell-command,a,img').count(),0);
    assert(!(await history.innerText()).includes('local-only'));
  }
  try{
    await run({page,fixture,calls,hold,row,history,message,open,settled,live,preview});
    const writes=calls.filter(call=>['turn/start','turn/steer','thread/start','thread/fork','thread/archive'].includes(call.method));
    assert.deepEqual(writes.map(({account,method,params})=>[account,method,params.threadId,params.input?.[0]?.text]),expected);
    assert.deepEqual(errors,[]);
  }finally{await context.close()}
}

try{
  await scenario(async({page,open,live,hold,row,history,calls,settled,fixture})=>{
    await open();await live('Waypoint 119');
    await history.locator('.load-older').click();
    await live('Earlier waypoint');
    await history.evaluate(root=>{root.scrollTop=105});
    await page.fill('#prompt','Only on this trail');
    await settled();
    const first=calls.length;
    await row('trail').click();await settled();
    assert.equal(calls.slice(first).filter(c=>c.method==='cage/read').length,0);
    assert.equal(await history.evaluate(root=>root.scrollTop),105);
    await row('lake').click();await live('Lake answer');
    const read=hold('cage/read');
    await row('trail').click();await read.first();
    await settled();
    assert.equal(await history.locator('.history-preview,.conversation-loading').count(),0);
    assert.equal(await history.locator('.activity-item').count(),1);
    assert.equal(await history.evaluate(root=>root.scrollTop),105);
    assert(await history.evaluate(root=>[...root.children].every(n=>n.inert||n.classList.contains('preview-status'))));
    await history.evaluate(root=>{root.scrollTop=333;window.savedNode=root.querySelector('.activity-item')});
    await settled();
    read.release();await live('Earlier waypoint');
    assert(await page.evaluate(()=>window.savedNode.isConnected));
    assert.equal(await history.evaluate(root=>root.scrollTop),333);
    await row('lake').click();await live('Lake answer');
    const second=hold('cage/read');
    await row('trail').click();await second.first();
    await history.evaluate(root=>{root.scrollTop=493});
    await settled();
    second.detach();
    await row('lake').click();await live('Lake answer');
    await row('trail').click();
    await settled();
    assert.equal(await history.evaluate(root=>root.scrollTop),493);
    fixture.turns.push(reply('tail','New reply'));
    second.release();await live('New reply');
    assert.equal(await history.evaluate(root=>root.scrollTop),493);
    assert.equal(await history.getByText('Earlier waypoint',{exact:true}).count(),1);
    assert.equal(await page.inputValue('#prompt'),'Only on this trail');
    const latest=page.locator('#backToLatest');
    assert.equal(await latest.innerText(),'View new messages');
    await page.evaluate(()=>window.__codexWebuiI18n.setPreference('zh-CN'));
    await settled();
    assert.equal(await latest.innerText(),'查看新消息');
    await latest.click();await settled();
    assert(await latest.isHidden());
    await history.evaluate(root=>{root.scrollTop=145});
    await settled();
    assert.equal(await latest.innerText(),'回到最新');
    console.log('PASS returning to expanded history restores reading during a slow refresh, including new replies');
  });

  await scenario(async({page,open,live,hold,row,history,settled})=>{
    await open();await live('Waypoint 119');
    await history.locator('.load-older').click();await live('Earlier waypoint');
    await history.evaluate(root=>{root.scrollTop=125});
    await settled();
    await row('lake').click();await live('Lake answer');
    const failure=hold('thread/turns/list');
    await row('trail').click();await failure.first();
    failure.release('Temporary network failure');
    const retry=history.locator('.history-load-error button');
    await retry.waitFor();
    assert(await history.evaluate(root=>{
      const action=root.querySelector('.history-load-error button').getBoundingClientRect();
      const rect=root.getBoundingClientRect();
      return action.top>=rect.top&&action.bottom<=rect.bottom&&root.scrollTop===125;
    }));
    assert.equal(await history.getByText('Earlier waypoint',{exact:true}).count(),1);
    await retry.click();await live('Earlier waypoint');
    assert.equal(await history.evaluate(root=>root.scrollTop),125);
    assert.equal(await retry.count(),0);
    assert.equal(await page.inputValue('#prompt'),'');
    console.log('PASS interrupted restoration of earlier pages retains the reading position and visible retry');
  });

  await scenario(async({page,open,live,hold,row,history,settled,message})=>{
    await open();await live('Waypoint 119');
    await history.locator('.load-older').click();await live('Earlier waypoint');
    await history.evaluate(root=>{root.scrollTop=145});
    await settled();
    await row('lake').click();await live('Lake answer');
    const older=hold('thread/turns/list');
    await row('trail').click();await older.first();
    await page.fill('#prompt','During restoration');
    await page.press('#prompt','Enter');
    await message('Message received').waitFor();
    await page.fill('#prompt','Next draft');
    older.release();await live('Earlier waypoint');
    assert.equal(await message('During restoration').count(),1);
    assert.equal(await message('Message received').count(),1);
    assert.equal(await history.evaluate(root=>root.scrollTop),145);
    assert.equal(await page.inputValue('#prompt'),'Next draft');
    console.log('PASS a confirmed send while an older page is pending survives restoration exactly once');
  },[['alpha','turn/start','trail','During restoration']]);

  await scenario(async({page,open,live,hold,row,history,calls,settled})=>{
    await open();await live('Waypoint 119');
    await row('lake').click();await live('Lake answer');
    const first=calls.length;
    const a=hold('cage/read');
    await row('trail').click();await a.first();
    const b=hold('cage/read');
    await row('lake').click();await b.first();
    for(const id of ['trail','lake','trail','trail'])await row(id).click();
    await settled();
    assert.deepEqual(calls.slice(first).filter(c=>c.method==='cage/read').map(c=>c.params.threadId),['trail','lake']);
    assert.equal(await history.locator('.preview-status').count(),0);
    await history.locator('.preview-status').waitFor();
    assert.equal(await history.locator('.preview-status').innerText(),'Checking for updates…');
    await page.fill('#prompt','Retained');
    a.release();await live('Waypoint 119');
    b.release('No access');await settled();
    assert.equal(await history.locator('.preview-status,.history-load-error').count(),0);
    assert.equal(await page.inputValue('#prompt'),'Retained');
    assert.equal(new URL(page.url()).searchParams.get('thread'),'trail');
    assert.equal(await history.getByText('Waypoint 119',{exact:true}).count(),1);
    console.log('PASS rapid navigation coalesces only matching reads and ignores a late denial from another chat');
  });

  await scenario(async({page,open,live,row,history,settled})=>{
    await page.addInitScript(()=>{
      const write=Storage.prototype.setItem;
      Storage.prototype.setItem=function(...args){
        if(this===localStorage)throw new DOMException('Full','QuotaExceededError');
        return write.apply(this,args);
      };
    });
    await open();await live('Waypoint 119');
    // A late record grows the page without changing the scroll container.
    await history.evaluate(root=>{
      const footer=root.querySelector('.user-message-records');
      const badge=document.createElement('span');badge.style.height='60px';
      footer.append(badge);
    });
    await settled();
    assert(await history.evaluate(el=>el.scrollHeight-el.scrollTop-el.clientHeight<=2));
    await row('lake').click();await live('Lake answer');
    await row('trail').click();await live('Waypoint 119');
    assert.equal(await page.evaluate(()=>localStorage.getItem('cage:last')),null);
    console.log('PASS storage write failures do not block history and late records keep the tail in view');
  });

  for(const outcome of ['confirm','deny','switch','handoff','newer','unversioned']){
    await scenario(async({page,open,hold,live,history,calls,settled,row,fixture})=>{
      if(outcome==='unversioned')fixture.topic={...topic,updatedAt:undefined};
      const list=hold('cage/list'),read=hold('cage/read');
      await open();
      const listing=await list.first(),pending=await read.first();
      await page.fill('#prompt','Draft before sidebar');
      if(outcome==='switch'){
        listing.send({type:'codex/notification',payload:{method:'cage/list/partial',
          params:{requestId:listing.request.params.listKey,data:[other]}}});
        read.detach();
        await row('lake').click();
        await live('Lake answer');
        await page.fill('#prompt','Different draft');
        pending.respond();
        list.release();
        await settled();
        assert.equal(await page.inputValue('#prompt'),'Different draft');
        assert.equal(new URL(page.url()).searchParams.get('thread'),'lake');
      }else{
        read.release();
        await page.waitForFunction(id=>!window.__codexWebuiDebug.state.pending.has(id),pending.request.id);
        await settled();
        assert(!await page.evaluate(()=>window.seen.has('Waypoint 119')));
        if(outcome==='deny'){
          list.release('No access');
          await history.locator('.history-load-error').waitFor();
        }else{
          if(outcome==='handoff'){
            fixture.topic={...topic,id:'writer',cageOwner:'beta'};
            fixture.turns=[reply('new','Fresh reply')];
          }
          if(outcome==='newer'||outcome==='unversioned'){
            fixture.topic={...topic,updatedAt:topic.updatedAt+1};
            fixture.turns=[reply('new','Fresh reply')];
          }
          list.release();
          await live(outcome==='confirm'?'Waypoint 119':'Fresh reply');
          assert.equal(await page.inputValue('#prompt'),'Draft before sidebar');
          assert.equal(calls.filter(c=>c.method==='cage/read').length,outcome==='confirm'?1:2);
        }
      }
      if(outcome!=='confirm')assert(!await page.evaluate(()=>window.seen.has('Waypoint 119')));
      console.log('PASS direct read overlaps a delayed sidebar and respects '+outcome);
    });
  }

  await scenario(async({page,open,hold,live,history,fixture,settled})=>{
    const head=fixture.topic={...topic,id:'writer'};
    const prior=Array.from({length:4},(_,i)=>reply('prior-'+i,'Previous '+i));
    const send=(call,data)=>call.send({type:'rpc/result',id:call.request.id,result:{thread:{...head,...data}}});
    const latest=reply('latest','Writer reply');
    let read=hold('cage/read');
    await open();
    send(await read.first(),{turns:[latest],cagePriorTurns:0,cagePriorPending:true,cagePriorCursor:0});
    await live('Writer reply');
    assert.equal(await history.locator('.load-older').count(),1);
    await page.fill('#prompt','Keep this draft');
    read=hold('cage/read');
    // Same full refresh as after editing the latest prompt in a handed-off thread.
    const opened=page.evaluate(()=>{
      const {state,openThread}=window.__codexWebuiDebug;
      return openThread(state.active.id,state.active,false,true);
    });
    const full=await read.first();
    assert.equal(full.request.params.cageRecent,false);
    send(full,{turns:[...prior,latest],cagePriorTurns:prior.length,cageActivityMissing:false});
    assert(await opened);
    await settled();
    assert.equal(await history.locator('.load-older').count(),0);
    assert.equal(await page.inputValue('#prompt'),'Keep this draft');
    assert.equal(new URL(page.url()).searchParams.get('thread'),'trail');
    assert.deepEqual(await history.locator('.message-text').allInnerTexts(),[...prior,latest].map(t=>t.items[0].text));
    console.log('PASS a complete reread after handoff retires previous page cursors');
  });

  await scenario(async({page,open,hold,live,history,settled})=>{
    const prior=Array.from({length:100},(_,i)=>reply('prior-'+i,'Previous '+i));
    const send=(call,data)=>call.send({type:'rpc/result',id:call.request.id,result:{thread:{...topic,...data}}});
    const latest=reply('latest','Writer reply');
    let read=hold('cage/read');
    await open();
    send(await read.first(),{turns:[latest],cagePriorTurns:0,cagePriorPending:true,cagePriorCursor:0});
    await live('Writer reply');
    read=hold('cage/read');
    await history.locator('.load-older').click();
    send(await read.first(),{turns:prior.slice(-3),cagePriorTurns:3,cageActivityMissing:true,cagePriorPending:true,cagePriorCursor:3});
    await live('Previous 97');
    read=hold('cage/read');
    await page.locator('#sharedHistoryNotice button').click();
    const retry=await read.first();
    assert.equal(retry.request.params.retryActivity,true);
    send(retry,{turns:[...prior,latest],cagePriorTurns:prior.length,cageActivityMissing:false});
    await page.locator('#sharedHistoryNotice button').waitFor({state:'hidden'});
    await settled();
    const visible=history.locator('.message-text');
    assert.deepEqual(await visible.allInnerTexts(),[...prior.slice(-19),latest].map(t=>t.items[0].text));
    for(let i=0;i<5;i++)await history.locator('.load-older').click();
    assert.equal(await history.locator('.load-older').count(),0);
    assert.deepEqual(await visible.allInnerTexts(),[...prior,latest].map(t=>t.items[0].text));
    console.log('PASS retrying an offline page keeps the visible window bounded and all previous messages reachable');
  });

  await scenario(async({page,open,hold,live,fixture,history,calls,settled})=>{
    const n=320;
    const turn=reply('batch','Long turn complete');
    turn.items.unshift(...Array.from({length:n},(_,i)=>({
      id:'cmd-'+i,type:'commandExecution',status:'completed',command:'echo row-'+i,
      aggregatedOutput:'result '+i+'\n'+'x'.repeat(2048)
    })));
    fixture.turns=[turn];
    const read=hold('cage/read'),sync=hold('thread/turns/list');
    await open();
    const first=await read.first();
    assert.equal(first.request.params.cageWindow,true);
    await page.evaluate(()=>{
      const original=Element.prototype.querySelectorAll;
      window.scanned=0;
      Element.prototype.querySelectorAll=function(selector){
        const rows=original.call(this,selector);
        if(selector==='.activity-item')window.scanned+=rows.length;
        return rows;
      };
    });
    read.release();
    await live('Long turn complete');
    const poll=await sync.first();
    sync.detach();
    poll.send({type:'rpc/result',id:poll.request.id,result:{data:[turn]}});
    await page.waitForFunction(id=>!window.__codexWebuiDebug.state.pending.has(id),poll.request.id);
    await settled();
    assert.equal(await page.evaluate(()=>window.scanned),n);
    assert.equal(await history.locator('.activity-item').count(),n);
    assert.equal(await history.locator('.command-shell').count(),0);
    await history.locator('.activity-summary').click();
    const row=history.locator('[data-item-id="cmd-190"]');
    await row.press('Enter');
    const output=history.locator('[data-item-id="cmd-190"] + .activity-output pre');
    await output.waitFor();
    assert.equal(await output.textContent(),turn.items[190].aggregatedOutput);
    assert.equal(await history.locator('.command-shell').count(),1);
    assert.equal(calls.filter(c=>c.method==='cage/read').length,1);
    console.log('PASS dense history scans each command once and materializes only the expanded shell');
  });

  await scenario(async({page,open,live,hold,row,history,calls})=>{
    await open();
    await live('Waypoint 119');
    let read=hold('cage/read');
    await row('lake').click();
    await page.fill('#prompt','Preserve across reconnects');
    for(let i=0;i<2;i++){
      const pending=await read.first();
      pending.send({type:'bridge/status',status:'disconnected'});
      read.release('Disconnected');
      await history.locator('.history-load-error').waitFor();
      read=hold('cage/read');
      pending.send({type:'bridge/status',status:'connected'});
    }
    await read.first();
    read.release();
    await live('Lake answer');
    assert.equal(await page.inputValue('#prompt'),'Preserve across reconnects');
    assert.equal(calls.filter(c=>c.method==='cage/read'&&c.params.threadId==='lake').length,3);
    console.log('PASS repeated disconnects resume the interrupted read without sending the draft');
  });

  await scenario(async({page,fixture,open,live,hold,history,settled})=>{
    const rows=Array.from({length:42},(_,i)=>reply('t'+i,'Writer '+i));
    fixture.topic={...topic,status:{type:'active'}};
    const result=(slice,revision='one')=>({thread:{...fixture.topic,turns:slice,cageDigest:revision,
      cageActivityRevision:revision,cageWriterCursor:slice[0].id==='t0'?null:slice[0].id,cagePriorTurns:0}});
    const answer=(call,data)=>call.send({type:'rpc/result',id:call.request.id,result:data});
    let read=hold('cage/read');
    await open('beta');
    const initial=await read.first();
    read=hold('cage/read');
    answer(initial,result(rows.slice(21,41)));
    const poll=await read.first();
    assert.equal(poll.request.params.writerFrom,'t21');
    await live('Writer 40');
    read=hold('cage/read');
    await history.locator('.load-older').click();
    const older=await read.first();
    assert.equal(older.request.params.writerBefore,'t21');
    answer(older,result(rows.slice(0,21)));
    await live('Writer 1');
    await page.fill('#prompt','Keep the draft');
    read=hold('cage/read');
    answer(poll,result(rows.slice(21),'two'));
    const refresh=await read.first();
    assert.equal(refresh.request.params.writerFrom,'t0');
    answer(refresh,result(rows,'two'));
    await live('Writer 41');
    await settled();
    assert.deepEqual(await history.locator('.message-text').allInnerTexts(),rows.slice(1).map(t=>t.items[0].text));
    assert.equal(await page.inputValue('#prompt'),'Keep the draft');
    console.log('PASS a delayed writer poll cannot shrink a window expanded while it was pending');
  });

  for(const phase of ['list','read']){
    await scenario(async({page,fixture,hold,history,open,live,preview,calls,row,message,settled})=>{
      const table=['| Column '.repeat(12)+'|','| --- '.repeat(12)+'|','| 数据 '.repeat(12)+'|'].join('\n');
      fixture.turns.push(reply('rich','## Travel notes\n\n看**“重点”**内容\n\n- Map\n- `literal`\n\n[File](sandbox:/tmp/report.md)\n\n'+table));
      await open();
      await live('Travel notes');
      const address=page.url();
      const body=hold('cage/'+phase);
      await page.reload();
      const stale=await body.first();
      await preview('Travel notes');
      const panel=history.locator('.history-preview');
      assert.equal(await panel.locator('h2').innerText(),'Travel notes');
      assert.equal(await panel.locator('strong').innerText(),'“重点”');
      assert.equal(await panel.locator('li code').innerText(),'literal');
      await page.waitForFunction(()=>window.__codexWebuiDebug?.state.selectedModel==='model');
      if(phase==='read'){
        await page.setViewportSize({width:320,height:820});
        await settled();
        assert.equal(await panel.locator('th').count(),12);
        assert(await panel.locator('.preview-table').evaluate(el=>el.scrollWidth>el.clientWidth));
        assert(await history.evaluate(el=>el.scrollWidth<=el.clientWidth));
      }
      const probe=hold('cage/compose'),writer=hold('turn/start');
      await page.fill('#prompt','New request');
      if(phase==='read')await page.press('#prompt','Enter');
      else await page.click('#sendButton');
      await probe.first();
      await page.press('#prompt','Enter');
      await page.fill('#prompt','Next draft');
      probe.release();
      await writer.first();
      assert.equal(calls.filter(c=>c.method==='cage/compose').length,1);
      assert.equal(await page.inputValue('#prompt'),'Next draft');
      writer.release();
      await page.waitForFunction(()=>document.querySelector('#composerProgress').hidden);
      await message('Message received').waitFor();
      body.detach();
      if(phase==='read')stale.send({type:'rpc/result',id:stale.request.id,result:{thread:{...topic,turns}}});
      else stale.respond();
      await live('Message received');
      await settled();
      assert.equal(await row('trail').count(),1);
      assert.equal(await message('New request').count(),1);
      assert.equal(page.url(),address);
      await page.reload();
      await live('Message received');
      assert.equal(await page.inputValue('#prompt'),'Next draft');
      assert.equal(await message('New request').count(),1);
      console.log('PASS formatted preview and verified send before '+phase+' sync, including stale replies and reload');
    },[['alpha','turn/start','trail','New request']]);
  }

  await scenario(async({page,open,live,hold,row,settled})=>{
    await open();await live('Waypoint 119');
    const body=hold('cage/read'),probe=hold('cage/compose');
    await page.reload();await body.first();
    await page.fill('#prompt','First request');
    await page.press('#prompt','Enter');
    await probe.first();
    await page.fill('#prompt','Second draft');
    body.detach();
    await row('lake').click();await live('Lake answer');
    await page.fill('#prompt','Other conversation');
    probe.release();body.release();await settled();
    assert.equal(await page.inputValue('#prompt'),'Other conversation');
    await row('trail').click();await live('Waypoint 119');
    assert.equal(await page.inputValue('#prompt'),'First request\nSecond draft');
    console.log('PASS navigation cancels a pending check and restores both drafts only on the original thread');
  });

  await scenario(async({page,hold,row,open,live,settled})=>{
    const models=hold('model/list'),permissions=hold('permissionProfile/list'),list=hold('cage/list');
    await open('alpha','');
    const {request,send}=await list.first();
    const partial=(requestId,data)=>send({type:'codex/notification',payload:{method:'cage/list/partial',params:{requestId,data}}});
    const key=request.params.listKey;
    assert(key);
    partial(key+'-stale',[other]);
    partial(key,[topic]);
    partial(key,[topic]);
    await row('trail').waitFor();
    assert.equal(await row('trail').count(),1);
    assert.equal(await row('lake').count(),0);
    await row('trail').click();
    await live('Waypoint 119');
    const requested=page.url();
    await page.fill('#prompt','Stay here');
    list.release();
    await row('lake').waitFor();
    partial(key,[{...topic,id:'late',cageRoot:'late'}]);
    models.release();
    permissions.release();
    await page.waitForFunction(()=>window.__codexWebuiDebug.state.selectedModel==='model');
    await settled();
    assert.equal(await row('late').count(),0);
    assert.equal(await row('trail').count(),1);
    assert.equal(await page.inputValue('#prompt'),'Stay here');
    assert.equal(page.url(),requested);
    console.log('PASS partial shared results are readable with model and permission requests pending');
  });

  await scenario(async({page,hold,row,history,message,open,live,preview,fixture,settled})=>{
    await open();
    await live('Waypoint 119');
    await page.fill('#prompt','Draft survives the refresh');
    const address=page.url(),list=hold('cage/list'),read=hold('cage/read');
    await page.reload();
    await list.first();
    await row('trail').waitFor();
    await row('lake').waitFor();
    await preview('Waypoint 119');
    assert.equal(await row('trail').count(),1);
    assert.equal(page.url(),address);
    list.release();
    await read.first();
    await preview('Waypoint 119');
    // Select a point away from both ends. The preview and live rows have different heights.
    const marker=message('Waypoint 110');
    assert(await marker.evaluate(el=>el.offsetHeight<=2*parseFloat(getComputedStyle(el).lineHeight)),
      'a short preview must fit on one or two lines');
    const offset=()=>marker.evaluate(el=>el.getBoundingClientRect().top-el.closest('#conversation').getBoundingClientRect().top);
    await marker.evaluate(el=>{
      const root=el.closest('#conversation');
      root.scrollTop+=el.getBoundingClientRect().top-root.getBoundingClientRect().top+5;
    });
    await settled();
    const before=await offset();
    assert(Math.abs(before+5)<2,'test reader must be above the latest response');
    fixture.turns.push(reply('latest','Latest response'));
    read.release();
    await live('Latest response');
    const after=await offset();
    assert(Math.abs(after-before)<5,`reading position changed from ${before}px to ${after}px`);
    assert.equal(await page.inputValue('#prompt'),'Draft survives the refresh');
    assert.equal(page.url(),address);
    assert.equal(await message('Waypoint 119').count(),1);
    await page.click('#backToLatest');
    await settled();
    assert(await history.evaluate(el=>el.scrollHeight-el.clientHeight-el.scrollTop<=2));
    // The cached suffix must never consume or replace the server's pagination cursor.
    await history.locator('.load-older').click();
    await message('Waypoint 100').waitFor();
    await history.locator('.load-older').click();
    await message('Earlier waypoint').waitFor();
    assert.equal(await message('Latest response').count(),1);
    console.log('PASS long paginated history restores before the list and keeps the reading position, draft and cursor');
  });

  await scenario(async({page,hold,row,history,open,live,preview,fixture,settled})=>{
    await open();
    await live('Waypoint 119');
    const pending=hold('cage/read');
    await page.reload();
    await pending.first();
    await preview('Waypoint 119');
    pending.release('Temporary network failure');
    const retry=history.locator('.history-load-error button');
    await retry.waitFor();
    await preview('Waypoint 119');
    const retrying=hold('cage/read');
    await retry.click();
    await retrying.first();
    assert.equal(await retry.count(),0,'a pending retry must not be submitted again');
    retrying.release('Network still unavailable');
    await retry.waitFor();
    assert.equal(await retry.count(),1);
    await preview('Waypoint 119');
    fixture.turns.push(reply('again','Recovered online'));
    await retry.click();
    await live('Recovered online');
    assert.equal(await retry.count(),0);
    assert(await history.evaluate(el=>el.scrollHeight-el.clientHeight-el.scrollTop<=2));
    const delayed=hold('cage/read');
    await page.reload();
    const {request}=await delayed.first();
    await preview('Recovered online');
    delayed.detach();
    await row('lake').click();
    await live('Lake answer');
    const lake=page.url();
    await page.fill('#prompt','Lake draft');
    delayed.release();
    await page.waitForFunction(id=>!window.__codexWebuiDebug.state.pending.has(id),request.id);
    await settled();
    assert.equal(page.url(),lake);
    assert.equal(new URL(lake).searchParams.get('thread'),'lake');
    assert.equal(await page.inputValue('#prompt'),'Lake draft');
    assert(!(await history.innerText()).includes('Recovered online'));
    await row('trail').click();
    await live('Recovered online');
    console.log('PASS repeated read failure retains a read-only preview and a late reply cannot replace a newer selection');
  });

  await scenario(async({page,open,hold,live,calls,settled,row})=>{
    const pending=hold('host/thread/live');
    await open('alpha','lake');
    await live('Lake answer');
    assert.equal((await pending.first()).request.params.threadId,'lake');
    await page.evaluate(()=>{window.originalDocument=document});
    await page.click('#switchAccount');
    await page.locator('.account-switcher section').filter({hasText:'Beta'}).getByRole('button',{name:'Switch',exact:true}).click();
    await page.waitForURL(url=>url.searchParams.get('account')==='beta'&&!url.searchParams.has('thread'));
    pending.release();
    await settled();
    assert(await page.evaluate(()=>window.originalDocument===document));
    assert.equal(await row('lake').count(),0);
    assert.equal(await page.evaluate(()=>window.__codexWebuiDebug.state.active),null);
    assert.deepEqual(calls.filter(c=>c.account==='beta'&&c.params?.threadId==='lake'),[]);
    await row('trail').click();
    await live('Waypoint 119');
    console.log('PASS interrupted private history poll cannot issue a fallback read on the new account');
  });

  await scenario(async({page,fixture,open,history,live,hold,calls,settled,preview})=>{
    await page.addInitScript(()=>{
      if(window===top)IDBFactory.prototype.open=()=>{throw new DOMException('Blocked','SecurityError')};
    });
    fixture.quotas={alpha:12,beta:100};
    await open();
    await live('Waypoint 119');
    const quota=percent=>page.locator('#sidebarUsage .sidebar-usage-value').getByText(percent,{exact:true}).waitFor();
    await quota('88%');
    await page.fill('#prompt','Selected draft');
    await page.evaluate(()=>{
      window.originalDocument=document;
      localStorage.setItem('cage:beta:codex-webui-permission-mode','full-access');
      document.querySelector('#prompt').setSelectionRange(2,7,'backward');
      document.querySelector('#conversation').scrollTop=210;
    });
    await settled();
    const top=await history.evaluate(el=>el.scrollTop);
    assert(top>0);
    async function change(name){
      await page.click('#switchAccount');
      const card=page.locator('.account-switcher section').filter({hasText:name});
      await card.getByRole('button',{name:/^(Switch|切换)$/}).click();
      await page.waitForURL(url=>url.searchParams.get('account')===name.toLowerCase());
      assert(await page.evaluate(()=>window.originalDocument===document));
      assert.equal(await page.inputValue('#prompt'),'Selected draft');
      assert.deepEqual(await page.locator('#prompt').evaluate(el=>[el.selectionStart,el.selectionEnd,el.selectionDirection]),[2,7,'backward']);
      assert.equal(await page.innerText('#activeAccount'),name);
    }
    const delayed=hold('cage/read');
    await change('Beta');
    await delayed.first();
    await quota('0%');
    await preview('Waypoint 119');
    assert.equal(await page.evaluate(()=>window.__codexWebuiDebug.selectedPermission().mode),'full-access');
    assert.equal(calls.filter(c=>c.account==='beta'&&c.method==='permissionProfile/list').length,1);
    delayed.detach();
    await change('Alpha');
    await live('Waypoint 119');
    delayed.release('No access');
    await quota('88%');
    await settled();
    assert.equal(await page.evaluate(()=>window.__codexWebuiDebug.selectedPermission().mode),'default');
    assert.equal(await history.evaluate(el=>el.scrollTop),top);
    assert.equal(await history.locator('.history-load-error').count(),0);
    assert.equal(new URL(page.url()).searchParams.get('threadOwner'),null);
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('cage:tab')),'alpha');
    console.log('PASS rapid shared switches preserve the draft selection and reading position while quota and permissions follow the viewer');
  });

  await scenario(async({page,fixture,open,live})=>{
    await open();
    await live('Waypoint 119');
    await page.fill('#prompt','Only for the original workspace');
    await page.evaluate(()=>{window.originalDocument=document});
    async function choose(){
      await page.click('#switchAccount');
      await page.locator('.account-switcher section').filter({hasText:'Beta'}).getByRole('button',{name:'Switch',exact:true}).click();
    }
    fixture.offline=true;
    await choose();
    await page.locator('.account-switcher[open]').waitFor({state:'hidden'});
    assert.equal(new URL(page.url()).searchParams.get('account'),'alpha');
    assert.equal(await page.inputValue('#prompt'),'Only for the original workspace');
    assert(await page.evaluate(()=>window.originalDocument===document));
    assert.deepEqual(await page.evaluate(()=>[sessionStorage.getItem('cage:tab'),localStorage.getItem('cage:last')]),['alpha','alpha']);
    fixture.offline=false;
    fixture.revision='replacement';
    await choose();
    await page.waitForURL(url=>url.searchParams.get('account')==='beta');
    await live('Waypoint 119');
    assert.equal(await page.evaluate(()=>window.originalDocument===document),false);
    assert.equal(await page.inputValue('#prompt'),'');
    console.log('PASS failed switch leaves the original tab usable and a replaced worker requires fresh authorization without a draft transfer');
  });

  await scenario(async({page,hold,row,history,open,live,preview,fixture,settled,calls})=>{
    await open('alpha','lake');
    await live('Lake answer');
    await row('trail').click();
    await live('Waypoint 119');
    await page.fill('#prompt','Trail draft');
    const read=hold('cage/read');
    await page.click('#switchAccount');
    const target=page.locator('.account-switcher section').filter({hasText:'Beta'});
    await page.evaluate(()=>{window.seen.clear();window.originalDocument=document});
    await target.getByRole('button',{name:'Switch',exact:true}).click();
    await page.waitForURL(url=>url.searchParams.get('account')==='beta'&&url.searchParams.get('thread')==='trail');
    assert(await page.evaluate(()=>window.originalDocument===document),'Shared switch replaced the document');
    assert.equal(await page.inputValue('#prompt'),'Trail draft');
    await row('trail').waitFor();
    await preview('Waypoint 119');
    assert.equal(await row('lake').count(),0);
    assert.equal(new URL(page.url()).searchParams.get('threadOwner'),'alpha');
    await read.first();
    assert.equal(calls.filter(c=>c.account==='beta'&&c.method==='cage/list').length,0);
    read.release();
    await live('Waypoint 119');
    const seen=()=>page.evaluate(()=>[...window.seen]);
    assert(!(await seen()).some(text=>text==='Lake answer'||text==='Private lake'));
    // The owner is no longer a member. A stale URL must not delegate access.
    fixture.directory.find(profile=>profile.id==='alpha').shared=false;
    const revoked=hold('cage/list'),denied=hold('cage/read');
    await page.reload();
    await revoked.first();
    await settled();
    assert.equal(await row('trail').count(),0);
    assert(!(await history.innerText()).includes('Waypoint 119'));
    revoked.release('No access');
    await history.locator('.history-load-error').waitFor();
    assert(!(await seen()).includes('Waypoint 119'));
    denied.detach();
    console.log('PASS account switch reuses only authorized shared text and revocation prevents a stale preview');
  });

  await scenario(async({page,hold,row,history,open,live,preview,fixture,settled})=>{
    await open();
    await live('Waypoint 119');
    const first=hold('thread/list'),initialRead=hold('thread/read');
    await open('solo');
    await first.first();
    await settled();
    assert.equal(await row('trail').count(),0);
    first.release();
    await initialRead.first();
    initialRead.release();
    await live('Solo answer');
    const seen=()=>page.evaluate(()=>[...window.seen]);
    assert(!(await seen()).includes('Waypoint 119'));
    assert(!(await seen()).includes('Alpine trail'));
    const list=hold('thread/list'),read=hold('thread/read');
    await page.reload();
    await list.first();
    await row('trail').filter({hasText:'Personal log'}).waitFor();
    await preview('Solo answer');
    list.release();
    await read.first();
    read.release();
    await live('Solo answer');
    fixture.scope='new-session';
    fixture.personal='New session';
    const changed=hold('thread/list');
    await page.reload();
    await changed.first();
    await settled();
    assert.equal(await row('trail').count(),0);
    changed.release();
    await live('New session');
    assert(!(await seen()).includes('Solo answer'));
    await page.addInitScript(()=>{
      if(window===top)IDBFactory.prototype.open=()=>{throw new DOMException('Blocked','SecurityError')};
    });
    fixture.personal='Storage denied, network available';
    await page.reload();
    await live(fixture.personal);
    assert.equal(await row('trail').count(),1);
    assert(!(await history.innerText()).includes('New session'));
    console.log('PASS identical private IDs and new sessions stay isolated, blocked IndexedDB still permits online reads');
  });
  await scenario(async({page,hold,row,open,live,preview,fixture,settled})=>{
    await open('solo');
    await live('Solo answer');
    const read=hold('thread/read');
    await page.reload();
    await read.first();
    await preview('Solo answer');
    read.release();
    await live('Solo answer');
    await page.fill('#prompt','Preserve my draft');
    const address=page.url();
    await page.click('#sidebarHelpButton');
    await page.click('#sidebarHelpSettings');
    const stats=page.locator('#conversationCacheStats');
    const values=label=>stats.locator(':scope > span').filter({hasText:label}).locator('data')
      .evaluateAll(nodes=>nodes.map(node=>Number(node.value)));
    await stats.getByText('Stored entries',{exact:false}).waitFor();
    const [hits,total,rate]=await values('Cache hits');
    assert(hits>=2&&hits<=total,'the cached list and history should both be hits');
    assert.equal(rate,Math.round(100*hits/total));
    for(const label of ['Last read','Preview time','Sync time']){
      const [ms]=await values(label);
      assert(Number.isFinite(ms)&&ms>=0,label);
    }
    assert.deepEqual(await values('Stored entries'),[2]);
    const [bytes,limit]=await values('Storage used');
    assert(bytes>0&&bytes<limit);
    const used=stats.locator(':scope > span').filter({hasText:'Storage used'}).locator('data').first();
    assert(Number(await used.innerText())>0);
    await page.evaluate(()=>window.__codexWebuiI18n.setPreference('zh-CN'));
    await stats.getByText('同步耗时',{exact:false}).waitFor();
    assert.deepEqual(await values('已用空间'),[bytes,limit]);
    await page.evaluate(()=>window.__codexWebuiI18n.setPreference('en'));
    await stats.getByText('Sync time',{exact:false}).waitFor();
    await page.click('#clearConversationCache');
    await page.waitForFunction(()=>[...document.querySelectorAll('#conversationCacheStats > span')]
      .some(el=>el.textContent.startsWith('Stored entries')&&el.querySelector('data')?.value==='0'));
    assert.deepEqual(await values('Storage used'),[0,limit]);
    await page.click('#closeSettingsNav');
    await page.waitForURL(address);
    assert.equal(await page.inputValue('#prompt'),'Preserve my draft');
    const held=hold('thread/list');
    fixture.personal='Fresh read after clearing';
    await page.reload();
    await held.first();
    await settled();
    assert.equal(await row('trail').count(),0);
    held.release();
    await live(fixture.personal);
    assert(!(await page.evaluate(()=>window.seen.has('Solo answer'))));
    assert.equal(await page.inputValue('#prompt'),'Preserve my draft');
    console.log('PASS settings report measured cache hits and capacity, clearing removes previews and keeps drafts');
  });
  await scenario(async({page,open,live,preview,history,row})=>{
    await open();
    await live('Waypoint 119');
    // The workbench can be slow to download. Verify the first preview really
    // precedes it, without imposing a hardware-dependent deadline in CI.
    const gate=Promise.withResolvers();
    await page.route('**/app.bundle.js',async route=>{await gate.promise;await route.fallback()});
    try{
      await page.reload({waitUntil:'commit'});
      await preview('Waypoint 119');
      await row('trail').waitFor();
      assert(await page.evaluate(()=>!window.__codexWebuiDebug));
      await page.fill('#prompt','Typing before startup');
      await page.press('#prompt','Home');
      await page.press('#prompt','ArrowRight');
      await history.locator('.preview-status').waitFor({state:'visible'});
    }finally{gate.resolve()}
    await live('Waypoint 119');
    await page.keyboard.insertText('!');
    assert.equal(await page.inputValue('#prompt'),'T!yping before startup');
    await row('lake').click();
    await live('Lake answer');
    console.log('PASS list and body paint before the app bundle and the workbench takes over navigation');
  });

  for(const stage of ['list','read']){
    await scenario(async({page,open,live,hold,history,row,preview})=>{
      await open();
      await live('Waypoint 119');
      const pending=hold('cage/'+stage);
      await page.reload();
      await pending.first();
      await preview('Waypoint 119');
      pending.release('No access');
      await history.locator('.history-load-error').waitFor();
      assert(!(await history.innerText()).includes('Waypoint 119'));
      assert.equal(await row('trail').count(),0);
      assert(!(await page.textContent('#threadTitle')).includes('Alpine trail'));
      assert.equal(await page.title(),'Codex Cage');
      assert(await page.locator('#composer').evaluate(el=>el.inert));
      await history.locator('.history-load-error button').click();
      await live('Waypoint 119');
      assert.equal(await page.title(),'Alpine trail — Codex Cage');
      console.log('PASS explicit denial during '+stage+' retires both body and title until a successful retry');
    });
  }

  await scenario(async({page,open,live,row,hold,history,fixture,settled})=>{
    await open();
    await live('Waypoint 119');
    await open('beta');
    await live('Waypoint 119');
    fixture.topic={...topic,cageShared:false,cwd:'/private',name:'Private trail'};
    fixture.turns=[reply('private','Personal notes')];
    await open();
    await live('Personal notes');
    const pending=hold('cage/list');
    await page.goto(base+'?account=beta&thread=trail&threadOwner=alpha');
    await pending.first();
    await settled();
    assert.equal(await row('trail').count(),0);
    assert(!await page.evaluate(()=>window.seen.has('Waypoint 119')));
    assert(!(await history.innerText()).includes('Personal notes'));
    pending.release('No access');
    await history.locator('.history-load-error').waitFor();
    console.log('PASS a confirmed change to private retires every viewer’s shared title and text');
  });

  await scenario(async({page,open,live,row,hold,fixture,settled,history})=>{
    await open('alpha','lake');
    await live('Lake answer');
    await row('trail').click();
    await live('Waypoint 119');
    const read=hold('cage/read');
    await row('lake').click();
    await read.first();
    await history.getByText('Lake answer',{exact:true}).waitFor();
    assert(await page.locator('#sendButton').isEnabled());
    await page.fill('#prompt','Keep this local draft');
    const probe=hold('cage/compose');
    await page.press('#prompt','Enter');
    await probe.first();
    probe.release('Temporary failure');
    await page.waitForFunction(()=>document.querySelector('#composerProgress').hidden);
    assert.equal(await page.inputValue('#prompt'),'Keep this local draft');
    read.release();
    await page.waitForFunction(()=>!document.querySelector('#sendButton').disabled);
    await live('Lake answer');
    assert.equal(await page.inputValue('#prompt'),'Keep this local draft');
    fixture.turns=[];
    await row('trail').click();
    await page.waitForFunction(()=>window.__codexWebuiDebug.state.active?.turns?.length===0&&!document.querySelector('#composer').inert);
    await settled();
    const list=hold('cage/list');
    await page.goto(base+'?account=alpha&thread=trail');
    await list.first();
    await settled();
    assert(!await page.evaluate(()=>window.seen.has('Waypoint 119')));
    console.log('PASS an unverified in-memory target preserves the draft and an empty history replaces saved text');
  });

  await scenario(async({page,open,live,hold,history,preview})=>{
    await open();
    await live('Waypoint 119');
    await page.addInitScript(()=>{
      const open=IDBFactory.prototype.open;
      IDBFactory.prototype.open=function(...args){
        const request=open.apply(this,args);
        if(args[0]==='cage-conversation-cache'){
          const gate=Promise.withResolvers();
          window.releaseStorage=gate.resolve;
          Object.defineProperty(request,'onsuccess',{set(fn){
            request.addEventListener('success',event=>gate.promise.then(()=>fn.call(request,event)));
          }});
        }
        return request;
      };
    });
    const pending=hold('cage/read');
    await page.reload();
    await pending.first();
    pending.release('Network unavailable');
    const retry=history.locator('.history-load-error button');
    await retry.waitFor();
    await page.evaluate(()=>window.releaseStorage());
    await preview('Waypoint 119');
    assert.equal(await retry.count(),1);
    assert.equal(await history.locator('.preview-status').count(),0);
    await retry.click();
    await live('Waypoint 119');
    console.log('PASS delayed storage after a network failure preserves retry and read-only history');
  });

  await scenario(async({page,open,live,hold,row,history,preview,settled})=>{
    await open();
    await live('Waypoint 119');
    const list=hold('cage/list'),read=hold('cage/read');
    await page.reload();
    const listing=await list.first();
    await preview('Waypoint 119');
    await row('trail').click();
    const reading=await read.first();
    const peer=await page.context().newPage();
    try{
      await peer.route('**/*',async route=>{
        if(route.request().url().endsWith('/conversation-cache.js'))
          return route.fulfill({body:await readFile(new URL('../public/conversation-cache.js',import.meta.url)),contentType:'text/javascript'});
        await route.fulfill({body:'<!doctype html>',contentType:'text/html'});
      });
      const scope=await page.evaluate(async()=>{
        const {previewPolicy}=await import('/history-preview.bundle.js');
        return previewPolicy(window.__cageCacheScope,window.__cageAccounts).scope;
      });
      await peer.goto(base+'neutral');
      assert(await peer.evaluate(async scope=>{
        const {conversationCache}=await import('/conversation-cache.js');
        return conversationCache({scope}).remove('trail');
      },scope));
      await history.locator('.history-preview').waitFor({state:'detached'});
      read.release();
      list.release();
      await page.waitForFunction(ids=>ids.every(id=>!window.__codexWebuiDebug.state.pending.has(id)),
        [reading.request.id,listing.request.id]);
      await settled();
      assert.equal(await row('trail').count(),0);
      assert(!(await history.innerText()).includes('Waypoint 119'));
      assert(!new URL(page.url()).searchParams.has('thread'));
      await row('lake').click();
      await live('Lake answer');
    }finally{await peer.close()}
    console.log('PASS another tab deletes a pending direct selection without revival by either late reply');
  });
  await scenario(async({page,open,live,preview,fixture,history,hold,settled})=>{
    await open();
    await live('Waypoint 119');
    fixture.offline=true;
    await page.reload();
    await history.locator('.history-load-error button').waitFor();
    await preview('Waypoint 119');
    fixture.offline=false;
    await history.locator('.history-load-error button').click();
    await live('Waypoint 119');
    for(const revision of ['unavailable','replacement']){
      fixture.revision=revision;
      const list=hold('cage/list');
      await page.reload();
      await list.first();
      await settled();
      assert(!await page.evaluate(()=>window.seen.has('Waypoint 119')));
      list.release();
      await live('Waypoint 119');
    }
    console.log('PASS offline configuration keeps the authorized preview and unverified or replaced routes do not');
  });
}finally{await browser.close()}
