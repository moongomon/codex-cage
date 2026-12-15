// Only for an isolated two-worker installation using the local fixture provider.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { launchOptions } from './browser-runtime.mjs';

if (process.env.CAGE_LOCAL_FIXTURE !== '1') throw Error('A local test provider is required');
const browser = await chromium.launch(launchOptions());
try {
  const page = await browser.newPage({viewport:{width:1360,height:820}});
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
  await page.click('#newTask');
  const sample='shared-text-proof '+Date.now();
  await page.fill('#prompt',sample);
  await page.setInputFiles('#composerFileInput',{name:'check.txt',mimeType:'text/plain',buffer:Buffer.from('example')});
  await wait(()=>document.querySelector('#composerContextTray .attachment-card'));
  await page.click('#sendButton');
  await wait(()=>document.querySelector('#conversation .message-text')?.textContent.includes('history verified'));
  await wait(()=>!document.querySelector('#sendButton').dataset.turnId);
  async function verifyCommand(){
    if(!process.env.CAGE_TEST_COMMAND)return;
    const row=page.locator('#conversation .command-shell-command code').filter({hasText:process.env.CAGE_TEST_COMMAND});
    await row.waitFor({state:'attached'});
    assert.equal(await row.count(),1);
    const shell=row.locator('xpath=ancestor::div[contains(@class,"command-shell-body")]');
    assert((await shell.locator('pre').textContent()).includes(process.env.CAGE_TEST_COMMAND));
  }
  await verifyCommand();
  const before=await page.evaluate(()=>window.__codexWebuiDebug.state.active.id);
  await page.click('#switchAccount');
  await page.getByRole('button',{name:'切换'}).click();
  await page.waitForURL('**/?account=work');
  await wait(()=>window.__codexWebuiDebug?.state.active?.cageDigest);
  assert((await page.innerText('#conversation')).includes(sample));
  assert.equal(await page.evaluate(()=>window.__codexWebuiDebug.state.active.id),before);
  await verifyCommand();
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
  await wait(()=>document.querySelectorAll('#conversation .message-text').length>=2);
  assert.equal(await page.evaluate(()=>window.__codexWebuiDebug.state.active.cageRoot),before);
  await verifyCommand();
  const text=await page.innerText('#conversation');
  assert(text.includes(sample)&&text.includes('second question'));
  await page.click('#switchAccount');
  await page.getByRole('button',{name:'切换'}).click();
  await page.waitForURL('**/?account=default');
  await wait(()=>window.__codexWebuiDebug?.state.active?.cageDigest);
  await page.fill('#prompt','reply from first account');
  await page.click('#sendButton');
  await wait(()=>document.querySelectorAll('#conversation .message-text').length>=3);
  assert.equal(await page.evaluate(()=>window.__codexWebuiDebug.state.active.cageRoot),before);
  await verifyCommand();
  assert.deepEqual(errors,[]);
  console.log('PASS: shared view, stable conversation, target send, persisted history');
} finally { await browser.close(); }
