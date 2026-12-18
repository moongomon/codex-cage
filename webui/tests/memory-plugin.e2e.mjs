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
service.store.embed=async()=>null;
const tools=Object.fromEntries(manifest.contributes.mcp.tools.map(key=>[key,{inputSchema:{type:'object'}}]));
const host=new WorkstationPlugins({memory:()=>service,command:'bun',script:'fixture',
  request:async(method,p)=>{
    if(method==='config/read')return {config:{mcp_servers:{cage_memory:{command:'bun',args:['fixture']}}}};
    if(method==='mcpServerStatus/list')return {data:[{name:'cage_memory',runtimeStatus:null,tools}]};
    if(method==='thread/read')return {thread:{id:p.threadId,ephemeral:false,cwd:'/workspace/demo'}};
    throw Error(method);
  }});
let lost=true,polls=0;
try{
  await withPanel(async(method,p)=>{
    if(method==='host/memory')throw Error('unexpected fallback');
    if(method!=='host/cagePlugins')return;
    if(p.action==='job'){
      polls++;
      return {apiVersion:1,action:'job',job:{jobId:p.jobId,state:'running'}};
    }
    const reply=await host.rpc(p);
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
    console.log('PASS plugin UI, lost receipt recovery, scoped save, configure, slash command, shared database and reload');
  });
}finally{
  host.close();service.store.db.close();other.store.db.close();
  rmSync(home,{recursive:true,force:true});
}
