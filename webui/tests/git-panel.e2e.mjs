import {ExpectedRejection,expectRequests} from './fixture-outcomes.mjs';
import {withPanel} from './panel-fixture.mjs';
import assert from 'node:assert/strict';
import {artifact} from './browser-runtime.mjs';

let staged=false,commit=null;
const patch='@@ -1 +1 @@\n-old\n+new';
await withPanel((method,p,thread,send)=>{
  if(method==='host/project'){
    if(p.action==='overview')return {root:'/workspace/demo',branch:'feature',files:commit?[]:[staged?'M  README.md':' M README.md'],refs:['refs/heads/main','refs/heads/feature'],identities:['dev'],stashes:[],conflicts:[],history:[...(commit?[commit]:[]),{sha:'a'.repeat(40),title:'示例提交',author:'dev',time:1760000000}],trees:[{path:'/workspace/demo',branch:'feature'}],scripts:['test'],remote:{provider:'github',web:'https://github.com/example/demo'}};
    if(p.action==='commit'){
      assert.equal(staged,true);
      commit={sha:'b'.repeat(40),title:p.message,author:'dev',time:1760000001};
      staged=false;
    }
    if(p.action==='stage')staged=true;
    if(p.action==='diff')return {patch,hunks:[patch],revision:'v1'};
    if(p.action==='stagedPatch'||p.action==='commitDiff'||p.action==='compare')return {patch};
    if(p.action==='pulls')return {pulls:[{number:12,state:'OPEN',title:'Update docs'}]};
    return {};
  }
  if(method==='thread/start')return {thread:{id:'ai'}};
  if(method==='turn/start'){
    send('item/completed',{threadId:'ai',item:{type:'agentMessage',text:'docs: update README'}});
    send('turn/completed',{threadId:'ai',turn:{status:'completed',id:'t'}});
    return {turn:{id:'t'}};
  }
  if(method==='review/start')return {reviewThreadId:'one'};
},async(page,calls)=>{
  page.on('dialog',d=>d.accept(d.type()==='prompt'?'请核对这一行':undefined));
  await page.click('#toggleSidePanel');
  await page.click('[data-side-panel-action=git]');
  const panel=page.locator('#gitPanel');
  const click=name=>panel.getByRole('button',{name,exact:true}).click();
  await panel.locator('.git-path').click();
  await panel.locator('.plus button').click();
  assert.match(await page.inputValue('#prompt'),/新行 1/);
  await click('暂存');
  await click('AI 生成说明');
  await page.waitForFunction(()=>document.querySelector('#gitPanel textarea')?.value==='docs: update README');
  await panel.screenshot({path:artifact('git-changes.png')});
  await click('提交暂存区');
  await click('历史');
  expectRequests(calls,'host/project',[{cwd:'/workspace/demo',message:'docs: update README'}],'commit');
  await panel.getByText(/docs: update README/).first().waitFor();
  await click('比较至 HEAD');
  await panel.getByText('+new').waitFor();
  await panel.getByText(/示例提交/).click();
  await click('审查提交');
  await click('审查');
  await click('审查未提交的修改');
  await click('工作树');
  await panel.locator('summary').click();
  await click('test');
  assert.match(await page.inputValue('#prompt'),/运行脚本 test/);
  await click('PR');await click('读取 PR 状态');
  await panel.getByText(/Update docs/).waitFor();
  expectRequests(calls,'review/start',[
    {threadId:'one',delivery:'inline',target:{type:'commit',sha:'a'.repeat(40),title:null}},
    {threadId:'one',delivery:'inline',target:{type:'uncommittedChanges'}}
  ]);
  console.log('Git panel passed');
});

await withPanel((method,p,thread)=>{
  thread.cwd='/home/dev';
  if(method!=='host/project')return;
  if(p.action==='repositories')return {root:'/workspace',paths:['/workspace/demo','/workspace/other']};
  if(p.cwd==='/home/dev')throw new ExpectedRejection('outside allowed roots');
  if(p.action==='status')return {branch:'main',files:[],worktrees:p.cwd+' [main]'};
  if(p.action==='overview')return {root:p.cwd,branch:'main',files:[],refs:[],conflicts:[],history:[],trees:[],stashes:[],identities:[]};
},async(page,calls)=>{
  await page.click('#accountButton');
  await page.click('[data-settings-page=git-settings]');
  const settings=page.locator('#settingsPlaceholderRows');
  await settings.getByRole('button',{name:'/workspace/demo'}).click();
  await settings.getByText('/workspace/demo main').waitFor();
  await settings.getByLabel('新分支前缀',{exact:true}).fill('feature/');
  await settings.getByText('保存前缀').click();
  await page.click('[data-settings-page=worktrees]');
  await settings.getByText('/workspace/demo [main]').waitFor();
  assert.equal(await settings.getByLabel('工作树新分支前缀').inputValue(),'');
  await settings.getByLabel('工作树新分支前缀').fill('tree/');
  await settings.getByText('保存前缀').click();
  await settings.getByText('切换仓库').click();
  await settings.getByRole('button',{name:'/workspace/other'}).click();
  await settings.getByText('/workspace/other [main]').waitFor();
  assert.equal(await settings.getByLabel('工作树新分支前缀').inputValue(),'');
  await page.keyboard.press('Escape');
  await page.click('#toggleSidePanel');
  await page.click('[data-side-panel-action=git]');
  await page.locator('#gitPanel').getByText('/workspace/other',{exact:true}).waitFor();
  assert.ok(!calls.some(c=>c.method==='host/thread/project'));
  console.log('PASS Git and worktree selection from a non-project chat');
});
