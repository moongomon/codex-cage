import {mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {MemoryService} from "../memory-mcp.js";
import assert from 'node:assert/strict';
import {withPanel} from './panel-fixture.mjs';
import {ExpectedRejection,expectRequests} from './fixture-outcomes.mjs';

const manual={id:1,version:1,scope:'global',target:'',enabled:true,text:'Save'};
const auto={...manual,id:2,version:3,text:'Concise replies'};
const candidate={id:7,scope:'project',target:'/workspace/another',text:'<b>Use Bun</b>',state:'conflict',count:2,evidence:['Save','<img src=x>']};
const learning={enabled:true,pending:0,autoIds:[2],candidates:[candidate,{...candidate,id:8,text:'Second suggestion',state:'pending'}]};
const snapshot={provider:'builtin',capture:true,enabled:true,learning,items:[manual,auto]};
let failSave=true;
await withPanel((method,p)=>{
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
  const first=view.locator('article').first();
  await text(first,'请核对冲突').waitFor();
  await text(first,candidate.text).waitFor();
  await text(first,'查看依据').click();
  for(const value of candidate.evidence)await text(first,value).waitFor();
  assert.equal(await first.locator('img,b').count(),0);
  assert.deepEqual(await view.locator('data').allTextContents(),['2','0','2','2']);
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
  for(const [api,id,threadId,cageMemoryRoot,text] of [
    [first,'a','source',undefined,'这个项目用 Bun'],
    [second,'b','continuation','source','we use bun'],
    [second,'c','independent',undefined,'use bun for dependencies']
  ]){
    api.submitted(id,{threadId,cageMemoryRoot,cwd:'/workspace/other',input:[{type:'text',text}]});
    await api.completed({turn:{id,status:'completed'}});
    await api.learn.drain();
  }
  const recall=(api,cwd)=>api.recall({threadId:'fresh',cwd,query:'bun'});
  assert.deepEqual(await recall(first,'/workspace/other'),[]);
  await withPanel((method,p)=>method==='host/memory'?second.change(p):undefined,async page=>{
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
