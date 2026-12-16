import {ExpectedRejection,expectRequests} from './fixture-outcomes.mjs';
import {withPanel} from './panel-fixture.mjs';
import assert from 'node:assert/strict';

const message=(id,text)=>({type:'userMessage',id,content:[{type:'text',text}]});
const turn={id:'run',status:'inProgress',items:[
  message('first','开始'),
  {type:'agentMessage',id:'note',phase:'commentary',text:'已读取文件'},
  {type:'commandExecution',id:'command',command:'bun test',aggregatedOutput:'passed',status:'completed'},
  {type:'agentMessage',phase:'commentary',id:'ask',text:'请确认',questions:[
    {title:'颜色',options:['蓝色','绿色']},{title:'字号',options:['大','小']}
  ]}
]};
let reject=true;
await withPanel((method,params,thread)=>{
  Object.assign(thread,{canAcceptDirectInput:true,status:{type:'active'},turns:[turn]});
  if(method==='thread/turns/list')return {data:[turn]};
  if(method==='turn/steer'&&reject)throw new ExpectedRejection('请重试');
},async (page,calls,send)=>{
  const card=page.locator('.cage-questions');
  const submit=card.locator('button');
  await page.setViewportSize({width:375,height:820});
  await page.waitForFunction(()=>document.documentElement.classList.contains('mobile-device'));
  await page.click('#jumpQuestion');
  assert.equal(await page.evaluate(()=>document.activeElement.type),'radio');
  await page.fill('#prompt','保留草稿');
  await card.getByText('绿色').click();
  assert(await submit.isDisabled());
  await card.locator('input[type=text]').last().fill('14px');
  assert(await submit.isEnabled());
  assert(await card.evaluate(node=>node.scrollWidth<=node.clientWidth+1));
  await submit.click();
  await card.getByText('请重试').waitFor();
  assert.equal(await page.locator('.user-message').count(),1);
  assert.equal(await page.inputValue('#prompt'),'保留草稿');
  assert.equal(await card.locator('input[type=text]').last().inputValue(),'14px');
  console.log('PASS expected steering rejection preserves answer and draft');
  reject=false;
  await submit.click();
  await card.waitFor({state:'detached'});
  assert(await page.locator('#jumpQuestion').isHidden());
  const answer='回答「颜色」：绿色\n回答「字号」：14px';
  expectRequests(calls,'turn/steer',Array(2).fill({threadId:'one',expectedTurnId:'run'}));
  for(const c of calls.filter(c=>c.method==='turn/steer'))assert.equal(c.params.input[0].text,answer);
  const request=calls.filter(c=>c.method==='turn/steer').at(-1);
  assert.equal(request.params.expectedTurnId,turn.id);
  assert.equal(request.params.input[0].text,answer);
  assert.equal(await page.inputValue('#prompt'),'保留草稿');
  const order=()=>page.locator('.user-message,.message-text,.activity-item').evaluateAll(nodes=>nodes.map(n=>n.classList.contains('activity-item')?'命令':n.textContent.trim()));
  const expected=['开始','已读取文件','命令','请确认',answer];
  assert.deepEqual(await order(),expected);
  const inserted=message('second',answer);
  const after={type:'agentMessage',id:'after',phase:'commentary',text:'收到'};
  turn.items.push(inserted,after);
  for(const item of [inserted,after])send('item/completed',{threadId:'one',turnId:turn.id,item});
  await page.getByText('收到',{exact:true}).waitFor();
  expected.push('收到');
  assert.deepEqual(await order(),expected);
  await page.fill('#prompt','继续');
  await page.click('#sendButton');
  await page.locator('.user-message').filter({hasText:'继续'}).waitFor();
  expected.push('继续');
  assert.deepEqual(await order(),expected);
  turn.items.push(message('third','继续'));
  await page.reload();
  await page.locator('.user-message').last().waitFor();
  assert.equal(await card.count(),0);
  assert.deepEqual(await order(),expected);
  await page.evaluate(t=>window.__codexWebuiDebug.syncTurnSnapshot(t),{...turn,items:[message('host-user-run-2',answer),message('host-user-run-3','继续')]});
  assert.deepEqual(await order(),expected);
  console.log('PASS async choices, retry, draft, steering order, duplicate snapshots and reload');
});

const history=Array.from({length:46},(_,i)=>({id:'older'+i,status:'completed',items:[
  message('u'+i,'问题 '+i),{id:'r'+i,type:'agentMessage',text:'答复 '+i,phase:'final_answer'}
]}));
const ask={id:'last',status:'completed',items:[message('latest','请确认'),{
  id:'followup',type:'agentMessage',text:'要继续吗？\n- 继续\n- 暂停',questions:[{title:'要继续吗？',options:['继续','暂停']}]
}]};
await withPanel((method,params,thread)=>{
  thread.turns=[...history,ask];
  if(method==='thread/turns/list')return {data:[ask]};
},async (page,calls,send)=>{
  const card=page.locator('.cage-questions');
  await card.locator('label').last().click();
  assert.equal(await page.locator('.user-message').count(),20);
  assert.equal((await page.innerText('#conversation')).split('要继续吗？').length,2);
  await page.click('.load-older');
  assert.equal(await page.locator('.user-message').count(),40);
  await page.click('.load-older');
  assert.equal(await page.locator('.user-message').count(),47);
  await page.click('#backToLatest');
  await page.locator('#backToLatest').waitFor({state:'hidden'});
  assert.equal(await page.locator('.user-message').first().innerText(),'问题 0');
  assert(await card.locator('input[type=radio]').last().isChecked());
  await page.click('#jumpQuestion');
  assert(await card.locator('input[type=radio]').last().evaluate(el=>el===document.activeElement));
  send('turn/plan/updated',{threadId:'one',plan:[{step:'测试计划',status:'completed'}]});
  await page.click('#toggleSummaryPanel');
  await page.locator('#summaryPlan [data-status=completed]:has(svg)').filter({hasText:'测试计划'}).waitFor();
  await page.click('#summaryBrowser');
  await page.locator('#browserPanel').waitFor();
  console.log('PASS long conversation, selected answer, active plan and preview shortcut');
});

await withPanel((method,params,thread)=>{
  thread.turns=[{id:'race',status:'inProgress',items:[message('start','开始'),{id:'note',type:'agentMessage',phase:'commentary',text:'进度'}]}];
  thread.status={type:'active'};thread.canAcceptDirectInput=true;
  if(method==='thread/turns/list')return {data:thread.turns};
},async(page,calls,send)=>{
  for(const n of [2,3]){
    await page.fill('#prompt','相同的指令');
    await page.click('#sendButton');
    await page.waitForFunction(n=>document.querySelectorAll('.user-turn').length===n,n);
    await page.evaluate(snapshot=>window.__codexWebuiDebug.syncTurnSnapshot(snapshot),{
      id:'race',status:'inProgress',items:[message('host-user-race-'+n,'相同的指令')]
    });
    for(const method of ['item/started','item/completed']){
      send(method,{turnId:'race',threadId:'one',item:message('native-'+n,'相同的指令')});
    }
    await page.waitForFunction(n=>window.__codexWebuiDebug.state.items.has('native-'+n),n);
    assert.equal(await page.locator('.user-turn').count(),n);
  }
  assert.equal(await page.locator('[data-optimistic-user]').count(),0);
  console.log('PASS identical steering messages and rollout arriving before native receipts');
});
