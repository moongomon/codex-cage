import {ExpectedRejection,expectRequests} from './fixture-outcomes.mjs';
import assert from 'node:assert/strict';
import {withPanel} from './panel-fixture.mjs';

let offline=false,historyFailed=false;
const slow=Promise.withResolvers();
await withPanel((method,params)=>{
  if(method==='thread/read'&&historyFailed)throw new ExpectedRejection('offline');
  if(method==='skills/list')return {data:[{skills:[]}]};
  if(method==='thread/list'&&params.archived)return {data:[{id:'old',name:'归档示例'}]};
},async(page,calls)=>{
  const click=selector=>page.locator(selector).click();
  await page.fill('#prompt','重试时保留');
  historyFailed=true;
  await click('.thread-name');
  await page.locator('.history-load-error').waitFor();
  historyFailed=false;
  await click('.history-load-error button');
  await page.locator('.history-load-error').waitFor({state:'detached'});
  assert.equal(await page.inputValue('#prompt'),'重试时保留');
  await click('#openPreview');
  await click('#accountButton');
  await page.locator('#settingsDialog').waitFor();
  await page.keyboard.press('Control+k');
  assert.equal(await page.innerText('#threadTitle'),'Demo');
  await page.keyboard.press('Escape');
  await page.locator('#settingsDialog').waitFor({state:'hidden'});
  assert(await page.isVisible('#browserPanel'));
  await click('#modelButton');
  await page.keyboard.press('Escape');
  assert(await page.locator('#modelMenu').evaluate(el=>el.hidden));
  await page.locator('#modelMenu').waitFor({state:'hidden'});
  assert(await page.isVisible('#browserPanel'));
  assert.equal(await page.evaluate(()=>document.activeElement.id),'modelButton');
  await page.keyboard.press('ArrowDown');
  assert(await page.locator('#modelMenu [aria-checked=true]').evaluate(el=>el===document.activeElement));
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowRight');
  assert(await page.locator('.model-list button:focus').count());
  await page.keyboard.press('ArrowLeft');
  assert.equal(await page.evaluate(()=>document.activeElement.id),'modelSubmenuButton');
  await page.keyboard.press('Escape');
  await page.focus('#modeButton');
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(()=>document.activeElement.getAttribute('role')),'menuitemradio');
  await page.keyboard.press('Escape');
  await click('#closeSidePanel');

  await click('#projectButton');
  await click('.folder-entry .icon-button');
  await page.waitForFunction(()=>document.querySelector('#folderSelection').textContent==='/workspace/demo/sub');
  await page.fill('#folderPathInput','/slow');
  assert(await page.isDisabled('#folderConfirm'));
  await click('#folderGo');
  await page.fill('#folderPathInput','/missing');
  await click('#folderGo');
  await page.locator('#folderList [role=alert]').waitFor();
  slow.resolve();
  await page.waitForLoadState('networkidle');
  assert(await page.isDisabled('#folderConfirm'));
  assert.equal(await page.inputValue('#folderPathInput'),'/missing');
  await page.keyboard.press('Escape');

  await page.setViewportSize({width:375,height:740});
  await click('#toggleSidebar');
  await click('#accountButton');
  const section=async id=>{
    await click('.settings-page:not([hidden]) .settings-mobile-back');
    await click('[data-settings-page="'+id+'"]');
    assert.equal(await page.getAttribute('#settingsDialog','data-mobile-page'),'true');
    assert(await page.isVisible('#settingsContent'));
  };
  await section('appearance');
  await page.locator('#settingsDialog [aria-label=主题]').selectOption('dark');
  await page.locator('#settingsDialog [aria-label=对话字号]').selectOption('20');
  await section('keyboard-shortcuts');
  assert(await page.isVisible('#shortcutOptions input:first-of-type >> nth=0'));
  await page.selectOption('#languageSelect','zh-CN',{force:true});
  await section('skills-settings');
  await page.getByRole('button',{name:'新建技能'}).click();
  await page.fill('.extension-list textarea','还没有保存的修改');
  page.once('dialog',d=>d.dismiss());
  await page.keyboard.press('Escape');
  assert.equal(await page.inputValue('.extension-list textarea'),'还没有保存的修改');
  page.once('dialog',d=>d.accept());
  await section('data-controls');
  await page.getByRole('button',{name:'查看已归档的会话'}).click();
  await page.getByText('恢复 归档示例').waitFor();
  assert(calls.some(c=>c.method==='thread/list'&&c.params.archived));
  await page.keyboard.press('Escape');
  await section('appearance');
  assert.equal(await page.inputValue('#settingsDialog [aria-label=主题]'),'dark');
  assert.equal(await page.inputValue('#settingsDialog [aria-label=对话字号]'),'20');
  await page.keyboard.press('Escape');
  await page.waitForFunction(()=>!document.querySelector('#settingsDialog').open&&!document.querySelector('#app').inert);
  offline=true;
  await page.reload();
  await page.waitForSelector('#passwordGate [role=alert]');
  assert(await page.locator('#app').evaluate(el=>el.inert));
  offline=false;
  await click('#passwordGate button');
  await page.waitForFunction(()=>window.__codexWebuiDebug?.state?.selectedModel);
  assert(await page.isHidden('#passwordGate'));
  assert(!await page.locator('#app').evaluate(el=>el.inert));
  console.log('PASS keyboard layers, path races, mobile settings, unsaved edits, archive and boot retry');
},async(path,req)=>{
  if(path==='/api/auth/status'&&offline)return {status:503,json:{}};
  if(path!=='/api/folders')return;
  const cwd=new URL(req.url()).searchParams.get('path');
  if(cwd==='/slow')await slow.promise;
  if(cwd==='/missing')return {status:400,json:{error:'找不到目录'}};
  return {json:{path:cwd,folders:[{name:'sub',path:'/workspace/demo/sub'}],files:[]}};
});

