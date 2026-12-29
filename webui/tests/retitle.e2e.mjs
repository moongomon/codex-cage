import assert from 'node:assert/strict';
import {workbench} from './offline-workbench.mjs';
import {ExpectedRejection} from './fixture-outcomes.mjs';

const profiles=[{id:'default',name:'One',shared:true},{id:'second',name:'Two',shared:true}];
const original='About · release';
function row(id,text,owner='default'){
  return {id,cageRoot:id==='copy'?'original':id,cageOwner:owner,cageShared:true,cwd:'/workspace/demo',
    name:original,updatedAt:100,status:{type:'idle'},turns:text?[{id:'turn-'+id,status:'completed',items:[
      {type:'userMessage',id:'user-'+id,content:[{type:'text',text}]},
      {type:'agentMessage',id:'answer-'+id,text:'Answer for '+id}
    ]}]:[]};
}
const active=row('current','Review build steps');
const rows=[active,row('copy','Migrate data','second'),row('skip','Refresh docs'),
  {...row('empty'),name:null,preview:'No messages'},row('stale','Retire old fixtures'),
  row('offline','Check the build'),row('other','Leave this alone'),
  {...row('busy','Still running'),status:{type:'active'}}];
const proposals={current:'Build · <b>review</b>',copy:'Data migration',skip:'Docs updated',stale:'Fixture cleanup',other:'Review scope'};
const requests=[];
let gate,loseReceipt=false;
await workbench({profiles,thread:active,profileApi:()=>({}),setup:page=>page.addInitScript(()=>{
  if(top===window&&!localStorage.getItem('cage:shared-pins')){
    localStorage.setItem('cage:shared-pins','["original"]');
    localStorage.setItem('cage:shared-workspace:thread-groups',JSON.stringify([{id:'group:demo',ids:['current','original'],name:'Release'}]));
  }
}),handle:async(method,params)=>{
  if(method==='cage/list')return {data:params.archived?[]:rows.map(({turns,...summary})=>summary)};
  if(method==='cage/read')return {thread:active};
  if(method!=='host/thread/retitle')return;
  const {threadId:id,owner,action,expectedName}=params;
  requests.push([action,id]);
  const thread=rows.find(row=>row.id===id);
  assert.equal(owner,thread.cageOwner);
  assert.equal(expectedName,thread.name);
  if(gate)await gate.promise;
  if(id==='offline')throw new ExpectedRejection('Generation unavailable');
  if(!thread.turns.length)return {reason:'empty'};
  const name=proposals[id],revision='revision-'+id;
  if(action==='preview')return {name,revision};
  assert.equal(action,'apply');
  assert.equal(params.name,name);
  assert.equal(params.revision,revision);
  if(id==='stale')return {reason:'changed'};
  thread.name=name;
  if(loseReceipt)throw new ExpectedRejection('Disconnected after writing');
  return {name};
}},async({page,calls})=>{
  const batch=page.locator('.thread-batch-dialog'),preview=page.locator('.thread-retitle-dialog');
  const checkbox=(dialog,id)=>dialog.locator('input[type=checkbox][data-id="'+id+'"]');
  const button=(dialog,name)=>dialog.getByRole('button',{name,exact:true});
  const generate=button(batch,'重新生成标题'),apply=button(preview,'应用新标题');
  const counters=()=>preview.getByRole('status').locator('data').allTextContents();
  const select=async(...ids)=>{for(const id of ids)await checkbox(batch,id).check()};
  const sidebar=()=>page.locator('#threadList .thread-item').evaluateAll(items=>items.map(item=>({
    id:item.dataset.id,group:item.closest('section').dataset.project,title:item.querySelector('.thread-name').textContent,
    pinned:!!item.querySelector('.thread-name .inline-mark'),active:item.classList.contains('active')
  })));
  const url=page.url(),draft='Draft · do not send',before=await sidebar();
  assert.equal(before.length,rows.length);
  assert(before.some(r=>r.id==='copy'&&r.pinned&&r.group==='group:demo'));
  assert(before.some(r=>r.id==='current'&&r.active));
  await page.fill('#prompt',draft);
  async function checkState(...renamed){
    assert.deepEqual(await sidebar(),before.map(r=>renamed.includes(r.id)?{...r,title:proposals[r.id]}:r));
    assert.equal(await page.textContent('#threadTitle'),renamed.includes('current')?proposals.current:original);
    assert.equal(await page.title(),(renamed.includes('current')?proposals.current:original)+' — Codex Cage');
    assert.match(await page.textContent('#conversation'),/Review build steps/);
    assert.match(await page.textContent('#conversation'),/Answer for current/);
    assert.equal(await page.inputValue('#prompt'),draft);
    assert.equal(page.url(),url);
    assert.deepEqual(calls.filter(({method})=>['thread/start','turn/start','thread/fork','thread/archive',
      'thread/name/set','thread/delete','cage/action'].includes(method)),[]);
  }
  await checkState();
  await page.click('#manageThreads');
  assert(await generate.isDisabled());
  assert(await checkbox(batch,'busy').isDisabled());
  const filter=batch.locator('.thread-batch-fields select');
  for(const value of ['archived','trash']){
    await filter.selectOption(value);
    assert(await generate.isHidden());
  }
  await filter.selectOption('active');
  await select('other');
  await checkbox(batch,'other').uncheck();
  assert(await generate.isDisabled());

  // Stopping leaves only the in-flight preview. Dismiss it without saving.
  await select('copy','other');
  gate=Promise.withResolvers();
  await generate.click();
  assert(await apply.isDisabled());
  assert.deepEqual(await counters(),['0','2']);
  await button(preview,'停止生成').click();
  gate.resolve();gate=null;
  await preview.getByText(proposals.copy,{exact:true}).waitFor();
  assert(await checkbox(preview,'other').isDisabled());
  await checkbox(preview,'copy').uncheck();
  assert(await apply.isDisabled());
  assert.deepEqual(await counters(),['0']);
  await page.keyboard.press('Escape');
  await preview.waitFor({state:'detached'});
  assert.deepEqual(requests.splice(0),[['preview','copy']]);
  await checkState();
  await page.keyboard.press('Escape');
  await batch.waitFor({state:'detached'});

  // Same old names, different owners. Rejected and stale items must not block later saves.
  await page.click('#manageThreads');
  await select('current','empty','stale','offline','copy','skip');
  await generate.click();
  await preview.getByText(proposals.skip,{exact:true}).waitFor();
  assert(await preview.getByText(proposals.current,{exact:true}).isVisible());
  assert(await preview.getByText(proposals.copy,{exact:true}).isVisible());
  assert(await preview.getByText('没有可用于生成标题的文字',{exact:true}).isVisible());
  assert(await preview.getByText('生成失败',{exact:true}).isVisible());
  for(const id of ['empty','offline'])assert(await checkbox(preview,id).isDisabled());
  assert.deepEqual(await counters(),['4']);
  await checkbox(preview,'skip').uncheck();
  assert.deepEqual(await counters(),['3']);
  await checkState();
  gate=Promise.withResolvers();
  await apply.click();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  assert(await preview.isVisible());
  assert.deepEqual(await counters(),['0','3']);
  gate.resolve();gate=null;
  await button(preview,'完成').waitFor();
  assert(await preview.getByText('会话已变化，已跳过',{exact:true}).isVisible());
  assert.deepEqual(await counters(),['2','4']);
  await button(preview,'完成').click();
  await preview.waitFor({state:'detached'});
  assert.deepEqual(requests.splice(0),[['preview','current'],['preview','empty'],['preview','stale'],
    ['preview','offline'],['preview','copy'],['preview','skip'],['apply','current'],['apply','stale'],['apply','copy']]);
  for(const id of ['current','copy'])assert(!await checkbox(batch,id).isChecked());
  await checkState('current','copy');
  await page.reload();
  await page.waitForFunction(name=>document.querySelector('#threadTitle')?.textContent===name,proposals.current);
  await checkState('current','copy');

  // The server committed but the browser lost the receipt. Reopen and verify without replay.
  await page.evaluate(()=>window.__codexWebuiI18n.setPreference('en'));
  await page.setViewportSize({width:360,height:740});
  await page.click('#toggleSidebar');
  await page.click('#manageThreads');
  proposals.current='Recovered activity';
  await select('current','other');
  await button(batch,'Regenerate titles').click();
  await preview.getByText(proposals.other,{exact:true}).waitFor();
  assert(await preview.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  loseReceipt=true;
  await button(preview,'Apply titles').click();
  await preview.getByText(/Save unconfirmed/).waitFor();
  assert.match(await preview.getByRole('status').textContent(),/Unconfirmed/);
  assert.deepEqual(await counters(),['0','1','1']);
  assert(await preview.locator('label').filter({has:page.locator('[data-id=other]')}).getByText('Skipped',{exact:true}).isVisible());
  await button(preview,'Done').click();
  await page.waitForFunction(name=>document.querySelector('#threadList [data-id="current"] .thread-name')?.textContent===name,proposals.current);
  await checkState('current','copy');
  await page.reload();
  await page.waitForFunction(name=>document.querySelector('#threadTitle')?.textContent===name,proposals.current);
  await checkState('current','copy');
  assert.deepEqual(requests,[['preview','current'],['preview','other'],['apply','current']]);
  console.log('PASS retitle stop, selection, shared owner, preview, failed/changed rows, apply, refresh and lost receipt');
});

// A single-account chat may only have a preview, with no persisted name or owner.
const single={id:'one',cwd:'/workspace/demo',name:null,preview:'Check uploaded files',
  status:{type:'idle'},turns:row('one','Check uploaded files').turns};
const title='Review uploaded files',attempts=[];
await workbench({thread:single,locale:'en',handle:(method,params)=>{
  if(method!=='host/thread/retitle')return;
  attempts.push(params.action);
  assert.equal(params.owner,undefined);
  assert.equal(params.threadId,single.id);
  assert.equal(params.expectedName,single.name);
  if(params.action==='preview')return single.name===title?{reason:'unchanged'}:{name:title,revision:'v1'};
  assert.equal(params.revision,'v1');
  assert.equal(params.name,title);
  single.name=title;
  return {name:title};
}},async({page,notify})=>{
  const dialog=page.locator('.thread-retitle-dialog'),batch=page.locator('.thread-batch-dialog');
  assert.equal(await page.title(),'Check uploaded files — Codex Cage');
  const preview=async()=>{
    await batch.locator('input[data-id=one]').check();
    await batch.getByRole('button',{name:'Regenerate titles'}).click();
  };
  await page.click('#manageThreads');
  await preview();
  await dialog.getByRole('button',{name:'Apply titles'}).click();
  await dialog.getByRole('button',{name:'Done'}).click();
  await dialog.waitFor({state:'detached'});
  assert.equal(await page.textContent('#threadTitle'),title);
  assert.equal(await page.title(),title+' — Codex Cage');
  await preview();
  await dialog.getByText('Title unchanged',{exact:true}).waitFor();
  assert(await dialog.getByRole('button',{name:'Apply titles'}).isDisabled());
  assert.deepEqual(attempts,['preview','apply','preview']);
  await dialog.getByRole('button',{name:'Done'}).click();
  await dialog.waitFor({state:'detached'});
  await page.keyboard.press('Escape');
  await batch.waitFor({state:'detached'});
  const longName='x'.repeat(109)+'🚀 Settings';
  single.name=longName;
  notify('thread/name/updated',{threadId:'one',threadName:longName});
  await page.waitForFunction(name=>document.title===name+' — Codex Cage',longName);
  await page.selectOption('#languageSelect','zh-CN',{force:true});
  assert.equal(await page.title(),longName+' — Codex Cage');
  await page.click('#newTask',{button:'right'});
  assert.equal(await page.title(),'新任务 — Codex Cage');
  await page.selectOption('#languageSelect','en',{force:true});
  assert.equal(await page.title(),'New task — Codex Cage');
  console.log('PASS single chat without a saved title, no owner and unchanged retry');
});
