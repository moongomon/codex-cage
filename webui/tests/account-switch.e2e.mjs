// Run against a disposable two-profile deployment, never a personal workspace.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { launchOptions } from './browser-runtime.mjs';

const base = process.env.CODEX_WEBUI_TEST_URL || 'http://127.0.0.1:8899';
const browser = await chromium.launch(launchOptions());
try {
  const page = await browser.newPage({viewport:{width:1350,height:800}});
  page.setDefaultTimeout(12000);
  const errors = [], requests = [];
  page.on('pageerror',e=>{errors.push(e.message);console.error(e.message)});
  page.on('request',request=>requests.push(new URL(request.url()).pathname));
  // Supply display data only; actual routing, authentication, WS and CLI are live.
  await page.route('**/_profiles/*/api/account*',route=>route.fulfill({
    json:{type:'apiKey',displayName:'Fixture',planType:null,initials:'F'},
  }));
  await page.goto(base);
  await page.fill('#passwordInput',process.env.CAGE_TEST_PASSWORD);
  await page.click('#passwordLoginButton');
  await page.waitForFunction(()=>window.__codexWebuiDebug?.state.connected);
  const workspace=()=>page.evaluate(()=>window.__codexWebuiDebug.state.config.browserUrl);
  const first=await workspace();
  const change=async()=>{await page.click('#switchAccount');await page.locator('.account-switcher[open]').waitFor()};
  await change();
  await page.locator('.account-switcher section:not(.current) button').first().click();
  await page.waitForURL('**/?account=work');
  await page.waitForFunction(()=>window.__codexWebuiDebug?.state.connected);
  assert.notEqual(await workspace(),first);
  await page.reload();
  await page.waitForFunction(()=>window.__codexWebuiDebug?.state.connected);
  assert.match(page.url(),/account=work/);
  await page.evaluate(()=>{
    const api=window.__codexWebuiDebug;
    api.state.active={id:'sample',cwd:'/workspace',turns:[]};
    api.syncTurnSnapshot({id:'t',status:'completed',items:[{type:'userMessage',id:'u',content:[{type:'text',text:'sample message'}]}]});
  });
  await change();
  await page.getByRole('button',{name:'交接当前对话'}).click();
  assert.match(await page.locator('.account-switcher textarea').inputValue(),/sample message/);
  await page.locator('.account-switcher textarea').fill('approved text only');
  await page.getByRole('button',{name:'确认并放入草稿'}).click();
  await page.waitForURL('**/?account=default');
  await page.waitForFunction(()=>document.querySelector('#prompt').value==='approved text only');
  assert.equal(await page.evaluate(()=>window.__codexWebuiDebug.state.active),null);
  assert.equal(await workspace(),first);
  assert(!requests.some(path=>/^\/api\/(config|rpc|files|account|events)/.test(path)));
  assert.deepEqual(errors,[]);
  console.log('PASS: login, switch, reload, reviewed draft and scoped requests');
} finally { await browser.close(); }
