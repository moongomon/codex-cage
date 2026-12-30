import {workbench} from './offline-workbench.mjs';
import assert from 'node:assert/strict';
import {withPanel} from './panel-fixture.mjs';
import {ExpectedRejection} from './fixture-outcomes.mjs';
let failure;
let phase='off',revision=1,limit=5,budget;
const raw='Raw · <b>goal</b> '+ '资料'.repeat(500);
const entry=()=>({id:'cage.supervisor',generation:'fixture',scope:'account',phase:'active',version:'1.0.0',
  commands:['supervise'],views:[],operations:['start','stop','status','setLimit'],revision:String(revision)});
const state=()=>({phase,limit,budget,session:'fixture-session',count:phase==='complete'?1:0,goal:phase==='off'?undefined:raw,
  history:phase==='complete'?[{decision:'continue',finding:'check report'},{decision:'complete',finding:'verified',evidence:'exact reply'}]:[]});
await withPanel((method,p)=>{
  if(method!=='host/cagePlugins')return;
  if(failure===p.action)throw new ExpectedRejection('offline');
  const response={apiVersion:1,action:p.action};
  if(p.action==='catalog')return {...response,entries:[entry()]};
  assert.equal(p.input.threadId,'one');
  if(p.action==='read')return {...response,output:state()};
  assert.equal(p.expectedRevision,String(revision));
  if(p.operation!=='stop')limit=p.input.limit;
  if(p.operation==='start')budget=p.input.budget&&{...p.input.budget,used:0,until:1800000000000};
  if(p.operation==='stop')budget=undefined;
  if(p.operation!=='setLimit')phase=p.operation==='start'?'waiting':'off';
  revision++;
  return {...response,receipt:{requestId:p.requestId,outcome:'committed'},output:state()};
},async(page,calls,send)=>{
  const dialog=page.locator('#supervisorDialog'),actions=dialog.locator(':scope > .tool-row button');
  const bar=page.locator('#supervisorSummary');
  await page.click('#supervisorButton');
  await actions.first().waitFor();
  assert.equal(await dialog.locator('data').first().textContent(),'0');
  const amount=dialog.locator('input[name=limit]'),unlimited=dialog.locator('input[type=checkbox]');
  await amount.fill('0');
  await actions.first().click();
  assert.equal(phase,'off');
  await amount.fill('2');
  await dialog.locator('details summary').click();
  for(const [name,value] of Object.entries({minutes:'10',tokens:'500',repeats:'21'}))
    await dialog.locator('[name='+name+']').fill(value);
  await actions.first().click();
  assert.equal(phase,'off');
  await dialog.locator('[name=repeats]').fill('2');
  await actions.first().click();
  await bar.waitFor({state:'attached'});
  await page.waitForFunction(()=>!document.querySelector('#supervisorSummary').hidden);
  const trigger=page.locator('#supervisorButton');
  const writes=()=>calls.filter(c=>c.method==='host/cagePlugins'&&c.params.action==='run').length;
  const before=writes();
  for(const action of ['catalog','read']){
    failure=action;
    revision++;
    send('host/cagePlugins/changed',{apiVersion:1,id:entry().id});
    await bar.getByText('Review status unavailable').waitFor();
    assert.ok(await trigger.isVisible());
    assert.equal(await trigger.getAttribute('aria-pressed'),null);
    assert.equal(await dialog.locator('input').count(),0);
    failure=undefined;
    if(action==='catalog')send('host/cagePlugins/changed',{apiVersion:1,id:entry().id});
    await bar.getByText('Waiting for the answer').waitFor({timeout:9000});
    assert.equal(await trigger.getAttribute('aria-pressed'),'true');
    assert.equal(writes(),before);
  }
  await page.reload();
  await bar.waitFor();
  await page.setViewportSize({width:360,height:740});
  await bar.click();
  assert.equal(await amount.inputValue(),'2');
  assert.deepEqual(budget,{minutes:10,tokens:500,repeats:2,used:0,until:1800000000000});
  assert.deepEqual(await dialog.getByText('Tokens observed',{exact:true}).locator('..').locator('data').allTextContents(),['0','500']);
  await unlimited.check();
  assert.ok(await amount.isDisabled());
  await dialog.getByText('Apply limit',{exact:true}).click();
  await dialog.locator('.supervisor-overview').getByText('Unlimited',{exact:true}).waitFor();
  assert.equal(limit,null);
  await dialog.locator('summary').click();
  assert.equal(await dialog.locator('details bdi').textContent(),raw);
  assert.equal(await dialog.locator('details b').count(),0);
  assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1&&d.getBoundingClientRect().right<=innerWidth));
  await actions.first().click();
  await bar.waitFor({state:'hidden'});
  await page.keyboard.press('Escape');
  await page.evaluate(()=>localStorage.setItem('codex-webui-locale','zh-CN'));
  await page.reload();
  await page.waitForFunction(()=>document.querySelector('#threadTitle').textContent==='Demo'&&!document.querySelector('#supervisorButton').hidden);
  await page.fill('#prompt','/supervise');
  await page.locator('#composer').evaluate(f=>f.requestSubmit());
  await dialog.waitFor();
  await dialog.getByText('开启监工',{exact:true}).click();
  await bar.waitFor();
  phase='complete';revision++;
  send('host/cagePlugins/changed',{apiVersion:1,id:entry().id});
  await bar.getByText('目标已完成',{exact:true}).waitFor();
  assert.equal(await dialog.locator('blockquote').textContent(),'exact reply');
  assert.equal(await dialog.locator('section bdi').first().textContent(),'verified');
  assert.equal(await dialog.locator('data').first().textContent(),'1');
  assert.equal(await page.inputValue('#prompt'),'');
  assert.equal(calls.filter(c=>c.method==='turn/start').length,0);
  assert.deepEqual(calls.filter(c=>c.method==='host/cagePlugins'&&c.params.action==='run').map(c=>c.params.operation),['start','setLimit','stop','start']);
});
console.log('PASS supervisor controls, refresh, narrow layout, untrusted data, Chinese command and verdict');

