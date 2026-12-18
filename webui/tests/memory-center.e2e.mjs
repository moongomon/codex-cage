import {memoryCatalog} from './plugin-fixture.mjs';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {MemoryService} from '../plugins/memory/memory-mcp.js';
import {withPanel} from './panel-fixture.mjs';
import {ExpectedRejection} from './fixture-outcomes.mjs';

const home=mkdtempSync(join(tmpdir(),'memory-center-'));
const a=new MemoryService(home),b=new MemoryService(home);
a.store.embed=b.store.embed=async()=>null;
const list=()=>b.change({action:'list'});
const original={version:1,recall:88.5,similar:93.5,related:90,conversations:3};
const desired={version:2,recall:95.5,similar:80.1,related:87,conversations:5};
const before=await a.change({action:'add',scope:'project',target:'/other',text:'Save'});
let delayed,loseReceipt=false;
try{
  await withPanel(async(method,p)=>{
    if(method==='host/cagePlugins'){
      const {config,revision}=a.pluginSettings();
      return memoryCatalog(config.mode,config.settings.recall,revision);
    }
    if(method!=='host/memory')return;
    if(p.pluginGuard)assert.equal(p.pluginGuard.source,'center');
    const result=await a.change(p).catch(error=>{
      if(error.message.includes('已变化'))throw new ExpectedRejection(error.message);
      throw error;
    });
    if(p.action==='list'&&delayed){
      const gate=delayed;
      delayed=null;
      gate.entered.resolve();
      await gate.release.promise;
    }
    if(p.action==='thresholds'&&loseReceipt){
      loseReceipt=false;
      throw new ExpectedRejection('Connection lost');
    }
    return result;
  },async(page,calls,send)=>{
    const dialog=page.locator('#memoryCenter');
    const click=name=>dialog.getByRole('button',{name,exact:true}).click();
    const tab=name=>dialog.getByRole('tab',{name,exact:true}).click();
    const open=async()=>{
      await page.click('#memoryCenterButton');
      await dialog.getByRole('tab').first().waitFor();
    };
    const ready=()=>dialog.locator('[aria-busy=false].memory-content').waitFor();
    const answer=accept=>page.once('dialog',d=>accept?d.accept():d.dismiss());
    const input=key=>dialog.locator('input[name="'+key+'"]');
    const values=async expected=>{
      for(const [key,value] of Object.entries(expected))if(key!=='version')
        assert.equal(await input(key).inputValue(),String(value),key);
    };
    const writeCount=()=>calls.filter(c=>c.method==='host/memory'&&c.params.action==='thresholds').length;
    await page.selectOption('#languageSelect','en',{force:true});
    assert.equal(await page.locator('#taskCenterButton + #memoryCenterButton svg').count(),1);
    await page.fill('#prompt','draft');
    const url=page.url();
    await open();
    assert.deepEqual(await dialog.locator('.memory-counts data').allTextContents(),['1','1']);
    await dialog.getByRole('tab').first().focus();
    for(const [key,selected] of [['ArrowRight','Automation'],['ArrowRight','Thresholds'],['End','Service'],['ArrowRight','Memories'],['ArrowLeft','Service'],['Home','Memories']]){
      await page.keyboard.press(key);
      assert.equal(await dialog.locator('[role=tab][aria-selected=true]:focus').textContent(),selected);
    }
    await dialog.getByLabel('Memory scope').selectOption('session');
    await dialog.getByLabel('Memory text').fill('Keep <code> unchanged');
    await click('Add memory');
    await dialog.getByText('Keep <code> unchanged',{exact:true}).waitFor();
    const [created,other]=(await list()).items;
    assert.equal(created.target,'one');
    assert.deepEqual(other,before.items[0]);
    await dialog.getByLabel('Filter by scope').selectOption('session');
    assert.equal(await dialog.locator('.memory-entry').count(),1);
    await click('Edit');
    await dialog.getByLabel('Edit memory').fill('Final example');
    await dialog.locator('.memory-entry').getByRole('button',{name:'Save',exact:true}).click();
    await dialog.getByText('Final example',{exact:true}).waitFor();
    await dialog.getByLabel('Search memories').fill('Final');
    await click('Prioritize recall');await ready();
    await click('Disable');await ready();
    assert.deepEqual((await list()).items,[{...created,enabled:false,text:'Final example',pinned:true,version:4},other]);
    assert.equal(await dialog.getByLabel('Search memories').inputValue(),'Final');
    await click('Enable');await ready();
    answer(false);await click('Delete');
    assert.equal((await list()).items.length,2);
    answer(true);await click('Delete');await ready();
    assert.deepEqual((await list()).items,before.items);
    await dialog.getByLabel('Search memories').fill('');
    await dialog.getByLabel('Filter by scope').selectOption('');
    await click('Edit');
    const editor=dialog.getByLabel('Edit memory',{exact:true});
    await editor.fill('Unsaved edit');
    await dialog.getByLabel('Search memories').fill('hidden');
    assert.equal(await editor.count(),0);
    await dialog.getByLabel('Search memories').fill('Save');
    assert.equal(await editor.inputValue(),'Unsaved edit');
    answer(false);await click('Refresh');
    assert.equal(await editor.inputValue(),'Unsaved edit');
    await dialog.getByLabel('Memory text').fill('unfinished');
    await tab('Thresholds');
    await values(original);
    for(const [key,val] of [['recall','69.9'],['related','100.1'],['conversations','2.5'],['similar','']]){
      await input(key).fill(val);
      await click('Save thresholds');
      assert.equal(writeCount(),0);
      await input(key).fill(String(original[key]));
    }
    for(const [key,val] of Object.entries(desired))if(key!=='version')await input(key).fill(String(val));
    await tab('Automation');
    const toggle=name=>dialog.getByRole('switch',{name,exact:true});
    for(const name of ['Automatic learning','Automatic capture']){
      answer(false);
      await toggle(name).click();
      assert(await toggle(name).isChecked());
      answer(true);
      await toggle(name).click();
      await ready();
      assert(!await toggle(name).isChecked());
      const snap=await list();
      assert.equal(snap.enabled,name!=='Automatic recall');
      assert.equal(snap.capture,name!=='Automatic capture');
      assert.equal(snap.learning.enabled,name!=='Automatic learning');
      assert.deepEqual(snap.items,before.items);
      await toggle(name).click();await ready();
      assert(await toggle(name).isChecked());
    }
    await tab('Memories');
    assert.equal(await dialog.getByLabel('Memory text').inputValue(),'unfinished');
    await tab('Thresholds');
    await values(desired);
    await click('Save thresholds');
    await dialog.getByText('Thresholds saved.').waitFor();
    assert.deepEqual((await list()).thresholds,desired);
    await tab('Memories');
    assert.equal(await editor.inputValue(),'Unsaved edit');
    await click('Cancel');
    assert.deepEqual((await list()).items,before.items);
    await click('Close memory center');
    assert.equal(await page.inputValue('#prompt'),'draft');
    assert.equal(page.url(),url);
    await open();await tab('Thresholds');await values(desired);
    await click('Restore defaults');
    await values(original);
    assert.deepEqual((await list()).thresholds,desired);
    await b.change({action:'thresholds',...desired,recall:89});
    await click('Save thresholds');
    await dialog.getByText('Settings changed elsewhere. Refresh before trying again.').waitFor();
    await values(original);
    assert.equal((await list()).thresholds.recall,89);
    answer(true);await click('Refresh');await ready();
    await values({...desired,recall:89});
    loseReceipt=true;
    await click('Restore defaults');await click('Save thresholds');
    await dialog.getByText('Connection lost').waitFor();
    assert.equal(writeCount(),3);
    assert.deepEqual((await list()).thresholds,{...original,version:4});
    answer(true);await click('Refresh');await ready();
    assert.equal(writeCount(),3);
    await values(original);
    const entry=page.locator('#memoryCenterButton');
    const hidden=async()=>{
      await dialog.waitFor({state:'hidden'});
      await entry.waitFor({state:'hidden'});
    };
    const restore=async service=>{
      await page.keyboard.press('Control+Shift+u');
      const general=page.locator('#generalPreferences');
      await general.getByText('Local shared memory',{exact:true}).click();
      if(service){
        await general.getByLabel('Memory service').selectOption('builtin');
        await general.getByRole('button',{name:'Apply service'}).click();
      }else await general.getByRole('button',{name:'Enable automatic recall'}).click();
      await entry.waitFor({state:'visible'});
      await page.keyboard.press('Escape');
      await page.locator('#settingsDialog').waitFor({state:'hidden'});
      assert.deepEqual((await list()).items,before.items);
    };
    await tab('Automation');
    answer(false);await toggle('Automatic recall').click();
    assert(await toggle('Automatic recall').isChecked());
    answer(true);await toggle('Automatic recall').click();
    await hidden();
    assert.equal((await list()).enabled,false);
    await restore(false);
    await open();await tab('Service');
    await dialog.getByLabel('Memory service').selectOption('off');
    answer(true);await click('Apply service');
    await hidden();
    assert.equal((await list()).provider,'off');
    await restore(true);

    // A stale window must not write to a newly selected service, even
    // when both providers have a record with the same ID and version.
    await open();
    const forwarded=[];
    a.remote=b.remote=async(name,args)=>{
      if(name&&args.action!=='list')forwarded.push(args);
      return {enabled:true,items:before.items};
    };
    await b.change({action:'provider',provider:'socket'});
    answer(true);await click('Delete');
    await hidden();
    assert.deepEqual(forwarded,[]);
    await b.change({action:'provider',provider:'builtin'});
    send('host/cagePlugins/changed',{id:'cage.memory',apiVersion:1});
    await entry.waitFor({state:'visible'});
    assert.deepEqual((await list()).items,before.items);
    await open();
    await click('Edit');await editor.fill('draft for copying');
    await dialog.getByLabel('Memory text').fill('new draft');
    await b.change({action:'provider',provider:'off'});
    send('host/cagePlugins/changed',{id:'cage.memory',apiVersion:1});
    await entry.waitFor({state:'hidden'});
    const copy=dialog.getByLabel('Unsaved changes');
    assert.equal(await copy.inputValue(),'new draft\n\ndraft for copying');
    assert.equal(await copy.isEditable(),false);
    assert.equal(await dialog.getByRole('button').count(),1);
    answer(true);await click('Close memory center');
    await b.change({action:'provider',provider:'builtin'});
    send('host/cagePlugins/changed',{id:'cage.memory',apiVersion:1});
    await entry.waitFor({state:'visible'});
    assert.deepEqual((await list()).items,before.items);

    // Retain the old draft for copying, never rebase it onto a newer
    // revision or resurrect an entry removed by the other account.
    await open();
    for(const action of ['edit','delete']){
      await click('Edit');await editor.fill('do not overwrite');
      const [item]=(await list()).items;
      const next=await b.change({...item,action,text:'Changed elsewhere'});
      await tab('Thresholds');
      await input('recall').fill(action==='edit'?'99':'98');
      await click('Save thresholds');await ready();
      await tab('Memories');
      assert.equal(await editor.inputValue(),'do not overwrite');
      assert(await dialog.getByRole('button',{name:'Save',exact:true}).isDisabled());
      await click('Cancel');
      assert.deepEqual((await list()).items,next.items);
      assert.equal(await dialog.locator('.memory-entry').count(),next.items.length);
    }
    await b.change({action:'add',scope:'project',target:'/other',text:'Save'});
    await click('Close memory center');

    // A list from a closed dialog cannot publish into a newer opening.
    const gate=delayed={entered:Promise.withResolvers(),release:Promise.withResolvers()};
    await page.click('#memoryCenterButton');
    await gate.entered.promise;
    await click('Close memory center');
    await b.change({action:'add',scope:'global',text:'Added elsewhere'});
    await page.selectOption('#languageSelect','zh-CN',{force:true});
    await open();
    gate.release.resolve();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    await dialog.getByText('Added elsewhere',{exact:true}).waitFor();
    await dialog.getByText('Save',{exact:true}).waitFor();
    await page.setViewportSize({width:320,height:640});
    for(const title of ['记忆库','自动记忆','阈值','服务']){
      await tab(title);
      assert.equal(await dialog.locator('[role=tabpanel]:visible').count(),1);
      for(const el of [dialog,dialog.getByRole('tabpanel')])
        assert(await el.evaluate(e=>e.scrollWidth<=e.clientWidth+1),title);
    }
    await page.keyboard.press('Escape');
    assert.equal(await page.inputValue('#prompt'),'draft');
    assert(!calls.some(c=>['turn/start','turn/steer','thread/start'].includes(c.method)));
    console.log('PASS bilingual memory center, scope, controls, persistence, stale settings, lost receipt and late refresh');
  });
}finally{a.store.db.close();b.store.db.close();rmSync(home,{recursive:true,force:true})}
