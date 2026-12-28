import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {MemoryService} from '../plugins/memory/memory-mcp.js';
import {WorkstationPlugins} from '../cage-plugins.js';
import manifest from '../plugins/memory/ui/cage-memory.manifest.json' with {type:'json'};
import {withPanel} from './panel-fixture.mjs';
import {ExpectedRejection} from './fixture-outcomes.mjs';

const home=mkdtempSync(join(tmpdir(),'plugin-ui-'));
const service=new MemoryService(home),other=new MemoryService(home);
service.store.embed=other.store.embed=async()=>null;
const tools=Object.fromEntries(manifest.contributes.mcp.tools.map(key=>[key,{inputSchema:{type:'object'}}]));
const request=async(method,p)=>{
  if(method==='config/read')return {config:{mcp_servers:{cage_memory:{command:'bun',args:['fixture']}}}};
  if(method==='mcpServerStatus/list')return {data:[{name:'cage_memory',runtimeStatus:null,tools}]};
  if(method==='thread/read')return {thread:{id:p.threadId,ephemeral:false,cwd:'/workspace/demo'}};
  throw Error(method);
};
const host=new WorkstationPlugins({memory:()=>service,command:'bun',script:'fixture',request});
let lost=true,polls=0,expectedError;
try{
  await injectionMessages();
  await withPanel(async(method,p)=>{
    if(method==='host/memory')throw Error('unexpected fallback');
    if(method!=='host/cagePlugins')return;
    if(p.action==='job'){
      polls++;
      return {apiVersion:1,action:'job',job:{jobId:p.jobId,state:'running'}};
    }
    const reply=await host.rpc(p).catch(error=>{
      if(expectedError&&p.operation==='edit'&&error.code===expectedError)
        throw Object.assign(new ExpectedRejection(error.message),{code:error.code});
      throw error;
    });
    if(p.action==='run'&&lost){lost=false;throw new ExpectedRejection('Lost response')}
    return reply;
  },async(page,calls)=>{
    const dialog=page.locator('#memoryCenter');
    await page.selectOption('#languageSelect','en',{force:true});
    await page.click('#memoryCenterButton');
    await dialog.getByLabel('Memory scope').selectOption('session');
    await dialog.getByLabel('Memory text').fill('Use seasonal examples');
    await dialog.getByRole('button',{name:'Add memory'}).click();
    await dialog.getByText('Use seasonal examples',{exact:true}).waitFor();
    const notes=async()=>(await other.change({action:'list'})).items;
    assert.equal((await notes())[0].target,'one');
    const byAction=a=>calls.filter(c=>c.method==='host/cagePlugins'&&c.params.action===a);
    assert.equal(byAction('run').length,1);
    assert.equal(byAction('receipt')[0].params.requestId,byAction('run')[0].params.requestId);
    await dialog.getByRole('tab',{name:'Thresholds'}).click();
    await dialog.locator('input[name=recall]').fill('90.5');
    await dialog.getByRole('button',{name:'Save thresholds'}).click();
    await dialog.getByText('Thresholds saved.').waitFor();
    assert.equal(other.store.thresholds().recall,90.5);
    assert.equal(byAction('configure').length,1);
    await page.keyboard.press('Escape');
    await page.fill('#prompt','/remember Prefer short examples');
    await page.click('#sendButton');
    await page.waitForFunction(()=>!document.querySelector('#prompt').value);
    assert.equal((await notes()).length,2);
    assert.equal(byAction('run').length,2);
    assert(!calls.some(c=>['host/memory','turn/start','turn/steer'].includes(c.method)));
    await page.reload();
    await page.click('#memoryCenterButton');
    await dialog.getByText('Prefer short examples',{exact:true}).waitFor();
    assert.equal(byAction('run').length,2);
    await dialog.getByRole('tab',{name:'Automation'}).click();
    await page.evaluate(()=>{
      const timer=window.setTimeout;
      window.setTimeout=(fn,ms,...args)=>timer(fn,ms===500?0:ms,...args);
    });
    page.once('dialog',d=>d.accept());
    await dialog.getByRole('button',{name:'Review recent history'}).click();
    await dialog.getByText('History review is still pending. Refresh later to check the results.').waitFor();
    assert.equal(polls,60);
    assert.equal(byAction('run').length,3);
    assert(!(await dialog.textContent()).includes('History reviewed.'));
    assert.equal((await notes()).length,2);
    await other.change({action:'add',scope:'global',text:'默认用中文回答。'});
    let current='Prefer short examples';
    for(const zh of [false,true]){
      await page.reload();
      await page.waitForFunction(()=>document.querySelector("#threadTitle").textContent==="Demo");
      await page.selectOption('#languageSelect',zh?'zh-CN':'en',{force:true});
      await page.click('#memoryCenterButton');
      const card=dialog.locator('.memory-entry').filter({hasText:current});
      await card.getByRole('button',{name:zh?'编辑':'Edit',exact:true}).click();
      const editor=dialog.getByLabel(zh?'修改记忆':'Edit memory',{exact:true});
      const save=dialog.locator('.memory-entry').getByRole('button',{name:zh?'保存':'Save',exact:true});
      const before=await notes(),receipts=byAction('receipt').length;
      const reject=async(value,message,code='plugin_invalid')=>{
        expectedError=code;
        await editor.fill(value);
        await save.click();
        await dialog.getByText(message,{exact:true}).waitFor();
        assert.equal(await editor.inputValue(),value);
        assert.equal(byAction('receipt').length,receipts);
        expectedError=undefined;
      };
      await reject('   ',zh?'记忆内容不能为空，最多 600 字。':'Enter nonblank text, up to 600 characters.');
      await reject('Reply in Chinese.',zh?'存在重复或不可用的记忆，未保存更改。':'A memory already exists or is unavailable. No changes were saved.');
      await reject('请用英文回答',zh?'修改内容与其他偏好冲突，原记忆未更改。':'This edit conflicts with another preference. The original memory is unchanged.');
      await reject('password=fixture',zh?'内容可能含敏感信息，未保存。请检查并移除可能的凭据后再保存。':'This memory may contain sensitive information. Remove any credentials before saving.');
      assert.deepEqual(await notes(),before);
      const row=before.find(r=>r.text===current);
      if(zh){
        await other.change({...row,action:'edit',text:'Peer edit'});
        await reject('Stale edit','记忆已变化，请刷新后重试。','plugin_stale');
        assert.deepEqual(await notes(),before.map(r=>r===row?{...r,text:'Peer edit',version:r.version+1}:r));
      }else{
        current='Use --socket=/run/testing-service-blue/daemon-service.sock status';
        await editor.fill(current);
        lost=true;
        await save.click();
        await dialog.getByText(current,{exact:true}).waitFor();
        assert.equal(byAction('receipt').length,receipts+1);
        assert.equal(byAction('receipt').at(-1).params.requestId,byAction('run').at(-1).params.requestId);
        assert.deepEqual(await notes(),before.map(r=>r===row?{...r,text:current,version:r.version+1}:r));
      }
    }
    console.log('PASS bilingual edit rejection, draft preservation, path retry, lost response and stale edits');
    console.log('PASS plugin UI, lost receipt recovery, scoped save, configure, slash command, shared database and reload');
  });
}finally{
  host.close();service.store.db.close();other.store.db.close();
  rmSync(home,{recursive:true,force:true});
}

