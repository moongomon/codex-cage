import {strict as assert} from 'node:assert';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {launchOptions} from './browser-runtime.mjs';

const browser=await chromium.launch(launchOptions());
try{
  const page=await browser.newPage({locale:'en-US',timezoneId:'Asia/Shanghai',viewport:{width:1360,height:820}});
  page.setDefaultTimeout(10000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const base='http://cage-fixture.test';
  const profiles=[{id:'default',name:'主账号',shared:true},{id:'two',name:'第二账号',shared:true}];
  const summary=(id,owner='default')=>({id,cageRoot:id,cageOwner:owner,cageShared:true,cwd:'/workspace/demo',
    name:'任务 '+id,updatedAt:1700000000,gitInfo:{branch:'feat/'+id},status:{type:'notLoaded'}});
  const first=summary('first'),older=summary('older'),matched=summary('match','two');
  first.updatedAt=Date.parse('2025-12-31T15:59:59Z')/1000;
  matched.updatedAt=first.updatedAt+1;
  let quota={},revision,revokeDuringRead;
  let offline=true,partial=false;
  const archives=[],retries=[],fileRequests=[],quotaReads=[];
  let delayRead,delayAuth,failInitialList=false;
  async function startRetry(){
    const ready=Promise.withResolvers();
    retries.push(ready);
    await page.locator('#sharedHistoryNotice button').click();
    return await Promise.race([ready.promise,page.waitForTimeout(3000).then(()=>{throw Error('No retry request')})]);
  }
  await page.context().routeWebSocket('**/ws',ws=>{
    ws.onMessage(async raw=>{
      const {id,method,params}=JSON.parse(raw);
      let result={data:[]};
      if(method==='host/thread/import'){assert.equal(params.threadId,'first');result={thread:older}}
      if(method==='host/project'&&params.action==='overview')result={
        root:'/workspace/demo',branch:'main',files:[],refs:[],conflicts:[],history:[],stashes:[],identities:[],
        scripts:[],trees:[{path:'/workspace/demo',branch:'main'},{path:'/workspace/alternate',branch:'alternate'}]
      };
      if(method==='model/list')result={data:[{id:'model',model:'model',isDefault:true}]};
      if(method==='cage/list'){
        if(failInitialList){
          failInitialList=false;
          ws.send(JSON.stringify({type:'rpc/error',id,error:'fixture list unavailable'}));
          return;
        }
        if(params.searchTerm)result={data:params.searchTerm==='needle'?[{...matched,searchSnippet:'the needle'}]:[]};
        else if(params.cursor)result={data:[first,older],nextCursor:null};
        else result={data:[first],nextCursor:{default:'next'}};
      }
      if(method==='cage/read'){
        const thread=[first,older,matched].find(t=>t.id===params.threadId);
        assert.equal(params.includeActivity,true);
        if(thread===matched)assert.equal(params.owner,'two');
        if(thread===older&&delayRead){
          const gate=delayRead;
          delayRead=null;
          gate.started.resolve(id);
          await gate.release.promise;
        }
        if(params.retryActivity)await new Promise(resolve=>retries.shift().resolve(async()=>{
          resolve();
          await page.waitForFunction(id=>!window.__codexWebuiDebug.state.pending.has(id),id);
        }));
        result={thread:{...thread,cagePriorTurns:thread===matched?(partial?2:1):0,cageActivityMissing:thread===matched&&offline,cageHistoryLimit:180000,cageHistoryBytes:188876,
          turns:[...(thread===matched&&partial?[{status:'completed',id:'extra',items:[
            {type:'commandExecution',id:'early',command:'pwd',aggregatedOutput:'/workspace',status:'completed',sharedHistory:true}
          ]}]:[]),{status:'completed',id:'turn1',cageFileOwner:'default',cageFileCwd:'/workspace/original',items:[{type:'userMessage',id:'item1',content:[{type:'text',text:'the needle'}]},
            ...(thread===matched?[{id:'past-result',type:'agentMessage',sharedHistory:true,text:'[旧报告](./report.txt) [旧下载](sandbox:/tmp/output.zip)'}]:[]),
            ...(thread===matched&&!offline?[{id:'original',type:'commandExecution',command:'cat README.md',aggregatedOutput:'old content',status:'completed',sharedHistory:true}]:[])
          ]},...(thread===matched?[{status:'completed',id:'writer',items:[
            {type:'userMessage',id:'item2',content:[{type:'text',text:'当前问题'}]},
            {type:'agentMessage',id:'question',text:'[新报告](./report.txt) [归档](sandbox:/tmp/output.zip) [图表](sandbox:/mnt/data/chart.png) [失效](sandbox:/tmp/old.txt)',questions:[{title:'选择颜色',options:['红色','蓝色']}]}
          ]}]:[])]}};
      }
      if(method==='host/queue')result={items:[]};
      if(method==='thread/attachment/list'){
        assert.equal(params.threadId,'older');
        result={data:[{attachmentType:'note',identityKey:'example',payload:{text:'<img>'}}]};
      }
      if(method==='thread/attachmentOwner/list'){
        assert.equal(params.identityKey,'example');
        assert.equal(params.threadId,undefined);
        result={data:[{threadId:'owner-id',archived:true}]};
      }
      if(method==='host/aside'){
        if(params.action==='open')result={key:'temp-key'};
        if(params.action==='send'){
          assert.equal(params.key,'temp-key');
          result={busy:true,text:'partial'};
        }
        if(params.action==='read')result={busy:false,text:'temporary answer'};
      }
      if(method==='thread/timeline/list')result={data:[{type:'turnStarted',position:3,turnId:'t'}]};
      if(method==='thread/queue/list')result={data:[{id:'q1',input:[{type:'text',text:'fixture queue entry'}]}]};
      if(method==='thread/metadata/list')result={data:[],unavailableTurnIds:['missing-id']};
      ws.send(JSON.stringify({id,type:'rpc/result',result}));
    });
    ws.send(JSON.stringify({type:'bridge/status',status:'connected'}));
  });
  await page.context().route('**/*',async route=>{
    const path=new URL(route.request().url()).pathname;
    const json=data=>route.fulfill({json:data});
    if(path.endsWith('/api/files/archive')){
      const url=new URL(route.request().url());
      const key=[path,url.searchParams.get('turn'),url.searchParams.get('path')].join(':');
      if(route.request().method()==='POST'){
        archives.push(key);
        return route.abort('failed'); // persisted, but acknowledgement lost
      }
      return route.fulfill({status:archives.includes(key)?200:204});
    }
    if(path.endsWith('/api/files/download')){
      const url=new URL(route.request().url());
      fileRequests.push([route.request().method(),path,url.searchParams.get('path')]);
      if(url.searchParams.get('path')==='/tmp/old.txt')return route.fulfill({status:404});
      return route.fulfill({body:path+' '+url.searchParams.get('cwd'),contentType:'text/plain'});
    }
    if(path==='/api/auth/status'&&delayAuth)await delayAuth.promise;
    if(path==='/api/auth/status')return json({authenticated:true,multiAccount:true});
    if(path==='/api/profiles')return route.fulfill({json:profiles,headers:revision?{'x-cage-profile-revision':revision}:{}});
    if(path.endsWith('/api/attention')){
      if(path.startsWith('/_profiles/two/'))return json({waiting:[{threadId:'other',kind:'approval'}]});
      const active=new URL(route.request().url()).searchParams.get('threadId');
      return json({waiting:active==='older'?[]:[{threadId:'older',kind:'question'}],
        requests:active==='older'?[{id:8,method:'item/tool/requestUserInput',params:{
          threadId:'older',turnId:'turn1',questions:[{id:'q',question:'请选择项目'}]
        }}]:[],finished:[{threadId:'first',turnId:'t1',status:'completed'}]});
    }
    if(path.endsWith('/api/config'))return json({home:'/home/dev',defaultCwd:'/workspace/demo'});
    if(path.endsWith('/api/rpc')&&route.request().postDataJSON()?.method==='account/rateLimits/read'){
      const account=path.split('/')[2];
      quotaReads.push(account);
      if(account===revokeDuringRead)profiles.find(p=>p.id===account).shared=false;
      const limits=quota[account];
      if(!limits)return route.abort();
      const [hours,week]=limits;
      return json({result:{rateLimits:{
        primary:{windowDurationMins:300,usedPercent:100-hours},
        secondary:{windowDurationMins:10080,usedPercent:100-week}
      }}});
    }
    if(path.endsWith('/api/account'))return json({type:'unknown'});
    if(path.startsWith('/_profiles/'))return json({});
    if(!/^\/[a-z.0-9-]*$/.test(path))return route.fulfill({status:404});
    const file=path==='/'?'index.html':path.slice(1);
    const body=await readFile(new URL('../public/'+file,import.meta.url)).catch(()=>null);
    return route.fulfill({body:body||'',contentType:file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html'});
  });
  const row=id=>page.locator('.thread-item[data-id="'+id+'"]');
  const prompt=page.locator('#prompt');
  const address=()=>new URL(page.url()).searchParams;
  await page.goto(base+'/?keep=1');
  await row('first').waitFor();
  assert(await page.locator('#emptyState').isVisible());
  assert(!await page.locator('.conversation-loading').isVisible());
  assert.equal(await row('first').locator('.thread-writer').innerText(),'主账号');
  const stamp=id=>row(id).locator('.thread-meta time');
  assert.equal(await stamp('first').innerText(),'2025-12-31 23:59');
  assert.equal(await stamp('first').getAttribute('datetime'),'2025-12-31T15:59:59.000Z');
  // Delivery confirmation may change the writer without a new timestamp.
  const asWriter=row('first').locator('.thread-open-writer');
  assert.equal(await asWriter.count(),1);
  first.cageLastWriter='two';
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await row('first').locator('.thread-writer').filter({hasText:'第二账号'}).waitFor();
  const best=row('first').getByRole('button',{name:'Open as the user with the most quota',exact:true});
  const newBest=page.locator('.sidebar-top').getByRole('button',{name:'Open as the user with the most quota',exact:true});
  assert.equal(await best.count(),1);
  assert.equal(await newBest.getAttribute('title'),await best.getAttribute('title'));
  assert(await newBest.isVisible());
  assert(await asWriter.evaluate(el=>el.nextElementSibling.matches('.thread-open-quota')));
  const iconParts=button=>button.locator("svg").evaluate(svg=>{
    const {strokeWidth,strokeLinecap,strokeLinejoin,fill}=getComputedStyle(svg);
    const [body,symbol]=svg.querySelector("path").getAttribute("d").split("M").slice(1);
    return {portrait:[svg.querySelector("circle").outerHTML,body,strokeWidth,strokeLinecap,strokeLinejoin,fill],symbol};
  });
  const writerIcon=await iconParts(asWriter),quotaIcon=await iconParts(best);
  assert.deepEqual(quotaIcon.portrait,writerIcon.portrait);
  assert.equal(writerIcon.symbol,"14 16h8m-4-4 4 4-4 4");
  assert.equal(quotaIcon.symbol,"20 10l-6 7h4l-1 5 6-7h-4z");
  assert(await best.evaluate(el=>el.nextElementSibling.matches('.thread-delete:not(.thread-options)')));
  assert.deepEqual(await iconParts(newBest),quotaIcon);
  await prompt.fill('keep draft');
  page.once('dialog',dialog=>dialog.dismiss());
  await asWriter.click({button:'right'});
  assert.equal(await prompt.inputValue(),'keep draft');
  assert.equal(address().get('thread'),null);
  await prompt.fill('');
  delete first.cageLastWriter;
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await row('first').locator('.thread-writer').filter({hasText:'主账号'}).waitFor();
  assert.equal(await asWriter.count(),1);
  await prompt.fill('项目草稿');
  await page.locator('.history-more').click();
  await row('older').waitFor();
  assert.equal(await row('first').count(),1);
  await page.locator('.attention-list button').filter({hasText:'等待审批 第二账号'}).waitFor();
  await page.locator('.attention-list button').filter({hasText:'已完成'}).waitFor();
  await page.locator('.attention-list button').filter({hasText:'等待回答'}).click();
  await page.locator('.cage-questions').waitFor();
  await page.locator('.user-message').waitFor();
  assert.equal(await prompt.inputValue(),'');
  assert.equal(address().get('thread'),'older');
  assert.equal(address().get('account'),'default');
  assert.equal(address().get('keep'),'1');
  await prompt.fill('会话草稿');
  await page.evaluate(()=>localStorage.setItem('cage:default:codex-webui-active-thread','first'));
  const opening=delayRead={started:Promise.withResolvers(),release:Promise.withResolvers()};
  delayAuth=Promise.withResolvers();
  await page.reload({waitUntil:'commit'});
  const assertOpening=async()=>{
    await page.locator('#conversation .skeleton-conversation.conversation-loading').waitFor();
    assert(!await page.locator('#emptyState').isVisible());
    assert(!await page.locator('#threadTitle').isVisible());
    assert.equal(address().get('thread'),'older');
  };
  await assertOpening();
  delayAuth.resolve();delayAuth=null;
  await opening.started.promise;
  await assertOpening();
  assert(!await prompt.evaluate(el=>el.closest('[inert]')));
  assert.equal(await prompt.inputValue(),'会话草稿');
  await prompt.fill('同步期间的草稿');
  opening.release.resolve();
  await page.locator('.user-message').waitFor();
  assert.equal(await page.locator('#threadTitle').innerText(),'任务 older');
  assert.equal(await page.title(),'任务 older — Codex Cage');
  assert(!await page.locator('.conversation-loading').isVisible());
  assert(!await page.locator('#composer').evaluate(el=>el.inert));
  assert.equal(await prompt.inputValue(),'同步期间的草稿');
  await prompt.fill('会话草稿');
  console.log('PASS direct link shows conversation loading before auth and while waiting for the requested history');
  await page.locator('.cage-questions').waitFor();
  assert.equal(await page.locator('.cage-questions').count(),1);
  await page.click('#toggleSummaryPanel');
  const summaryId=page.locator('#summaryThreadId');
  await summaryId.waitFor();
  assert.equal(await summaryId.innerText(),address().get('thread'));
  assert.equal(await summaryId.getAttribute('translate'),'no');
  const original=page.url();
  await page.evaluate(()=>{
    const open=window.open;
    window.open=()=>{window.open=open;return null};
  });
  await page.click('#newTask');
  await page.locator('#toast').filter({hasText:'Allow pop-ups'}).waitFor();
  assert.equal(page.url(),original);
  assert.equal(await prompt.inputValue(),'会话草稿');
  async function blankTab(source){
    const [tab]=await Promise.all([source.context().waitForEvent('page',{timeout:5000}),source.click('#newTask')]);
    tab.setDefaultTimeout(7000);
    await tab.locator('.thread-item[data-id="first"]').waitFor();
    assert.equal(new URL(tab.url()).search,'?account=default');
    assert.equal(await tab.evaluate(()=>window.opener===null),true);
    assert.equal(await tab.locator('#prompt').inputValue(),'');
    assert.equal(await tab.locator('.user-message').count(),0);
    assert.equal(await tab.locator('#emptyState').isVisible(),true);
    assert.equal(await tab.title(),'New task — Codex Cage');
    return tab;
  }
  const fresh=await blankTab(page);
  await fresh.fill('#prompt','独立草稿');
  const next=await blankTab(fresh);
  await next.close();
  await fresh.reload();
  await fresh.locator('.thread-item[data-id="first"]').waitFor();
  assert.equal(await fresh.locator('#prompt').inputValue(),'独立草稿');
  assert.equal(await fresh.locator('#emptyState').isVisible(),true);
  assert.equal(await fresh.title(),'New task — Codex Cage');
  assert.equal(await page.title(),'任务 older — Codex Cage');
  await fresh.close();
  assert.equal(page.url(),original);
  assert.equal(await prompt.inputValue(),'会话草稿');
  assert.equal(await summaryId.textContent(),'older');
  await page.evaluate(()=>document.addEventListener('contextmenu',e=>window.menuBlocked=e.defaultPrevented,{once:true}));
  await page.locator('#newTask').click({button:'right'});
  assert.equal(await page.evaluate(()=>window.menuBlocked),true);
  assert.equal(page.context().pages().length,1);
  console.log('PASS blocked popup, nested blank tabs, independent drafts, reload and right-click');
  assert.equal(await summaryId.textContent(),'');
  assert.equal(await prompt.inputValue(),'项目草稿');
  assert.equal(address().has('thread'),false);
  await page.goBack();
  await page.waitForFunction(()=>window.__codexWebuiDebug.state.active?.id==='older');
  assert.equal(await prompt.inputValue(),'会话草稿');
  assert.equal(await summaryId.textContent(),'older');
  await page.goForward();
  await page.waitForFunction(()=>!window.__codexWebuiDebug.state.active);
  assert.equal(await prompt.inputValue(),'项目草稿');
  assert.equal(address().get('account'),'default');
  const gate=delayRead={started:Promise.withResolvers(),release:Promise.withResolvers()};
  await page.goBack();
  const pendingRead=await gate.started.promise;
  await page.goForward();
  gate.release.resolve();
  await page.waitForFunction(id=>!window.__codexWebuiDebug.state.pending.has(id),pendingRead);
  assert.equal(address().has('thread'),false);
  assert.equal(await page.evaluate(()=>window.__codexWebuiDebug.state.active),null);
  assert.equal(await prompt.inputValue(),'项目草稿');
  assert.equal(await summaryId.textContent(),'');
  assert.equal(await summaryId.isVisible(),false);
  if(await page.locator('#summaryPanel').isVisible())await page.click('#closeSummaryPanel');
  console.log('PASS stale thread read cannot replace a newer navigation');
  console.log('PASS direct thread URL overrides last thread, back and forward restore drafts');
  await page.click('#sidebarSearchButton');
  await page.fill('#threadSearch','feat/first');
  await row('first').waitFor();
  await page.fill('#threadSearch','needle');
  assert.equal(await row('match').locator('.thread-writer').innerText(),'第二账号');
  assert.equal(await stamp('match').innerText(),'2026-01-01 00:00');
  await row('match').click();
  await page.locator('.history-match').waitFor();
  for(const [name,owner,project] of [['旧报告','default','original'],['新报告','two','demo']]){
    await page.getByRole('link',{name,exact:true}).click();
    await page.locator('#filePreviewContent pre').waitFor();
    assert.equal(await page.locator('#filePreviewContent pre').innerText(), '/_profiles/'+owner+'/api/files/download /workspace/'+project);
    await page.keyboard.press('Escape');
  }
  assert.match(await page.getByRole('link',{name:'图表',exact:true}).getAttribute('data-image-src'),/^\/_profiles\/two\/api\/images\/local/);
  const retain=page.locator('a[data-file-download="/tmp/output.zip"] + .delivery-keep');
  page.once('dialog',dialog=>dialog.accept());
  await retain.first().click();
  await page.waitForFunction(()=>document.querySelector('a[data-file-download="/tmp/output.zip"] + .delivery-keep')?.disabled);
  assert.equal(await retain.last().isEnabled(),true);
  assert.deepEqual(archives,['/_profiles/default/api/files/archive:turn1:/tmp/output.zip']);
  const download=page.waitForEvent('download');
  await page.getByRole('link',{name:'归档',exact:true}).click();
  const artifact=await download;
  assert.equal(artifact.suggestedFilename(),'output.zip');
  assert.equal(new URL(artifact.url()).pathname,'/_profiles/two/api/files/download');
  assert.deepEqual(fileRequests.find(r=>r[2]==='/tmp/output.zip'),['HEAD','/_profiles/two/api/files/download','/tmp/output.zip']);
  await page.getByRole('link',{name:'失效',exact:true}).click();
  await page.locator('#filePreviewStatus').filter({hasText:/重建|rebuilt/}).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(fileRequests.filter(r=>r[2]==='/tmp/old.txt').length,1);
  console.log('PASS same-name file previews, owner download, image and missing temporary file');
  const retry=page.locator('#sharedHistoryNotice button');
  const chosen=page.getByRole('radio',{name:'蓝色'});
  await chosen.check();
  const releasePartial=await startRetry();
  await page.getByText('正在读取…',{exact:true}).waitFor();
  assert(await retry.isDisabled());
  assert.match(await page.innerText('#conversation'),/the needle/);
  await prompt.fill('重试期间的草稿');
  partial=true;await releasePartial();
  await page.getByText('仍有历史操作无法读取，请检查原工作站后重试。').waitFor();
  assert(await chosen.isChecked());
  assert.equal(await prompt.inputValue(),'重试期间的草稿');
  assert.equal(await page.locator('[data-item-id="early"]').count(),1);
  offline=false;
  const releaseFull=await startRetry();
  await releaseFull();
  const command=page.locator('[data-item-id="original"]');
  await command.click();
  await page.locator('.command-shell-output pre').filter({hasText:'old content'}).waitFor();
  assert.deepEqual(await page.locator('.command-shell-command code').allTextContents(),['pwd','cat README.md']);
  assert.equal(await page.locator('#sharedHistoryNotice input').count(),0);
  assert.match(await page.locator('#sharedHistoryNotice').innerText(),/自动复制附件/);
  assert.match(await page.locator('#sharedHistoryNotice').innerText(),/188,?876.*优先发送近期记录.*180,?000.*按需检索/);
  assert.equal(await prompt.inputValue(),'重试期间的草稿');
  assert(await chosen.isChecked());
  assert.equal(await command.count(),1);
  assert.equal(await page.locator('.user-message').count(),2);
  assert.equal(await page.locator('.conversation-loading').count(),0);
  offline=true;partial=false;
  assert.equal(address().get('thread'),'match');
  assert.equal(address().get('threadOwner'),'two');
  await page.evaluate(()=>localStorage.removeItem('cage:default:owner:match'));
  await page.reload();
  const releaseRetry=await startRetry();
  await page.click('#newTask',{button:'right'});
  assert(!address().has('thread')&&!address().has('threadOwner'));
  await prompt.fill('新任务草稿');
  offline=false;await releaseRetry();
  assert.equal(await command.count(),0);
  assert.equal(await prompt.inputValue(),'新任务草稿');
  await row('first').click({button:'right'});
  page.once('dialog',dialog=>dialog.accept());
  await page.getByText('会话消毒（完整导入）',{exact:true}).click();
  await page.waitForFunction(()=>window.__codexWebuiDebug.state.active?.id==='older');
  await row('first').click({button:'right'});
  await page.getByText('会话分组',{exact:true}).click();
  page.once('dialog',dialog=>dialog.accept('分组测试'));
  await page.getByText('新建分组并移入',{exact:true}).click();
  await page.locator('.sidebar-project-row').filter({hasText:'分组测试'}).waitFor();
  await page.keyboard.press('Escape');
  for(const [id,expected] of [['timeline','3 回合开始'],['queue','fixture queue entry'],['metadata','missing-id'],['attachments','note example']]){
    await prompt.fill('/'+id);
    await page.locator('[data-autocomplete-id="'+id+'"]').click();
    const panel=page.locator('dialog.item-reader');
    await panel.getByText(expected,{exact:id!=='metadata'}).waitFor();
    for(const summary of await panel.locator('summary').all()){
      await summary.click();
      assert(await summary.evaluate(el=>el.parentElement.open));
    }
    if(id==='attachments'){
      await panel.getByText('查看关联会话').click();
      await panel.getByText('已归档 owner-id').waitFor();
      assert.equal(await panel.locator('img').count(),0);
    }
    await page.keyboard.press('Escape');
    await panel.waitFor({state:'detached'});
  }
  for(const id of ['temporary','btw','recap']){
    await prompt.fill('/'+id);
    await page.locator('[data-autocomplete-id="'+id+'"]').click();
    const panel=page.locator('dialog.aside-dialog');
    if(id==='recap')await panel.getByText('本地摘录',{exact:false}).waitFor();
    else{
      await panel.locator('textarea').fill('offline fixture');
      await panel.getByText('发送问题').click();
      await panel.getByText('temporary answer').waitFor();
    }
    await page.keyboard.press('Escape');
    await panel.waitFor({state:'detached'});
    assert.equal(await page.evaluate(()=>window.__codexWebuiDebug.state.active.id),'older');
  }
  await prompt.fill('归档前的草稿');
  const notify=(method,params)=>page.evaluate(([method,p])=>window.__codexWebuiDebug.notify(method,p),[method,params]);
  await notify('thread/readState/changed',{threadId:'first',readState:{revision:'v2',firstUnread:{}}});
  const dot=page.locator('.thread-item.thread-unread[data-id="first"]');
  assert.equal(await dot.count(),0);
  await notify('turn/completed',{threadId:'first',turn:{id:'background',status:'completed',items:[]}});
  await dot.waitFor();
  const all=page.getByRole('button',{name:/^(全部已读|Mark all read)$/});
  await page.click('#sidebarSearchButton');
  await page.fill('#threadSearch','older');
  await all.click();
  assert.equal(await page.inputValue('#threadSearch'),'older');
  await page.click('#sidebarSearchClose');
  await row('first').waitFor();
  await dot.waitFor({state:'detached'});
  assert.equal(await prompt.inputValue(),'归档前的草稿');
  assert.equal(address().get('thread'),'older');
  await all.click();
  await notify('turn/completed',{threadId:'first',turn:{id:'later',status:'completed',items:[]}});
  await dot.waitFor();
  await notify('thread/archived',{threadId:'older'});
  await row('older').waitFor({state:'detached'});
  await notify('thread/unarchived',{threadId:'older'});
  await page.evaluate(()=>window.__codexWebuiDebug.notify('thread/deleted',{threadId:'first'}));
  await row('first').waitFor({state:'detached'});
  assert.equal(await page.evaluate(()=>window.__codexWebuiDebug.state.active),null);
  failInitialList=true;
  await page.goto(base+'/?account=default&thread=older');
  await page.locator('.history-load-error').waitFor();
  assert.equal(address().get('thread'),'older');
  assert(!await page.locator('#emptyState').isVisible());
  assert(!await prompt.evaluate(el=>el.closest('[inert]')));
  await prompt.fill('列表重试时的草稿');
  console.log('PASS initial list failure keeps the requested thread and permits editing');
  await page.locator('.history-load-error button').click();
  await page.locator('.user-message').waitFor();
  assert.equal(await page.locator('#threadTitle').innerText(),'任务 older');
  assert.equal(await page.title(),'任务 older — Codex Cage');
  assert.equal(address().get('thread'),'older');
  assert(!await page.locator('#composer').evaluate(el=>el.inert));
  assert.equal(await prompt.inputValue(),'列表重试时的草稿');
  console.log('PASS retry opens the requested conversation with its latest draft');
  async function openTab(button,account,owner,keyboard=false){
    const origin=page.url(),draft=await prompt.inputValue();
    const opened=page.context().waitForEvent('page',{timeout:5000});
    if(keyboard)await button.press('Enter');
    else await button.click();
    const tab=await opened;
    try{
      await tab.locator('.user-message').waitFor({timeout:10000});
      const params=new URL(tab.url()).searchParams;
      assert.equal(params.get('account'),account);
      assert.equal(params.get('thread'),'first');
      assert.equal(params.get('threadOwner'),owner);
      assert.equal(await tab.locator('#threadTitle').innerText(),'任务 first');
      assert.equal(await tab.title(),'任务 first — Codex Cage');
      assert.equal(await tab.evaluate(()=>window.opener===null),true);
      assert.equal(await tab.evaluate(()=>window.__cageAccounts.current.id),account);
      assert.notEqual(await tab.locator('#prompt').inputValue(),draft);
    }finally{await tab.close()}
    assert.equal(page.url(),origin);
    assert.equal(await prompt.inputValue(),draft);
    assert.equal(page.context().pages().length,1);
  }
  await prompt.fill('private draft');
  const origin=page.url();
  // Hold decoded replies so releasing them drains both lookups without a network race.
  quota={default:[90,100],two:[50,100]};
  await page.evaluate(()=>{
    const read=Response.prototype.json,gate=Promise.withResolvers();
    window.heldQuota=0;
    window.releaseQuota=()=>{Response.prototype.json=read;gate.resolve()};
    Response.prototype.json=async function(){
      const data=await read.call(this);
      if(data?.result?.rateLimits){window.heldQuota++;await gate.promise}
      return data;
    };
  });
  await newBest.click({button:'right'});
  await page.waitForFunction(()=>window.heldQuota===2);
  await best.click({button:'right'});
  await page.waitForFunction(()=>window.heldQuota===4);
  const [pendingTab]=await Promise.all([page.context().waitForEvent('page',{timeout:5000}),best.click()]);
  await page.waitForFunction(()=>window.heldQuota===6);
  await page.locator('#newTask').click({button:'right'});
  assert.equal(address().has('thread'),false);
  await page.goBack();
  await page.locator('.user-message').waitFor();
  assert.equal(page.url(),origin);
  await page.evaluate(()=>window.releaseQuota());
  await pendingTab.locator('.user-message').waitFor({timeout:10000});
  assert.equal(await pendingTab.locator('#threadTitle').innerText(),'任务 first');
  assert.equal(await pendingTab.title(),'任务 first — Codex Cage');
  assert.equal(await pendingTab.evaluate(()=>window.__cageAccounts.current.id),'default');
  await pendingTab.close();
  assert.equal(await page.locator('#threadTitle').innerText(),'任务 older');
  assert.equal(await page.title(),'任务 older — Codex Cage');
  assert.equal(page.url(),origin);
  assert.equal(await prompt.inputValue(),'private draft');
  assert.equal(page.context().pages().length,1);
  console.log('PASS late quota replies cannot take over after leaving and returning to the same address');
  // A new chat must not resume either account's old thread, even on reload.
  await page.evaluate(()=>{
    localStorage.setItem('cage:two:codex-webui-active-thread','first');
    localStorage.setItem('cage:two:codex-webui-project','/workspace/old');
    localStorage.setItem('cage:two:draft:project:/workspace/demo',JSON.stringify({text:'target draft'}));
  });
  for(const account of ['two','default']){
    quota={default:[99,account==='two'?1:100],two:[60,100]};
    const [fresh]=await Promise.all([page.context().waitForEvent('page',{timeout:5000}),newBest.click()]);
    await fresh.locator('.thread-item').first().waitFor({timeout:5000});
    assert.equal(new URL(fresh.url()).search,'?account='+account);
    assert.equal(await fresh.textContent('#projectName'),'demo');
    assert.equal(await fresh.inputValue('#prompt'),'');
    assert(await fresh.locator('#emptyState').isVisible());
    assert(await fresh.evaluate(()=>window.opener===null));
    await fresh.fill('#prompt','separate');
    await fresh.reload();
    await fresh.locator('.thread-item').first().waitFor({timeout:5000});
    assert.equal(await fresh.inputValue('#prompt'),'separate');
    assert(await fresh.locator('#emptyState').isVisible());
    await fresh.close();
    assert.equal(page.url(),origin);
    assert.equal(await prompt.inputValue(),'private draft');
    assert.equal(await page.evaluate(()=>localStorage.getItem('cage:two:codex-webui-active-thread')),'first');
  }
  // Revoke sharing after the directory lookup but before the winner replies.
  quota={default:[0,100],two:[80,100]};
  revokeDuringRead='two';
  const [revoked]=await Promise.all([page.context().waitForEvent('page',{timeout:5000}),newBest.click()]);
  if(!revoked.isClosed())await revoked.waitForEvent('close',{timeout:5000});
  assert.equal(profiles[1].shared,false);
  revokeDuringRead=null;
  profiles[1].shared=true;
  assert.equal(await page.evaluate(()=>localStorage.getItem('cage:two:codex-webui-project')),'/workspace/old');
  assert.equal(page.url(),origin);
  assert.equal(await prompt.inputValue(),'private draft');
  quota={default:[0,100]};
  await newBest.click({button:'right'});
  await page.getByText('No shared account with available quota could be verified.',{exact:true}).waitFor();
  assert.equal(page.url(),origin);
  assert.equal(await prompt.inputValue(),'private draft');
  quota={two:[60,100]};
  await Promise.all([page.waitForEvent('dialog').then(dialog=>dialog.dismiss()),newBest.click({button:'right'})]);
  assert.equal(page.url(),origin);
  assert.equal(await prompt.inputValue(),'private draft');
  page.once('dialog',dialog=>dialog.accept());
  await newBest.click({button:'right'});
  await page.waitForURL(base+'/?account=two');
  await row('first').waitFor();
  assert(await page.locator('#emptyState').isVisible());
  assert.equal(await prompt.inputValue(),'target draft');
  assert.equal(page.context().pages().length,1);
  await page.reload();
  await row('first').waitFor();
  assert.equal(address().get('thread'),null);
  assert.equal(await page.textContent('#projectName'),'demo');
  assert.equal(await prompt.inputValue(),'target draft');
  await page.goto(origin);
  await page.locator('.user-message').waitFor();
  assert.equal(await prompt.inputValue(),'private draft');
  quota={default:[90,100],two:[50,100]};
  console.log('PASS quota new chat isolates both new tabs, handles empty quota, cancellation and full account reload');
  // A different tab enrolled a new shared account and a private one.
  profiles.push({id:'newest',name:'新增账号',shared:true},{id:'private',name:'独立账号',shared:false});
  quota.newest=[95,100];
  quota.private=[100,100];
  quotaReads.length=0;
  await openTab(best,'newest','default');
  assert.deepEqual(quotaReads.sort(),['default','newest','two']);
  profiles.splice(2);
  // Neither a lost directory nor failed quota reads may open a stale account.
  for(const failure of ['directory','quota']){
    quotaReads.length=0;
    if(failure==='directory')await page.route('**/api/profiles',route=>route.abort(),{times:1});
    else quota={};
    const reserved=page.context().waitForEvent('page',{timeout:5000});
    await best.click();
    const blank=await reserved;
    await page.getByText('No shared account with available quota could be verified.',{exact:true}).waitFor();
    if(!blank.isClosed())await blank.waitForEvent('close',{timeout:5000});
    assert.equal(page.context().pages().length,1);
    assert.equal(page.url(),origin);
    assert.equal(await prompt.inputValue(),'private draft');
    assert.deepEqual(quotaReads.sort(),failure==='directory'?[]:['default','two']);
  }
  quotaReads.length=0;
  // Weekly quota caps the apparent winner. A later click must use fresh values.
  quota={default:[99,1],two:[60,100]};
  await openTab(best,'two','default');
  assert.deepEqual(quotaReads.sort(),['default','two']);
  quota={default:[100,100],two:[60,100]};
  await openTab(best,'default',null,true);
  quota={two:[60,100]};
  await Promise.all([
    page.waitForEvent('dialog',{timeout:5000}).then(dialog=>dialog.dismiss()),
    best.click({button:'right'})
  ]);
  assert.equal(page.url(),origin);
  assert.equal(await prompt.inputValue(),'private draft');
  page.once('dialog',dialog=>dialog.accept());
  await best.click({button:'right'});
  await page.waitForURL(url=>url.searchParams.get('account')==='two');
  await page.locator('.user-message').waitFor();
  assert.equal(address().get('thread'),'first');
  assert.equal(address().get('threadOwner'),'default');
  assert.equal(await page.locator('#threadTitle').innerText(),'任务 first');
  assert.notEqual(await prompt.inputValue(),'private draft');
  await page.locator('#newTask').click({button:'right'});
  await best.click({button:'right'});
  await page.locator('.user-message').waitFor();
  assert.equal(address().get('account'),'two');
  assert.equal(address().get('thread'),'first');
  assert.equal(address().get('threadOwner'),'default');
  assert.equal(page.context().pages().length,1);
  assert(!await page.getByText('会话分组',{exact:true}).isVisible());
  await page.evaluate(()=>localStorage.setItem('codex-webui-locale','zh-CN'));
  await page.goto(origin);
  await row('first').getByRole('button',{name:'以最多额度的用户打开',exact:true}).waitFor();
  await page.locator('.user-message').waitFor();
  assert.equal(await prompt.inputValue(),'private draft');
  console.log('PASS highest quota opens in a new or current tab, respects weekly limits and preserves drafts across lookup failures');
  await openTab(asWriter,'default',null);
  await openTab(asWriter,'default',null,true);
  first.cageLastWriter='two';
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await row('first').locator('.thread-writer').filter({hasText:'第二账号'}).waitFor();
  await openTab(asWriter,'two','default');
  page.once('dialog',dialog=>dialog.accept());
  await asWriter.click({button:'right'});
  await page.waitForURL(url=>url.searchParams.get('account')==='two');
  await page.locator('.user-message').waitFor();
  assert.equal(address().get('thread'),'first');
  assert.equal(address().get('threadOwner'),'default');
  assert.equal(await page.locator('#threadTitle').innerText(),'任务 first');
  assert.equal(await asWriter.count(),1);
  assert.notEqual(await prompt.inputValue(),'private draft');
  await page.locator('#newTask').click({button:'right'});
  await asWriter.click({button:'right'});
  await page.locator('.user-message').waitFor();
  assert.equal(address().get('thread'),'first');
  assert.equal(address().get('account'),'two');
  assert.equal(address().get('threadOwner'),'default');
  assert.equal(page.context().pages().length,1);
  assert(!await page.getByText('会话分组',{exact:true}).isVisible());
  console.log('PASS target account opens in a separate tab on click and in place on right-click, including current account');
  revision='same-workspace';
  await page.goto(base+'/?account=default&thread=first');
  await page.locator('.user-message').waitFor();
  await prompt.fill('Keep original project');
  await page.click('#toggleSidePanel');
  await page.click('[data-side-panel-action=git]');
  const panel=page.locator('#gitPanel');
  await panel.getByRole('button',{name:'工作树',exact:true}).click();
  const chat=panel.getByRole('button',{name:'新会话',exact:true});
  await chat.waitFor();
  const [worktree]=await Promise.all([page.context().waitForEvent('page',{timeout:5000}),chat.click()]);
  await worktree.locator('#projectName',{hasText:'alternate'}).waitFor({state:'attached',timeout:5000});
  assert.equal(await worktree.locator('#prompt').inputValue(),'');
  await worktree.close();
  assert.equal(await prompt.inputValue(),'Keep original project');
  assert.equal(address().get('thread'),'first');
  assert.equal(await page.textContent('#projectName'),'demo');
  const quotaLabel='以最多额度的用户打开';
  const treeBest=panel.getByRole('button',{name:quotaLabel,exact:true});
  const sidebarBest=page.locator('.sidebar-top').getByRole('button',{name:quotaLabel,exact:true});
  assert.match(await sidebarBest.getAttribute('title'),/左键.*右键/);
  const [alternate]=await Promise.all([page.context().waitForEvent('page',{timeout:5000}),treeBest.click()]);
  await alternate.locator('.thread-item').first().waitFor({timeout:5000});
  assert.equal(new URL(alternate.url()).search,'?account=two');
  assert.equal(await alternate.textContent('#projectName'),'alternate');
  assert.equal(await alternate.inputValue('#prompt'),'');
  await alternate.close();
  assert.equal(await prompt.inputValue(),'Keep original project');
  await chat.click({button:'right'});
  assert.equal(await page.textContent('#projectName'),'alternate');
  assert.equal(address().get('thread'),null);
  assert.equal(page.context().pages().length,1);
  console.log('PASS worktree chat opens in the selected folder in either tab');
  await page.evaluate(()=>{window.sameDocument=true});
  await sidebarBest.click({button:'right'});
  await page.waitForURL(base+'/?account=two');
  assert.equal(await page.evaluate(()=>window.sameDocument),true);
  assert.equal(await page.textContent('#projectName'),'alternate');
  assert(await page.locator('#emptyState').isVisible());
  assert.equal(await prompt.inputValue(),'');
  assert.equal(page.context().pages().length,1);
  await row('first').locator('.thread-name').click();
  await page.locator('.user-message').waitFor();
  await sidebarBest.click({button:'right'});
  await page.locator('#emptyState').waitFor();
  assert.equal(address().get('thread'),null);
  assert.equal(address().get('account'),'two');
  assert.equal(page.context().pages().length,1);
  console.log('PASS new chat on the highest quota account switches in place and starts fresh when already selected');
  assert.deepEqual(errors,[]);
  console.log('PASS history pagination, draft reload, project isolation, branch lookup, cross-account search and navigation');
}finally{await browser.close()}

// A native unread position is not evidence of a new reply in this browser.
import {workbench} from './offline-workbench.mjs';
const reply=id=>({id,status:'completed',items:[{id:'item-'+id,type:'agentMessage',text:'Answer '+id}]});
const readingThread={id:'reader',cwd:'/workspace',name:'Reader',status:{type:'idle'},turns:[reply('one')],cageLastReply:{id:'one',at:1}};
await workbench({handle(method){
  if(method==='thread/list')return {data:[readingThread],readStates:{reader:{revision:'account',firstUnread:{}}}};
  if(['thread/read','thread/resume'].includes(method))return {thread:readingThread};
  if(method==='thread/turns/list')return {data:readingThread.turns.slice().reverse()};
}},async({page,calls,notify})=>{
  assert.equal(await page.locator('.new-chat-quota').count(),0);
  const row=page.locator('.thread-item[data-id="reader"]');
  await row.waitFor();
  const dot=page.locator('.thread-unread[data-id="reader"]');
  assert.equal(await dot.count(),0);
  readingThread.turns.push(reply('two'));
  readingThread.cageLastReply={id:'two',at:2};
  notify('turn/completed',{threadId:'reader',turn:{...reply('two'),completedAt:2}});
  await dot.waitFor();
  await row.locator('.thread-name').click();
  await page.getByText('Answer two',{exact:true}).waitFor();
  await dot.waitFor({state:'detached'});
  await page.reload();
  await row.waitFor();
  assert.equal(await dot.count(),0);
  assert(!calls.some(c=>c.method==='thread/readState/update'));
});
