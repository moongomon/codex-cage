import assert from 'node:assert/strict';
import {workbench} from './offline-workbench.mjs';
import {expectRequests,ExpectedRejection} from './fixture-outcomes.mjs';

const profiles=[{id:'default',name:'First',shared:false},{id:'second',name:'Second',shared:false}];
const threads=['one','two'].map(id=>({id,cwd:'/workspace',name:'Chat '+id,status:{type:'idle'},turns:[
  {id:'previous',status:'completed',items:[{id:'reply',type:'agentMessage',text:'Kept reply '+id}]}
]}));
const thread=threads[0];
const ready=(page,id='one')=>page.locator('#conversation').getByText('Kept reply '+id,{exact:true}).first().waitFor();

// Ordinary modes can change immediately. Full access requires a separate
// confirmation and is exercised through the real dialog below.
async function permissionRules(page){
  const modes=['default','profile:restricted'];
  let checked=0;
  for(const base of modes)for(const local of [null,...modes])for(const action of ['toggle',...modes,'profile:disabled']){
    const actual=await page.evaluate(({base,local,action})=>{
      const account='cage:default:codex-webui-permission-mode',thread='cage:default:codex-webui-permission-thread:one';
      localStorage.setItem(account,base);
      if(local===null)localStorage.removeItem(thread);else localStorage.setItem(thread,local);
      window.dispatchEvent(new StorageEvent('storage',{key:thread,newValue:local}));
      const scope=document.querySelector('#permissionScope');
      const option=document.querySelector('[data-permission-mode="'+action+'"]');
      (action==='toggle'?scope:option).click();
      return [localStorage.getItem(account),localStorage.getItem(thread),scope.ariaChecked,
        document.querySelector('#permissionOptions [aria-checked=true]').dataset.permissionMode];
    },{base,local,action});
    let account=base,override=local;
    if(action==='toggle')override=local===null?base:null;
    else if(action!=='profile:disabled'){
      if(local===null)account=action;else override=action;
    }
    assert.deepEqual(actual,[account,override,String(override!==null),override??account],JSON.stringify({base,local,action}));
    checked++;
  }
  assert.equal(checked,24);
  await page.evaluate(()=>{
    for(const key of ['mode','thread:one'])localStorage.removeItem('cage:default:codex-webui-permission-'+key);
    window.dispatchEvent(new StorageEvent('storage'));
  });
}

