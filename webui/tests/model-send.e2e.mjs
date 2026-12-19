import assert from 'node:assert/strict';
import {workbench} from './offline-workbench.mjs';
import {expectRequests,ExpectedRejection} from './fixture-outcomes.mjs';

const models=['alpha','beta'].map(model=>({model,displayName:model,defaultReasoningEffort:'low',
  supportedReasoningEfforts:['low','high'].map(reasoningEffort=>({reasoningEffort}))}));
const known={id:'existing',cwd:'/workspace',name:'Example',status:{type:'idle'},turns:[]};
async function select(page,model,effort){
  await page.click('#modelButton');
  await page.click('#modelSubmenuButton');
  await page.click('[data-model="'+model+'"]');
  await page.click('#modelButton');
  await page.click('.model-effort-row[data-value="'+effort+'"]');
}
function expected(threadId,model,effort,mode='default'){
  return {threadId,model,effort,collaborationMode:{mode,settings:{model,reasoning_effort:effort,developer_instructions:null}}};
}

for(const thread of [undefined,known]){
  const gate=Promise.withResolvers(),id=thread?.id||'new';
  const opening=thread?'thread/resume':'thread/start';
  let waiting=false,count=0;
  await workbench({models,thread,async handle(method){
    if(method==='permissionProfile/list')return {data:[{id:'first'},{id:'second'}]};
    if(method===opening){waiting=true;await gate.promise}
    if(method==='turn/start')return {turn:{id:'answer'+(++count),status:'inProgress',items:[]}};
  }},async({page,calls,notify,command})=>{
    await select(page,'beta','high');
    await page.click('#modeButton');await page.click('[data-permission-mode="profile:first"]');
    await page.click('#modelButton');
    await page.click('#modelAdvancedButton');
    const dialog=page.locator('dialog.preference-dialog');
    await dialog.getByLabel('下一轮服务等级').selectOption('default');
    await dialog.getByLabel('推理摘要').selectOption('concise');
    await dialog.getByText('保存偏好').click();
    await command('plan');
    await page.fill('#prompt','first');
    if(thread)await page.press('#prompt','Enter');
    else await page.click('#sendButton');
    for(let i=0;!waiting&&i<100;i++)await page.waitForTimeout(20);
    assert.ok(waiting);
    await select(page,'alpha','low');
    await page.click('#modeButton');await page.click('[data-permission-mode="profile:second"]');
    await command('plan');
    await page.fill('#prompt','second');
    await page.press('#prompt','Enter');
    await page.locator('#toast',{hasText:'等待 Codex 确认'}).waitFor();
    assert.equal(await page.inputValue('#prompt'),'second');
    expectRequests(calls,'turn/start',[]);
    gate.resolve();
    await page.waitForFunction(()=>document.querySelector('#sendButton').dataset.turnId==='answer1');
    const first={...expected(id,'beta','high','plan'),permissions:'first',serviceTierForTurn:'default',summary:'concise'};
    expectRequests(calls,'turn/start',[first]);
    const item={type:'agentMessage',id:'reply',text:'First reply',phase:'final_answer'};
    notify('item/completed',{threadId:id,turnId:'answer1',item});
    notify('turn/completed',{threadId:id,turn:{id:'answer1',status:'completed',items:[item]}});
    await page.locator('#conversation').getByText(item.text).first().waitFor();
    await page.waitForFunction(()=>!document.querySelector('#sendButton').dataset.turnId);
    assert.equal(new URL(page.url()).searchParams.get('thread'),id);
    assert.equal(await page.inputValue('#prompt'),'second');
    await page.click('#sendButton');
    await page.waitForFunction(()=>document.querySelector('#sendButton').dataset.turnId==='answer2');
    expectRequests(calls,'thread/start',thread?[]:[{model:'beta',permissions:'first'}]);
    expectRequests(calls,'turn/start',[first,{...expected(id,'alpha','low'),permissions:'second'}]);
    const sent=calls.filter(c=>c.method==='turn/start').map(c=>c.params);
    assert.deepEqual(sent.map(p=>p.input[0].text),['first','second']);
    assert.equal(sent[1].serviceTierForTurn,undefined);
    assert.equal(sent[1].summary,undefined);
  });
  console.log('PASS selection at send survives delayed',opening);
}

