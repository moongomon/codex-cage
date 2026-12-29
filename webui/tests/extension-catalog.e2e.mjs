import {ExpectedRejection,expectRequests} from './fixture-outcomes.mjs';
import {workbench} from './offline-workbench.mjs';
import assert from 'node:assert/strict';
const plugin={name:'Example',id:'demo',version:'1',availability:'AVAILABLE'};
const catalog=plugins=>({marketplaces:[{name:'Demo',plugins}]});
const slow=Promise.withResolvers(),late=Promise.withResolvers();
let reads=0;
let consent=false,added=false,enabled=true;
await workbench({handle:async(m,p)=>{
  if(m==='plugin/list')return catalog([plugin]);
  if(m==='plugin/installed')return catalog([]);
  if(m==='plugin/read')return {plugin:{description:'Details'}};
  if(m!=='host/catalog')return;
  if(p.action==='markets')return {version:'m',rows:added?[{name:'Demo',git:true}]:[]};
  if(p.action==='add'){added=true;return {name:'Demo'}}
  if(p.action==='remove'){added=false;return {removed:true}}
  if(p.action==='upgrade')return {updated:1,failed:1};
  if(p.action==='search'){
    if(p.query==='slow')return slow.promise;
    if(p.query==='offline')throw new ExpectedRejection('offline');
    return {...catalog([plugin]),nextCursor:p.cursor?null:'next'};
  }
  if(p.action==='sync')return {changed:2,failed:1};
  if(p.action==='installed')return {version:'v',rows:[{name:'Local app',id:'demo',enabled,callable:false}]};
  if(p.action==='details')return {description:'Local info',plugins:['Demo'],tools:[{name:'Inspect',readOnly:true,enabled:true}]};
  if(p.action==='setApp'){enabled=p.value;return {saved:true}}
  if(p.action==='apps'&&++reads===1)return late.promise;
  if(p.action==='apps')return {rows:[{name:'Remote app',id:'r',enabled:true,accessible:true}]};
}},async({page,calls,notify,command})=>{
  page.on('dialog',d=>consent?d.accept():d.dismiss());
  const box=page.locator('#settingsPlaceholderRows');
  const click=name=>box.getByRole('button',{name,exact:true}).click();
  const count=action=>calls.filter(c=>c.params?.action===action).length;
  await command('plugins');
  await box.getByText('管理插件市场').click();
  await box.getByLabel('市场来源').fill('owner/demo');
  await click('添加市场');assert.equal(count('add'),0);
  consent=true;await click('添加市场');await box.getByText('已添加 Demo').waitFor();
  await click('升级');await box.getByText(/更新 1 个目录 失败 1 项/).waitFor();
  await click('移除市场');await box.getByText('已移除市场').waitFor();
  const search=box.getByLabel('搜索插件');
  await search.fill('slow');await click('远程搜索');
  await search.fill('fast');await click('远程搜索');
  await box.getByText('加载更多').waitFor();
  slow.resolve(catalog([]));
  await click('加载更多');
  await box.getByText('显示 1 项',{exact:true}).waitFor();
  assert.equal(await box.getByText('Example',{exact:true}).count(),1);
  await box.locator('input[type=file]').setInputFiles({name:'plugin.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({format:'codex-cage-plugin-v1',market:'Demo',plugin:'Example'}))});
  await box.getByText(/清单已匹配/).waitFor();
  assert.equal(await box.locator('[aria-pressed=true]').count(),0);
  assert(!calls.some(c=>c.method==='plugin/install'));
  const downloaded=page.waitForEvent('download');await click('导出清单');
  assert.equal((await downloaded).suggestedFilename(),'plugin-reference.json');
  await search.fill('offline');await click('远程搜索');await box.getByText(/读取失败/).waitFor();
  await search.fill('');await click('同步状态');await box.getByText(/变更 2 个/).waitFor();
  await page.keyboard.press('Escape');
  await command('apps');
  await box.getByText('Local app').waitFor();
  await click('详情');await box.getByText('Inspect').click();
  await box.getByText(/声明只读/).waitFor();
  await click('停用');await box.getByText('已停用',{exact:true}).waitFor();
  await box.getByText('不可调用',{exact:true}).waitFor();
  expectRequests(calls,'host/catalog',[{id:'demo',version:'v',value:false,confirmed:true}],'setApp');
  await click('应用目录');
  await box.getByText('读取中…').waitFor();
  notify('app/list/updated',{data:[{id:'recent',name:'Latest app'}]});
  await box.getByText('Latest app').waitFor();
  late.resolve({rows:[{id:'stale',name:'Stale app'}]});
  await click('刷新');await box.getByText('Remote app').waitFor();
  assert.equal(await box.getByText('Stale app').count(),0);
  notify('app/list/updated',{data:[{id:'new',name:'New app',enabled:true}]});
  await box.getByText('New app').waitFor();
  assert.equal(await box.getByText('Remote app').count(),0);
  await page.setViewportSize({width:375,height:750});
  assert(await box.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
});

{
  const raw='Settings',long='New chat · '+'字'.repeat(240);
  let enabled=true,unavailable=0,commits=0;
  const pending=Promise.withResolvers(),retry=Promise.withResolvers();
  await workbench({handle:async(method,p)=>{
    if(method==='skills/list'){
      if(unavailable>0){
        if(--unavailable===0)await retry.promise;
        throw new ExpectedRejection('unavailable');
      }
      return {data:[{skills:[{name:raw,description:long,enabled,path:'/a',scope:'user'},
        {name:'other',path:'/b',scope:'repo',enabled:false}]}]};
    }
    if(method==='skills/config/write'){
      assert.deepEqual(p,{path:'/a',enabled:false});
      commits++;enabled=false;unavailable=2;await pending.promise;return {};
    }
    if(method==='host/skill')return {content:'Original',editable:true,version:'1'};
    if(method==='plugin/installed')return {marketplaces:[{name:'Archive',plugins:[{id:'1',name:raw,description:'New chat',version:'0',installed:true,enabled:false}]}]};
    if(method==='plugin/read')return {plugin:{description:'Details',skills:[{name:'Settings'}],scheduledTasks:0}};
  }},async({page,command,calls})=>{
    const box=page.locator('#settingsPlaceholderRows');
    const click=name=>box.getByRole('button',{name,exact:true}).first().click();
    const toggle=box.getByRole('switch',{name:raw});
    await page.fill('#prompt','Draft');
    await page.click('#accountButton');
    await page.click('[data-settings-page="plugins-settings"]');
    await box.getByText(raw,{exact:true}).waitFor();
    await box.getByLabel('搜索插件').fill('new chat');
    await box.getByText('New chat',{exact:true}).waitFor();
    await click('详情');
    await box.locator('dd data[value="0"]').waitFor();
    await click('详情');
    assert(!await box.locator('dl').isVisible());
    await page.click('[data-settings-page="skills-settings"]');
    await click('已启用');
    await box.getByLabel('搜索技能').fill('new chat');
    assert(await toggle.isChecked());
    await click('展开简介');
    assert.equal(await box.locator('.ext-copy p bdi').textContent(),long);
    await click('收起简介');
    await toggle.click();
    await page.waitForFunction(()=>document.querySelector('[role=switch]').disabled);
    await click('查看文档');
    await box.locator('textarea').fill('Unsaved');
    pending.resolve();
    await box.getByRole('alert').filter({hasText:'无法确认'}).waitFor();
    await click('重试');
    await box.getByLabel('搜索技能').fill('New');
    await click('全部');
    await box.getByLabel('搜索技能').fill('new chat');
    await click('已启用');
    assert(await box.getByRole('button',{name:'重试'}).isDisabled());
    retry.resolve();
    await box.locator('[role=alert] button:enabled').waitFor();
    await click('重试');
    await box.locator('.ext-count data[value="0"]').waitFor();
    await click('已停用');
    assert.equal(await box.getByLabel('搜索技能').inputValue(),'new chat');
    assert(!await toggle.isChecked());
    assert.equal(await box.locator('textarea').inputValue(),'Unsaved');
    assert.equal(commits,1);
    assert.equal(await page.inputValue('#prompt'),'Draft');
    assert.equal(calls.filter(c=>c.method==='host/skill'&&c.params.action!=='read').length,0);
    page.once("dialog",d=>d.accept());
    await click('关闭');
    await page.selectOption('#languageSelect','en',{force:true});
    await box.getByLabel('Search skills').waitFor();
    for(const width of [1024,720,481,390,320]){
      await page.setViewportSize({width,height:780});
      assert(await box.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    }
    console.log('PASS raw labels, inline details, zero counters, long descriptions, two failed reads, filter and draft recovery without replay');
  });
}