// Keep one tab open across a lost transport, a real worker reset and revocation.
// A stale read must not make the new worker look active or issue a second start.
{
  const chat={id:'one',name:'Recovery',cwd:'/workspace',status:{type:'active'},turns:[]};
  let generation='first',mode='waiting',hold,withdrawn=false,offline=true;
  await workbench({thread:chat,setup:page=>page.clock.install(),async handle(method,p,message){
    if(method!=='host/cagePlugins')return;
    const response={apiVersion:1,action:p.action};
    if(offline)throw new ExpectedRejection('offline');
    if(hold?.action===p.action){
      const pending=hold;
      hold=null;
      pending.started.resolve(message.id);
      return pending.reply.promise;
    }
    if(p.action==='catalog')return {...response,entries:withdrawn?[]:[{...entry(),generation}]};
    assert.equal(p.action,'read');
    assert.equal(p.input.threadId,chat.id);
    return {...response,output:{phase:mode,history:[],count:0}};
  }},async({page,calls,notify,send})=>{
    const trigger=page.locator('#supervisorButton'),bar=page.locator('#supervisorSummary');
    const waiting=bar.getByText('等待本轮回答'),unknown=bar.getByText('暂时无法获取监工状态');
    const connection=status=>send({type:'bridge/status',status});
    const changed=()=>notify('host/cagePlugins/changed',{id:entry().id,apiVersion:1});
    const pending=action=>hold={action,started:Promise.withResolvers(),reply:Promise.withResolvers()};
    await unknown.waitFor();
    assert.ok(await trigger.isVisible());
    assert.equal(await trigger.getAttribute('aria-pressed'),null);
    offline=false;
    changed();
    await waiting.waitFor();
    await page.fill('#prompt','unsent draft');
    const slow=pending('catalog');
    changed();
    await slow.started.promise;
    await page.clock.fastForward(4100);
    await unknown.waitFor();
    assert.ok(await trigger.isVisible());
    slow.reply.resolve({apiVersion:1,action:'catalog',entries:[]});
    await page.clock.fastForward(5100);
    await waiting.waitFor();
    connection('disconnected');
    await unknown.waitFor();
    assert.ok(await trigger.isVisible());
    connection('connected');
    await waiting.waitFor();
    const old=pending('read');
    await trigger.click();
    const lateId=await old.started.promise;
    connection('disconnected');
    await unknown.waitFor();
    generation='second';mode='off';
    connection('connected');
    const reset=bar.getByText('监工已重置并停止');
    await reset.waitFor();
    old.reply.resolve({apiVersion:1,action:'read',output:{phase:'waiting',history:[],count:0}});
    await page.waitForFunction(id=>!window.__codexWebuiDebug.state.pending.has(id),lateId);
    assert.ok(await reset.isVisible());
    assert.equal(await trigger.getAttribute('aria-pressed'),'false');
    await page.locator('#supervisorDialog').getByText('开启监工',{exact:true}).waitFor();
    withdrawn=true;
    changed();
    await trigger.waitFor({state:'hidden'});
    await page.locator('#supervisorDialog').waitFor({state:'hidden'});
    connection('disconnected');
    await page.waitForFunction(()=>!window.__codexWebuiDebug.state.connected);
    assert.ok(await trigger.isHidden());
    assert.equal(await page.inputValue('#prompt'),'unsent draft');
    assert.ok(!calls.some(c=>c.method==='turn/start'||c.method==='host/cagePlugins'&&c.params.action==='run'));
  });
}
console.log('PASS supervisor timeout, reconnect, reset notice, stale read and withdrawal');