await withPanel(method=>method==='model/list'?{data:Array.from({length:16},(_,i)=>({
  id:'model-'+i,model:'model-'+i,catalogLimits:{normal:272000,max:872000,percent:95}
}))}:undefined,async page=>{
  const check=async selector=>page.locator(selector).evaluate(menu=>{
    const box=menu.getBoundingClientRect(), viewport=window.visualViewport;
    const footer=document.querySelector('.composer-footer').getBoundingClientRect();
    return box.left>=7 && box.right<=innerWidth-7 && box.top>=viewport.offsetTop &&
      box.bottom<=Math.min(footer.top,viewport.offsetTop+viewport.height) &&
      menu.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
  });
  await page.setViewportSize({width:375,height:667});
  await page.click('#modeButton');
  assert(await check('#permissionMenu'));
  // Keyboard changes the visible area without changing the layout viewport.
  await page.evaluate(()=>{
    Object.defineProperty(visualViewport,'height',{value:210,configurable:true});
    visualViewport.dispatchEvent(new Event('resize'));
  });
  assert(await check('#permissionMenu'));
  await page.locator('#permissionOptions button').first().click();
  await page.click('#modelButton');
  assert(await check('#modelMenu'));
  await page.click('#modelSubmenuButton');
  assert(await check('#modelMenu'));
  await page.locator('.model-list button').last().scrollIntoViewIfNeeded();
  await page.click('#modelMenuBack');
  await page.click('#modelSubmenuButton');
  await page.locator('.model-list button').last().click();
  assert.match(await page.innerText('#modelLabel'),/model-15/);
  await page.evaluate(()=>delete visualViewport.height);
  await page.setViewportSize({width:320,height:320});
  await page.click('#modeButton');
  assert(await check('#permissionMenu'));
  await page.click('#modelButton');
  assert(await check('#modelMenu'));
  assert(await page.locator('#permissionMenu').evaluate(el=>el.hidden));
  await page.locator('#permissionMenu').waitFor({state:'hidden'});
  await page.setViewportSize({width:1200,height:800});
  await page.waitForSelector('#modelMenu:not([popover])');
  await page.keyboard.press('Escape');
  assert(await page.locator('#modelMenu').evaluate(el=>el.hidden));
  await page.locator('#modelMenu').waitFor({state:'hidden'});
  console.log('PASS mobile picker visibility, keyboard resize, last option and desktop transition');
});

const created=[];
await withPanel(()=>undefined,async page=>{
  await page.click('#projectButton');
  await page.waitForFunction(()=>!document.querySelector('#folderConfirm').disabled);
  const clone=page.locator('#folderDialog summary').filter({hasText:'克隆 Git'});
  await clone.click();
  assert(await clone.evaluate(el=>el.parentElement.open));
  await clone.click();
  await page.fill('#folderPathInput','新项目/sub folder');
  await page.waitForFunction(()=>!document.querySelector('#folderConfirm').disabled);
  assert.equal(await page.innerText('#folderSelection'),'/workspace/demo/新项目/sub folder');
  assert.equal(created.length,0);
  await page.click('#folderConfirm');
  await page.locator('#folderList [role=alert]').waitFor();
  assert(await page.isVisible('#folderDialog'));
  await page.click('#folderConfirm');
  await page.locator('#folderDialog').waitFor({state:'hidden'});
  assert.equal(await page.textContent('#projectPath'),created[1]);
  assert.deepEqual(created,['/workspace/demo/新项目/sub folder','/workspace/demo/新项目/sub folder']);
  console.log('PASS project folder preview, failed creation, retry and selection');
},(path,req)=>{
  if(path!=='/api/folders')return;
  if(req.method()==='POST'){
    created.push(req.postDataJSON().path);
    return created.length===1?{status:400,json:{error:'Denied'}}:{json:{path:created[1]}};
  }
  const cwd=new URL(req.url()).searchParams.get('path');
  return {json:{path:cwd,folders:[],missing:cwd.includes('新项目')}};
});

