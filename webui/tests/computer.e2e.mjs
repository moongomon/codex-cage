import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import fc from 'fast-check';
import {ComputerHub} from '../computer.js';
import {workbench} from './offline-workbench.mjs';

// The app runs on the fake origin. A real, disposable directory backs both
// accounts. Only the simulated workstation and target receive their own calls.
const control=(root,key)=>root.locator('[data-computer="'+key+'"]');
const panel=page=>page.locator('.computer-panel:visible');
const row=(page,id)=>panel(page).locator('[data-device="'+id+'"]');
const available=async el=>await el.isVisible()&&await el.isEnabled();
const settings=async page=>{
  await page.click('#accountButton');
  await page.click('[data-settings-page=computer-use]');
  await control(panel(page),'pair').waitFor();
};
const summary=async page=>{
  if(!await page.isVisible('#summaryPanel'))await page.click('#toggleSummaryPanel');
  assert.ok(await page.isVisible('#summaryBrowser'));
  await page.click('#summaryComputer');
  await panel(page).waitFor();
};
const hidden=el=>el.waitFor({state:'hidden'});
const isAction=action=>r=>r.url().endsWith('/api/computer')&&r.postDataJSON().action===action;
const requestFailed=(page,action)=>page.waitForEvent('requestfailed',isAction(action));
const list=hub=>hub.ui({action:'list'}).devices;
const callsFor=(calls,method)=>calls.filter(c=>c.method===method).map(c=>c.params);
const noMessages=calls=>assert.deepEqual(calls.filter(c=>['thread/start','thread/fork','turn/start','turn/steer'].includes(c.method)),[]);

function enroll(hub,name,code=hub.ui({action:'pair'}).code,online=true,options={}){
  const {id,credential}=hub.agent(code,{action:'pair',name});
  const connection=online?hub.agent(credential,{action:'connect',...options}).connection:null;
  return {id,send:(action,p={})=>hub.agent(credential,{action,connection,...p})};
}

async function workstation(hub,owner,options,run){
  const profiles=[owner,owner==='default'?'second':'default'].map(id=>({id,name:id}));
  await workbench({profiles,profileApi:()=>({}),...options},async context=>{
    const {page}=context,requests=[],errors=[];
    const fault={};
    await page.route('**/api/computer',async route=>{
      try{
        const request=route.request();
        assert.equal(new URL(request.url()).pathname,'/api/computer');
        assert.equal(request.method(),'POST');
        assert.equal(request.headers()['x-cage-ui'],'computer');
        assert.match(request.headers()['content-type'],/^application\/json/);
        const p=request.postDataJSON();
        requests.push(p);
        if(fault.before===p.action)return await route.abort();
        const json=structuredClone(hub.ui(p));
        if(p.action==='list'&&fault.extra)json.devices.push(...fault.extra);
        if(fault.after===p.action)return await route.abort();
        if(fault.hold===p.action)await fault.release.promise;
        await route.fulfill({json});
      }catch(error){
        errors.push(error);
        await route.abort();
      }
    });
    assert.equal(new URL(page.url()).searchParams.get('account'),owner);
    await run({...context,fault,requests});
    assert.deepEqual(errors,[]);
  });
}

