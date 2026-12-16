import {expectRequests} from './fixture-outcomes.mjs';
import {workbench} from './offline-workbench.mjs';
import assert from 'node:assert/strict';
const thread={id:'one',name:'Demo',cwd:'/workspace',status:{type:'idle'},turns:[]};
let queue=[],accepted=false;
await workbench({thread,handle(method,p){
  if(method==='thread/queue/list')return {data:queue};
  if(method==='host/nativeQueue'){
    if(p.action==='add'){queue=[{id:'demo',input:[{type:'text',text:p.text}]}];return {id:'demo'}}
    if(p.action==='start'){queue=[];return {turnId:'t'}}
  }
  if(method==='host/nativeProjects')return {data:[{id:'project',name:'My project'}]};
  if(method==='thread/metadata/update')return {thread:{...thread,gitInfo:p.gitInfo,projectId:p.projectId}};
}},async({page,command,calls,notify})=>{
  page.on('dialog',d=>accepted?d.accept():d.dismiss());
  const dialog=page.locator('dialog.item-reader[open]');
  const click=name=>dialog.getByText(name,{exact:true}).click();
  await command('queue');await click('添加原生消息');
  await dialog.getByLabel('原生待发文本').fill('sample message');
  await click('确认入队');
  assert(!calls.some(c=>c.method==='host/nativeQueue'));
  accepted=true;await click('确认入队');await dialog.locator('summary').filter({hasText:'sample message'}).click();
  notify('thread/queue/changed',{threadId:'one'});await dialog.getByText(/原生队列已变化/).waitFor();
  await click('启动此条');await dialog.getByText('已启动回合').waitFor();
  expectRequests(calls,'host/nativeQueue',[
    {threadId:'one',action:'add',text:'sample message'},
    {threadId:'one',action:'start',queuedSubmissionId:'demo',confirmed:true}
  ]);
  assert.deepEqual(queue,[]);
  await page.keyboard.press('Escape');
  await command('metadata');await click('修改 Git 记录');
  await dialog.getByLabel('记录字段').selectOption('sha');await dialog.getByLabel('记录值').fill('a'.repeat(40));
  await click('更新记录');await click('原生项目关联');await click('列出已有项目');
  await dialog.getByLabel('原生项目',{exact:true}).selectOption('project');await click('更新项目关联');
  await dialog.getByText('已刷新').waitFor();
  expectRequests(calls,'thread/metadata/update',[
    {threadId:'one',gitInfo:{sha:'a'.repeat(40)}},{threadId:'one',projectId:'project'}]);
});
