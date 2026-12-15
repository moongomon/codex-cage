import {workbench} from './offline-workbench.mjs';
import assert from 'node:assert/strict';
let down=true,value=null;
const name='image_resize_notice';
await workbench({handle(method,p){
  if(method!=='host/preferences')return;
  if(p.action==='hooks'){
    if(down)throw Error('offline');
    return {hooks:[{event:'preToolUse',kind:'command',source:'user',enabled:false,trust:'modified',timeout:10}],errors:1,warnings:0};
  }
  if(p.action==='features')return {version:'v1',rows:[{name,label:'提示图片尺寸调整',stage:'underDevelopment',enabled:false,value}]};
  if(p.action==='featureSet'){value=p.value;return {status:'ok'}}
}},async({page,command,calls,notify})=>{
  page.on('dialog',d=>d.accept());
  const box=page.locator('#settingsPlaceholderRows');
  await command('hooks');
  await box.getByText(/读取失败/).waitFor();
  down=false;
  await box.getByRole('button',{name:'刷新',exact:true}).click();
  await box.getByText(/已停用.*内容已更改/).waitFor();
  assert.equal(calls.find(c=>c.params?.action==='hooks').params.cwd,'/workspace');
  await page.click('[data-settings-page=experimental]');
  await box.getByLabel('提示图片尺寸调整').selectOption('true');
  await box.getByText('保存',{exact:true}).click();
  await box.getByRole('status').filter({hasText:'已保存'}).waitFor();
  assert.equal(value,true);
  assert.equal(await box.getByLabel('提示图片尺寸调整').inputValue(),'true');
  await box.getByText(/当前已关闭/).waitFor();
  notify('configWarning',{summary:'test warning',details:'api_key=private'});
  notify('configWarning',{summary:'test warning',details:'api_key=private'});
  await page.click('[data-settings-page=diagnostics]');
  await box.getByText(/test warning/).waitFor();
  assert(!((await box.innerText()).includes('private')));
  await box.getByText('清空本页提示').click();
  await box.getByText('暂无提示').waitFor();
  notify('model/rerouted',{fromModel:'first',toModel:'second'});
  await box.getByText(/first → second/).waitFor();
  notify('warning',{message:'CLI fixture warning'});
  await box.getByText('工作站提示 · CLI fixture warning').waitFor();
  notify('warning',{message:'authorization: private'});
  await box.getByText('工作站提示 · 已隐藏可能含凭据的内容').waitFor();
  assert(!(await box.innerText()).includes('private'));
  await page.click('[data-settings-page=cloud-environments]');
  await box.getByText('未配置远程工作站').waitFor();
  assert.equal(await box.locator('a').getAttribute('rel'),'noopener noreferrer');
  await page.setViewportSize({width:375,height:750});
  await page.evaluate(()=>document.querySelector('[data-settings-page="experimental"]').click());
  await box.getByText(/当前已关闭/).waitFor();
  assert(await box.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
});