const temp=mkdtempSync(join(tmpdir(),'computer-web-'));
const file=join(temp,'devices.sqlite');
const now=Date.now(),clock=()=>now;
let hub=new ComputerHub(file,{clock});
try{
  const untouched=enroll(hub,'Settings');
  let target;
  const alias='试验 · <b>Work</b> '.padEnd(64,'长');
  await workstation(hub,'default',{locale:'en'},async({page,calls,requests})=>{
    await page.fill('#prompt','Keep this draft');
    await settings(page);
    const box=panel(page);
    assert.equal(await control(box,'pair').textContent(),'Pair computer');
    await control(box,'pair').click();
    const code=await control(box,'code').textContent();
    assert.ok(code.trim());
    assert.equal(list(hub).length,1);
    assert.ok(!await page.evaluate(s=>[localStorage,sessionStorage].some(store=>JSON.stringify(store).includes(s)),code));
    target=enroll(hub,'Settings',code,true,{capability:'display-v1',input:false});
    await control(box,'refresh').click();
    const device=row(page,target.id);
    await device.waitFor();
    assert.equal(await control(device,'policy').inputValue(),'view');
    await device.getByText('Whole display',{exact:true}).waitFor();
    await row(page,untouched.id).getByText('Notepad editor',{exact:true}).waitFor();
    await page.evaluate(()=>window.__codexWebuiI18n.setPreference('zh-CN'));
    await page.waitForFunction(()=>document.documentElement.lang==='zh-CN');
    assert.equal(await control(box,'pair').textContent(),'配对电脑');
    assert.equal(await device.locator('bdi').first().textContent(),'Settings');
    await control(device,'rename').click();
    await control(device,'name').fill(alias);
    await control(device,'save').click();
    await device.getByText(alias,{exact:true}).waitFor();
    assert.equal(await device.locator('bdi').first().textContent(),alias);
    assert.equal(await device.locator('b').count(),0);
    await page.setViewportSize({width:360,height:740});
    assert.ok(await box.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.getBoundingClientRect().right<=innerWidth));
    const policySaved=page.waitForResponse(r=>isAction('policy')(r.request()));
    await control(device,'policy').selectOption('control');
    await policySaved;
    assert.equal(hub.row(target.id).mode,'control');
    await device.getByText('本机仅允许查看',{exact:true}).waitFor();
    assert.equal(hub.row(untouched.id).name,'Settings');
    assert.equal(hub.row(untouched.id).mode,'view');
    assert.deepEqual(requests.filter(p=>p.action!=='list').map(p=>p.action),['pair','rename','policy']);
    await page.keyboard.press('Escape');
    assert.equal(await page.inputValue('#prompt'),'Keep this draft');
    noMessages(calls);
  });
  hub.db.close();
  hub=new ComputerHub(file,{clock});
  await workstation(hub,'second',{},async({page,calls,requests})=>{
    await settings(page);
    const device=row(page,target.id);
    await device.getByText(alias,{exact:true}).waitFor();
    assert.equal(await control(device,'policy').inputValue(),'control');
    assert.ok(!await available(control(device,'choose')));
    await control(device,'revoke').click();
    await control(device,'confirm').waitFor();
    assert.equal(list(hub).length,2);
    await control(device,'confirm').click();
    await hidden(device);
    await row(page,untouched.id).waitFor();
    assert.deepEqual(list(hub).map(d=>d.id),[untouched.id]);
    assert.deepEqual(requests.filter(p=>p.action!=='list').map(p=>p.action),['revoke']);
    await page.keyboard.press('Escape');
    await page.reload();
    await settings(page);
    await row(page,untouched.id).waitFor();
    assert.equal(await device.count(),0);
    noMessages(calls);
  });
  console.log('PASS global pairing, duplicate aliases, policy, language, restart, second account and revocation');
}finally{
  hub.db.close();
  rmSync(temp,{recursive:true,force:true});
}