// Keep the receipts in the real plugin database. Only the native turn
// transport and the timing of its acknowledgement are simulated here.
async function injectionMessages(){
  const user=(id,text)=>({type:'userMessage',id,content:[{type:'text',text}]});
  const older={id:'unknown',status:'completed',items:[user('old','Same text')]};
  const empty={id:'empty',status:'completed',items:[user('zero','Same text')]};
  const turns=[older,empty],threadId='one';
  host.resolve(host.begin({threadId,input:[]},'turn/start'),empty.id);
  const raw='Edit · <sample>'+('示例'.repeat(240));
  const saved=await other.change({action:'add',scope:'session',target:threadId,pinned:true,text:raw});
  const ack=Promise.withResolvers(),earlyRead=Promise.withResolvers();
  let fail=true,details=0;
  await withPanel(async(method,p,thread,send)=>{
    if(method==='thread/list'||method==='thread/read'||method==='thread/resume'){
      const current={...thread,turns,canAcceptDirectInput:true};
      return method==='thread/list'?{data:[current]}:{thread:current};
    }
    if(method==='turn/start'){
      assert.equal(p.threadId,threadId);
      assert.equal(p.input[0].text,'Same text');
      const context=await host.context(p);
      assert.deepEqual(JSON.parse(context.additionalContext.localMemory.value),[{scope:'session',text:raw}]);
      const attempt=host.begin(context,method),item=user('initial','Same text');
      const turn={id:'current',status:'inProgress',items:[item]};
      send('turn/started',{threadId,turn});
      send('item/started',{threadId,turnId:turn.id,item});
      await ack.promise;
      host.resolve(attempt,turn.id);
      turns.push(turn);
      return {turn};
    }
    if(method!=='host/cagePlugins')return;
    if(p.operation==='injections'&&p.input.detail){
      details++;
      if(fail){fail=false;throw new ExpectedRejection('Disconnected')}
    }
    const result=await host.rpc(p);
    if(p.operation==='injections'&&p.input.turns.includes('current')&&!ack.sent){
      assert(!result.output.some(row=>row.turn==='current'));
      earlyRead.resolve();
    }
    return result;
  },async(page,calls,send)=>{
    await page.selectOption('#languageSelect','en',{force:true});
    const row=page.locator('[data-prompt-turn=current]').first();
    const summary=row.locator('summary'),value=row.locator('.memory-injection-body bdi');
    await page.getByText('No memories injected',{exact:true}).waitFor();
    assert.equal(await page.locator('[data-prompt-turn=unknown] .memory-injection').count(),0);
    await page.fill('#prompt','Same text');
    await page.click('#sendButton');
    await Promise.race([earlyRead.promise,Bun.sleep(5000).then(()=>{throw Error('Missing early read')})]);
    assert.equal(await summary.count(),0);
    ack.sent=true;
    ack.resolve();
    await summary.locator('data[value="1"]').waitFor();
    assert.equal(details,0);
    assert(!(await page.locator('#conversation').textContent()).includes(raw));
    await other.change({action:'delete',id:saved.items[0].id,version:saved.items[0].version});
    await summary.click();
    await row.getByText('Record unavailable. Close and reopen to retry.').waitFor();
    await summary.click();
    await summary.focus();
    await page.keyboard.press('Enter');
    await value.waitFor();
    assert.equal(await value.textContent(),raw);
    assert.equal(await row.locator('sample').count(),0);
    await page.selectOption('#languageSelect','zh-CN',{force:true});
    await summary.getByText('注入记忆').waitFor();
    await row.locator('.memory-injection-body small').getByText('会话').waitFor();
    assert.equal(await value.textContent(),raw);
    await page.setViewportSize({width:320,height:750});
    assert(await value.evaluate(el=>el.getBoundingClientRect().right<=innerWidth&&el.getBoundingClientRect().left>=0));
    turns.at(-1).status='completed';
    turns.at(-1).items.push(user('steer','Follow up'));
    await page.reload();
    await summary.waitFor();
    assert.equal(await value.count(),0);
    await page.fill('#prompt','Unsent');
    for(const enabled of [false,true]){
      await other.change({action:'switch',enabled});
      send('host/cagePlugins/changed',{id:manifest.id,apiVersion:1});
      await summary.waitFor({state:enabled?'visible':'detached'});
      assert.equal(await row.locator('.user-edit + .user-fork').count(),1);
      assert.equal(await row.locator('.user-message-footer .user-fork').count(),1);
      assert.equal(await row.locator('.user-message-records .memory-injection').count(),Number(enabled));
    }
    assert.equal(await page.locator('.user-turn summary').count(),1);
    await summary.click();
    await value.waitFor();
    assert.equal(await value.textContent(),raw);
    assert.equal(await page.inputValue('#prompt'),'Unsent');
    assert.equal(await row.locator('.user-message').textContent(),'Same text');
    assert.deepEqual(calls.filter(c=>['turn/start','turn/steer','host/edit','thread/start'].includes(c.method)).map(c=>c.method),['turn/start']);
    console.log('PASS per-message memory receipts, delayed acknowledgement, retry, reload, language and revocation');
  });
}

