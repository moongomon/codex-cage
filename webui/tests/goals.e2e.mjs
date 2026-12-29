import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {launchOptions} from './browser-runtime.mjs';

const browser=await chromium.launch(launchOptions());
try{
  const page=await browser.newPage();
  page.setDefaultTimeout(7000);
  const errors=[],writes=[];
  page.on('pageerror',e=>errors.push(e.message));
  const thread={id:'one',cwd:'/workspace',name:'Goal test',status:{type:'notLoaded'},turns:[]};
  let goal=null,rejectNext=false;
  const firstRead=Promise.withResolvers();
  await page.addInitScript(()=>{
    if(window===window.top)localStorage.setItem('codex-webui-locale','zh-CN');
    if(window===window.top)localStorage.setItem('codex-webui-active-thread','one');
  });
  await page.routeWebSocket('**/ws',ws=>{
    ws.onMessage(async raw=>{
      const {id,method,params}=JSON.parse(raw);
      let result={data:[]};
      if(method==='thread/list')result={data:[thread]};
      if(method==='thread/read')result={thread};
      if(method==='host/queue')result={items:[]};
      if(method==='thread/goal/get'){await firstRead.promise;result={goal,cageLimitsSupported:true}}
      if(method==='thread/goal/set'&&rejectNext){
        rejectNext=false;
        ws.send(JSON.stringify({type:'rpc/error',id,error:'测试保存失败'}));
        return;
      }
      if(method==='thread/goal/set'){
        writes.push(params);
        goal={timeUsedSeconds:125,tokensUsed:23,...goal,...params};
        if(params.cageLimits)goal.cageLimits={...params.cageLimits,usedMs:0,usedTurns:0};
        result={goal};
      }
      if(method==='thread/goal/clear'){writes.push(params);goal=null;result={cleared:true}}
      if(method==='turn/start')errors.push('Unexpected message');
      ws.send(JSON.stringify({type:'rpc/result',id,result}));
    });
    ws.send(JSON.stringify({type:'bridge/status',status:'connected'}));
  });
  await page.route('**/*',async route=>{
    const path=new URL(route.request().url()).pathname;
    if(path==='/api/auth/status')return route.fulfill({json:{authenticated:true}});
    if(path==='/api/config')return route.fulfill({json:{home:'/home/dev',defaultCwd:'/workspace'}});
    if(path.startsWith('/api/'))return route.fulfill({json:{}});
    if(!/^\/[a-z.0-9-]*$/.test(path))return route.fulfill({status:404});
    const file=path==='/'?'index.html':path.slice(1);
    const body=await readFile(new URL('../public/'+file,import.meta.url)).catch(()=>null);
    return route.fulfill({body:body||'',contentType:file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html'});
  });
  await page.goto('http://cage-fixture.test/');
  const goalButton=page.locator('.top-actions').getByRole('button',{name:'目标',exact:true});
  await goalButton.locator('svg').waitFor();
  await page.emulateMedia({reducedMotion:'reduce'});
  await goalButton.click();
  const modal=page.locator('#goalDialog');
  await modal.locator('.skeleton').waitFor();
  assert.ok(await modal.locator('[type=submit]').isDisabled());
  const bounds=await modal.boundingBox();
  firstRead.resolve();
  await modal.locator('textarea').waitFor();
  assert.deepEqual(await modal.boundingBox(),bounds);
  assert.equal(await modal.locator('.skeleton').count(),0);
  await page.locator('#goalDialog [data-close]').click();
  await page.fill('#prompt','/goal 完成自动化测试');
  await page.press('#prompt','Enter');
  const form=page.locator('#goalDialog');
  await form.waitFor();
  assert.equal(await form.locator('textarea').inputValue(),'完成自动化测试');
  await form.locator('[data-close]').click();
  assert.equal(await page.inputValue('#prompt'),'/goal 完成自动化测试');
  await page.press('#prompt','Enter');
  await form.locator('input[name=budget]').fill('500');
  await form.locator('[name=turns]').fill('257');
  await form.locator('[type=submit]').click();
  assert.equal(writes.length,0);
  await form.locator('[name=turns]').fill('2');
  await form.locator('[name=minutes]').fill('1');
  rejectNext=true;
  await form.locator('[type=submit]').click();
  await form.locator('[role=status]').filter({hasText:'测试保存失败'}).waitFor();
  assert.equal(await page.inputValue('#prompt'),'/goal 完成自动化测试');
  await form.locator('[type=submit]').click();
  const bar=page.locator('#goalSummary');
  await bar.waitFor();
  assert.equal(await page.inputValue('#prompt'),'');
  await page.fill('#prompt','这是一条未发送的草稿');
  assert.match(await bar.textContent(),/进行中.*2 分 5 秒.*23 \/ 500/);
  await bar.click();
  assert.deepEqual(writes[0].cageLimits,{minutes:1,turns:2});
  assert.equal(await form.locator('[name=turns]').inputValue(),'2');
  assert.deepEqual((await form.locator('[role=status] data').allTextContents()).slice(-4),['0','60','0','2']);
  await form.locator('[data-toggle]').click();
  await bar.filter({hasText:'已暂停'}).waitFor();
  assert.equal(await page.inputValue('#prompt'),'这是一条未发送的草稿');
  await page.reload();
  await bar.filter({hasText:'已暂停'}).waitFor();
  await bar.click();
  await form.locator('textarea').fill('更新验收条件');
  goal={...goal,tokenBudget:700,objective:'后台更新'};
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await page.waitForFunction(()=>document.querySelector('#goalDialog input').value==='700');
  assert.equal(await form.locator('textarea').inputValue(),'更新验收条件');
  await form.locator('[type=submit]').click();
  await bar.filter({hasText:'更新验收条件'}).waitFor();
  await bar.click();
  await form.locator('[data-toggle]').click();
  await bar.filter({hasText:'进行中'}).waitFor();
  await bar.click();
  page.once('dialog',d=>d.accept());
  await form.locator('[data-clear]').click();
  await bar.waitFor({state:'hidden'});
  assert.equal(await page.inputValue('#prompt'),'这是一条未发送的草稿');
  await page.fill('#prompt','/go');
  await page.press('#prompt','Enter');
  await form.waitFor();
  assert.equal(await form.locator('textarea').inputValue(),'');
  await form.locator('[data-close]').click();
  assert.equal(writes.length,5);
  assert.ok(writes.every(p=>p.threadId==='one'&&p.origin==='user'));
  assert.deepEqual(errors,[]);
  console.log('PASS goal creation, pause, reload, edit, resume and clear');
}finally{await browser.close()}
