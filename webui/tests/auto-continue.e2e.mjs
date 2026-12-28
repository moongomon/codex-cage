import assert from 'node:assert/strict';
import {workbench} from './offline-workbench.mjs';
import {ExpectedRejection,expectRequests} from './fixture-outcomes.mjs';

const profiles=['default','second','third'].map(id=>({id,name:id,shared:true}));
const shared={profiles,profileApi:()=>({})};
const summary=(id,cageRoot=id,cageOwner='default')=>({
  id,cageRoot,cageOwner,cageShared:true,cwd:'/workspace/demo',name:'Chat '+cageRoot,
  updatedAt:1700000000,status:{type:'idle'}
});
const a=summary('a'),b=summary('b');
const label='自动换号续跑';
const setting='cage/autoContinue';
const writes=calls=>calls.filter(c=>c.method===setting&&Object.hasOwn(c.params,'enabled')).map(c=>c.params);
async function check(page,root,pressed,account='default'){
  await page.locator('#threadTitle',{hasText:'Chat '+root}).waitFor();
  await page.locator('#autoContinue[aria-pressed="'+pressed+'"]:enabled').waitFor();
  const url=new URL(page.url());
  assert.equal(url.searchParams.get('thread'),root);
  assert.equal(url.searchParams.get('account'),account);
  assert.equal(await page.innerText('#threadTitle'),'Chat '+root);
  assert.deepEqual((await page.locator('.thread-item .thread-name').allTextContents()).sort(),['Chat a','Chat b']);
}

const durable=new Set();
const failedRead=Promise.withResolvers();
let fault,readFailure=false;
await workbench({...shared,thread:a,setup:page=>page.clock.install(),async handle(method,p,message){
  if(method==='cage/list')return {data:[a,b]};
  if(method==='cage/read')return {thread:{...[a,b].find(t=>t.id===p.threadId),turns:[],cageAutoContinue:durable.has(p.threadId)}};
  if(method!==setting)return;
  const {threadId,owner,enabled}=p;
  if(enabled!==undefined){
    const action=fault;
    fault=null;
    if(action==='reject')throw new ExpectedRejection('cannot save');
    if(enabled)durable.add(threadId);
    else durable.delete(threadId);
    if(action==='lost'){
      readFailure=true;
      throw new ExpectedRejection('ack lost');
    }
    if(action?.wait){
      action.started.resolve(message.id);
      await action.wait.promise;
    }
  }else if(readFailure){
    readFailure=false;
    failedRead.resolve(message.id);
    throw new ExpectedRejection('recovery read failed');
  }
  return {threadId,owner,enabled:durable.has(threadId)};
}},async({page,calls})=>{
  await check(page,'a',false);
  const toggle=page.getByRole('button',{name:label,exact:true});
  assert.equal(await toggle.innerText(),label);
  const effort=await page.locator('#effortLabel').boundingBox(),button=await toggle.boundingBox();
  assert.ok(effort.width>0&&button.x>=effort.x+effort.width);
  assert.ok(button.y<=effort.y+effort.height&&button.y+button.height>=effort.y);
  await page.fill('#prompt','draft for a');
  const visit=id=>page.locator('.thread-item[data-id="'+id+'"] .thread-name').click();
  const requestId=signal=>Promise.race([
    signal.promise,page.waitForTimeout(3000).then(()=>{throw Error('Missing auto-switch request')})
  ]);
  const received=id=>page.waitForFunction(id=>!window.__codexWebuiDebug.state.pending.has(id),id);
  const gate={started:Promise.withResolvers(),wait:Promise.withResolvers()};
  fault=gate;
  await toggle.click();
  const pending=await requestId(gate.started);
  assert.ok(await toggle.isDisabled());
  await visit('b');
  await check(page,'b',false);
  await page.fill('#prompt','draft for b');
  gate.wait.resolve();
  await received(pending);
  await check(page,'b',false);
  assert.equal(await page.inputValue('#prompt'),'draft for b');
  await visit('a');
  await check(page,'a',true);
  assert.equal(await page.inputValue('#prompt'),'draft for a');
  for(const outcome of ['reject','lost']){
    fault=outcome;
    await toggle.click();
    if(outcome==='lost'){
      await received(await requestId(failedRead));
      await page.locator('#autoContinueStatus',{hasText:'未能确认自动换号设置'}).waitFor();
      assert.ok(await toggle.isDisabled());
      await page.clock.fastForward(3200);
    }
    await check(page,'a',outcome==='reject');
  }
  const write=(threadId,enabled)=>({threadId,owner:'default',enabled});
  const expected=[write('a',true),write('a',false),write('a',false)];
  assert.deepEqual(writes(calls),expected);

  // Traverse both visible chats for every pair of saved preferences. A click
  // changes only the visible chat. Navigation and reload must never write.
  let active='a';
  const enabled=new Set();
  const edges=new Set();
  // Alternating toggle and visit cycles through all eight states. Reversing
  // the cycle covers the opposite direction of each edge.
  for(const cycle of [['reload','toggle','reload','visit'],['visit','toggle']]){
    for(let i=0;i<4;i++)for(const action of cycle){
      const key=active+':'+[...enabled].sort().join('')+':'+action;
      assert.ok(!edges.has(key),key);
      edges.add(key);
      if(action==='reload')await page.reload();
      if(action==='toggle'){
        await toggle.click();
        if(enabled.has(active))enabled.delete(active);
        else enabled.add(active);
        expected.push(write(active,enabled.has(active)));
      }
      if(action==='visit'){
        active=active==='a'?'b':'a';
        await visit(active);
      }
      await check(page,active,enabled.has(active));
      assert.equal(await page.inputValue('#prompt'),'draft for '+active,key);
      assert.deepEqual(durable,enabled,key);
      assert.deepEqual(writes(calls),expected,key);
    }
  }
  assert.equal(edges.size,24);
  assert.deepEqual(durable,new Set());
  expectRequests(calls,'turn/start',[]);
  expectRequests(calls,'thread/start',[]);
});
console.log('PASS per-chat consent, delayed, rejected and lost acknowledgments, 8 states and 24 edges');

