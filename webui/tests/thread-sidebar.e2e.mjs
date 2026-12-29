import assert from 'node:assert/strict';
import {workbench} from './offline-workbench.mjs';
import {ExpectedRejection} from './fixture-outcomes.mjs';

const profiles=[{id:'default',name:'One',shared:true},{id:'second',name:'Two',shared:true},{id:'private',name:'Private',shared:false}];
const row=(id,name,at,owner='default',cwd='/workspace/test')=>({id,cageRoot:id,cageOwner:owner,
  cageShared:true,cwd,name,updatedAt:at,status:{type:'idle'},turns:[]});
const active=row('current','Home',10);
const foreign={...row('copy','demo · About',20,'second'),cageRoot:'original'};
const local=row('local','demo '+('长'.repeat(120)),30);
const running={...row('run','demo in progress',0),status:{type:'active'}};
const nested=row('sub','Nested',40,'default','/workspace/test/alpha/beta');
const archived=row('saved','Archived item',50);
const rows=[active,foreign,local,running,nested,archived];
const stored=new Set(['saved']),writes=[];
let fail='',block;
await workbench({profiles,thread:active,profileApi:()=>({}),handle:async(method,params)=>{
  if(method==='cage/list')return {data:rows.filter(t=>stored.has(t.id)===Boolean(params.archived))};
  if(method==='cage/read')return {thread:active};
  if(method==='cage/action'||['thread/archive','thread/unarchive','thread/delete'].includes(method)){
    const {threadId:id}=params,op=params.method||method;
    writes.push([op,id,params.owner]);
    if(block)await block.promise;
    if(id===fail)throw new ExpectedRejection('fixture interrupted');
    if(op==='thread/archive')stored.add(id);
    if(op==='thread/unarchive')stored.delete(id);
    if(op==='thread/delete')rows.splice(rows.findIndex(t=>t.id===id),1);
    return {};
  }
}},async({page})=>{
  const click=selector=>page.locator(selector).click();
  const list=page.locator('#threadList'),batch=page.locator('.thread-batch-dialog');
  const find=id=>list.locator('[data-id="'+id+'"]');
  const items=()=>list.locator('.thread-item').evaluateAll(rows=>rows.map(el=>el.dataset.id));
  const action=name=>batch.getByRole('button',{name,exact:true});
  const query=batch.getByRole('searchbox');
  const checkClose=async(dialog,label)=>{
    const button=dialog.locator('header button');
    assert.equal(await button.getAttribute('title'),label);
    assert.equal(await button.getAttribute('aria-label'),label);
  };
  const choose=async changes=>{
    await click('#threadView');
    await checkClose(page.locator('.thread-view-dialog'),'关闭');
    for(const [key,value] of Object.entries(changes))
      await page.locator('.thread-view-dialog select[name="'+key+'"]').selectOption(value);
    await page.keyboard.press('Escape');
    await page.locator('.thread-view-dialog').waitFor({state:'detached'});
  };
  const url=page.url();
  await page.fill('#prompt','keep this');
  const checkGrips=async(selector,count)=>{
    await page.mouse.move(800,400);
    const grips=list.locator(selector+' > .thread-order');
    assert.equal(await grips.count(),count);
    assert(await grips.evaluateAll(nodes=>nodes.every(el=>{
      const style=getComputedStyle(el),r=el.getBoundingClientRect();
      return style.opacity==='1'&&style.cursor==='grab'&&
        document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===el;
    })));
  };
  await checkGrips('.sidebar-project-group',2);
  await choose({group:'tree'});
  assert.equal(await list.locator('section[data-project="/workspace/test"] section[data-project="/workspace/test/alpha/beta"]').count(),1);
  await choose({group:'flat',sort:'manual'});
  assert.equal(await list.locator('.sidebar-project-row').count(),0);
  assert.deepEqual(await items(),['sub','local','copy','current','run']);
  const grip=id=>find(id).locator('.thread-order');
  const drag=async(from,to,cancel=false)=>{
    const handle=grip(from);
    await handle.hover();
    const end=await grip(to).boundingBox();
    await page.mouse.down();
    await page.mouse.move(end.x+end.width/2,end.y+end.height/2,{steps:5});
    await list.locator('[data-drop]').waitFor();
    if(cancel)await page.keyboard.press('Escape');
    await page.mouse.up();
    assert.equal(await list.locator('[data-drop],.thread-dragging').count(),0);
  };
  const spinner=find('run').locator('.thread-working-spinner');
  await checkGrips('.thread-item',5);
  for(const hover of [false,true]){
    if(hover)await grip('run').hover();
    await spinner.waitFor();
    const icon=await spinner.boundingBox(),handle=await grip('run').boundingBox();
    assert(handle.y+handle.height<=icon.y||handle.x+handle.width<=icon.x);
  }
  await grip('copy').click();
  await spinner.waitFor();
  await drag('copy','sub',true);
  assert.deepEqual(await items(),['sub','local','copy','current','run']);
  await drag('copy','sub');
  assert.deepEqual(await items(),['copy','sub','local','current','run']);
  await grip('copy').press('ArrowUp');
  await grip('copy').press('ArrowDown');
  assert(await grip('copy').evaluate(el=>el===document.activeElement));
  assert.deepEqual(await items(),['sub','copy','local','current','run']);
  // A cancelled touch must not persist, and the next drag must still work.
  await page.setViewportSize({width:375,height:1100});
  await click('#toggleSidebar');
  await grip('sub').click({trial:true});
  await grip('run').focus();
  await spinner.waitFor();
  const icon=await spinner.boundingBox(),handle=await grip('run').boundingBox();
  assert(icon.y+icon.height<=handle.y);
  const touch=await page.context().newCDPSession(page);
  await touch.send('Emulation.setTouchEmulationEnabled',{enabled:true});
  const point=async id=>{
    const box=await grip(id).boundingBox();
    return {x:box.x+box.width/2,y:box.y+box.height/2};
  };
  const dispatch=(type,...touchPoints)=>touch.send('Input.dispatchTouchEvent',{type,touchPoints});
  for(const end of ['touchCancel','touchEnd']){
    await dispatch('touchStart',await point('sub'));
    await dispatch('touchMove',await point('current'));
    await list.locator('[data-drop=after]').waitFor();
    await dispatch(end);
    await list.locator('[data-drop]').waitFor({state:'detached'});
    assert.deepEqual(await items(),end==='touchCancel'?['sub','copy','local','current','run']:['copy','local','current','sub','run']);
  }
  await touch.send('Emulation.setTouchEmulationEnabled',{enabled:false});
  await touch.detach();
  await page.setViewportSize({width:1280,height:840});
  await drag('sub','copy');
  assert.deepEqual(await items(),['sub','copy','local','current','run']);
  await choose({sort:'recent',filter:'all'});
  await find('saved').waitFor();
  assert.equal(await list.locator('.thread-order').count(),0);
  assert.deepEqual(await items(),['saved','sub','local','copy','current','run']);
  // Exercise expanded groups across the breakpoint, including a resize during sidebar animation.
  for(const width of [320,640,641,375,1280]){
    await page.setViewportSize({width,height:840});
    const mobile=width<=640;
    await page.waitForFunction(m=>document.documentElement.classList.contains('mobile-device')===m,mobile);
    if(mobile&&!await list.isVisible())await click('#toggleSidebar');
    const layout=await list.locator('.thread-item').evaluateAll(rows=>rows.map(row=>{
      const name=row.querySelector('.thread-name'),title=name.getBoundingClientRect();
      const buttons=[...row.querySelectorAll(':scope > button:not(.thread-name)')].map(b=>b.getBoundingClientRect());
      return {id:row.dataset.id,actions:buttons.length,
        below:buttons.every(b=>b.top>=title.bottom),
        rightAligned:Math.abs(buttons.at(-1).right-title.right)<1,
        grouped:buttons.slice(1).every((b,i)=>b.left>=buttons[i].right&&b.left-buttons[i].right<=8),
        aligned:buttons.every(b=>Math.abs(b.y+b.height/2-buttons[0].y-buttons[0].height/2)<1),
        fits:name.scrollWidth<=name.clientWidth+1&&name.scrollHeight<=name.clientHeight+1,
        contained:row.scrollWidth<=row.clientWidth+1&&row.getBoundingClientRect().bottom<=row.parentElement.getBoundingClientRect().bottom+1};
    }));
    assert.equal(layout.length,rows.length);
    for(const entry of layout){
      const context=JSON.stringify({width,...entry});
      assert.equal(entry.actions,entry.id==='saved'?2:4,context);
      assert.equal(entry.below,mobile,context);
      if(mobile)assert(entry.rightAligned&&entry.grouped&&entry.aligned&&entry.fits&&entry.contained,context);
    }
  }
  assert.equal(await find('local').locator('.thread-name').textContent(),local.name);
  assert.deepEqual(writes,[]);
  await choose({sort:'manual',filter:'active'});
  assert.deepEqual(await items(),['sub','copy','local','current','run']);
  assert.equal(await page.inputValue('#prompt'),'keep this');
  assert.equal(page.url(),url);
  await click('#manageThreads');
  await checkClose(batch,'关闭');
  assert.match(await batch.locator('.thread-batch-count').textContent(),/可选/);
  assert.deepEqual(await batch.locator('.thread-batch-count data').allTextContents(),['0','4']);
  await query.fill('demo');
  assert(await batch.locator('[data-id="run"]').isDisabled());
  await action('全选').click();
  assert.deepEqual(await batch.locator('.thread-batch-count data').allTextContents(),['2','2']);
  const batchAction=batch.locator('.thread-batch-actions select');
  for(const value of ['unread','read']){
    await batchAction.selectOption(value);
    await action('应用到所选会话').click();
    assert.equal(await list.locator('.thread-unread').count(),value==='unread'?2:0);
    assert.equal(await list.locator('[data-id=run].thread-unread').count(),0);
    assert.deepEqual(writes,[]);
    await action('全选').click();
  }
  await query.fill('demo ·');
  assert(await action('批量归档').isDisabled());
  assert.equal(await batch.locator('label bdi').first().textContent(),'demo · About');
  await action('全选').click();
  page.once('dialog',dlg=>dlg.dismiss());
  await action('移入回收站').click();
  assert.deepEqual(writes,[]);
  block=Promise.withResolvers();
  page.once('dialog',dlg=>dlg.accept());
  await action('移入回收站').click();
  await batch.getByText('正在处理会话…').waitFor();
  await page.keyboard.press('Escape');
  assert(await batch.isVisible());
  block.resolve();block=null;
  await batch.locator('.thread-batch-result data').waitFor();
  assert.deepEqual(writes,[['thread/archive','copy','second']]);
  assert.deepEqual([...stored],['saved','copy']);
  assert.equal(page.url(),url);
  assert.equal(await page.inputValue('#prompt'),'keep this');
  await page.keyboard.press('Escape');
  await choose({filter:'trash'});
  await find('copy').waitFor();
  assert.deepEqual(await items(),['copy']);
  await page.reload();
  await find('copy').waitFor();
  assert.deepEqual(await items(),['copy']);
  assert.equal(await list.getAttribute('data-group'),'flat');
  assert.equal(await page.inputValue('#prompt'),'keep this');
  await find('copy').hover();
  let confirmations=0;
  const cancelSecond=dlg=>{confirmations++;void (confirmations===1?dlg.accept():dlg.dismiss())};
  page.on('dialog',cancelSecond);
  await find('copy').locator('.thread-delete').click();
  page.off('dialog',cancelSecond);
  assert.equal(confirmations,2);
  assert.equal(writes.length,1);
  await find('copy').waitFor();
  await click('#manageThreads');
  await action('全选').click();
  await action('批量恢复').click();
  await batch.locator('.thread-batch-result data').waitFor();
  assert.deepEqual(writes.at(-1),['thread/unarchive','copy','second']);
  assert.deepEqual([...stored],['saved']);
  await page.keyboard.press('Escape');
  await choose({filter:'active'});
  await find('copy').waitFor();
  assert.deepEqual(await items(),['sub','copy','local','current','run']);
  await page.evaluate(()=>window.__codexWebuiI18n.setPreference('en'));
  await click('#threadView');
  await checkClose(page.locator('.thread-view-dialog'),'Close');
  await page.keyboard.press('Escape');
  await page.setViewportSize({width:360,height:740});
  await click('#toggleSidebar');
  await page.getByRole('button',{name:'Manage chats'}).click();
  await query.fill('demo');
  await checkClose(batch,'Close');
  assert.match(await batch.locator('.thread-batch-count').textContent(),/Selectable/);
  await action('Select all').click();
  assert(await batch.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  fail='copy';
  await action('Archive selected').click();
  await batch.getByText(/fixture interrupted/).waitFor();
  assert.deepEqual(writes.slice(2),[['thread/archive','local',undefined],['thread/archive','copy','second']]);
  assert.deepEqual([...stored],['saved','local']);
  assert(await action('Archive selected').isDisabled());
  assert.equal(await batch.locator('input[type="checkbox"]:checked').count(),0);
  assert.equal(await page.inputValue('#prompt'),'keep this');
  assert.equal(page.url(),url);
  assert(!writes.some(([method])=>method==='thread/delete'));
  await page.goto('https://cage-fixture.test/?account=private');
  await page.waitForFunction(()=>window.__codexWebuiDebug?.state.models.length);
  assert.equal(await list.getAttribute('data-group'),'workspace');
  assert.equal(await batch.count(),0);
  assert.deepEqual([...stored],['saved','local']);
  console.log('PASS independent tree/list/order/filter, isolated private profile, batch search, cancel, recovery, partial failure and mobile locale');
});