await workbench({thread,profiles,profileApi:()=>({}),handle(method,p){
  if(method==='thread/list')return {data:threads};
  const current=threads.find(t=>t.id===p.threadId);
  if(method==='thread/read'||method==='thread/resume')return {thread:current};
  if(method==='thread/turns/list')return {data:current.turns};
  if(method==='permissionProfile/list')return {data:[{id:'restricted'},{id:'disabled',allowed:false}]};
}},async({page,calls,notify})=>{
  const click=selector=>page.locator(selector).click();
  const scope=page.locator('#permissionScope');
  const select=mode=>click('[data-permission-mode="'+mode+'"]');
  const checkMode=async(mode,scoped)=>{
    assert.equal(await scope.getAttribute('aria-checked'),String(scoped));
    assert.deepEqual(await page.locator('#permissionOptions [aria-checked=true]').evaluateAll(
      rows=>rows.map(row=>row.dataset.permissionMode)),[mode]);
  };
  const settings=page.locator('[data-settings-content=keyboard-shortcuts]');
  const key=name=>settings.locator('input[name="'+name+'"]');
  const editKeys=async()=>{
    await page.keyboard.press('Control+Shift+u');
    await click('[data-settings-page=keyboard-shortcuts]');
    await settings.waitFor();
  };
  const closeSettings=async()=>{
    await click('#closeSettingsNav');
    await page.locator('#settingsDialog').waitFor({state:'hidden'});
  };
  const save=()=>settings.getByText('保存快捷键',{exact:true}).click();
  const open=async id=>{
    await click('#threadList [data-id="'+id+'"]');
    await ready(page,id);
    assert.equal(new URL(page.url()).searchParams.get('thread'),id);
  };
  await ready(page);
  await page.locator('[data-permission-mode="profile:restricted"]').waitFor({state:'attached'});
  await permissionRules(page);
  await page.fill('#prompt','Draft · 一');
  await editKeys();
  // Reject the entire conflicting form. The old keys and hint still work.
  await key('new').fill('');
  await key('permissions').fill('F');
  await save();
  await settings.getByRole('status').filter({hasText:'快捷键无效或重复'}).waitFor();
  await closeSettings();
  const hint=page.locator('#newTask kbd');
  assert.match(await hint.innerText(),/K$/);
  await editKeys();
  assert.equal(await key('permissions').inputValue(),'');
  assert.equal(await key('new').inputValue(),'K');
  await key('new').fill('');
  await key('permissions').locator('..').locator('select').selectOption('Mod+Alt');
  await key('permissions').fill('2');
  await save();
  await settings.getByText('快捷键已保存').waitFor();
  await page.keyboard.press('Control+Alt+2');
  assert(await page.locator('#permissionMenu').isHidden());
  await closeSettings();
  assert(await hint.isHidden());
  await page.keyboard.press('Control+Alt+2');
  await scope.waitFor();
  assert.equal(await scope.innerText(),'仅用于当前会话');
  assert(await page.locator('[data-permission-mode="profile:disabled"]').isDisabled());
  await checkMode('default',false);
  await scope.click();
  await select('profile:restricted');
  await checkMode('profile:restricted',true);
  await open('two');
  await checkMode('default',false);
  await click('#modeButton');
  await select('full-access');
  await click('#confirmFullAccess');
  await checkMode('full-access',false);
  await open('one');
  const original=page.url();
  await page.goto('https://cage-fixture.test/?account=second&thread=one');
  await ready(page);
  await checkMode('default',false);
  assert.equal(await page.inputValue('#prompt'),'');
  assert.match(await hint.innerText(),/K$/);
  await page.keyboard.press('Control+Alt+2');
  assert(await page.locator('#permissionMenu').isHidden());
  await page.goto(original);
  await ready(page);
  await page.locator('[data-permission-mode="profile:restricted"]').waitFor({state:'attached'});
  await checkMode('profile:restricted',true);
  assert.equal(await page.inputValue('#prompt'),'Draft · 一');
  await page.keyboard.press('Control+Alt+2');
  await scope.click();
  await page.locator('#fullAccessDialog button[value=cancel]').click();
  await checkMode('profile:restricted',true);

  // Failed writes and removal must retain the safer override, including after a reload.
  await page.evaluate(()=>{
    for(const name of ['setItem','removeItem']){
      const original=Storage.prototype[name];
      Storage.prototype[name]=function(key,...args){
        if(key.includes('permission-thread:'))throw new DOMException('fixture quota','QuotaExceededError');
        return original.call(this,key,...args);
      };
    }
  });
  await click('#modeButton');
  await select('default');
  await page.locator('#toast.show').filter({hasText:'无法保存权限设置'}).waitFor();
  await checkMode('profile:restricted',true);
  await click('#modeButton');
  await scope.click();
  await click('#confirmFullAccess');
  await checkMode('profile:restricted',true);
  expectRequests(calls,'turn/start',[]);
  await page.reload();
  await ready(page);
  await page.locator('[data-permission-mode="profile:restricted"]').waitFor({state:'attached'});
  await checkMode('profile:restricted',true);
  await click('#sendButton');
  await page.waitForFunction(()=>document.querySelector('#sendButton').dataset.turnId==='answer');
  expectRequests(calls,'turn/start',[{threadId:'one',permissions:'restricted'}]);
  const sent=calls.find(c=>c.method==='turn/start').params;
  assert.equal(sent.input[0].text,'Draft · 一');
  assert.equal(sent.sandboxPolicy,undefined);
  const item={id:'out',type:'agentMessage',text:'Reply to the draft',phase:'final_answer'};
  notify('turn/completed',{threadId:'one',turn:{id:'answer',status:'completed',items:[item]}});
  await page.locator('#conversation').getByText(item.text).first().waitFor();
  await click('#modeButton');
  await scope.click();
  await click('#confirmFullAccess');
  await checkMode('full-access',false);
  await page.evaluate(()=>window.__codexWebuiI18n.setPreference('en'));
  await editKeys();
  assert.equal(await key('permissions').getAttribute('aria-label'),'Choose permissions');
  await settings.getByText('Restore defaults',{exact:true}).click();
  await settings.getByText('Shortcuts saved').waitFor();
  await closeSettings();
  assert.match(await hint.innerText(),/K$/);
  await page.keyboard.press('Control+Alt+2');
  assert(await page.locator('#permissionMenu').isHidden());
  await checkMode('full-access',false);
  await page.reload();
  await ready(page);
  await checkMode('full-access',false);
  assert.match(await hint.innerText(),/K$/);
  expectRequests(calls,'thread/start',[]);
  expectRequests(calls,'turn/start',[{threadId:'one',permissions:'restricted'}]);
  console.log('PASS scoped permissions, refused writes, confirmation, retry, account isolation and custom key conflicts');
});