const profiles=['default','other'].map(id=>({id,name:id,shared:true}));
const thread={id:'task',cageRoot:'original',cageOwner:'default',cageShared:true,cwd:'/workspace/demo',
  name:'Composer test',status:{type:'idle'},turns:[]};
for(const locale of ['zh-CN','en'])await workbench({profiles,locale,profileApi:()=>({}),thread,
  models:[{id:'example',model:'long-model-display-name-for-layout',isDefault:true}],handle(method,p){
  if(method==='cage/list')return {data:[thread]};
  if(method==='cage/read')return {thread};
  if(method==='cage/autoContinue')return {threadId:thread.id,owner:'default',enabled:false};
  if(method==='host/cagePlugins')return {apiVersion:1,action:p.action,entries:[entry()],output:state()};
}},async({page,calls})=>{
  const trigger=page.locator('#composer #autoContinue + #supervisorButton');
  await trigger.waitFor();
  assert.equal(await page.locator('#supervisorButton').count(),1);
  assert.equal(await trigger.innerText(),locale==='en'?'Supervisor mode':'监工模式');
  await page.fill('#prompt','unsent draft');
  for(const width of [1440,1024,760,390,360,320]){
    await page.setViewportSize({width,height:800});
    // Read all rectangles from the same layout after the breakpoint changes.
    const [permission,model,a,b,c]=await page.evaluate(async()=>{
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      return ['#modeButton','#modelButton','#autoContinue','#supervisorButton','.composer-right']
        .map(sel=>document.querySelector(sel).getBoundingClientRect().toJSON());
    });
    assert.ok(permission.x+permission.width<=model.x+1&&model.x+model.width<=a.x+1,
      JSON.stringify({width,locale,permission,model,a}));
    assert.ok(a.width>0&&b.width>0&&a.x+a.width<=b.x+1&&Math.abs(a.y-b.y)<2&&b.x+b.width<=c.x+1,
      JSON.stringify({width,a,b,c}));
    await trigger.click();
    await page.locator('#supervisorDialog[open]').waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await page.inputValue('#prompt'),'unsent draft');
    assert.equal(await page.locator('#autoContinue').getAttribute('aria-pressed'),'false');
  }
  assert.equal(calls.filter(c=>c.method==='turn/start'||c.method==='cage/autoContinue'&&Object.hasOwn(c.params,'enabled')).length,0);
});
console.log('PASS adjacent composer buttons and independent controls');

