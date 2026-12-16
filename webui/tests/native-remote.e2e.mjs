import {expectRequests} from './fixture-outcomes.mjs';
import {workbench} from './offline-workbench.mjs';
import assert from 'node:assert/strict';
let state='disabled',ready=false,revoked=false,accept=false;
await workbench({handle(method,p){
  if(method!=='host/remote')return;
  if(p.action==='targets')return {rows:[{id:'work',cwd:'/work'}]};
  if(p.action==='inspect')return {status:ready?'ready':'unknown'};
  if(p.action==='connect'){ready=true;return {}}
  if(p.action==='enable')state='connected';
  if(p.action==='disable')state='disabled';
  if(p.action==='pair')return {key:'key',code:'123456',expiresAt:Date.now()+30000};
  if(p.action==='check')return {claimed:true};
  if(p.action==='clients')return {rows:revoked?[]:[{key:'row',name:'Fixture device'}]};
  if(p.action==='revoke'){revoked=true;return {}}
  return {status:state,environmentId:state==='connected'?'env':null};
}},async({page,command,calls,notify})=>{
  page.on('dialog',d=>accept?d.accept():d.dismiss());
  await command('remote');
  const box=page.getByRole('dialog',{name:'远程连接'});
  const click=name=>box.getByRole('button',{name,exact:true}).click();
  await click('检查状态');await click('连接环境');assert.equal(ready,false);
  accept=true;await click('连接环境');await box.getByText('就绪',{exact:true}).waitFor();
  await click('附加到当前回合');await box.getByText(/请选择本工作站/).waitFor();
  assert(!calls.some(c=>c.params?.action==='attach'));
  await click('临时开启');await click('生成配对码');await box.getByText('123456').waitFor();
  await click('检查配对状态');await box.getByText('配对已完成').waitFor();
  await click('查看客户端');await click('撤销');await box.getByText('暂无客户端').waitFor();
  expectRequests(calls,'host/remote',[{environmentId:'work',confirmed:true}],'connect');
  expectRequests(calls,'host/remote',[{environmentId:'env',key:'key'}],'check');
  expectRequests(calls,'host/remote',[{environmentId:'env',key:'row',confirmed:true}],'revoke');
  await click('生成配对码');await box.getByText('123456').waitFor();
  notify('remoteControl/status/changed',{status:'disabled',environmentId:null});
  await box.getByText('临时开启').waitFor();
  assert.equal(await box.getByText('123456').count(),0);
  assert(!await page.evaluate(()=>JSON.stringify(localStorage).includes('123456')));
});