// The gateway alone selects and starts each new writer. A browser following
// those receipts must never send another turn or create another conversation.
let writer=a,status='checking';
await workbench({...shared,thread:a,locale:'en',setup:page=>page.clock.install(),handle(method,p){
  if(method==='cage/list')return {data:[writer,b]};
  if(method==='cage/read'){
    assert.ok(['a',writer.id].includes(p.threadId));
    return {thread:{...writer,cageAutoContinue:true,cageAutoStatus:status,turns:[{
      id:'history',status:'completed',items:[{type:'agentMessage',id:'reply',text:'Progress on '+writer.cageOwner}]
    }]}};
  }
  if(method===setting)return {enabled:true,threadId:writer.id,owner:writer.cageOwner,status};
}},async({page,calls})=>{
  await check(page,'a',true);
  await page.getByRole('button',{name:'Auto-switch accounts and continue',exact:true}).waitFor();
  await page.locator('#autoContinueStatus',{hasText:'Checking shared accounts'}).waitFor();
  await page.fill('#prompt','unsent text');
  for(const account of ['second','third']){
    writer=summary('copy-'+account,'a',account);
    status=account==='third'?'exhausted':'watching';
    await page.clock.fastForward(2500);
    await page.waitForURL(url=>url.searchParams.get('account')===account);
    await check(page,'a',true,account);
    await page.locator('#conversation',{hasText:'Progress on '+account}).waitFor();
    assert.equal(await page.inputValue('#prompt'),'unsent text');
    assert.equal(await page.innerText('#activeAccount'),account);
    if(account==='second'){
      for(const [next,text] of [['stopping','Waiting for this turn to stop'],['switching','Looking for another account']]){
        status=next;
        await page.clock.fastForward(2500);
        await page.locator('#autoContinueStatus',{hasText:text}).waitFor();
        await check(page,'a',true,'second');
        assert.equal(await page.inputValue('#prompt'),'unsent text');
      }
    }
  }
  await page.locator('#autoContinueStatus',{hasText:'No eligible account has quota left'}).waitFor();
  await page.clock.fastForward(10000);
  await check(page,'a',true,'third');
  assert.deepEqual(writes(calls),[]);
  for(const method of ['thread/start','turn/start','turn/interrupt','turn/steer'])expectRequests(calls,method,[]);
});
console.log('PASS follows two gateway handoffs, preserves draft and conversation and shows terminal quota status');