const copied='【Cage 监工】Supervisor · <b>raw</b> '+ 'x'.repeat(240);
const sourceItem=(id,clientId)=>({type:'userMessage',id,clientId,content:[{type:'text',text:copied}]});
const automatic=sourceItem('follow','cage-supervisor-'+crypto.randomUUID());
const manual=sourceItem('human',crypto.randomUUID());
const mixed={id:'mixed',name:'Source test',cwd:'/workspace',status:{type:'idle'},turns:[]};
await workbench({thread:mixed,locale:'en',viewport:{width:360,height:800}},async({page,notify,calls})=>{
  const turn={id:'review',status:'inProgress',items:[]};
  const post=(method,item)=>notify(method,{threadId:mixed.id,turnId:turn.id,item});
  const rows=page.locator('#conversation .user-turn');
  const verify=async label=>{
    await page.getByRole('article',{name:label,exact:true}).waitFor();
    assert.equal(await rows.count(),2);
    assert.deepEqual(await rows.locator('.user-message').allTextContents(),[copied,copied]);
    assert.deepEqual(await rows.locator('.supervisor-label').allTextContents(),[label]);
    assert.ok(await rows.first().locator('.user-edit').isHidden());
    assert.equal(await rows.locator('.user-message b').count(),0);
    assert.ok(await rows.evaluateAll(list=>list.every(el=>el.scrollWidth<=el.clientWidth+1)));
  };
  notify('turn/started',{threadId:mixed.id,turn});
  post('item/started',automatic);
  post('item/completed',automatic);
  post('item/completed',manual);
  post('item/completed',automatic);
  await rows.nth(1).waitFor();
  await verify('Supervisor');
  await page.evaluate(()=>window.__codexWebuiI18n.setPreference('zh-CN'));
  await verify('监工');
  mixed.turns=[{...turn,status:'completed',items:[automatic,manual]}];
  await page.reload();
  await rows.nth(1).waitFor();
  await verify('Supervisor');
  assert.ok(await rows.last().locator('.user-edit').isVisible());
  await rows.last().locator('.user-edit').click();
  assert.equal(await rows.last().locator('textarea').inputValue(),copied);
  mixed.turns=[{...turn,id:'shared-review',status:'completed',items:[{...automatic,clientId:null,cageSource:'supervisor',sharedHistory:true},{...manual,sharedHistory:true}]}];
  await page.reload();
  await rows.nth(1).waitFor();
  await verify('Supervisor');
  assert.equal(await rows.locator('.user-edit').count(),0);
  assert.ok(!calls.some(c=>['host/edit','turn/start','thread/fork'].includes(c.method)));
});
console.log('PASS supervisor identity across duplicate events, language switch, refresh and shared history');

const sameWord={...automatic,content:[{type:'text',text:'Settings'}]};
const searchThread={...mixed,turns:[{id:'source',status:'completed',items:[
  sameWord,{...manual,content:sameWord.content}]}]};
await workbench({thread:searchThread,locale:'zh-CN'},async({page})=>{
  await page.keyboard.press('Control+Shift+f');
  const panel=page.locator('#sessionPanel');
  await panel.getByText('导出 JSON').waitFor();
  for(const [language,roles] of [['zh-CN',['监工','用户']],['en',['Supervisor','User']]]){
    await page.evaluate(lang=>window.__codexWebuiI18n.setPreference(lang),language);
    await panel.getByText(roles[0],{exact:true}).waitFor();
    assert.deepEqual(await panel.locator('strong').allTextContents(),roles);
    assert.deepEqual(await panel.locator('.session-text').allTextContents(),['Settings','Settings']);
    const pending=page.waitForEvent('download');
    await panel.getByText('导出 JSON').click();
    const exported=await Bun.file(await (await pending).path()).json();
    assert.deepEqual(exported.messages.map(m=>m.role),roles);
    assert.deepEqual(exported.messages.map(m=>m.text),['Settings','Settings']);
  }
});
console.log('PASS live role translation in search and JSON export with unchanged message bodies');
