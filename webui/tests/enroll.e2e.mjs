import { strict as assert } from 'node:assert';
import { chromium } from 'playwright';
import { launchOptions } from './browser-runtime.mjs';
import { readFile } from 'node:fs/promises';

const browser=await chromium.launch(launchOptions());
try{
  const page=await browser.newPage({viewport:{width:1360,height:800}});
  page.setDefaultTimeout(9000);
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  const profiles=[{id:'default',name:'默认账号',shared:true}];
  let job=null,create,signedIn=true,canceled=false;
  let delayedQuota;
  let health={reason:'backoff',count:3,last:Date.now(),good:0,stale:false};
  const base='http://localhost:8899';
  await page.route('**/*',async route=>{
    const req=route.request();
    const path=new URL(req.url()).pathname;
    const json=data=>route.fulfill({json:data});
    if(path==='/api/auth/status')return json({authenticated:true,multiAccount:true,passwordRequired:true});
    if(path==='/api/profiles')return json(profiles);
    if(path==='/api/provision'){
      if(req.method()==='POST'){
        const body=req.postDataJSON();
        assert.equal(req.headers()['x-cage-action'],'enroll');
        if(body.action==='start'){
          create=body;
          job={...body,jobId:'fixture-id',id:body.id||'example',port:body.port||3002,phase:'creating'};
        }else if(body.action==='cancel')job.phase='cancelled';
      }
      return json({limits:[3002,3020],nextPort:3002,standbyReady:profiles.length>1,job});
    }
    if(path.endsWith('/api/profile/notices'))return json({items:path.startsWith('/_profiles/default/')?[{text:'<b>维护·公告</b>',expiresAt:Date.now()+60000}]:[]});
    if(path.endsWith('/api/profile/login')){
      if(req.postDataJSON().action==='cancel'){
        assert.deepEqual(req.postDataJSON(),{action:'cancel',token:'local'});
        canceled=true;
        return json({status:'canceled'});
      }
      return json({url:'https://example.org/login',token:'local'});
    }
    if(path.endsWith('/api/profile/activity'))return json({connected:true,running:0,
      health:path.startsWith('/_profiles/default/')?health:null});
    if(path.endsWith('/api/config'))return json({home:'/tmp',defaultCwd:'/tmp'});
    if(path.endsWith('/api/account'))return json(!signedIn?{type:'unknown'}:{type:'chatgpt',displayName:'ChatGPT',planType:'plus'});
    if(path.endsWith('/api/rpc')&&req.postDataJSON().method==='account/rateLimits/read'){
      assert.equal(req.postDataJSON().params.includeUsageHistory,true);
      const weekly=path.startsWith('/_profiles/default/')?450:75;
      if(delayedQuota){
        if(weekly===450)return route.abort();
        if(path.startsWith('/_profiles/both/'))return json({type:'rpc/result',result:{rateLimits:{
          primary:{windowDurationMins:300,usedPercent:12},secondary:{windowDurationMins:10080,usedPercent:25}
        }}});
        await delayedQuota.promise;
      }
      return json({type:'rpc/result',result:{
        rateLimitResetCredits:{availableCount:weekly===75?1:0},rateLimits:{primary:{windowDurationMins:300,usedPercent:17}},
        cageUsageEstimate:{weekly,short:90,since:1797174000,percent:weekly/4.348,usd:weekly/4.348*0.2}
      }});
    }
    if(path.endsWith('/api/rpc'))return json({type:'rpc/result',result:{data:[]}});
    if(path.startsWith('/_profiles/'))return json({});
    if(!/^\/[a-z.0-9-]*$/.test(path))return route.fulfill({status:404});
    const file=path==='/'?'index.html':path.slice(1);
    const body=await readFile(new URL('../public/'+file,import.meta.url)).catch(()=>null);
    return route.fulfill({body:body||'',contentType:file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html'});
  });
  await page.goto(base);
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.locator('#switchAccount').waitFor();
  const pending=Promise.withResolvers();
  await page.route('**/api/profiles',async route=>{
    await pending.promise;
    return route.fulfill({json:profiles});
  },{times:1});
  await page.click('#switchAccount');
  const modal=page.locator('dialog.account-switcher');
  await modal.locator('.skeleton-cards').waitFor();
  const bounds=await modal.boundingBox();
  pending.resolve();
  await page.click('.enroll-add');
  const form=page.locator('.enroll-form');
  await form.locator('[name=name]').fill('工作');
  assert.deepEqual(await modal.boundingBox(),bounds);
  assert.match(await form.locator('[name=port]').getAttribute('placeholder'),/3002/);
  await form.locator('[type=submit]').click();
  await page.getByText('正在准备工作站和浏览器…').waitFor();
  assert.equal(create.port,null);
  assert.equal(create.shared,true);
  job.operationPending=true;
  job.reserved=true;
  job.expires=Date.now()/1000+800;
  await modal.getByText(/添加账号已排队/).waitFor();
  await modal.getByText(/本次添加截止时间/).waitFor();
  assert.equal(await modal.getByText('正在获取授权链接…').count(),0);
  assert(await modal.getByText('取消添加').isEnabled());
  job.operationPending=false;
  await modal.getByText('正在获取授权链接…').waitFor();
  job.phase='waiting';job.url='https://example.org/authorize';job.browser='https://localhost:3002/';
  await page.locator('.account-switcher header button').click();
  await page.click('#switchAccount');
  await page.click('.enroll-add');
  const link=page.getByLabel('授权链接',{exact:true});
  assert.equal(await link.inputValue(),job.url);
  assert.equal(await page.locator('.account-switcher a.cage-action').getAttribute('href'),job.browser);
  assert.equal(profiles.length,1);
  profiles.push({id:job.id,name:job.name,shared:true});
  job.phase='done';
  await page.locator('.account-switcher section').nth(1).filter({hasText:'工作'}).waitFor();
  assert.equal(await page.locator('.account-switcher section').count(),2);
  assert.equal(await page.locator('#activeAccount').textContent(),'默认账号');
  const total=modal.locator('.current summary').filter({hasText:'103.5% 折合 20.70 美元'});
  await total.click();
  await modal.locator('.current').getByText(/累计周额度 450.0%/).waitFor();
  await modal.locator('section:not(.current) summary').filter({hasText:'17.2% 折合 3.45 美元'}).waitFor();
  await total.click();
  await modal.locator('.current').getByText(/可用重置次数 0/).waitFor();
  await modal.getByText('工作站公告 <b>维护·公告</b>').waitFor();
  assert.equal(await modal.locator('.station-notices b,section:not(.current) .station-notices p').count(),0);
  const sort=modal.getByLabel('账号排序');
  const first=modal.locator('section').first();
  const hint=modal.locator('.sort-hint');
  assert.equal(await sort.inputValue(),'default');
  assert.equal(await hint.isVisible(),false);
  await sort.selectOption('available');
  assert.equal(await hint.isVisible(),true);
  await first.getByText(/可用重置次数 1/).waitFor();
  await modal.locator('header button').click();
  profiles.push({id:'both',name:'双额度',shared:true});
  delayedQuota=Promise.withResolvers();
  await page.click('#switchAccount');
  await modal.locator('.current').getByText('暂无额度数据').waitFor();
  await first.getByText(/每周剩余 75%/).waitFor();
  delayedQuota.resolve();
  await first.getByText(/可用重置次数 1/).waitFor();
  await modal.locator('section').nth(1).getByText(/双额度 共享工作区/).waitFor();
  profiles.pop();
  delayedQuota=null;
  assert.equal(await sort.inputValue(),'available');
  await sort.selectOption('default');
  await first.getByText(/默认账号 当前/).waitFor();
  await modal.locator('summary').filter({hasText:'17.2%'}).click();
  await modal.locator('section:not(.current)').getByText(/累计周额度 75.0%/).waitFor();
  await modal.getByText('政策提醒').click();
  await modal.getByText(/每天核对官方政策/).waitFor();
  await modal.getByText('WebUI 访问状态').click();
  await modal.getByText(/已配置 WebUI 密码或访问令牌/).waitFor();
  const marker=modal.locator('.current .account-health');
  await marker.getByText('疑似软封禁').waitFor();
  assert.deepEqual(await marker.locator('data').allTextContents(),['3','0']);
  assert.equal(await marker.locator('time').getAttribute('datetime'),new Date(health.last).toISOString());
  assert.equal(await marker.locator('time[data-i18n-ignore]').count(),1);
  assert.equal((await marker.innerText()).includes('·'),false);
  assert.equal(await modal.locator('section:not(.current) .account-health:visible').count(),0);
  const refresh=()=>page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  health={...health,good:1,stale:true};
  await refresh();
  await marker.getByText('疑似软封禁 恢复待确认').waitFor();
  assert.match(await marker.innerText(),/1\/2/);
  health=null;
  await refresh();
  await marker.waitFor({state:'hidden'});
  await page.click('.enroll-add');
  assert.equal(await form.locator('[type=submit]').innerText(),'获取授权链接');
  await form.locator('[name=name]').fill('测试');
  await form.locator('[name=id]').fill('test-two');
  await form.locator('[name=port]').fill('3010');
  assert.equal(await form.locator('[type=submit]').innerText(),'创建并获取授权链接');
  await form.locator('[name=shared]').uncheck();
  await form.locator('[type=submit]').click();
  await page.getByRole('button',{name:'取消添加'}).click();
  await form.waitFor();
  assert.equal(create.id,'test-two');
  assert.equal(create.port,3010);
  assert.equal(create.shared,false);
  assert.equal(profiles.length,2);
  await page.locator('.account-switcher header button').click();
  profiles.pop();signedIn=false;
  await page.click('#switchAccount');
  await page.locator('.enroll-add').waitFor();
  assert.equal(await page.locator('.account-switcher section').count(),1);
  await modal.getByText('登录 Codex').click();
  await modal.getByText('取消本次登录').click();
  await modal.getByText('登录 Codex').waitFor();
  assert(canceled);
  assert.deepEqual(errors,[]);
  console.log('PASS auto and manual ports, pending flow, auth completion, cancel');
}finally{await browser.close();}
