// Only for an isolated two-worker installation using the local fixture provider.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { launchOptions } from './browser-runtime.mjs';

if (process.env.CAGE_LOCAL_FIXTURE !== '1') throw Error('A local test provider is required');
const browser = await chromium.launch(launchOptions());
try {
  const page = await browser.newPage({locale:'zh-CN',viewport:{width:1360,height:820}});
  page.setDefaultTimeout(15000);
  const wait=async check=>{
    try{await page.waitForFunction(check)}
    catch(e){
      console.error('Failed condition',String(check),errors);
      if(process.env.CAGE_FIXTURE_DEBUG)console.error(await page.evaluate(()=>({
        transcript:document.getElementById('conversation')?.innerText?.slice(-300),
        dialogs:Array.from(document.querySelectorAll('dialog[open]'),d=>d.className),
        state:window.__codexWebuiDebug?.state.active?.status
      })));
      throw e;
    }
  };
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  await page.goto(process.env.CODEX_WEBUI_TEST_URL||'http://127.0.0.1:8899');
  await page.fill('#passwordInput',process.env.CAGE_TEST_PASSWORD);
  await page.click('#passwordLoginButton');
  await wait(()=>window.__codexWebuiDebug?.state.selectedModel);
  await page.click('#newTask',{button:'right'});
  const sample='shared-text-proof '+Date.now();
  await page.fill('#prompt',sample);
  await page.setInputFiles('#composerFileInput',{name:'check.txt',mimeType:'text/plain',buffer:Buffer.from('example')});
  await wait(()=>document.querySelector('#composerContextTray .attachment-card'));
  await page.click('#sendButton');
  await wait(()=>document.querySelector('#conversation .message-text')?.textContent.includes('history verified'));
  await wait(()=>!document.querySelector('#sendButton').dataset.turnId);
  await wait(()=>document.querySelector('#threadTitle').textContent==='Shared fixture title');
  await page.locator('.thread-item.active .thread-name').filter({hasText:'Shared fixture title'}).waitFor();
  console.log('PASS automatic title after the first message');
  async function verifyInjections(count){
    const prompts=page.locator('#conversation .user-turn');
    assert.equal(await prompts.count(),count);
    for(let i=0;i<count;i++){
      const record=prompts.nth(i).locator('.memory-injection');
      await record.locator('summary data[value="1"]').waitFor();
      await record.locator('summary').click();
      const value=record.locator('.memory-injection-body bdi');
      await value.waitFor();
      assert.equal(await value.textContent(),'Use metric units in fixture replies.');
      await record.locator('summary').click();
    }
  }
  await verifyInjections(1);
  async function verifyCommand(){
    if(!process.env.CAGE_TEST_COMMAND)return;
    const row=page.locator('#conversation .command-shell-command code').filter({hasText:process.env.CAGE_TEST_COMMAND});
    await row.waitFor({state:'attached'});
    assert.equal(await row.count(),1);
    const shell=row.locator('xpath=ancestor::div[contains(@class,"command-shell-body")]');
    assert((await shell.locator('pre').textContent()).includes(process.env.CAGE_TEST_COMMAND));
  }
  await verifyCommand();
  async function verifyWriter(index,owner){
    const link=page.getByRole('link',{name:'Writer file',exact:true}).nth(index);
    await link.click();
    await page.locator('#filePreviewContent pre').waitFor();
    assert.equal(await page.locator('#filePreviewContent pre').textContent(),owner);
    await page.keyboard.press('Escape');
  }
  const before=await page.evaluate(()=>window.__codexWebuiDebug.state.active.id);
  const address=()=>new URL(page.url()).searchParams;
  assert.equal(address().get('thread'),before);
  assert.equal(address().get('account'),'default');
  await page.evaluate(()=>{window.beforeSwitch=document});
  await page.click('#switchAccount');
  await page.getByRole('button',{name:'切换',exact:true}).click();
  await page.waitForURL(url=>url.searchParams.get('account')==='work'&&url.searchParams.get('thread')===before);
  await wait(()=>window.__codexWebuiDebug?.state.active?.cageDigest);
  assert(await page.evaluate(()=>window.beforeSwitch===document),'Shared switch reloaded the page');
  assert((await page.innerText('#conversation')).includes(sample));
  assert.equal(await page.evaluate(()=>window.__codexWebuiDebug.state.active.id),before);
  await verifyCommand();
  assert.equal(address().get('threadOwner'),'default');
  await verifyWriter(0,'default');
  await verifyInjections(1);
  const row=page.locator('.thread-item[data-id="'+before+'"]');
  const menu=page.locator('dialog.cage-menu[open]');
  const option=name=>menu.getByRole('button',{name,exact:true});
  const options=async()=>{await row.hover();await row.locator('.thread-options').click()};
  await row.locator('.thread-name').click({button:'right'});
  for(const label of ['会话分组','更换项目','重命名','在项目内置顶','会话消毒（完整导入）','从这里新开对话','归档']){
    await option(label).waitFor();
  }
  await option('在项目内置顶').click();
  await options();
  await option('取消置顶').click();
  await options();
  const unread=page.locator('.thread-item.thread-unread[data-id="'+before+'"]');
  if(await option('标为已读').count()){
    await option('标为已读').click();
    await unread.waitFor({state:'detached'});
    await options();
  }
  await option('标为未读').click();
  await unread.waitFor();
  await options();
  await option('标为已读').click();
  await unread.waitFor({state:'detached'});
  for(const action of ['从这里新开对话','会话消毒（完整导入）']){
    await options();
    if(action.includes('消毒'))page.once('dialog',d=>d.accept());
    await option(action).click();
    await page.waitForFunction(id=>{
      const t=window.__codexWebuiDebug.state.active;
      return t&&t.id!==id&&t.cageOwner==='default'&&t.cageDigest;
    },before);
    const copy=await page.evaluate(()=>window.__codexWebuiDebug.state.active.id);
    const copyRow=page.locator('.thread-item[data-id="'+copy+'"]');
    await copyRow.hover();
    page.once('dialog',d=>d.accept());
    await copyRow.locator('.thread-delete:not(.thread-options)').click();
    await copyRow.waitFor({state:'detached'});
    await row.locator('.thread-name').click();
    await wait(()=>window.__codexWebuiDebug.state.active?.cageDigest);
  }
  console.log('PASS shared receipts, fork, import and deletion of isolated copies');
  await options();
  const renamed='shared renamed '+Date.now();
  page.once('dialog',d=>d.accept(renamed));
  await option('重命名').click();
  await row.getByText(renamed,{exact:true}).waitFor();
  await options();
  await option('归档').click();
  await row.waitFor({state:'detached'});
  await page.getByRole('button',{name:'已归档的会话',exact:true}).click();
  await option('恢复 '+renamed).click();
  await row.locator('.thread-name').click();
  await wait(()=>window.__codexWebuiDebug.state.active?.cageDigest);
  console.log('PASS shared menu, pin, rename, archive and restore on the owning worker');
  page.once('dialog',d=>d.accept());
  await page.getByRole('button',{name:'附加 check.txt'}).click();
  await wait(()=>document.querySelector('#composerContextTray .attachment-card'));
  assert.equal(await page.inputValue('#prompt'),'');
  const draft='second question';
  await page.fill('#prompt',draft);
  page.on('dialog',d=>{errors.push(d.message());void d.dismiss();});
  await page.click('#sendButton');
  await wait(()=>document.querySelectorAll('#conversation .message-text').length>=2);
  await page.reload();
  await wait(()=>window.__codexWebuiDebug?.state.active?.turns?.length&&
    !document.querySelector('.history-preview')&&document.querySelectorAll('#conversation .message-text').length>=2);
  assert.equal(await page.evaluate(()=>window.__codexWebuiDebug.state.active.cageRoot),before);
  assert.equal(address().get('thread'),before);
  assert.equal(address().get('threadOwner'),null);
  await verifyCommand();
  const text=await page.innerText('#conversation');
  assert(text.includes(sample)&&text.includes('second question'));
  await verifyInjections(2);
  await page.evaluate(()=>{window.beforeSwitch=document});
  await page.click('#switchAccount');
  await page.getByRole('button',{name:'切换',exact:true}).click();
  await page.waitForURL(url=>url.searchParams.get('account')==='default'&&url.searchParams.get('thread')===before);
  await wait(()=>window.__codexWebuiDebug?.state.active?.cageDigest);
  assert(await page.evaluate(()=>window.beforeSwitch===document),'Shared return reloaded the page');
  await verifyWriter(0,'default');
  await verifyWriter(1,'work');
  console.log('PASS identical /tmp paths read from the original workers after handoff');
  await page.fill('#prompt','reply from first account');
  await page.click('#sendButton');
  await wait(()=>document.querySelectorAll('#conversation .message-text').length>=3);
  assert.equal(await page.evaluate(()=>window.__codexWebuiDebug.state.active.cageRoot),before);
  await verifyCommand();
  await wait(()=>!document.querySelector('#sendButton').dataset.turnId);
  const writer=await page.evaluate(()=>window.__codexWebuiDebug.state.active.id);
  const identity=()=>page.evaluate(()=>{
    const {active,threads}=window.__codexWebuiDebug.state;
    return {id:active.id,root:active.cageRoot,url:location.href,title:document.querySelector('#threadTitle').textContent,
      project:active.cwd,ids:threads.map(t=>t.cageRoot||t.id).sort()};
  });
  const original=await identity();
  const latest=page.locator('.user-turn').filter({hasText:'reply from first account'}).last();
  await latest.hover();
  await latest.locator('.user-edit').click();
  await latest.locator('textarea').fill('continue after editing');
  await latest.locator('.user-edit-save').click();
  await wait(()=>!document.querySelector('.user-message-edit')&&
    document.querySelector('#conversation').innerText.includes('continue after editing')&&
    document.querySelectorAll('#conversation .message-text').length>=3);
  assert.deepEqual(await identity(),original);
  await page.reload();
  await wait(()=>window.__codexWebuiDebug?.state.active?.turns?.length&&
    !document.querySelector('.history-preview')&&document.querySelectorAll('#conversation .message-text').length>=3);
  await page.locator('.thread-item[data-id="'+writer+'"]').waitFor();
  assert.deepEqual(await identity(),original);
  const edited=await page.innerText('#conversation');
  assert(edited.includes(sample)&&edited.includes('second question')&&edited.includes('continue after editing'));
  assert(!edited.includes('reply from first account'));
  await verifyInjections(3);
  console.log('PASS native memory receipts under each prompt across handoffs, resend and reload');
  assert.equal(address().get('thread'),before);
  console.log('PASS editing after handoff preserves the conversation, URL, title and sidebar after reload');
  const current=page.locator('.thread-item[data-id="'+writer+'"]');
  await current.hover();
  await current.locator('.thread-options').click();
  await option('按功能提取会话').click();
  await menu.locator('input[type=text]').fill('second question, continue after editing');
  await wait(()=>document.querySelectorAll('.extract-dialog input:checked').length===4);
  await option('创建新会话').click();
  await page.waitForFunction(writer=>window.__codexWebuiDebug.state.active?.id!==writer,writer);
  await wait(()=>document.querySelectorAll('#conversation .message-text').length===2);
  const extracted=await page.innerText('#conversation');
  assert(extracted.includes('second question')&&extracted.includes('continue after editing')&&!extracted.includes(sample));
  assert.notEqual(address().get('thread'),before);
  assert.equal(await page.locator('.thread-item[data-id="'+writer+'"]').count(),1);
  console.log('PASS extract older and latest writers into an independent conversation');
  assert.deepEqual(errors,[]);
  console.log('PASS: shared view, stable conversation, target send, persisted history');
} finally { await browser.close(); }
