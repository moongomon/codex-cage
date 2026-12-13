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
  const base='http://localhost:8899';
  const profiles=[{id:'default',name:'主账号',shared:true},{id:'two',name:'第二账号',shared:true}];
  const summary=(id,owner='default')=>({id,cageRoot:id,cageOwner:owner,cageShared:true,cwd:'/workspace/demo',
    name:'任务 '+id,updatedAt:1700000000,gitInfo:{branch:'feat/'+id},status:{type:'notLoaded'}});
  const first=summary('first'),older=summary('older'),matched=summary('match','two');
  await page.routeWebSocket('**/ws',ws=>{
    ws.onMessage(raw=>{
      const {id,method,params}=JSON.parse(raw);
      let result={data:[]};
      if(method==='model/list')result={data:[{id:'model',model:'model',isDefault:true}]};
      if(method==='cage/list'){
        if(params.searchTerm)result={data:params.searchTerm==='needle'?[{...matched,searchSnippet:'the needle'}]:[]};
        else if(params.cursor)result={data:[first,older],nextCursor:null};
        else result={data:[first],nextCursor:{default:'next'}};
      }
      if(method==='cage/read'){
        const thread=[first,older,matched].find(t=>t.id===params.threadId);
        result={thread:{...thread,cageHistoryLimit:180000,cageHistoryBytes:188876,
          turns:[{status:'completed',id:'turn1',items:[{type:'userMessage',id:'item1',content:[{type:'text',text:'the needle'}]}]}]}};
      }
      if(method==='host/queue')result={items:[]};
      ws.send(JSON.stringify({id,type:'rpc/result',result}));
    });
    ws.send(JSON.stringify({type:'bridge/status',status:'connected'}));
  });
  await page.route('**/*',async route=>{
    const path=new URL(route.request().url()).pathname;
    const json=data=>route.fulfill({json:data});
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
  await page.goto(base);
  await row('first').waitFor();
  await prompt.fill('项目草稿');
  await page.locator('.history-more').click();
  await row('older').waitFor();
  assert.equal(await row('first').count(),1);
  await page.locator('.attention-list button').filter({hasText:'等待审批 · 第二账号'}).waitFor();
  await page.locator('.attention-list button').filter({hasText:'已完成'}).waitFor();
  await page.locator('.attention-list button').filter({hasText:'等待回答'}).click();
  await page.locator('.cage-questions').waitFor();
  await page.locator('.user-message').waitFor();
  assert.equal(await prompt.inputValue(),'');
  await prompt.fill('会话草稿');
  await page.reload();
  await page.locator('.user-message').waitFor();
  assert.equal(await prompt.inputValue(),'会话草稿');
  await page.locator('.cage-questions').waitFor();
  assert.equal(await page.locator('.cage-questions').count(),1);
  await page.locator('#newTask').click();
  assert.equal(await prompt.inputValue(),'项目草稿');
  await page.click('#sidebarSearchButton');
  await page.fill('#threadSearch','feat/first');
  await row('first').waitFor();
  await page.fill('#threadSearch','needle');
  await row('match').click();
  await page.locator('.history-match').waitFor();
  assert.match(await page.locator('#sharedHistoryNotice').innerText(),/188,?876.*仅发送最近.*180,?000.*按需检索/);
  assert.equal(await prompt.inputValue(),'');
  assert.deepEqual(errors,[]);
  console.log('PASS history pagination, draft reload, project isolation, branch lookup, cross-account search and navigation');
}finally{await browser.close()}
