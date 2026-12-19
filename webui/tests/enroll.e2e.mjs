import { strict as assert } from 'node:assert';
import { chromium } from 'playwright';
import { launchOptions } from './browser-runtime.mjs';
import { readFile } from 'node:fs/promises';

const browser=await chromium.launch(launchOptions());
try{
  const page=await browser.newPage({locale:'zh-CN',viewport:{width:1360,height:800}});
  page.setDefaultTimeout(9000);
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  const profiles=[{id:'default',name:'Switch',shared:true,browserPort:3001}];
  let job=null,create,signedIn=true,canceled=false;
  let delayedQuota,delayedPoll,loginStarts=0;
  const actions=[];
  async function pausePoll(){
    delayedPoll=Promise.withResolvers();
    await page.waitForRequest(req=>req.url().endsWith('/api/provision')&&req.method()==='GET');
    return ()=>{
      delayedPoll.resolve();
      delayedPoll=null;
    };
  }
  const browserVisits=[];
  await page.context().route('https://localhost:3002/**',route=>{
    browserVisits.push(route.request().url());
    return route.fulfill({contentType:'text/html; charset=utf-8',body:'<p>工作站浏览器</p>'});
  });
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'clipboard',{value:{
      async writeText(value){
        if(!window.allowCopy)throw Error('clipboard unavailable');
        window.copied=value;
      }
    }});
  });
  const notify=(method,params={})=>page.evaluate(([method,params])=>window.__codexWebuiDebug.notify(method,params),[method,params]);
  let health={reason:'backoff',count:3,last:Date.now(),good:0,stale:false};
  const base='http://localhost:8899';
  await page.route('**/*',async route=>{
    const req=route.request();
    if(req.url()==='https://localhost:3001/'){
      browserVisits.push(req.url());
      return route.fulfill({contentType:'text/html; charset=utf-8',body:'<p>当前账号浏览器</p>'});
    }
    const path=new URL(req.url()).pathname;
    const json=data=>route.fulfill({json:data});
    if(path==='/api/auth/status')return json({authenticated:true,multiAccount:true,passwordRequired:true});
    if(path==='/api/profiles')return json(profiles);
    if(path==='/api/provision'){
      if(req.method()==='GET'&&delayedPoll)await delayedPoll.promise;
      if(req.method()==='POST'){
        const body=req.postDataJSON();
        assert.equal(req.headers()['x-cage-action'],'enroll');
        actions.push(body.action);
        if(body.action==='start'){
          create=body;
          job={...body,autoId:!body.id,jobId:'fixture-id',id:body.id||'example',port:body.port||3002,phase:'creating'};
        }else if(body.action==='cancel')job.phase='cancelled';
        else if(body.action==='retry')job.url='https://example.org/renewed';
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
      assert.deepEqual(req.postDataJSON(),{});
      loginStarts++;
      return json({url:'https://example.org/login',token:'local'});
    }
    if(path.endsWith('/api/profile/activity'))return json({connected:true,running:0,
      health:path.startsWith('/_profiles/default/')?health:null});
    if(path.endsWith('/api/config'))return json({home:'/tmp',defaultCwd:'/tmp'});
    if(path.endsWith('/api/account'))return json(!signedIn?{type:'unknown'}:{type:'chatgpt',displayName:'ChatGPT',planType:'plus',
      subscriptionEnd:path.startsWith('/_profiles/default/')?'2031-01-02T03:04:00.000Z':null});
    if(path==='/_profiles/default/api/rpc'&&req.postDataJSON().params?.cageStationActivity)return json({type:'rpc/result',result:{data:[
      {id:'child',cageRoot:'root',name:'<b>Title</b>',status:{type:'active'},updatedAt:1700000000},
      {id:'other',preview:'other task',status:{type:'active'},recencyAt:1700000001}
    ]}});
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
        rateLimitResetCredits:{availableCount:weekly===75?1:0},rateLimits:delayedQuota?{
          primary:{windowDurationMins:300,usedPercent:2},secondary:{windowDurationMins:10080,usedPercent:92}
        }:{primary:{windowDurationMins:300,usedPercent:17}},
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
  assert.match(await form.locator('[name=id]').getAttribute('placeholder'),/登录邮箱/);
  await form.locator('[name=name]').fill('工作');
  assert.equal(await form.locator('textarea').count(),0);
  assert.deepEqual(await modal.boundingBox(),bounds);
  assert.match(await form.locator('[name=port]').getAttribute('placeholder'),/3002/);
  await form.locator('[type=submit]').click();
  await page.getByText('正在准备工作站和浏览器…').waitFor();
  assert.deepEqual(create,{action:'start',id:'',name:'工作',port:null,shared:true});
  assert.deepEqual(actions,['start']);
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
  await modal.getByText(/如需手机号或二次验证/).waitFor();
  await notify('host/loginRequired');
  assert.equal(loginStarts,0);
  await notify('account/login/completed',{success:false});
  assert.equal(await link.inputValue(),job.url);
  await page.setViewportSize({width:360,height:690});
  assert(await modal.locator('.account-pages').evaluate(el=>el.scrollWidth<=el.clientWidth));
  const handoff=modal.getByText('复制链接并打开浏览器');
  await handoff.click();
  await modal.getByText(/链接已选中/).waitFor();
  assert(await link.evaluate(el=>el.selectionStart===0&&el.selectionEnd===el.value.length));
  assert.deepEqual(browserVisits,[]);
  await page.setViewportSize({width:1360,height:800});
  await page.waitForFunction(()=>document.querySelector('#sidebar').offsetWidth>0&&!document.documentElement.classList.contains('mobile-device'))
    .catch(()=>{throw Error('Account sidebar did not return after switching to desktop width')});
  // A user action during a slow background poll must not disappear.
  const resumeWaiting=await pausePoll();
  await modal.getByRole('button',{name:'重新获取链接'}).click();
  resumeWaiting();
  await page.waitForFunction(()=>document.querySelector('input[aria-label="授权链接"]')?.value==='https://example.org/renewed')
    .catch(()=>{throw Error('Authorization retry did not update the link, retry reached controller: '+job.url.endsWith('/renewed'))});
  await page.evaluate(()=>{window.allowCopy=true;});
  const opened=page.waitForEvent('popup');
  await handoff.click();
  const desktop=await opened;
  await desktop.getByText('工作站浏览器').waitFor({timeout:5000});
  assert.equal(await desktop.evaluate(()=>window.opener),null);
  assert.deepEqual(browserVisits,[job.browser]);
  assert.equal(await page.evaluate(()=>window.copied),job.url);
  assert.equal(await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage]).includes('example.org/renewed')),false);
  await page.waitForResponse(r=>r.url().endsWith('/api/provision')&&r.request().method()==='GET');
  assert.equal(await link.inputValue(),job.url);
  assert.equal(desktop.isClosed(),false);
  await desktop.close();
  await page.bringToFront();
  assert.equal(profiles.length,1);
  // Authorization finished while a cancellation was waiting for the poll.
  const resumeDone=await pausePoll();
  await modal.getByRole('button',{name:'取消添加'}).click();
  job.id="8.Work+tag@example.test";
  profiles.push({id:job.id,name:job.name,shared:true});
  job.phase='done';
  resumeDone();
  await modal.locator('section').nth(1).waitFor();
  assert.deepEqual(actions,['start','retry']);
  assert.equal(await page.locator('.account-switcher section').count(),2);
  assert.equal(await page.locator('#activeAccount').textContent(),'Switch');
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
  assert.deepEqual(await sort.locator('option').allTextContents(),['额度优先','添加顺序']);
  assert.equal(await sort.inputValue(),'available');
  assert.equal(await hint.isVisible(),true);
  await first.getByText(/可用重置次数 1/).waitFor();
  await modal.locator('header button').click();
  profiles.push({id:'both',name:'双额度',shared:true});
  delayedQuota=Promise.withResolvers();
  await page.click('#switchAccount');
  await modal.locator('.current').getByText('暂无额度数据').waitFor();
  await modal.locator('.current').getByText(/订阅本期到期时间/).waitFor();
  const activity=modal.locator('.current .station-activity');
  assert.equal(await activity.locator('time').getAttribute('datetime'),'2023-11-14T22:13:21.000Z');
  assert.deepEqual(await activity.locator('.station-task small bdi').allTextContents(),['root','other']);
  assert.deepEqual(await activity.locator('.station-task > bdi').allTextContents(),['<b>Title</b>','other task']);
  assert.match(await activity.innerText(),/最后活动时间/);
  assert.equal(await modal.locator('.current .subscription-end time').getAttribute('datetime'),'2031-01-02T03:04:00.000Z');
  await first.getByText(/每周剩余 75%/).waitFor();
  await first.getByText('订阅到期时间暂不可用').waitFor();
  delayedQuota.resolve();
  const second=modal.locator('section').nth(1);
  await second.getByText(/可用重置次数 1/).waitFor();
  await second.getByText(/每周剩余 8%/).waitFor();
  await first.getByText(/双额度 共享工作区/).waitFor();
  assert.match(await hint.innerText(),/15\.65%/);
  profiles.pop();
  delayedQuota=null;
  assert.equal(await sort.inputValue(),'available');
  await sort.selectOption('default');
  assert.equal(await hint.isVisible(),false);
  await first.getByText(/Switch 当前/).waitFor();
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
  assert.deepEqual(create,{action:'start',id:'test-two',name:'测试',port:3010,shared:false});
  assert.deepEqual(actions,['start','retry','start','cancel']);
  assert.equal(await form.locator('[name=name]').inputValue(),'');
  assert.equal(profiles.length,2);
  await page.locator('.account-switcher header button').click();
  profiles.pop();signedIn=false;
  await page.click('#switchAccount');
  await page.locator('.enroll-add').waitFor();
  assert.equal(await page.locator('.account-switcher section').count(),1);
  assert.equal(await sort.inputValue(),'default');
  await modal.getByText('登录 Codex').click();
  await modal.getByText(/如需手机号或二次验证/).waitFor();
  assert.equal(loginStarts,1);
  await modal.getByText('取消本次登录').click();
  await modal.getByText('登录 Codex').waitFor();
  assert(canceled);
  await modal.locator('header button').click();
  await notify('host/loginRequired');
  await modal.getByText('取消本次登录').waitFor();
  await notify('host/loginRequired');
  assert.equal(loginStarts,2);
  assert.equal(await link.inputValue(),'https://example.org/login');
  await handoff.click();
  const currentBrowser=page.frameLocator('#browserFrame').getByText('当前账号浏览器');
  await currentBrowser.waitFor();
  assert.equal(await page.evaluate(()=>window.copied),'https://example.org/login');
  assert.deepEqual(browserVisits,['https://localhost:3002/','https://localhost:3001/']);
  await notify('host/loginRequired');
  assert(await currentBrowser.isVisible());
  assert.equal(await modal.isVisible(),false);
  assert.equal(loginStarts,2);
  assert.deepEqual(errors,[]);
  console.log('PASS separate account fields, quota sorting, browser handoff, pending authorization, cancellation and recovery');
}finally{await browser.close();}