let editMessages=['first','last'],project='/workspace/demo',rejectEdit=true;
const moved='/workspace/new-project';
await withPanel((method,params,thread)=>{
  thread.cwd=project;
  thread.turns=[{id:editMessages.length===2?'last-turn':'replacement',status:'completed',items:editMessages.map((text,i)=>({type:'userMessage',id:'msg'+i,content:[{type:'text',text}]}))}];
  if(method==='host/thread/project'){project=thread.cwd=params.cwd;return {cwd:params.cwd}}
  if(method==='host/edit'){
    if(rejectEdit)throw new ExpectedRejection('test retry');
    editMessages=[params.text];
    return {threadId:params.threadId,forked:false,turn:{id:'replacement'}};
  }
},async(page,calls)=>{
  await page.fill('#prompt','unsent');
  const options=page.locator('.thread-item[data-id="one"] .thread-options');
  for(const [locale,label,title] of [['en','Chat options for “Demo”','Chat options'],['zh-CN','会话选项 “Demo”','会话选项']]){
    await page.selectOption('#languageSelect',locale,{force:true});
    await options.waitFor({state:'attached'});
    assert.equal(await options.getAttribute('aria-label'),label);
    assert.equal(await options.getAttribute('title'),title);
  }
  await options.click();
  await page.getByRole('button',{name:'更换项目'}).click();
  await page.fill('#folderPathInput',moved);
  await page.click('#folderGo');
  await page.click('#folderConfirm');
  await page.waitForFunction(p=>document.querySelector('#threadPath').textContent===p,moved);
  assert.equal(await page.inputValue('#prompt'),'unsent');
  assert.deepEqual(calls.find(c=>c.method==='host/thread/project').params,{threadId:'one',previous:'/workspace/demo',cwd:moved});
  await page.setViewportSize({width:375,height:740});
  await page.locator('.user-edit').last().click();
  assert.equal(await page.inputValue('.user-message-input'),'last');
  await page.fill('.user-message-input','updated');
  await page.click('.user-edit-save');
  await page.waitForFunction(()=>!document.querySelector('.user-edit-save').disabled);
  const target={threadId:'one',beforeTurnId:'last-turn',messageId:'msg1',originalText:'last',text:'updated'};
  expectRequests(calls,'host/edit',[target]);
  await page.locator('#toast').filter({hasText:'test retry'}).waitFor();
  assert.deepEqual(editMessages,['first','last']);
  assert.equal(await page.inputValue('.user-message-input'),'updated');
  assert.equal(await page.inputValue('#prompt'),'unsent');
  console.log('PASS expected edit rejection keeps original, unsent draft and retry text');
  rejectEdit=false;
  await page.click('.user-edit-save');
  await page.locator('.user-edit-save').waitFor({state:'detached'});
  const verify=async()=>{
    await page.locator('.user-message').filter({hasText:'updated'}).waitFor();
    assert.deepEqual(await page.locator('.user-message').allTextContents(),['updated']);
    assert.equal(new URL(page.url()).searchParams.get('thread'),'one');
    assert.equal(await page.textContent('#threadPath'),moved);
    assert.equal(await page.inputValue('#prompt'),'unsent');
    expectRequests(calls,'host/edit',[target,target]);
    expectRequests(calls,'thread/fork',[]);
  };
  await verify();await page.reload();await verify();
  console.log('PASS successful retry edits the same conversation and preserves project and draft after reload');
},(path,req)=>path==='/api/folders'?{json:{path:new URL(req.url()).searchParams.get('path'),folders:[]}}:undefined);