// The editor keeps the original revision even when only the trigger changes.
{
  const dir=mkdtempSync(join(tmpdir(),'priority-ui-'));
  const first=new MemoryService(dir),second=new MemoryService(dir);
  first.store.embed=second.store.embed=async()=>null;
  const plugin=new WorkstationPlugins({memory:()=>first,command:'bun',script:'fixture',request});
  const notes=async()=>(await second.change({action:'list'})).items;
  let drop=true;
  try{
    await withPanel(async(method,p)=>{
      if(method!=='host/cagePlugins')return;
      const result=await plugin.rpc(p).catch(e=>{
        if(['plugin_invalid','plugin_stale'].includes(e.code))
          throw Object.assign(new ExpectedRejection(e.message),{code:e.code});
        throw e;
      });
      if(drop&&p.action==='run'){drop=false;throw new ExpectedRejection('Receipt lost')}
      return result;
    },async(page,calls)=>{
      const dialog=page.locator('#memoryCenter'),compose=dialog.locator('.memory-compose'),card=dialog.locator('.memory-entry');
      const click=(section,name)=>section.getByRole('button',{name,exact:true}).click();
      const open=async lang=>{
        await page.waitForFunction(()=>document.querySelector('#threadTitle').textContent==='Demo');
        await page.selectOption('#languageSelect',lang,{force:true});
        await page.click('#memoryCenterButton');
        await compose.waitFor();
      };
      await open('en');
      await compose.getByLabel('Memory text').fill('Orchard');
      await compose.getByLabel('Recall priority').selectOption('conditional');
      await click(compose,'Add memory');
      await dialog.getByText('Enter a valid absolute project path or keyword.').waitFor();
      assert.deepEqual(await notes(),[]);
      await click(compose,'Use current project');
      const literal='Save · <demo>';
      await compose.getByLabel('Keywords').fill(literal+'\nRelease');
      await click(compose,'Add memory');
      await card.getByText('Conditional priority').waitFor();
      assert.equal(calls.filter(c=>c.params.action==='receipt').length,1);
      const [current]=await notes();
      assert.deepEqual(current.priorityWhen,{projects:['/workspace/demo'],keywords:[literal,'Release']});
      assert.deepEqual(await second.recall({query:'x',cwd:'/workspace/demo/sub'}),[{scope:'global',text:'Orchard'}]);
      assert.deepEqual(await second.recall({query:'x',cwd:'/workspace/demo-extra'}),[]);
      await page.reload();
      await open('zh-CN');
      await card.getByText('条件优先召回').waitFor();
      await page.setViewportSize({width:320,height:700});
      assert.equal(await card.locator('bdi').filter({hasText:literal}).count(),1);
      await click(card,'编辑');
      assert.equal(await card.getByLabel('项目路径').inputValue(),'/workspace/demo');
      await card.getByLabel('关键词').fill('发布');
      assert(await dialog.evaluate(d=>[d,d.querySelector('.memory-page'),d.querySelector('.memory-entry')].every(x=>x.scrollWidth<=x.clientWidth+1)));
      page.once('dialog',d=>d.dismiss());
      await page.keyboard.press('Escape');
      assert.equal(await card.getByLabel('关键词').inputValue(),'发布');
      await second.change({action:'edit',id:current.id,version:current.version,text:current.text,enabled:true,pinned:true});
      await click(card,'保存');
      await dialog.getByText('记忆已变化，请刷新后重试。').waitFor();
      assert.equal(await card.getByLabel('关键词').inputValue(),'发布');
      assert.deepEqual((await notes()).map(n=>[n.version,n.pinned,n.priorityWhen]),[[2,true,undefined]]);
      await click(card,'取消');
      await click(dialog,'刷新');
      await card.locator('.memory-priority').getByText('优先召回').waitFor();
      assert.equal(calls.filter(c=>c.method==='turn/start').length,0);
      console.log('PASS conditional priority, lost receipt, project switching, mobile language and peer conflict');
    });
  }finally{
    plugin.close();first.store.db.close();second.store.db.close();
    rmSync(dir,{recursive:true,force:true});
  }
}

