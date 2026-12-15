import {strict as assert} from 'node:assert';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {artifact,launchOptions} from './browser-runtime.mjs';

const browser=await chromium.launch(launchOptions());
try{
  const page=await browser.newPage({viewport:{width:1360,height:820}});
  page.setDefaultTimeout(10000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  let offline=true,activityCalls=0;
  const late=Promise.withResolvers();
  let pending=Promise.withResolvers();
  const base='http://localhost:8899';
  const profiles=[{id:'default',name:'主账号',shared:true},{id:'two',name:'第二账号',shared:true}];
  const summary=(id,owner='default')=>({id,cageRoot:id,cageOwner:owner,cageShared:true,cwd:'/workspace/demo',
    name:'任务 '+id,updatedAt:1700000000,gitInfo:{branch:'feat/'+id},status:{type:'notLoaded'}});
  const first=summary('first'),older=summary('older');
  await page.context().routeWebSocket('**/ws',ws=>{
    ws.onMessage(async raw=>{
      const {id,method,params}=JSON.parse(raw);
      let result={data:[]};
      if(method==='model/list')result={data:[{id:'model',model:'model',isDefault:true}]};
      if(method==='cage/list')result={data:[first]};
      if(method==='cage/read'){
        if(params.threadId==='remote'){
          assert.equal(params.owner,'two');
          assert.match(ws.url(),/\/_profiles\/two\/ws$/);
        }
        const thread=[first,older,summary('remote','two')].find(t=>t.id===params.threadId);
        result={thread:{...thread,turns:[]}};
      }
      if(method==='thread/timeline/list'){
        assert.equal(params.threadId,'older');
        assert.match(ws.url(),/\/_profiles\/default\/ws$/);
        activityCalls++;
        if(activityCalls===1)return ws.send(JSON.stringify({id,type:'rpc/error',error:'timeline offline'}));
        if(activityCalls===4)await late.promise;
        result={data:params.cursor?[{type:'turnCompleted',position:1,status:'completed',durationMs:29}]:
          [{position:0,type:'item',item:{type:'agentMessage',text:'result <img> '+('a'.repeat(180))}}],nextCursor:'same'};
      }
      if(method==='host/queue')result={items:[]};
      ws.send(JSON.stringify({id,type:'rpc/result',result}));
    });
    ws.send(JSON.stringify({type:'bridge/status',status:'connected'}));
  });
  await page.context().route('**/*',async route=>{
    const path=new URL(route.request().url()).pathname;
    const json=data=>route.fulfill({json:data});
    if(path==='/api/auth/status')return json({authenticated:true,multiAccount:true});
    if(path==='/api/profiles')return json(profiles);
    if(path.endsWith('/api/tasks')){
      await pending.promise;
      if(path.includes('/two/')){
        if(offline)return route.fulfill({status:503});
        return json({rows:[{id:'remote',title:'整理部署文档',cwd:'/workspace/other',status:'completed',duration:3900}]});
      }
      return json({rows:[
        {id:'first',title:'修复会话刷新后计时重置',status:'running',model:'gpt-5.4',tokens:1250,cwd:'/workspace/demo',start:Date.now()/1000-65},
        {id:'older',title:'运行回归测试',parent:'first',role:'检查员',status:'approval',cwd:'/workspace/demo',steps:4,done:1}
      ]});
    }
    if(path.endsWith('/api/config'))return json({home:'/home/dev',defaultCwd:'/workspace/demo'});
    if(path.endsWith('/api/account'))return json({type:'unknown'});
    if(path.startsWith('/_profiles/'))return json({});
    if(!/^\/[a-z.0-9-]*$/.test(path))return route.fulfill({status:404});
    const file=path==='/'?'index.html':path.slice(1);
    const body=await readFile(new URL('../public/'+file,import.meta.url)).catch(()=>null);
    return route.fulfill({body:body||'',contentType:file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html'});
  });
  await page.goto(base);
  await page.locator('.thread-item[data-id="first"]').waitFor();
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.click('#taskCenterButton');
  const center=page.locator('#taskCenter');
  await center.locator('.skeleton').waitFor();
  const bounds=await center.boundingBox();
  pending.resolve();
  const rows=center.locator('[data-task]');
  await center.getByText(/第二账号 连接失败/).waitFor();
  assert.equal(await rows.count(),2);
  assert.match(await rows.first().innerText(),/1分/);
  assert.match(await rows.last().innerText(),/等待审批/);
  assert.match(await rows.last().innerText(),/计划 1\/4/);
  assert.deepEqual(await rows.last().locator("small data").allTextContents(),["1","4"]);
  const child=center.locator('a[target=_blank]');
  assert.equal(await child.getAttribute('rel'),'noopener');
  const route=new URL(await child.getAttribute('href'));
  assert.equal(route.searchParams.get('account'),'default');
  assert.equal(route.searchParams.get('thread'),'older');
  assert.equal(await child.locator('svg').count(),1);
  const openActivity=()=>center.locator('[data-activity]').click();
  await openActivity();
  const activity=page.getByRole('dialog',{name:'子任务活动'});
  await activity.getByText(/timeline offline/).waitFor();
  await activity.getByText('重试').click();
  await activity.getByText('检查员 运行回归测试').waitFor();
  await activity.locator('summary').click();
  await activity.locator('pre').waitFor();
  assert.equal(await activity.locator('img').count(),0);
  assert((await activity.locator('pre').textContent()).includes('a'.repeat(180)));
  await activity.getByText('下一页').click();
  await activity.getByText(/回合结束.*29 ms/).waitFor();
  await activity.getByText('分页游标重复').waitFor();
  await activity.locator('summary').click();
  await activity.locator('pre').waitFor();
  await activity.getByText('刷新').click();
  await activity.locator('.skeleton').waitFor();
  await page.keyboard.press('Escape');
  await activity.waitFor({state:'detached'});
  late.resolve();
  assert(await center.isVisible());
  await center.locator('[data-expand]').click();
  assert.equal(await rows.count(),1);
  await center.locator('[data-expand]').click();
  assert.equal(await rows.count(),2);
  assert.deepEqual(await center.boundingBox(),bounds);
  offline=false;
  pending=Promise.withResolvers();
  await center.locator('[data-refresh]').click();
  assert.equal(await rows.count(),2);
  assert.equal(await center.locator('.skeleton').count(),0);
  pending.resolve();
  await center.getByText('整理部署文档').waitFor();
  assert.equal(await rows.count(),3);
  await center.screenshot({path:artifact('tasks-desktop.png')});
  await center.locator('[data-account]').selectOption('two');
  assert.equal(await rows.count(),1);
  const popup=page.context().waitForEvent('page');
  await rows.first().click();
  const other=await popup;
  await other.waitForFunction(()=>document.querySelector('#threadTitle')?.textContent.includes('remote'),null,{timeout:7000});
  assert.equal(new URL(other.url()).searchParams.get('account'),'two');
  assert.equal(await other.evaluate(()=>window.opener),null);
  await other.close();
  await center.locator('[data-account]').selectOption('');
  await center.locator('[data-project]').selectOption('/workspace/demo');
  await center.locator('[data-status]').selectOption('waiting');
  assert.equal(await rows.count(),1);
  await rows.first().click();
  await center.waitFor({state:'hidden'});
  await page.waitForFunction(()=>document.querySelector('#threadTitle').textContent.includes('older'));
  await page.emulateMedia({colorScheme:'dark'});
  await page.setViewportSize({width:375,height:720});
  await page.addInitScript(()=>Object.defineProperty(navigator,"maxTouchPoints",{value:5}));
  await page.reload();
  await page.waitForFunction(()=>Boolean(document.querySelector("#taskCenterButton").onclick));
  await page.click('#toggleSidebar');
  await page.click('#taskCenterButton');
  await rows.first().waitFor();
  assert(await center.evaluate(el=>el.scrollWidth<=el.clientWidth&&el.getBoundingClientRect().right<=innerWidth));
  await center.screenshot({path:artifact('tasks-mobile.png')});
  await openActivity();
  await activity.locator('summary').waitFor();
  assert(await activity.evaluate(el=>el.scrollWidth<=el.clientWidth&&el.getBoundingClientRect().right<=innerWidth));
  await page.keyboard.press('Escape');
  await activity.waitFor({state:'detached'});
  await page.keyboard.press('Escape');
  await center.waitFor({state:'hidden'});
  assert.deepEqual(errors,[]);
  console.log('Task center: offline recovery, filtering, account routing, navigation and mobile passed');
}finally{await browser.close()}