let optedIn=false;
await workbench({...shared,viewport:{width:390,height:844},handle(method,p){
  if(method==='turn/start')optedIn=p.cageAutoContinue===true;
  if(method===setting)return {owner:'default',threadId:'new',enabled:optedIn};
}},async({page,calls})=>{
  const toggle=page.getByRole('button',{name:label,exact:true});
  assert.equal(await toggle.getAttribute('aria-pressed'),'false');
  for(const width of [320,360,375,390]){
    await page.setViewportSize({width,height:844});
    const [model,button,submit]=await Promise.all(['#modelButton','#autoContinue','#sendButton'].map(id=>page.locator(id).boundingBox()));
    assert.ok(model.width>0&&button.x>=model.x+model.width-1,'model and toggle overlap at '+width);
    assert.ok(button.x+button.width<=submit.x&&submit.x+submit.width<=width,'send out of view at '+width);
    await toggle.click({trial:true});
  }
  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-pressed'),'true');
  expectRequests(calls,setting,[]);
  await page.fill('#prompt','start once');
  await page.click('#sendButton');
  await page.locator('#sendButton[data-turn-id="answer"]').waitFor();
  await page.locator('#autoContinue[aria-pressed="true"]:enabled').waitFor();
  assert.equal(optedIn,true);
  assert.deepEqual(writes(calls),[]);
  expectRequests(calls,'turn/start',[{threadId:'new',cageAutoContinue:true}]);
  await page.click('#toggleSidebar');
  await page.click('#newTask',{button:'right'});
  assert.equal(await toggle.getAttribute('aria-pressed'),'false');
  assert.equal(new URL(page.url()).searchParams.get('thread'),null);
});
console.log('PASS mobile draft opt-in applies once and does not leak into a new chat');

await workbench({},async({page,calls})=>{
  assert.equal(await page.locator('#autoContinue').isVisible(),false);
  await page.fill('#prompt','ordinary task');
  await page.click('#sendButton');
  await page.locator('#sendButton[data-turn-id="answer"]').waitFor();
  expectRequests(calls,'turn/start',[{threadId:'new',cageAutoContinue:undefined}]);
  expectRequests(calls,setting,[]);
});
console.log('PASS independent workstation sends without account switching');

// Simulate an opt-out in another tab while the original tab still shows on.
let allowed=true;
await workbench({...shared,thread:a,setup:page=>page.clock.install(),handle(method,p){
  if(method==='cage/list')return {data:[a,b]};
  if(method==='cage/read')return {thread:{...a,turns:[],cageAutoContinue:allowed}};
  if(method==='turn/start'&&p.cageAutoContinue)allowed=true;
  if(method===setting)return {threadId:'a',owner:'default',enabled:allowed};
}},async({page,calls})=>{
  await check(page,'a',true);
  await page.fill('#prompt','follow up');
  allowed=false;
  await page.click('#sendButton');
  await page.locator('#sendButton[data-turn-id="answer"]').waitFor();
  await page.clock.fastForward(2500);
  await check(page,'a',false);
  assert.equal(allowed,false);
  assert.deepEqual(writes(calls),[]);
  expectRequests(calls,'turn/start',[{threadId:'a',cageAutoContinue:undefined}]);
});
console.log('PASS sending from a stale tab does not undo an opt-out');
