import {WorkstationPlugins} from '../cage-plugins.js';
import {memoryCatalog} from './plugin-fixture.mjs';
import {mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {MemoryService} from "../plugins/memory/memory-mcp.js";
import assert from 'node:assert/strict';
import {withPanel} from './panel-fixture.mjs';
import {ExpectedRejection,expectRequests} from './fixture-outcomes.mjs';

const manual={id:1,version:1,scope:'global',target:'',enabled:true,text:'Save'};
const auto={...manual,id:2,version:3,text:'Concise replies'};
const candidate={id:7,scope:'project',target:'/workspace/another',text:'<b>Use Bun</b>',state:'conflict',count:2,evidence:['Save','<img src=x>']};
const learning={semantic:{messages:47,conversations:9,recurring:4},organization:{enabled:false,undoId:0},enabled:true,pending:0,autoIds:[2],candidates:[candidate,{...candidate,id:8,text:'Second suggestion',state:'confirm',pattern:{days:2,similarity:95.7}}]};
const snapshot={provider:'builtin',capture:true,enabled:true,learning,items:[manual,auto]};
let failSave=true;
await withPanel((method,p)=>{
  if(method==='host/cagePlugins')return memoryCatalog();
  if(method!=='host/memory')return;
  switch(p.action){
    case 'candidateSave':
      if(failSave){failSave=false;throw new ExpectedRejection('busy')}
      assert(learning.candidates.some(item=>item.id===p.id));
      snapshot.items.push({...manual,id:3,scope:p.scope,target:p.target,text:p.text});
      learning.candidates=learning.candidates.filter(item=>item.id!==p.id);
      break;
    case 'candidateReject':learning.candidates=learning.candidates.filter(item=>item.id!==p.id);break;
    case 'autoUndo':
      assert.equal(snapshot.items.find(i=>i.id===p.id).version,p.version);
      snapshot.items=snapshot.items.filter(i=>i.id!==p.id);
      learning.autoIds=learning.autoIds.filter(id=>id!==p.id);
      break;
    case 'historyReview':learning.pending=3;break;
    case 'candidateClear':learning.pending=0;learning.candidates=[];break;
    case 'organizationSwitch':learning.organization={enabled:p.enabled,undoId:1};break;
    case 'organizationUndo':assert.equal(p.id,1);learning.organization={enabled:false,undoId:0};break;
    case 'learningSwitch':learning.enabled=p.enabled;break;
    case 'capture':snapshot.capture=p.capture;break;
    case 'provider':snapshot.provider=p.provider;break;
    case 'list':break;
    default:throw Error(p.action);
  }
  return snapshot;
},async(page,calls)=>{
  const panel=page.locator('#generalPreferences'),view=panel.locator('.memory-learning');
  const click=(area,name)=>area.getByRole('button',{name,exact:true}).click();
  const text=(area,value)=>area.getByText(value,{exact:true});
  const open=async(locale,title)=>{
    await page.selectOption('#languageSelect',locale,{force:true});
    await page.keyboard.press('Control+Shift+u');
    await text(panel,title).click();
    await view.waitFor();
  };
  await open('zh-CN','本地共享记忆');
  page.once('dialog',d=>d.accept());
  await click(view,'开启整理');
  await text(view,'暂停整理').waitFor();
  await text(view,'语义统计').waitFor();
  assert((await view.textContent()).includes('47'));
  page.once('dialog',d=>d.accept());
  await click(view,'撤销最近一次整理');
  await text(view,'开启整理').waitFor();
  const first=view.locator('article').first();
  await text(first,'请核对冲突').waitFor();
  await text(first,candidate.text).waitFor();
  await text(first,'查看依据').click();
  for(const value of candidate.evidence)await text(first,value).waitFor();
  assert.equal(await first.locator('img,b').count(),0);
  assert.deepEqual(await view.locator('data').allTextContents(),['2','0','2','2','2']);
  await click(first,'编辑');
  await text(first.locator('small'),candidate.target).waitFor();
  const editor=first.getByLabel('修改候选记忆');
  await editor.fill('Reviewed');
  await first.getByLabel('记忆范围').selectOption('session');
  await text(first,'one').waitFor();
  const alert=page.waitForEvent('dialog').then(async d=>{await d.accept();assert.match(d.message(),/busy/)});
  await click(first,'保存记忆');
  await alert;
  assert.equal(await editor.inputValue(),'Reviewed');
  assert.deepEqual(snapshot.items,[manual,auto]);
  await click(first,'保存记忆');
  await text(panel,'Reviewed').waitFor();
  assert.deepEqual(snapshot.items,[manual,auto,{...manual,id:3,scope:'session',target:'one',text:'Reviewed'}]);
  await text(first,'Second suggestion').waitFor();
  await text(first,'重复话题').waitFor();
  assert((await first.textContent()).includes('95.7%'));
  assert.equal(await first.getByRole('button',{name:'保存记忆'}).count(),0);
  await click(first,'编辑');
  assert.equal(await first.getByLabel('修改候选记忆').inputValue(),'');
  await click(first,'取消');
  page.once('dialog',d=>d.accept());
  await click(first,'不再建议');
  await text(view,'暂无候选记忆').waitFor();
  page.once('dialog',d=>d.accept());
  await click(panel,'撤销自动保存');
  await text(panel,auto.text).waitFor({state:'detached'});
  assert.deepEqual(snapshot.items.map(i=>i.id),[1,3]);
  await page.goto('https://cage-fixture.test/');
  await page.waitForFunction(()=>document.querySelector('#threadTitle')?.textContent==='Demo');
  await open('en','Local shared memory');
  await text(view,'No suggestions yet').waitFor();
  await text(panel,'Reviewed').waitFor();
  assert.equal(await text(panel,auto.text).count(),0);
  page.once('dialog',d=>d.dismiss());
  await click(view,'Review recent history');
  expectRequests(calls,'host/memory',[],'historyReview');
  page.once('dialog',d=>d.accept());
  await click(view,'Review recent history');
  await text(view,'3').waitFor();
  await text(view,'History reviewed. Refresh to see the latest learning results.').waitFor();
  expectRequests(calls,'host/memory',[{days:30}],'historyReview');
  page.once('dialog',d=>d.accept());
  await click(view,'Clear suggestions');
  await text(view,'Clear suggestions').waitFor({state:'detached'});
  page.once('dialog',d=>d.accept());
  await click(view,'Disable learning');
  await text(view,'Enable learning').waitFor();
  assert.equal(await text(view,'Review recent history').count(),0);
  await click(view,'Enable learning');
  await text(view,'Disable learning').waitFor();
  page.once('dialog',d=>d.dismiss());
  await click(panel,'Disable automatic capture');
  assert.equal(snapshot.capture,true);
  page.once('dialog',d=>d.accept());
  await click(panel,'Disable automatic capture');
  await text(view,'Learning is paused. Enable automatic capture and recall to resume.').waitFor();
  assert.equal(await text(view,'Review recent history').count(),0);
  await click(panel,'Enable automatic capture');
  await text(view,'Review recent history').waitFor();
  await panel.getByLabel('Memory service').selectOption('socket');
  page.once('dialog',d=>d.accept());
  await click(panel,'Apply service');
  await view.waitFor({state:'detached'});
  assert.deepEqual(snapshot.items.map(i=>i.id),[1,3]);
  expectRequests(calls,'host/memory',[{enabled:false},{enabled:true}],'learningSwitch');
  expectRequests(calls,'host/memory',[{id:8}],'candidateReject');
  expectRequests(calls,'host/memory',[{id:2,version:3}],'autoUndo');
  console.log('PASS bilingual learning controls, safe review, failed save retry, scope, reload, undo and custom provider');
});

// Verify what a second workstation actually stores and recalls, independently
// of the simulated failures, conflicts and unusual text in the first fixture.
const home=mkdtempSync(join(tmpdir(),'cage-browser-learning-'));
const workers=[];
try{
  const first=new MemoryService(home);
  workers.push(first);
  const second=new MemoryService(home);
  workers.push(second);
  for(const api of workers){
    api.store.embed=async()=>null;
    api.remote=async()=>assert.fail('external memory provider');
  }
  for(const [api,id,threadId,cageThreadRoot,text] of [
    [first,'a','source',undefined,'这个项目用 Bun'],
    [second,'b','continuation','source','we use bun'],
    [second,'c','independent',undefined,'use bun for dependencies']
  ]){
    api.submitted(id,{threadId,cageThreadRoot,cwd:'/workspace/other',input:[{type:'text',text}]});
    await api.completed({turn:{id,status:'completed'}});
    await api.learn.drain();
  }
  const recall=(api,cwd)=>api.recall({threadId:'fresh',cwd,query:'bun'});
  assert.deepEqual(await recall(first,'/workspace/other'),[]);
  const plugin=new WorkstationPlugins({memory:()=>second,command:'bun',script:'fixture',
    request:async(method,p)=>{
      if(method==='config/read')return {config:{}};
      if(method==='mcpServerStatus/list')return {data:[]};
      if(method==='thread/read')return {thread:{id:p.threadId,cwd:'/workspace/demo',ephemeral:false}};
      throw Error(method);
    }});
  await withPanel((method,p)=>{
    assert.notEqual(method,'host/memory');
    if(method==='host/cagePlugins')return plugin.rpc(p);
  },async page=>{
    await page.selectOption('#languageSelect','zh-CN',{force:true});
    await page.keyboard.press('Control+Shift+u');
    const settings=page.locator('#generalPreferences');
    await settings.getByText('本地共享记忆',{exact:true}).click();
    const article=settings.locator('.memory-learning article');
    await article.getByText('/workspace/other',{exact:true}).waitFor();
    assert.equal(await article.locator('data').textContent(),'2');
    await article.getByText('查看依据').click();
    assert.equal(await article.locator('time').count(),2);
    await article.getByRole('button',{name:'保存记忆',exact:true}).click();
    await settings.getByText('暂无候选记忆').waitFor();
    await settings.getByText('本项目统一使用 bun 管理依赖。',{exact:true}).waitFor();
    assert.deepEqual(await recall(first,'/workspace/demo'),[]);
    assert.deepEqual(await recall(first,'/workspace/other'),[{scope:'project',text:'本项目统一使用 bun 管理依赖。'}]);
  });
  plugin.close();
  for(const api of workers.splice(0))api.store.db.close();
  const afterRestart=new MemoryService(home);
  workers.push(afterRestart);
  const saved=await afterRestart.change({action:'list'});
  assert.deepEqual(saved.learning.candidates,[]);
  assert.deepEqual(saved.items.map(i=>[i.scope,i.target,i.text]),[['project','/workspace/other','本项目统一使用 bun 管理依赖。']]);
  console.log('PASS shared database, logical handoff, review in another project, scoped recall and restart');
}finally{
  for(const api of workers)api.store.db.close();
  rmSync(home,{recursive:true,force:true});
}

// Exercise the composer and settings against the same real isolated database.
const dir=mkdtempSync(join(tmpdir(),'manual-equivalence-'));
const writer=new MemoryService(dir),reader=new MemoryService(dir);
try{
  writer.store.embed=async texts=>texts.map(()=>Float32Array.of(1));
  const records=async()=>(await reader.change({action:'list'})).items;
  await withPanel((method,p)=>method==='host/memory'?writer.change(p):method==='host/cagePlugins'?memoryCatalog():undefined,async(page,calls)=>{
    const save=async text=>{
      await page.fill('#prompt',text);
      await page.click('#sendButton');
    };
    const cleared=()=>page.waitForFunction(()=>!document.querySelector('#prompt').value);
    await page.selectOption('#languageSelect','zh-CN',{force:true});
    await save('/remember 默认使用中文回答');
    await cleared();
    const original=await records();
    assert.deepEqual(original.map(i=>i.text),['默认使用中文回答']);
    await save('/remember global 请始终用中文回复');
    await cleared();
    assert.equal(await page.locator('#toast').textContent(),'已有相同含义的记忆，已保留原条目。');
    assert.deepEqual(await records(),original);
    const old='保留原始文件名 {old}',next='请保留文件原来的名称 {next}';
    await save('/remember project '+old);
    await cleared();
    const before=await records();
    const compare=async(accept,act)=>{
      const dialog=page.waitForEvent('dialog').then(async d=>{
        const message=d.message();
        if(accept)await d.accept();else await d.dismiss();
        assert(message.includes(old)&&message.includes(next),message);
        return message;
      });
      await act();
      return dialog;
    };
    const draft='/remember project '+next;
    assert.match(await compare(false,()=>save(draft)),/同时保留/);
    assert.equal(await page.inputValue('#prompt'),draft);
    assert.deepEqual(await records(),before);
    assert.match(await compare(true,()=>page.click('#sendButton')),/同时保留/);
    await cleared();
    assert.deepEqual((await records()).map(i=>i.text),[next,old,original[0].text]);
    await page.goto('https://cage-fixture.test/');
    await page.waitForFunction(()=>document.querySelector('#threadTitle')?.textContent==='Demo');
    await page.selectOption('#languageSelect','en',{force:true});
    await page.keyboard.press('Control+Shift+u');
    const panel=page.locator('#generalPreferences');
    await panel.getByText('Local shared memory',{exact:true}).click();
    const input=panel.getByLabel('Memory text',{exact:true});
    const add=()=>panel.getByRole('button',{name:'Add memory',exact:true}).click();
    await input.fill('Please reply in Chinese');
    await add();
    await page.locator('#toast').getByText('An equivalent memory already exists. Kept the original.',{exact:true}).waitFor();
    assert.equal((await records()).length,3);
    await panel.getByLabel('Memory scope',{exact:true}).selectOption('session');
    await input.fill(old);
    await add();
    await panel.getByText(old,{exact:true}).nth(1).waitFor();
    await panel.getByLabel('Memory scope',{exact:true}).selectOption('session');
    await input.fill(next);
    assert.match(await compare(false,add),/Keep both/);
    assert.equal(await input.inputValue(),next);
    assert.equal((await records()).length,4);
    assert.match(await compare(true,add),/Keep both/);
    await panel.getByText(next,{exact:true}).nth(1).waitFor();
    const after=await records();
    assert.deepEqual(after.slice(0,2).map(r=>[r.text,r.scope,r.target]),[[next,'session','one'],[old,'session','one']]);
    assert.deepEqual(after.slice(3),before);
    const card=panel.locator('.memory-entry').first();
    await card.getByRole('button',{name:'Edit',exact:true}).click();
    await card.getByLabel('Edit memory').fill('Draft');
    assert.equal(await card.getByRole('button',{name:'Delete',exact:true}).count(),0);
    await card.getByRole('button',{name:'Cancel',exact:true}).click();
    await card.getByRole('button',{name:'Delete',exact:true}).waitFor();
    assert.deepEqual(await records(),after);
    assert(!calls.some(c=>['turn/start','turn/steer'].includes(c.method)));
  });
  console.log('PASS manual equivalence, bilingual comparison, draft cancellation, confirmed saves, scope and reload');
}finally{
  writer.store.db.close();reader.store.db.close();
  rmSync(dir,{recursive:true,force:true});
}

// Exercise routing independently of automatic capture after a successful turn.
{
  const pending=Promise.withResolvers(),entered=Promise.withResolvers();
  let attempts=0;
  await withPanel(async(method,p)=>{
    if(method==='host/cagePlugins')return memoryCatalog();
    if(method==='host/memory'&&p.action==='add'){
      attempts++;
      if(attempts===1)throw new ExpectedRejection('Storage is offline');
      if(attempts===2){entered.resolve();await pending.promise}
      return {provider:'builtin',items:[],enabled:true};
    }
    if(method==='turn/start')return {turn:{id:'chat',status:'inProgress',items:[]}};
    if(method==='turn/steer')return {turnId:'chat'};
  },async(page,calls)=>{
    await page.selectOption('#languageSelect','en',{force:true});
    const prompt=page.locator('#prompt'),send=page.locator('#sendButton');
    const submit=async text=>{await prompt.fill(text);await send.click()};
    const messages=()=>calls.filter(c=>['turn/start','turn/steer'].includes(c.method));
    await prompt.fill('/rem');
    await prompt.press('Tab');
    assert.equal(await prompt.inputValue(),'/remember ');
    await submit('/remember project');
    await page.locator('#toast').getByText('Enter the text to save after /remember.',{exact:true}).waitFor();
    assert.equal(await prompt.inputValue(),'/remember project');
    assert.equal(attempts,0);
    const command='/remember session Keep the first example';
    await submit(command);
    await page.locator('#toast').getByText('Storage is offline',{exact:true}).waitFor();
    assert.equal(await prompt.inputValue(),command);
    await prompt.press('Enter');
    await entered.promise;
    await page.locator('#composerProgress').getByText('Saving local memory…',{exact:true}).waitFor();
    assert(await send.isDisabled());
    await prompt.press('Enter');
    await submit('/remember A different note');
    await page.locator('#toast').getByText('Saved to local shared memory',{exact:true}).waitFor();
    assert.equal(await prompt.inputValue(),'');
    assert.equal(attempts,3);
    await prompt.fill('new draft');
    pending.resolve();
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    assert.equal(await prompt.inputValue(),'new draft');
    assert.equal(messages().length,0);
    const lines=['记住：这是我引用的例子','项目记住：原话','会话记住: 原话','全局记住：原话','说明 /remember session 示例','/remembered example'];
    for(const text of lines){
      await submit(text);
      await page.waitForFunction(()=>!document.querySelector('#prompt').value&&!document.querySelector('#composerProgress').textContent);
    }
    assert.deepEqual(messages().map(c=>c.params.input[0].text),lines);
    assert.equal(messages()[0].method,'turn/start');
    assert.equal(attempts,3);
    await page.evaluate(()=>{globalThis.__codexWebuiDebug.state.active.projectless=true});
    await submit('/remember project Missing project');
    await page.locator('#toast').getByText('Open a project conversation before using /remember project.',{exact:true}).waitFor();
    assert.equal(await prompt.inputValue(),'/remember project Missing project');
    assert.equal(attempts,3);
    await page.evaluate(()=>{globalThis.__codexWebuiDebug.state.active.projectless=false});
    await page.evaluate(()=>globalThis.__codexWebuiDebug.syncTurnSnapshot({id:'chat',status:'inProgress',items:[]}));
    await prompt.fill('/remember project Keep file extensions');
    assert.equal(await send.getAttribute('aria-label'),'Save memory');
    assert(await page.locator('#enqueue').isHidden());
    await page.evaluate(()=>document.querySelector('#enqueue').click());
    await send.click();
    await page.waitForFunction(()=>!document.querySelector('#prompt').value);
    const session={scope:'session',target:'one',text:'Keep the first example',pinned:true};
    expectRequests(calls,'host/memory',[session,session,{scope:'global',target:'',text:'A different note',pinned:true},{scope:'project',target:'/workspace/demo',text:'Keep file extensions',pinned:true}],'add');
    assert.equal(messages().length,lines.length);
    assert(!calls.some(c=>c.method==='turn/interrupt'||c.method==='host/queue'&&c.params.action==='add'));
    assert.equal(await send.getAttribute('data-submit-mode'),'pause');
    console.log('PASS /remember routing, empty input, failed retry, delayed receipt, old prefixes and active turn isolation');
  });
}

// Use two independent connections for the receipt and the durable result.
{
  const home=mkdtempSync(join(tmpdir(),'compound-'));
  const writer=new MemoryService(home),reader=new MemoryService(home);
  try{
    writer.store.embed=async()=>null;
    const original='默认使用中文回复',short='请保持内容简洁';
    const [language]=(await reader.change({action:'add',scope:'global',text:original})).items;
    const list=async()=>(await reader.change({action:'list'})).items;
    await withPanel((method,p)=>method==='host/memory'?writer.change(p):method==='host/cagePlugins'?memoryCatalog():undefined,async(page,calls)=>{
      const prompt=page.locator('#prompt');
      const submit=async text=>{
        await prompt.fill('/remember '+text);
        await page.click('#sendButton');
      };
      const cleared=()=>page.waitForFunction(()=>document.querySelector('#prompt').value==='');
      const receipt=async act=>{
        const alert=page.waitForEvent('dialog').then(async d=>{
          await d.accept();
          assert.equal(d.type(),'alert');
          return d.message();
        });
        await act();
        return alert;
      };
      await page.selectOption('#languageSelect','zh-CN',{force:true});
      const compound='始终使用中文回答，'+short;
      await submit(compound);
      await cleared();
      assert.deepEqual(await page.locator('#toast data').allTextContents(),['1','1']);
      assert.match(await page.locator('#toast').innerText(),/已保存.*已跳过重复项/);
      const [style,unchanged]=await list();
      assert.deepEqual(unchanged,language);
      assert.equal(style.text,short);
      assert.equal(style.pinned,true);
      await submit(compound);
      await cleared();
      assert.deepEqual(await page.locator('#toast data').allTextContents(),['0','2']);
      assert.deepEqual(await list(),[style,language]);
      const conflict='始终用英文回复，保持简洁';
      assert.match(await receipt(()=>submit(conflict)),/已保存 0 条，跳过 1 条重复项。.*冲突.*\n\n始终用英文回复$/);
      assert.equal(await prompt.inputValue(),'/remember '+conflict);
      assert.deepEqual(await list(),[style,language]);
      await page.goto('https://cage-fixture.test/');
      await page.waitForFunction(()=>document.querySelector('#threadTitle')?.textContent==='Demo');
      await page.selectOption('#languageSelect','en',{force:true});
      await page.keyboard.press('Control+Shift+u');
      const panel=page.locator('#generalPreferences');
      await panel.getByText('Local shared memory',{exact:true}).click();
      await panel.getByLabel('Memory text',{exact:true}).fill('Reply in English; keep replies brief; start with the conclusion');
      const message=await receipt(()=>panel.getByRole('button',{name:'Add memory',exact:true}).click());
      assert.match(message,/Saved 1.*Skipped 1.*conflict.*\n\nReply in English$/);
      await panel.getByText('start with the conclusion',{exact:true}).waitFor();
      const after=await list();
      assert.equal(after[0].text,'start with the conclusion');
      assert.equal(after[0].pinned,false);
      assert.deepEqual(after.slice(1),[style,language]);
      const other=['始终使用中文来回答','请保持内容简洁呀'];
      writer.store.embed=async texts=>texts.map(t=>t.includes('中文')?Float32Array.of(1,0):Float32Array.of(0,1));
      const {items:before}=await reader.change({action:'import',items:other.map(text=>({scope:'session',target:'one',text}))});
      await panel.getByLabel('Memory scope',{exact:true}).selectOption('session');
      const input=panel.getByLabel('Memory text',{exact:true});
      await input.fill(compound);
      for(const accept of [false,true]){
        const dialog=page.waitForEvent('dialog').then(async d=>{
          const message=d.message();
          if(accept)await d.accept();else await d.dismiss();
          assert.equal(d.type(),'confirm');
          assert(message.includes('Keep all')&&[...other,compound].every(text=>message.includes(text)),message);
        });
        await panel.getByRole('button',{name:'Add memory',exact:true}).click();
        await dialog;
        if(!accept){
          assert.equal(await input.inputValue(),compound);
          assert.deepEqual(await list(),before);
        }
      }
      await panel.getByText('始终使用中文回答',{exact:true}).waitFor();
      const confirmed=await list();
      assert.deepEqual(confirmed.slice(2),before);
      assert.deepEqual(confirmed.slice(0,2).map(r=>[r.scope,r.text]),[['session',short],['session','始终使用中文回答']]);
      assert(!calls.some(c=>['turn/start','turn/steer'].includes(c.method)));
    });
    console.log('PASS compound preferences, retry counts, retained conflict drafts and partial saves across locales');
  }finally{
    writer.store.db.close();reader.store.db.close();
    rmSync(home,{recursive:true,force:true});
  }
}