for(const failed of [false,true]){
  const gate=Promise.withResolvers();
  let reload=false;
  await workbench({models,locale:failed?'zh-CN':'en',async handle(method){
    if(method==='model/list'&&reload){
      reload=false;
      if(failed)throw new ExpectedRejection('offline');
      await gate.promise;
    }
  }},async({page,calls})=>{
    await select(page,'beta','high');
    reload=true;
    await page.reload();
    await page.waitForFunction(()=>window.__codexWebuiDebug?.state.connected);
    if(failed)await page.locator('#toast',{hasText:'offline'}).waitFor();
    await page.fill('#prompt','saved draft');
    await page.press('#prompt','Enter');
    await page.locator('#toast',{hasText:failed?'模型列表':'model list'}).waitFor();
    assert.equal(await page.inputValue('#prompt'),'saved draft');
    expectRequests(calls,'thread/start',[]);
    gate.resolve();
    if(failed)await page.reload();
    await page.waitForFunction(()=>document.querySelector('#modelLabel').textContent==='beta');
    expectRequests(calls,'turn/start',[]);
    assert.equal(await page.inputValue('#prompt'),'saved draft');
    await page.click('#sendButton');
    await page.waitForFunction(()=>document.querySelector('#sendButton').dataset.turnId==='answer');
    expectRequests(calls,'thread/start',[{model:'beta'}]);
    expectRequests(calls,'turn/start',[expected('new','beta','high')]);
  });
}
console.log('PASS loading and unavailable model list keep input for manual retry');

const running={id:'running',status:'inProgress',items:[]};
let empty=false;
await workbench({models,thread:{...known,status:{type:'active'},canAcceptDirectInput:true,turns:[running]},handle(method){
  if(empty&&method==='model/list')return {data:[]};
}},async({page,calls})=>{
  empty=true;
  await page.reload();
  await page.waitForFunction(()=>document.querySelector('#sendButton').dataset.turnId==='running');
  await page.fill('#prompt','append');
  await page.click('#sendButton');
  await page.locator('#composerProgress').waitFor({state:'hidden'});
  expectRequests(calls,'turn/steer',[{threadId:known.id,expectedTurnId:'running'}]);
  expectRequests(calls,'turn/start',[]);
  assert.equal(await page.inputValue('#prompt'),'');
});
console.log('PASS an existing turn accepts follow-up text without a model list');

const resume=Promise.withResolvers();
let revoked=false;
await workbench({models,thread:known,locale:'en',async handle(method){
  if(method==='permissionProfile/list')return {data:[{id:'limited',allowed:!revoked}]};
  if(method==='thread/resume')await resume.promise;
}},async({page,calls})=>{
  await select(page,'beta','high');
  await page.click('#modeButton');
  await page.click('[data-permission-mode="profile:limited"]');
  await page.fill('#prompt','retry this');
  await page.click('#sendButton');
  await page.locator('#composerProgress').waitFor();
  revoked=true;
  await page.evaluate(()=>window.__codexWebuiDebug.loadInitial());
  resume.resolve();
  await page.locator('#toast',{hasText:'no longer available'}).waitFor();
  assert.equal(await page.inputValue('#prompt'),'retry this');
  expectRequests(calls,'turn/start',[]);
  await page.reload();
  await page.waitForFunction(()=>window.__codexWebuiDebug?.state.active?.id==='existing');
  assert.equal(await page.inputValue('#prompt'),'retry this');
  await select(page,'alpha','low');
  await page.click('#sendButton');
  await page.waitForFunction(()=>document.querySelector('#sendButton').dataset.turnId==='answer');
  expectRequests(calls,'thread/start',[]);
  expectRequests(calls,'turn/start',[{...expected(known.id,'alpha','low'),permissions:null}]);
});
console.log('PASS revoked permission prevents delivery, draft survives reload and explicit retry');