// A disabled device cannot hold a live task, but switching a busy one
// off can leave a pending stop until the target acknowledges it.
const matrix=new ComputerHub(':memory:',{clock});
try{
  const cases=[];
  for(const mode of ['off','view','control'])for(const status of ['offline','idle','busy','stopping']){
    if(mode==='off'&&status==='busy')continue;
    const {id,send}=enroll(matrix,mode+' '+status,undefined,status!=='offline');
    const turnOff=mode==='off'&&status==='stopping';
    matrix.ui({action:'policy',id,mode:turnOff?'view':mode,revision:0});
    if(status==='busy'||status==='stopping'){
      const {ticket}=matrix.ui({action:'prepare',id,owner:'second',revision:1});
      matrix.worker('second',{action:'bind',threadId:'other-'+id,ticket});
      send('poll');
      if(turnOff)matrix.ui({action:'policy',id,mode,revision:1});
      else if(status==='stopping')matrix.ui({action:'stop',id});
    }
    cases.push({id,mode,status,allowed:mode!=='off'&&status==='idle'});
  }
  assert.equal(cases.length,11);
  assert.equal(cases.filter(c=>c.allowed).length,2);
  const seed=29537;
  const strings=fc.array(fc.constantFrom('图','🌐','Settings','重试','<b>','·','&','"','0'),{minLength:1,maxLength:7}).map(s=>s.join(''));
  const aliases=['0','Settings','<b>Settings</b>','图'.repeat(64),...fc.sample(strings,{seed,numRuns:16})];
  const values=aliases.map(name=>({id:enroll(matrix,name).id,name}));
  const before=structuredClone(list(matrix));
  const profiles=['default','second'].map(id=>({id,name:id,shared:true}));
  const models=[{id:'sample',model:'long-model-display-name-for-layout',isDefault:true,inputModalities:['text']}];
  await workstation(matrix,'default',{profiles,models},async({page,calls,requests,fault})=>{
    await page.fill('#prompt','Draft');
    await page.locator('#autoContinue').waitFor();
    for(const lang of ['en','zh-CN']){
      await page.evaluate(lang=>window.__codexWebuiI18n.setPreference(lang),lang);
      for(const width of [1024,768,390,320]){
        await page.setViewportSize({width,height:800});
        const boxes=await page.evaluate(async()=>{
          await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
          return ['.add-control','#computerButton','#composerProjectButton','#modeButton','#modelButton','#autoContinue','#sendButton'].map(selector=>{
            const el=document.querySelector(selector),{left,right,top,width,height}=el.getBoundingClientRect();
            return {selector,left,right,clickable:el.contains(document.elementFromPoint(left+width/2,top+height/2))};
          });
        });
        assert.ok(boxes.every(({left,right,clickable},i)=>clickable&&left>=0&&right<=width&&(!i||boxes[i-1].right<=left+1)),
          JSON.stringify({width,lang,boxes}));
      }
    }
    fault.before='list';
    const outage=requestFailed(page,'list');
    await page.click('#computerButton');
    await outage;
    const box=panel(page);
    await control(box,'refresh').waitFor();
    assert.equal(await box.locator('[data-device]').count(),0);
    delete fault.before;
    // A partial or newer directory must not turn a missing policy into access.
    fault.extra=[{mode:'unknown'},{mode:undefined},{busy:undefined},{online:'false'},{revision:undefined},{uncertain:undefined},{uncertain:true}]
      .map((fields,i)=>({id:String(i).repeat(48),name:'Partial '+i,mode:'view',online:true,busy:false,
        state:'idle',revision:0,uncertain:false,...fields}));
    await control(box,'refresh').click();
    await row(page,values.at(-1).id).waitFor();
    for(const {id,name} of fault.extra)assert.ok(!await available(control(row(page,id),'choose')),name);
    for(const {id,mode,status,allowed} of cases){
      const snapshot=before.find(d=>d.id===id);
      assert.equal(snapshot.mode,mode);
      assert.equal(!snapshot.online?'offline':snapshot.busy?'busy':snapshot.state,status);
      const device=row(page,id);
      await device.waitFor();
      assert.equal(await available(control(device,'choose')),allowed,mode+' '+status);
      assert.ok(!await available(control(device,'preview')));
    }
    for(const {id,name} of values){
      const device=row(page,id);
      assert.equal(await device.locator('bdi[data-i18n-ignore]').first().textContent(),name,'seed='+seed+' alias='+name);
      assert.equal(await device.locator('b').count(),0);
    }
    assert.ok(await box.evaluate(el=>{
      const labels=el.cloneNode(true);
      labels.querySelectorAll('bdi,time,data').forEach(value=>value.remove());
      return !labels.textContent.includes('·');
    }));
    const choice=values.at(-1);
    await control(row(page,choice.id),'choose').click();
    await page.locator('#computerSelection').waitFor();
    assert.equal(await page.locator('#computerSelection bdi').textContent(),choice.name);
    assert.equal(await page.inputValue('#prompt'),'Draft');
    await page.click('#sendButton');
    await page.locator('#toast',{hasText:/支持图片/}).waitFor();
    assert.equal(await page.inputValue('#prompt'),'Draft');
    await page.locator('#computerSelection button').click();
    assert.ok(await page.isHidden('#computerSelection'));
    await page.click('#computerButton');
    await control(row(page,values[3].id),'choose').click();
    assert.equal(await page.locator('#computerSelection bdi').textContent(),values[3].name);
    assert.ok(await page.locator('#computerSelection').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    assert.equal(requests.filter(p=>p.action!=='list').length,0);
    await page.reload();
    await page.waitForFunction(()=>window.__codexWebuiDebug?.state?.models?.length);
    assert.ok(await page.isHidden('#computerSelection'));
    assert.deepEqual(list(matrix),before);
    noMessages(calls);
  });
  console.log('PASS directory outage, text-only model, 8 layouts, 11 availability/policy classes, 7 malformed or unconfirmed devices, 20 aliases, seed',seed);
}finally{matrix.db.close()}

// The first turn gets the same ticket as its new thread. The target has
// no window to show until it has approved and answered an observation.
const live=new ComputerHub(':memory:',{clock});
try{
  const target=enroll(live,'Demo · Calc',undefined,true,{capability:'display-v1',input:true});
  const spare=enroll(live,'Unrelated');
  const spareBefore=list(live).find(d=>d.id===spare.id);
  const thread={id:'demo',name:'Expense example',cwd:'/workspace',status:{type:'idle'},turns:[],canAcceptDirectInput:true};
  const first='Read the total',second='Reply without using the computer';
  let opened=false;
  await workstation(live,'default',{handle(method,p){
    if(method==='thread/list')return {data:opened?[thread]:[]};
    if(method==='thread/read'||method==='thread/resume')return {thread};
    if(method==='thread/turns/list')return {data:[...thread.turns].reverse()};
    if(method==='thread/start'){
      assert.ok(!opened);
      live.worker('default',{action:'bind',threadId:thread.id,ticket:p.cageComputerTicket});
      opened=true;
      return {thread};
    }
    if(method==='turn/start'){
      const turn={id:'reply'+thread.turns.length,status:'inProgress',items:[]};
      thread.turns.push(turn);
      thread.status.type='active';
      return {turn};
    }
  }},async({page,calls,requests,fault,notify})=>{
    const device=row(page,target.id);
    await page.click('#computerButton');
    await control(device,'choose').click();
    await page.locator('#computerSelection').waitFor();
    await page.fill('#prompt',first);
    // A lost preparation response cannot fall through to an ordinary send.
    fault.after='prepare';
    const failed=requestFailed(page,'prepare');
    await page.click('#sendButton');
    await failed;
    await page.waitForFunction(text=>document.querySelector('#prompt').value===text,first);
    noMessages(calls);
    assert.equal(target.send('poll').session,null);
    assert.equal(requests.filter(p=>p.action==='prepare').length,1);
    delete fault.after;
    if(await page.isHidden('#computerSelection')){
      await page.click('#computerButton');
      await control(device,'choose').click();
    }
    await page.click('#sendButton');
    await page.waitForFunction(()=>document.querySelector('#sendButton').dataset.turnId==='reply0');
    const [start]=callsFor(calls,'thread/start');
    const [turn]=callsFor(calls,'turn/start');
    assert.ok(start.cageComputerTicket);
    assert.equal(turn.cageComputerTicket,start.cageComputerTicket);
    assert.equal(turn.threadId,thread.id);
    assert.equal(turn.input[0].text,first);
    assert.equal(live.task('default',thread.id).id,target.id);
    assert.ok(await page.isHidden('#computerSelection'));
    assert.ok(!await page.evaluate(ticket=>JSON.stringify([localStorage,sessionStorage]).includes(ticket),start.cageComputerTicket));
    const reply=live.worker('default',{action:'tool',tool:'cage_computer_observe',arguments:{},
      threadId:thread.id,turnId:thread.turns[0].id,callId:'observe'});
    const {session,job,mode,generation}=target.send('poll');
    assert.equal(mode,'view');
    assert.equal(job.kind,'observe');
    await summary(page);
    await device.waitFor();
    assert.equal(await panel(page).locator('img').count(),0);
    assert.ok(!await available(control(row(page,spare.id),'choose')));
    const approval={session,job:job.id,generation};
    target.send('claim',approval);
    const image=await page.evaluate(()=>{
      const surface=document.createElement('canvas');
      surface.width=1600;surface.height=900;
      return surface.toDataURL('image/jpeg');
    });
    const windowName='Desktop',size={width:1600,height:900};
    target.send('result',{...approval,ok:true,window:windowName,size,image});
    assert.ok((await reply).success);
    await page.reload();
    await page.waitForFunction(()=>window.__codexWebuiDebug?.state?.active?.id==='demo');
    await workstation(live,'second',{thread:{...thread,id:'unrelated',name:'Unrelated thread',turns:[],status:{type:'idle'}}},async other=>{
      const url=other.page.url();
      await summary(other.page);
      const busy=row(other.page,target.id);
      await busy.waitFor();
      assert.ok(!await available(control(busy,'choose')));
      assert.ok(!await available(control(busy,'preview')));
      assert.equal(await panel(other.page).locator('img').count(),0);
      assert.ok(other.requests.every(p=>p.action==='list'));
      assert.equal(other.page.url(),url);
      noMessages(other.calls);
    });
    await summary(page);
    await device.locator('.computer-surface data').first().waitFor();
    assert.deepEqual(await device.locator('.computer-surface data').allTextContents(),['1600','900']);
    await control(device,'preview').click();
    const preview=panel(page).locator('img');
    await preview.waitFor();
    assert.equal(await preview.getAttribute('src'),image);
    assert.ok(await preview.evaluate(img=>img.width<=img.parentElement.clientWidth));
    await device.locator('figure button').click();
    assert.equal(await device.locator('figure.expanded').count(),1);
    assert.ok(await preview.evaluate(img=>img.width===1600&&img.parentElement.scrollWidth>img.parentElement.clientWidth));
    // Lose the response after the stop has taken effect. No automatic
    // replay, no stale image, and no claim of completion before target poll.
    Object.assign(fault,{hold:'preview',release:Promise.withResolvers()});
    const delayed=page.waitForEvent('request',isAction('preview'));
    await control(device,'preview').click();
    await delayed;
    fault.after='stop';
    const lost=requestFailed(page,'stop');
    await control(device,'stop').click();
    await lost;
    await panel(page).getByRole('alert').waitFor();
    const finished=page.waitForEvent('requestfinished',isAction('preview'));
    fault.release.resolve();
    await finished;
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await preview.count(),0,'An old preview must not reappear after take-over');
    delete fault.after;
    delete fault.hold;
    await control(panel(page),'refresh').click();
    await device.getByText(/正在停止/).first().waitFor();
    await hidden(preview);
    assert.equal(live.task('default',thread.id),undefined);
    assert.equal(target.send('poll').session,null);
    await control(panel(page),'refresh').click();
    await hidden(device.getByText(/正在停止/).first());
    assert.equal(requests.filter(p=>p.action==='stop').length,1);
    await page.keyboard.press('Escape');
    thread.status.type='idle';
    thread.turns[0].status='completed';
    notify('turn/completed',{threadId:thread.id,turn:thread.turns[0]});
    await page.waitForFunction(()=>!document.querySelector('#sendButton').dataset.turnId);
    await page.fill('#prompt',second);
    await page.click('#sendButton');
    await page.waitForFunction(()=>document.querySelector('#sendButton').dataset.turnId==='reply1');
    assert.equal(callsFor(calls,'thread/start').length,1);
    const sent=callsFor(calls,'turn/start');
    assert.deepEqual(sent.map(p=>p.input[0].text),[first,second]);
    assert.equal(sent[1].cageComputerTicket,undefined);
    assert.equal(new URL(page.url()).searchParams.get('thread'),thread.id);
    assert.equal(requests.filter(p=>p.action==='prepare').length,2);
    assert.deepEqual(list(live).find(d=>d.id===spare.id),spareBefore);
    assert.equal(target.send('poll').session,null);
  });
  console.log('PASS lost preparation, first-turn binding, approval, preview isolation, late image after lost stop response, target acknowledgement and ordinary follow-up');
}finally{live.db.close()}
