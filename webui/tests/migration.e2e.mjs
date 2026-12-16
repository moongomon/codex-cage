import {expectRequests} from './fixture-outcomes.mjs';
import assert from 'node:assert/strict';
import {workbench} from './offline-workbench.mjs';
import {readFile} from 'node:fs/promises';
let publish,consent=false;
await workbench({handle(method,p){
  if(method==='host/migration'){
    if(p.action==='preview')return {rows:[{name:'Session sample',project:'/workspace',key:'one',type:'SESSIONS'},{name:'Skill',key:'two',type:'SKILLS'}],skipped:2};
    publish('host/migration',{key:'early',done:true,rows:[{type:'SESSIONS',ok:1,failed:0}]});
    return {key:'early'};
  }
}},async({page,command,calls,notify})=>{
  publish=notify;
  page.on('dialog',d=>consent?d.accept():d.dismiss());
  await command('import');
  const dialog=page.getByRole('dialog',{name:'导入 Claude Code'});
  assert.equal(calls.filter(c=>c.method==='host/migration').length,0);
  await dialog.getByLabel('包含用户目录和会话历史').check();
  await dialog.getByText('检测可导入内容').click();
  await dialog.getByLabel('选择 Session sample').check();
  await dialog.getByText('导入选中内容').click();
  assert.equal(calls.filter(c=>c.method==='host/migration').length,1);
  consent=true;await dialog.getByText('导入选中内容').click();
  await dialog.getByText('导入完成').waitFor();
  expectRequests(calls,'host/migration',[{action:'preview',includeHome:true},{action:'import',keys:['one'],confirmed:true}]);
  await page.keyboard.press('Escape');
  await command('feedback');
  const box=page.getByRole('dialog',{name:'本地问题反馈'});
  await box.getByLabel('复现步骤').fill('step 1\npassword=do-not-share\n/home/test/me');
  const download=page.waitForEvent('download');
  await box.getByText('下载 JSON').click();
  const text=await readFile(await (await download).path(),'utf8');
  assert.match(text,/step 1/);assert.doesNotMatch(text,/do-not-share|home\/test/);
  assert(!JSON.stringify(calls).includes('do-not-share'));
  await page.keyboard.press('Escape');
  await command('diagnostics');
  await page.getByText('导出诊断报告').click();
  const preview=page.getByRole('dialog',{name:'诊断报告'}).locator('pre');
  assert.equal(JSON.parse(await preview.textContent()).connected,true);
});