{
  let block,fail=false,version='首次记录';
  const threads=['one','two'].map((id,index)=>({id,cwd:'/workspace/demo',name:index?'Second':'Demo',status:{type:'idle'}}));
  await withPanel(async(method,p)=>{
    if(method==='thread/list')return {data:threads};
    if(method!=='thread/read'||!p.includeTurns)return;
    const one=p.threadId==='one';
    if(one&&block)await block.promise;
    if(one&&fail)throw new ExpectedRejection('offline');
    return {thread:{...threads[one?0:1],turns:[{id:'turn-'+p.threadId,status:'completed',items:[
      {id:'msg-'+p.threadId,type:'agentMessage',text:one?version:'第二条记录'}
    ]}]}};
  },async page=>{
    const root=page.locator('#conversation');
    const seen=text=>root.getByText(text,{exact:true}).first().waitFor();
    const open=name=>page.locator('.thread-name').filter({hasText:name}).first().click();
    await seen(version);
    await open('Second');await seen('第二条记录');
    block=Promise.withResolvers();
    await open('Demo');await seen(version);
    assert.equal(await root.locator('.conversation-loading').count(),0);
    await page.fill('#prompt','同步期间的草稿');
    version='服务器更新';block.resolve();block=null;
    await seen(version);
    assert.equal(await page.inputValue('#prompt'),'同步期间的草稿');
    await open('Second');await seen('第二条记录');
    fail=true;await open('Demo');
    await root.locator('.history-load-error').waitFor();
    await seen(version);
    fail=false;block=Promise.withResolvers();
    await root.locator('.history-load-error button').click();
    await open('Second');await seen('第二条记录');
    version='迟到的回复';block.resolve();
    await page.waitForTimeout(150);
    assert.equal(await root.getByText(version).count(),0);
    await seen('第二条记录');
  });
  console.log('PASS instant conversation cache, background refresh, draft, offline retry and stale response');
}

// Repeated text and a steer must resolve to the clicked turn, never the latest turn.
{
  const prompt=id=>({id,type:'userMessage',content:[{type:'text',text:'Same question'}]});
  const turns=['first','middle','last'].map(id=>({id,status:'completed',items:[
    prompt('question-'+id),...(id==='middle'?[prompt('steer')]:[]),
    {type:'agentMessage',id:'reply-'+id,text:'Reply '+id}
  ]}));
  const source={id:'one',name:'Demo',cwd:'/workspace/demo',status:{type:'idle'},turns};
  const threads=[source],gate=Promise.withResolvers();
  let attempts=0;
  await withPanel(async(method,p)=>{
    if(method==='thread/list')return {data:threads};
    if(method==='thread/read'||method==='thread/resume')return {thread:threads.find(t=>t.id===p.threadId)};
    if(method==='thread/fork'){
      if(++attempts===1)throw new ExpectedRejection('Fork rejected');
      await gate.promise;
      const thread={...source,id:'branch',name:'Branch',turns:turns.slice(0,2)};
      threads.push(thread);
      return {thread};
    }
  },async(page,calls)=>{
    const rows=page.locator('.user-turn'),fork=rows.nth(2).locator('.user-fork');
    await page.fill('#prompt','Unsent draft');
    assert.equal(await rows.count(),4);
    assert.equal(await page.locator('.user-edit + .user-fork').count(),4);
    for(const [width,locale,labels] of [[320,'zh-CN',['编辑','分叉']],[1280,'en',['Edit','Fork']]]){
      await page.setViewportSize({width,height:800});
      await page.selectOption('#languageSelect',locale,{force:true});
      await rows.nth(2).hover();
      await fork.filter({hasText:labels[1]}).waitFor();
      assert.deepEqual(await rows.nth(2).locator('.user-edit,.user-fork').allTextContents(),labels);
      const a=await rows.nth(2).locator('.user-edit').boundingBox(),b=await fork.boundingBox();
      assert.ok(a.x+a.width<=b.x&&a.y===b.y&&b.x+b.width<=width);
    }
    await fork.click();
    await page.locator('#toast',{hasText:'Fork rejected'}).waitFor();
    assert.equal(await page.inputValue('#prompt'),'Unsent draft');
    assert.equal(await page.textContent('#threadTitle'),'Demo');
    await fork.evaluate(button=>{button.click();button.click()});
    gate.resolve();
    await page.waitForURL(url=>url.searchParams.get('thread')==='branch');
    await page.getByText('Reply middle',{exact:true}).waitFor();
    await page.reload();
    await page.getByText('Reply middle',{exact:true}).waitFor();
    assert.equal(await rows.count(),3);
    assert.equal(await page.getByText('Reply last',{exact:true}).count(),0);
    assert.equal(await page.inputValue('#prompt'),'');
    await page.locator('.thread-item[data-id="one"] .thread-name').first().click();
    await page.getByText('Reply last',{exact:true}).waitFor();
    assert.equal(await rows.count(),4);
    assert.equal(await page.inputValue('#prompt'),'Unsent draft');
    const target={threadId:'one',lastTurnId:'middle',deferGoalContinuation:true};
    expectRequests(calls,'thread/fork',[target,target]);
    for(const method of ['host/edit','turn/start','turn/steer','thread/start'])expectRequests(calls,method,[]);
  });
}
