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
  await click('停用');await box.getByText(/已停用 不可调用/).waitFor();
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
