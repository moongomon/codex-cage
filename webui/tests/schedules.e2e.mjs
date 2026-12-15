import {withPanel} from './panel-fixture.mjs';
import assert from 'node:assert/strict';

let offline=false;
const job={id:'fixture',cwd:'/workspace/demo',text:'示例',time:'09:00',enabled:true,runs:[{id:'r1',day:'Monday',status:'failed',error:'模拟错误',unread:true}]};
await withPanel((method,p)=>{
  if(method==='host/schedules'){
    if(offline)throw Error('模拟断线');
    if(p.action==='read')job.runs[0].unread=false;
    return {jobs:[job],zone:'UTC'};
  }
},async(page,calls)=>{
  page.on('dialog',d=>d.accept());
  await page.fill('#prompt','从草稿生成');
  await page.click('#accountButton');await page.click('[data-settings-page="schedules"]');
  const root=page.locator('.extension-list');
  await root.getByText('模拟错误').waitFor();
  const unread=root.locator('small.status-dot');
  assert.ok(await unread.evaluate(el=>el.clientWidth>50&&el.scrollHeight<=el.clientHeight+1));
  await root.getByText('标记已读').click();
  await root.getByText(/收件箱 0/).waitFor();
  await root.locator('summary').first().click();
  await root.getByText('从当前对话填入').click();
  assert.equal(await root.locator('textarea').inputValue(),'从草稿生成');
  await root.locator('[aria-label="执行频率"]').selectOption('weekly');
  await root.locator('[aria-label="星期"]').selectOption('4');
  await root.locator('[aria-label="任务模型"]').selectOption('model');
  await root.locator('[type=checkbox]').check();
  offline=true;
  await root.getByText('刷新',{exact:true}).click();
  await root.locator('[data-state=stale]').waitFor();
  assert.ok(await root.getByText(/收件箱 0/).isVisible());
  offline=false;
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await root.locator('[data-state=ready]').waitFor({state:'attached'});
  assert.equal(await root.locator('textarea').inputValue(),'从草稿生成');
  assert.equal(await root.locator('[aria-label="星期"]').inputValue(),'4');
  await root.getByText('创建任务',{exact:true}).click();
  await root.getByText('任务已创建').waitFor();
  const add=calls.find(c=>c.params.action==='add').params;
  assert.deepEqual([add.model,add.frequency,add.weekday,add.worktree],['model','weekly',4,true]);
  await root.getByText(/每天.*示例/).click();
  await root.getByText('立即执行').click();
  await page.waitForTimeout(100);assert(calls.some(c=>c.params.action==='run'));
  console.log('Schedule forms and inbox passed');
});