const hold=Promise.withResolvers();
let attempts=0;
await workbench({thread,async handle(method){
  if(method==='thread/compact/start'&&++attempts===1){
    await hold.promise;
    throw new ExpectedRejection('fixture rejected');
  }
}},async({page,calls,command,notify})=>{
  await ready(page);
  const url=page.url();
  const compact=()=>command('compact');
  const toast=page.locator('#toast.show');
  await compact();await compact();
  await toast.filter({hasText:'已请求压缩，请等待处理完成'}).waitFor();
  hold.resolve();
  await toast.filter({hasText:'fixture rejected'}).waitFor();
  expectRequests(calls,'thread/compact/start',[{threadId:thread.id}]);
  await compact();
  await toast.filter({hasText:'已请求压缩上下文'}).waitFor();
  const usage=(totalTokens,turnId='task',threadId=thread.id)=>notify('thread/tokenUsage/updated',{
    threadId,turnId,tokenUsage:{last:{totalTokens},modelContextWindow:200000}
  });
  const event=(id,status,threadId=thread.id)=>notify(status==='inProgress'?'item/started':'item/completed',{
    threadId,turnId:'task',item:{id,type:'contextCompaction',status}
  });
  const rows=page.locator('.context-compaction[role=status]');
  usage(3000);
  event('foreign','inProgress','two');
  event('a','inProgress');
  await rows.filter({hasText:'正在压缩上下文…'}).waitFor();
  await compact();
  await toast.filter({hasText:'已请求压缩，请等待处理完成'}).waitFor();
  await page.fill('#prompt','Unsent · 保留');
  usage(0);
  event('a','inProgress');
  usage(75,'unrelated');usage(81,'task','two');
  event('a','completed');
  await rows.first().filter({hasText:'上下文已压缩'}).waitFor();
  const stats=parent=>parent.locator('.compaction-usage data').evaluateAll(nodes=>nodes.map(n=>n.value));
  assert.deepEqual(await stats(rows),['3000','0']);
  assert.deepEqual(await stats(toast),['3000','0']);
  notify('thread/compacted',{threadId:thread.id,turnId:'task'});
  event('a','inProgress');
  event('b','inProgress');usage(50);event('b','failed');
  event('b','inProgress');
  event('c','inProgress');event('c','interrupted');
  await rows.filter({hasText:'上下文压缩已中断'}).waitFor();
  assert.deepEqual(await rows.evaluateAll(nodes=>nodes.map(n=>n.dataset.status)),['completed','failed','interrupted']);
  assert.deepEqual(await stats(rows),['3000','0']);
  await page.evaluate(()=>window.__codexWebuiI18n.setPreference('en'));
  await rows.filter({hasText:'Context compaction failed'}).waitFor();
  assert.deepEqual(await stats(rows),['3000','0']);
  assert.equal(page.url(),url);
  assert.equal(await page.inputValue('#prompt'),'Unsent · 保留');
  await ready(page);
  await page.reload();
  await ready(page);
  assert.equal(await page.inputValue('#prompt'),'Unsent · 保留');
  assert.equal(await rows.count(),0);
  expectRequests(calls,'thread/compact/start',[{threadId:thread.id},{threadId:thread.id}]);
  expectRequests(calls,'turn/start',[]);
  console.log('PASS single compaction request, recovery, live token counts, duplicate events, localization and draft');
});
