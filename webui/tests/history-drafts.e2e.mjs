import {strict as assert} from 'node:assert';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {launchOptions} from './browser-runtime.mjs';

const browser=await chromium.launch(launchOptions());
try{
  const page=await browser.newPage({viewport:{width:1360,height:820}});
  page.setDefaultTimeout(10000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const base='http://cage-fixture.test';
  const profiles=[{id:'default',name:'主账号',shared:true},{id:'two',name:'第二账号',shared:true}];
  const summary=(id,owner='default')=>({id,cageRoot:id,cageOwner:owner,cageShared:true,cwd:'/workspace/demo',
    name:'任务 '+id,updatedAt:1700000000,gitInfo:{branch:'feat/'+id},status:{type:'notLoaded'}});
  const first=summary('first'),older=summary('older'),matched=summary('match','two');
  let offline=true,partial=false;
  const retries=[],fileRequests=[];
  let delayRead;
  async function startRetry(){
    const ready=Promise.withResolvers();
    retries.push(ready);
    await page.locator('#sharedHistoryNotice button').click();
    return await Promise.race([ready.promise,page.waitForTimeout(3000).then(()=>{throw Error('No retry request')})]);
  }
  await page.routeWebSocket('**/ws',ws=>{
    ws.onMessage(async raw=>{
      const {id,method,params}=JSON.parse(raw);
      let result={data:[]};
      if(method==='host/thread/import'){assert.equal(params.threadId,'first');result={thread:older}}
      if(method==='model/list')result={data:[{id:'model',model:'model',isDefault:true}]};
      if(method==='cage/list'){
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
            ...(thread===matched?[{id:'past-result',type:'agentMessage',sharedHistory:true,text:'[旧报告](./report.txt)'}]:[]),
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
  await page.route('**/*',async route=>{
    const path=new URL(route.request().url()).pathname;
    const json=data=>route.fulfill({json:data});
    if(path.endsWith('/api/files/download')){
      const url=new URL(route.request().url());
      fileRequests.push([route.request().method(),path,url.searchParams.get('path')]);
      if(url.searchParams.get('path')==='/tmp/old.txt')return route.fulfill({status:404});
      return route.fulfill({body:path+' '+url.searchParams.get('cwd'),contentType:'text/plain'});
    }
    if(path==='/api/auth/status')return json({authenticated:true,multiAccount:true});
    if(path==='/api/profiles')return json(profiles);
    if(path.endsWith('/api/attention')){
      if(path.startsWith('/_profiles/two/'))return json({waiting:[{threadId:'other',kind:'approval'}]});
      const active=new URL(route.request().url()).searchParams.get('threadId');
      return json({waiting:active==='older'?[]:[{threadId:'older',kind:'question'}],
        requests:active==='older'?[{id:8,method:'item/tool/requestUserInput',params:{
          threadId:'older',turnId:'turn1',questions:[{id:'q',question:'请选择项目'}]
        }}]:[],finished:[{threadId:'first',turnId:'t1',status:'completed'}]});
    }
    if(path.endsWith('/api/config'))return json({home:'/home/dev',defaultCwd:'/workspace/demo'});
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
  await page.reload();
  await page.locator('.user-message').waitFor();
  assert.equal(await prompt.inputValue(),'会话草稿');
  await page.locator('.cage-questions').waitFor();
  assert.equal(await page.locator('.cage-questions').count(),1);
  await page.locator('#newTask').click();
  assert.equal(await prompt.inputValue(),'项目草稿');
  assert.equal(address().has('thread'),false);
  await page.goBack();
  await page.waitForFunction(()=>window.__codexWebuiDebug.state.active?.id==='older');
  assert.equal(await prompt.inputValue(),'会话草稿');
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
  console.log('PASS stale thread read cannot replace a newer navigation');
  console.log('PASS direct thread URL overrides last thread, back and forward restore drafts');
  await page.click('#sidebarSearchButton');
  await page.fill('#threadSearch','feat/first');
  await row('first').waitFor();
  await page.fill('#threadSearch','needle');
  await row('match').click();
  await page.locator('.history-match').waitFor();
  for(const [name,owner,project] of [['旧报告','default','original'],['新报告','two','demo']]){
    await page.getByRole('link',{name,exact:true}).click();
    await page.locator('#filePreviewContent pre').waitFor();
    assert.equal(await page.locator('#filePreviewContent pre').innerText(), '/_profiles/'+owner+'/api/files/download /workspace/'+project);
    await page.keyboard.press('Escape');
  }
  assert.match(await page.getByRole('link',{name:'图表',exact:true}).getAttribute('data-image-src'),/^\/_profiles\/two\/api\/images\/local/);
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
  await page.click('#newTask');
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
  await page.locator('.thread-item.thread-unread[data-id="first"]').waitFor();
  await notify('thread/archived',{threadId:'older'});
  await row('older').waitFor({state:'detached'});
  await notify('thread/unarchived',{threadId:'older'});
  await page.evaluate(()=>window.__codexWebuiDebug.notify('thread/deleted',{threadId:'first'}));
  await row('first').waitFor({state:'detached'});
  assert.equal(await page.evaluate(()=>window.__codexWebuiDebug.state.active),null);
  assert.deepEqual(errors,[]);
  console.log('PASS history pagination, draft reload, project isolation, branch lookup, cross-account search and navigation');
}finally{await browser.close()}