// The number shown on an earlier turn must survive a subsequent lower limit.
{
  const dir=mkdtempSync(join(tmpdir(),'recall-limits-ui-'));
  const primary=new MemoryService(dir),peer=new MemoryService(dir);
  primary.store.embed=peer.store.embed=async()=>null;
  const plugin=new WorkstationPlugins({memory:()=>primary,command:'bun',script:'fixture',request});
  const list=()=>peer.change({action:'list'});
  const defaults={total:8,priority:8,conditional:8,onDemand:8};
  const desired={total:12,priority:32,conditional:0,onDemand:1};
  let drop=true,past;
  try{
    const notes=Array.from({length:16},(_,i)=>({scope:'global',text:'Orchard variety '+i,pinned:true}));
    await primary.change({action:'import',items:notes});
    await withPanel(async(method,p,thread)=>{
      if(past&&['thread/list','thread/read','thread/resume'].includes(method)){
        const current={...thread,turns:[past]};
        return method==='thread/list'?{data:[current]}:{thread:current};
      }
      if(method!=='host/cagePlugins')return;
      const result=await plugin.rpc(p).catch(error=>{
        if(error.code==='plugin_stale')throw Object.assign(new ExpectedRejection(error.message),{code:error.code});
        throw error;
      });
      if(drop&&p.action==='configure'){drop=false;throw new ExpectedRejection('Lost response')}
      return result;
    },async(page,calls)=>{
      const dialog=page.locator('#memoryCenter'),form=dialog.locator('.memory-thresholds');
      const field=key=>form.locator('input[name="'+key+'"]');
      const save=dialog.getByRole('button',{name:'Save thresholds'});
      const verify=async limits=>{
        for(const [key,n] of Object.entries(limits))assert.equal(await field(key).inputValue(),String(n));
      };
      const open=async()=>{
        await page.click('#memoryCenterButton');
        await dialog.getByRole('tab',{name:'Thresholds'}).click();
        await form.waitFor();
      };
      const writes=()=>calls.filter(c=>c.method==='host/cagePlugins'&&c.params.action==='configure');
      await page.selectOption('#languageSelect','en',{force:true});
      await open();await verify(defaults);
      for(const value of ['-1','33','1.5','']){
        await field('conditional').fill(value);
        await save.click();
        assert.equal(writes().length,0);
      }
      for(const [key,n] of Object.entries(desired))await field(key).fill(String(n));
      await save.click();
      await dialog.getByText('Thresholds saved.').waitFor();
      assert.equal(writes().length,1);
      assert.equal(calls.filter(c=>c.params.action==='receipt').at(-1).params.requestId,writes()[0].params.requestId);
      assert.deepEqual((await list()).recallLimits,desired);
      const context=await plugin.context({threadId:'one',input:[{type:'text',text:'Example'}]});
      const sent=JSON.parse(context.additionalContext.localMemory.value);
      assert.equal(sent.length,12);
      plugin.resolve(plugin.begin(context,'turn/start'),'many');
      past={id:'many',status:'completed',items:[{type:'userMessage',id:'msg',content:[{type:'text',text:'Example'}]}]};
      await page.reload();await open();await verify(desired);
      await field('priority').fill('2');
      // A peer saves before the local catalog learns of the new revision.
      // The failed refresh must not rebase the retained draft onto that revision.
      const revised={...desired,conditional:5};
      await peer.change({action:'thresholds',...(await list()).thresholds,recallLimits:revised});
      page.once('dialog',d=>d.accept());
      await dialog.locator('[data-refresh]').click();
      await dialog.getByText('Memory settings changed. Refresh and try again.').waitFor();
      await verify({...desired,priority:2});
      await save.click();
      await dialog.locator('[aria-busy=false].memory-content').waitFor();
      assert.deepEqual((await list()).recallLimits,revised);
      assert.equal(writes().length,1);
      page.once('dialog',d=>d.accept());
      await dialog.locator('[data-refresh]').click();
      await dialog.locator('[aria-busy=false].memory-content').waitFor();
      await verify(revised);
      await page.setViewportSize({width:320,height:680});
      await page.selectOption('#languageSelect','zh-CN',{force:true});
      for(const name of ['每轮召回总上限','优先召回上限','条件优先召回上限','按需召回上限'])
        await form.getByRole('spinbutton',{name,exact:true}).waitFor();
      assert(await form.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      await form.getByRole('button',{name:'恢复默认值'}).click();
      await verify(defaults);
      assert.deepEqual((await list()).recallLimits,revised);
      await form.getByRole('button',{name:'保存阈值'}).click();
      await dialog.getByText('阈值已保存。').waitFor();
      assert.deepEqual((await list()).recallLimits,defaults);
      await page.keyboard.press('Escape');
      const summary=page.locator('.memory-injection summary');
      await summary.locator('data[value="12"]').waitFor();
      await summary.click();
      await page.locator('.memory-injection-body bdi').first().waitFor();
      assert.deepEqual(await page.locator('.memory-injection-body bdi').allTextContents(),sent.map(n=>n.text));
      assert(!calls.some(c=>['turn/start','turn/steer','host/memory'].includes(c.method)));
      console.log('PASS recall limits, receipt loss, peer conflict, narrow Chinese form, reset and earlier injection counts');
    });
  }finally{
    plugin.close();primary.store.db.close();peer.store.db.close();
    rmSync(dir,{recursive:true,force:true});
  }
}