// Fresh browser, one newly enrolled account and a pre-upgrade account.
const {workbench}=await import('./offline-workbench.mjs');
const directory=[{id:'fresh',name:'Fresh',shared:false,defaultPermission:'full-access'},
  {id:'legacy',name:'Legacy',shared:false}];
await workbench({profiles:directory,profileApi:()=>({})},async({page,calls})=>{
  const mode=page.locator('#modeButton .control-label');
  assert.equal(await mode.innerText(),'完全访问权限');
  await page.fill('#prompt','fixture');
  await page.click('#sendButton');
  await page.locator('#sendButton[data-turn-id="answer"]').waitFor();
  const request=method=>calls.find(c=>c.method===method).params;
  assert.equal(request('thread/start').sandbox,'danger-full-access');
  assert.equal(request('thread/start').approvalPolicy,'never');
  assert.deepEqual(request('turn/start').sandboxPolicy,{type:'dangerFullAccess'});
  assert.equal(request('turn/start').approvalPolicy,'never');
  await page.click('#modeButton');
  await page.click('[data-permission-mode="default"]');
  const visit=async id=>{
    await page.goto('https://cage-fixture.test/?account='+id);
    await page.waitForFunction(()=>window.__codexWebuiDebug?.state.models.length>0);
    assert.equal(await mode.innerText(),'请求审批');
  };
  await visit('legacy');
  assert.equal(await page.evaluate(()=>localStorage.getItem('cage:legacy:codex-webui-permission-mode')),null);
  await visit('fresh');
  await page.evaluate(()=>{
    localStorage.removeItem('cage:fresh:codex-webui-permission-mode');
    localStorage.setItem('cage:fresh:codex-webui-permission-full-access','false');
  });
  await visit('fresh');
  console.log('PASS enrolled permissions apply to first send, respect saved choices and hidden full access, and leave legacy accounts alone');
});
