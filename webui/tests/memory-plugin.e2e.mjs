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
const host=new WorkstationPlugins({memory:()=>service,command:'bun',script:'fixture',
  request:async(method,p)=>{
    if(method==='config/read')return {config:{mcp_servers:{cage_memory:{command:'bun',args:['fixture']}}}};
    if(method==='mcpServerStatus/list')return {data:[{name:'cage_memory',runtimeStatus:null,tools}]};
    if(method==='thread/read')return {thread:{id:p.threadId,ephemeral:false,cwd:'/workspace/demo'}};
    throw Error(method);
  }});
let lost=true,polls=0,expectedError;
try{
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
