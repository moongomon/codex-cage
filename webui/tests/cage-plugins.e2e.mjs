import assert from 'node:assert/strict';
import {withPanel} from './panel-fixture.mjs';
import {ExpectedRejection} from './fixture-outcomes.mjs';
import {memoryCatalog} from './plugin-fixture.mjs';

const delayed=Promise.withResolvers();
let reply=()=>delayed.promise;
await withPanel((method,p)=>{
  if(method==='host/cagePlugins'){
    assert.deepEqual(p,{apiVersion:1,action:'catalog'});
    return reply();
  }
  if(method==='host/memory'){
    assert.equal(p.pluginGuard.source,'center');
    assert.equal(p.action,'list');
    return {provider:'builtin',enabled:true,items:[],capture:true};
  }
},async(page,calls,send)=>{
  await page.selectOption('#languageSelect','en',{force:true});
  const entry=page.locator('#memoryCenterButton');
  const quick=page.locator('.quick-actions');
  const menu=quick.getByRole('button',{name:'Memory center',exact:true});
  const dialog=page.locator('#memoryCenter');
  const draft='/remember keep this private';
  const refresh=next=>{
    reply=typeof next==='function'?next:()=>next;
    send('host/cagePlugins/changed',{id:'cage.memory',apiVersion:1});
  };
  const hidden=async()=>{
    await entry.waitFor({state:'hidden'});
    await page.evaluate(()=>document.querySelector('#memoryCenterButton').click());
    assert(!await dialog.isVisible());
  };
  await hidden();
  await page.fill('#prompt',draft);
  await page.click('#sendButton');
  await page.getByText('Memory is unavailable. Your draft was kept.').waitFor();
  assert.equal(await page.inputValue('#prompt'),draft);
  await page.click('#productModeButton');
  assert(!await menu.isVisible());
  refresh(memoryCatalog('off'));
  delayed.resolve(memoryCatalog());
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert(!await menu.isVisible());
  assert(!calls.some(c=>['turn/start','turn/steer','thread/start','host/memory'].includes(c.method)));
  refresh(memoryCatalog());
  await menu.waitFor();
  await menu.click();
  await dialog.getByRole('tab',{name:'Memories'}).waitFor();
  assert.equal(calls.filter(c=>c.method==='host/memory').length,1);
  refresh(()=>{throw new ExpectedRejection('unavailable')});
  await dialog.waitFor({state:'hidden'});
  await hidden();
  const unavailable=memoryCatalog();
  Object.assign(unavailable.entries[0],{phase:'degraded',reason:'mcpUnavailable',views:[]});
  await page.fill('#prompt','/rem');
  const suggestion=page.locator('[data-autocomplete-id=remember]');
  assert(!await suggestion.isVisible());
  refresh(unavailable);
  await suggestion.waitFor();
  await hidden();
  refresh(memoryCatalog('off'));
  await suggestion.waitFor({state:'hidden'});
  await hidden();
  await page.keyboard.press('Escape');
  await page.fill('#prompt',draft);
  refresh(memoryCatalog());
  await entry.waitFor();
  await page.click('#productModeButton');
  await menu.waitFor();
  refresh(memoryCatalog('socket'));
  await menu.waitFor({state:'hidden'});
  await page.keyboard.press('Escape');
  await hidden();
  assert.equal(await page.inputValue('#prompt'),draft);
  assert.equal(await page.textContent('#threadTitle'),'Demo');
  assert(await page.locator('#taskCenterButton').isVisible());
  assert.equal(calls.filter(c=>c.method==='host/memory').length,1);
  assert(!calls.some(c=>['turn/start','turn/steer','thread/start'].includes(c.method)||c.method==='host/queue'&&c.params.action!=='list'));
  console.log('PASS plugin startup, late result, revocation, live quick menu, command privacy and draft retention');
});

// Neither the settings recovery path nor a late command may retain authority
// after the active station withdraws its entry.
for(const pending of ['read','get']){
  const entry={...memoryCatalog().entries[0],configurable:true,operations:['list','add']};
  const gate=Promise.withResolvers(),started=Promise.withResolvers();
  let entries=[entry];
  await withPanel(async(method,p)=>{
    if(method==='host/memory')throw Error('unexpected protocol downgrade');
    if(method!=='host/cagePlugins')return;
    const reply={apiVersion:1,action:p.action};
    if(p.action==='catalog')return {...reply,entries};
    if(p.action===pending){started.resolve();await gate.promise}
    if(p.action==='get')return {...reply,snapshot:{entry,config:{id:entry.id,mode:'builtin'}}};
    if(p.action==='read')return {...reply,output:{provider:'builtin',enabled:true,items:[
      {id:1,version:1,scope:'global',text:'Withdrawn value',enabled:true}
    ]}};
    throw Error('unexpected mutation');
  },async(page,calls,send)=>{
    await page.selectOption('#languageSelect','en',{force:true});
    const sidebar=page.locator('#memoryCenterButton');
    await sidebar.waitFor();
    const draft='/remember keep draft';
    await page.fill('#prompt',draft);
    if(pending==='get')await page.click('#sendButton');
    else{
      await page.keyboard.press('Control+Shift+u');
      await page.locator('#generalPreferences').getByText('Local shared memory',{exact:true}).click();
    }
    await started.promise;
    entries=[];
    send('host/cagePlugins/changed',{apiVersion:1,id:entry.id});
    await sidebar.waitFor({state:'hidden'});
    gate.resolve();
    await page.waitForFunction(()=>!document.querySelector('#sendButton').disabled);
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await page.inputValue('#prompt'),draft);
    assert(!await page.getByText('Withdrawn value').isVisible());
    assert(!calls.some(c=>c.method==='host/memory'||c.method==='turn/start'||c.params?.action==='run'));
  });
}
