import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {mkdirSync,renameSync,readFileSync} from 'node:fs';
import {withPanel} from './panel-fixture.mjs';
import {temporary} from './resilience/support.js';
import {WorkstationPlugins} from '../cage-plugins.js';
import {roomsBundle} from '../plugins/rooms/host.js';

await temporary(async home=>{
  const jobs=[],patch='diff fixture',sha=createHash('sha256').update(patch).digest('hex');
  let valid=false;
  const catalog={data:[
    {model:'basic',supportedReasoningEfforts:[{reasoningEffort:'low'}]},
    {model:'model',isDefault:true,supportedReasoningEfforts:['minimal','ultra','next_level','ultra'].map(reasoningEffort=>({reasoningEffort}))},
    {model:'plain'}
  ]};
  const host=new WorkstationPlugins({home,codexHome:home,browseRoots:[home],request:async()=>catalog,runner:async job=>{
    jobs.push(job);
    const delivery=job.run.role==='develop'?{workspace:'/workspace/fixture/checkout',artifact:{sha,base:'1'.repeat(40),inputs:[],token:job.run.token,files:'A sample.txt'}}:{};
    return {...delivery,base:'1'.repeat(40),decision:'pass',text:'<b>Developer</b> '+job.run.role,commands:[{command:'fixture',exit:0}]};
  }},[roomsBundle]);
  try{
    await withPanel((method,p)=>method==='host/cagePlugins'?host.rpc(p):method==='model/list'?catalog:undefined,async(page,calls)=>{
      const panel=page.locator('#agentRooms'),open=()=>page.click('#roomsButton');
      await page.selectOption('#languageSelect','en',{force:true});
      await page.fill('#prompt','Unrelated draft');
      const column=await page.locator('main.conversation-shell').boundingBox();
      await open();
      assert.deepEqual(await panel.boundingBox(),column);
      assert.equal(await page.locator('dialog[open]').count(),0);
      assert.equal(await page.locator('#conversation').isVisible(),false);
      assert.equal(await page.locator('#composer').isVisible(),false);
      assert.equal(await page.locator('#threadList [aria-current]').count(),0);
      await panel.locator('input[aria-label="Room name"]').fill('Planner');
      await panel.locator('textarea[aria-label="Project goal"]').fill('Build the fixture');
      await panel.locator('summary').filter({hasText:'Team settings'}).click();
      await panel.locator('input[aria-label="Member name"]').first().fill('Test & design');
      assert.equal(await panel.locator('[aria-label="Room permissions"]').inputValue(),'full');
      const accounts=panel.locator('select[aria-label="Use account"]');
      assert.deepEqual(await accounts.evaluateAll(rows=>rows.map(el=>el.value)),['','','','']);
      const models=panel.locator('select[aria-label="Default model"]');
      assert.equal(await models.count(),4);
      assert.equal(await panel.locator('input[aria-label="Default model"]').count(),0);
      const efforts=panel.locator('select[aria-label="Default effort"]');
      const values=i=>efforts.nth(i).evaluate(el=>Array.from(el.options,o=>o.value));
      assert.deepEqual(await values(2),['','minimal','ultra','next_level']);
      await efforts.nth(2).selectOption('ultra');
      await models.nth(2).selectOption('basic');
      assert.deepEqual(await values(2),['','low']);
      assert.equal(await efforts.nth(2).inputValue(),'');
      await models.nth(2).selectOption('plain');
      assert.deepEqual(await values(2),['']);
      await models.nth(2).selectOption('model');
      assert.deepEqual(await values(2),await values(0));
      await efforts.nth(2).selectOption('next_level');
      assert.equal(await efforts.first().inputValue(),'');
      const picker=panel.locator('.room-picker').first();
      await picker.locator('summary').click();
      const choices=picker.locator('.room-faces button');
      await choices.last().waitFor();
      assert.equal(await choices.count(),24);
      assert(await choices.evaluateAll(buttons=>buttons.every(button=>{
        const outer=button.getBoundingClientRect(),img=button.querySelector('img').getBoundingClientRect();
        return img.width===36&&Math.abs(outer.x+outer.width/2-img.x-img.width/2)<1&&img.right<=outer.right;
      })),'Each portrait must be centered within its own hit target');
      await choices.last().click();
      assert.equal(await picker.locator('summary img').getAttribute('data-avatar'),'23');
      await panel.getByText('Create room',{exact:true}).click();
      const action=name=>panel.locator('[data-operation="'+name+'"]').click();
      await panel.locator('[data-operation=start]').waitFor();
      assert.equal(await page.title(),'Planner — Codex Cage');
      assert.equal(jobs.length,0);

      const portraits=await panel.locator('.room-chip img').evaluateAll(nodes=>nodes.map(el=>el.src));
      assert.equal(new Set(portraits).size,4);
      assert.equal(await panel.locator('.room-chip img').first().getAttribute('data-avatar'),'23');
      assert(portraits.every(src=>src.startsWith('data:image/svg+xml')));
      await panel.locator('.room-composer textarea').fill('@测试 What could fail?');
      await panel.locator('.room-composer button').click();
      await panel.getByText('<b>Developer</b> test',{exact:true}).waitFor();
      assert.equal(jobs[0].run.discussion,true);
      assert.equal(jobs[0].executionAccess,'full');
      assert.equal(await panel.locator('.room-permission').innerText(),'Full access');
      assert.equal(jobs[0].member.model,'model');
      assert.equal(jobs[0].member.effort,'next_level');
      assert.equal(jobs[0].member.account,'local');
      assert.equal(await panel.locator('.room-agent .room-avatar').getAttribute('src'),portraits[2]);
      await action('start');
      await panel.locator('[data-operation=accept]').waitFor({timeout:12000});
      assert.deepEqual(jobs.map(j=>j.run.role),['test','plan','develop','test','verify']);
      assert.equal(await panel.locator('article b').count(),0);
      const delivery=panel.locator('article').filter({hasText:'<b>Developer</b> develop'});
      await delivery.locator('summary').click();
      const download=delivery.getByText('Download verified patch',{exact:true});
      await download.click();
      await delivery.getByText(/Could not verify the patch/).waitFor();
      valid=true;
      const result=page.waitForEvent('download');
      await download.click();
      assert.equal(readFileSync(await (await result).path(),'utf8'),patch);
      await action('accept');await panel.getByText('Accepted',{exact:true}).waitFor();
      await panel.locator('.room-tools>summary').click();
      await action('archive');await panel.locator('[data-operation=restore]').waitFor();
      await page.keyboard.press('Escape');
      assert.equal(await page.title(),'Demo — Codex Cage');
      assert.equal(await page.inputValue('#prompt'),'Unrelated draft');
      await page.reload();await page.waitForFunction(()=>document.querySelector('#threadTitle').textContent==='Demo');
      await page.selectOption('#languageSelect','zh-CN',{force:true});
      await open();await action('restore');
      await panel.locator('.room-permission').filter({hasText:'完全访问权限'}).waitFor();
      await panel.getByText('已验收',{exact:true}).waitFor();
      assert.equal(await panel.locator('.room-chip img').first().getAttribute('src'),portraits[0]);
      assert.equal(await panel.locator('.room-agent img').first().getAttribute('src'),portraits[2]);
      assert.equal(await panel.locator('summary .ui-value').first().textContent(),'Planner');
      assert.equal(await panel.locator('.room-log article').count(),6);
      for(const width of [1440,390,320]){
        await page.setViewportSize({width,height:740});
        await page.waitForTimeout(100);
        assert(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
        assert(await panel.locator('.room-body').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      }
      assert(!calls.some(c=>['turn/start','host/memory','thread/start'].includes(c.method)));
      assert.equal(jobs.length,5);
    },path=>path==='/api/files/download'?{body:valid?patch:'changed'}:undefined);
  }finally{host.close()}
});

// Build a workflow without relying on any built-in member or task IDs.
await temporary(async home=>{
  const jobs=[],waiting=[];
  const hub=new Map(['local','peer'].map(id=>[id,{id,name:id,shared:true,secret:crypto.randomUUID()}]));
  const call=async(p,method)=>method==='model/list'?{data:[{model:'model'}]}:{signedIn:true,usage:{rateLimits:{
    primary:{windowDurationMins:300,usedPercent:p.id==='peer'?0:60},secondary:{windowDurationMins:10080,usedPercent:0}}}};
  const host=new WorkstationPlugins({home,codexHome:home,browseRoots:[home],hub,call,runner:async job=>{
    jobs.push(job);
    if(jobs.length<=2)await new Promise(resolve=>waiting.push(resolve));
    return {base:'conversation',decision:'pass',text:'Report from '+job.member.name};
  }},[roomsBundle]);
  try{
    await withPanel((method,p)=>method==='host/cagePlugins'?host.rpc(p):undefined,async(page,calls)=>{
      const panel=page.locator('#agentRooms'),field=name=>panel.locator('[aria-label="'+name+'"]');
      const click=name=>panel.getByRole('button',{name,exact:true}).click();
      const action=op=>panel.locator('[data-operation='+op+']');
      const preset=async value=>{await field('Room preset').selectOption(value);await click('Apply preset')};
      await page.selectOption('#languageSelect','en',{force:true});
      await page.fill('#prompt','Ordinary thread draft');
      await page.click('#roomsButton');
      await field('Room name').fill('Research');
      await field('Project goal').fill('Compare two approaches');
      const root=field('Git project root');
      assert.equal(await root.inputValue(),'/workspace/demo');
      for(const presetName of ['discussion','delivery','blank','parallel']){
        await preset(presetName);
        assert.equal(await root.inputValue(),['discussion','blank'].includes(presetName)?'':'/workspace/demo');
      }
      await root.fill('/workspace/chosen');
      await preset('discussion');
      assert.equal(await root.inputValue(),'/workspace/chosen');
      await root.fill('');
      await preset('parallel');
      assert.equal(await field('Member name').count(),3);
      assert.equal(await field('File access').first().inputValue(),'write');
      assert.equal(await panel.locator('.room-deps input:checked').count(),2);
      await click('Create room');
      await panel.getByText(/Attach a Git project/).waitFor();
      await preset('blank');
      assert.equal(await field('Task title').count(),0);
      for(const name of ['One','Two','Reviewer']){
        await click('Add member');await field('Member name').last().fill(name);
      }
      for(const option of await field('Default model').all())await option.selectOption('model');
      for(const title of ['Find sources','Estimate costs','Synthesis']){
        await click('Add task');
        await field('Task title').last().fill(title);
        await field('Assigned member').last().selectOption({index:await field('Task title').count()});
      }
      await field('Member name').first().fill('Source editor');
      assert.equal(await field('Assigned member').first().locator(':checked').textContent(),'Source editor');
      const deps=panel.locator('.room-deps');
      await deps.last().getByText('Find sources').click();
      await deps.last().getByText('Estimate costs').click();
      await deps.first().getByText('Synthesis').click();
      await click('Create room');
      await panel.getByText(/Circular prerequisites/).waitFor();
      assert.equal(calls.filter(c=>c.params.operation==='create').length,0);
      await deps.first().getByText('Synthesis').click();
      await field('Return on rework').last().selectOption({label:'Estimate costs'});
      await field('Task title').nth(1).fill('Cost analysis');
      assert.equal(await field('Return on rework').last().locator(':checked').textContent(),'Cost analysis');
      await click('Create room');
      await action('start').click();
      await action('pause').waitFor();
      await panel.locator('.room-progress .room-meta').filter({hasText:'peer'}).waitFor({state:'attached'});
      assert.deepEqual(jobs.map(j=>j.member.name),['Source editor','Two']);
      assert.deepEqual(jobs.map(j=>j.member.account),['peer','local']);
      assert(jobs.every(j=>j.member.model==='model'&&j.executionAccess==='full'));
      assert.equal(await panel.locator('.room-board .current').count(),2);
      waiting[1]();
      await panel.getByText('Report from Two',{exact:true}).waitFor();
      assert.equal(jobs.length,2);
      waiting[0]();
      await action('accept').waitFor();
      assert.equal(jobs[2].spec.title,'Synthesis');
      assert.equal(await panel.locator('article').filter({hasText:'Report from Source editor'}).getByText('peer',{exact:true}).count(),1);
      assert.deepEqual(Object.keys(jobs[2].delivered),jobs.slice(0,2).map(j=>j.spec.id));
      await panel.locator('.room-revision').selectOption({label:'Cost analysis'});
      await field('Room message').fill('Include operating costs');
      page.once('dialog',d=>d.accept());
      await action('revise').click();
      await action('start').waitFor();
      assert.equal(await panel.locator('.room-board').getByText('Passed',{exact:true}).count(),1);
      await action('start').click();
      await action('accept').waitFor();
      assert.deepEqual(jobs.slice(3).map(j=>j.spec.title),['Cost analysis','Synthesis']);
      await panel.locator('.room-tools>summary').click();
      await click('Edit configuration');
      page.once('dialog',d=>d.accept());
      await preset('discussion');
      assert.equal(await field('Task title').count(),0);
      await field('Room permissions').selectOption('sandbox');
      await field('Member name').first().fill('Author A');
      page.once('dialog',d=>d.accept());
      await click('Save configuration');
      await panel.getByText('Configuration changed').waitFor();
      assert.equal(await action('start').count(),0);
      assert.equal(await action('accept').count(),0);
      assert.equal(await panel.locator('.room-board section').count(),2);
      await panel.locator('.room-chip').first().click();
      assert.equal(await field('Recipient').inputValue(),'one');
      const area=field('Room message');
      await area.fill('What next?');
      await area.press('Shift+Enter');
      assert.equal(await area.inputValue(),'What next?\n');
      await area.dispatchEvent('keydown',{key:'Enter',isComposing:true});
      assert.equal(jobs.length,5);
      await area.press('Enter');
      await panel.getByText('Report from Author A').waitFor();
      assert.equal(jobs.length,6);
      assert.equal(jobs.at(-1).executionAccess,'sandbox');
      assert.equal(await panel.locator('.room-permission').innerText(),'Restricted sandbox');
      assert.equal(jobs.at(-1).run.discussion,true);
      assert.deepEqual(jobs.at(-1).recent.map(e=>e.text),['What next?']);
      await panel.locator('.room-tools>summary').click();
      await click('Use team as template');
      assert.equal(await field('Room permissions').inputValue(),'sandbox');
      assert.equal(await field('Room name').inputValue(),'');
      assert.equal(await field('Project goal').inputValue(),'');
      assert.equal(await field('Member name').first().inputValue(),'Author A');
      await click('Cancel');
      await panel.getByText('Report from Author A').waitFor();
      await page.keyboard.press('Escape');
      assert.equal(await page.inputValue('#prompt'),'Ordinary thread draft');
      await page.reload();
      await page.click('#roomsButton');
      await panel.getByText('Report from Author A').waitFor();
      assert.equal(await panel.locator('.room-board section').count(),2);
      assert.equal(await panel.locator('.room-log article').count(),9);
      assert.equal(jobs.length,6);
      assert.equal(jobs.at(-1).executionAccess,'sandbox');
      assert.equal(await panel.locator('.room-permission').innerText(),'Restricted sandbox');
      assert(!calls.some(c=>['turn/start','thread/start','host/memory'].includes(c.method)));
    });
  }finally{for(const resolve of waiting)resolve();host.close()}
});

// Hold the response after persistence. Navigation must not replay the note
// or clear a replacement draft, even when the previous room is reopened.
await temporary(async home=>{
  const host=new WorkstationPlugins({home,codexHome:home,browseRoots:[home]},[roomsBundle]);
  const ack=Promise.withResolvers(),stored=Promise.withResolvers();
  try{
    await withPanel(async(method,p)=>{
      if(method!=='host/cagePlugins')return;
      const result=await host.rpc(p);
      if(p.operation==='message'){stored.resolve();await ack.promise}
      return result;
    },async(page,calls)=>{
      await page.selectOption('#languageSelect','en',{force:true});
      await page.fill('#prompt','Ordinary draft');
      await page.click('#roomsButton');
      const panel=page.locator('#agentRooms'),text=panel.locator('.room-composer textarea');
      await panel.locator('[aria-label="Room name"]').fill('Receipt test');
      await panel.locator('[aria-label="Project goal"]').fill('Keep separate drafts');
      await panel.locator('[aria-label="Room preset"]').selectOption('discussion');
      await panel.getByText('Apply preset',{exact:true}).click();
      await panel.getByText('Create room',{exact:true}).click();
      await text.fill('One note');
      await text.press('Enter');
      await page.waitForFunction(()=>document.querySelector('.room-composer .send-button[aria-busy=true]'));
      await stored.promise;
      await page.keyboard.press('Escape');
      assert.equal(await page.inputValue('#prompt'),'Ordinary draft');
      await page.click('#roomsButton');
      await panel.getByText('One note',{exact:true}).waitFor();
      await text.fill('Updated draft');
      ack.resolve();
      await page.waitForFunction(()=>!window.__codexWebuiDebug.state.pending.size);
      await page.keyboard.press('Escape');
      await page.click('#roomsButton');
      await panel.getByText('One note',{exact:true}).waitFor();
      assert.equal(await text.inputValue(),'Updated draft');
      assert.equal(await panel.locator('.room-user').count(),1);
      assert.equal(calls.filter(c=>c.params.operation==='message').length,1);
      assert(!calls.some(c=>['thread/start','turn/start'].includes(c.method)));
    });
  }finally{ack.resolve();host.close()}
});

// A pre-existing discussion attached to a non-repository can recover in place.
// No earlier question is silently dispatched after the correction.
await temporary(async home=>{
  const jobs=[];
  const service=new WorkstationPlugins({home,codexHome:home,browseRoots:[home],runner:async job=>{
    jobs.push(job);
    return job.project?{error:'project'}:{base:'conversation',decision:'pass',text:'Recovered reply'};
  }},[roomsBundle]);
  try{
    await withPanel((m,p)=>m==='host/cagePlugins'?service.rpc(p):undefined,async(page,calls)=>{
      await page.selectOption('#languageSelect','en',{force:true});
      await page.click('#roomsButton');
      const panel=page.locator('#agentRooms'),field=n=>panel.locator('[aria-label="'+n+'"]');
      const click=name=>panel.getByRole('button',{name,exact:true}).click();
      const send=async text=>{
        await panel.locator('.room-chip').first().click();
        await field('Room message').fill(text);await field('Room message').press('Enter');
      };
      await field('Room name').fill('Notes');
      await field('Project goal').fill('Plan a visit');
      await field('Room preset').selectOption('discussion');await click('Apply preset');
      const root=field('Git project root');
      assert.equal(await root.inputValue(),'');
      await root.fill('/workspace/non-repo');
      await click('Create room');await send('Original question');
      await panel.locator('[data-operation=retry]').waitFor();
      const id=await page.evaluate(()=>history.state.cageRoom);
      await panel.locator('.room-tools>summary').click();await click('Edit configuration');
      assert(await root.isEnabled());await root.fill('');
      page.once('dialog',d=>d.accept());await click('Save configuration');
      await panel.getByText('Configuration changed').waitFor();
      assert.equal(jobs.length,1);
      await page.reload();
      await panel.getByText('Original question',{exact:true}).waitFor();
      assert.equal(await page.evaluate(()=>history.state.cageRoom),id);
      await send('New question');
      await panel.getByText('Recovered reply',{exact:true}).waitFor();
      assert.deepEqual(jobs.map(j=>[j.project,j.question]),[['/workspace/non-repo','Original question'],['','New question']]);
      await panel.locator('.room-tools>summary').click();await click('Edit configuration');
      assert(await root.isDisabled());
      assert(!calls.some(c=>['turn/start','thread/start'].includes(c.method)));
    });
  }finally{service.close()}
});

await temporary(async home=>{
  const jobs=[];
  const host=new WorkstationPlugins({home,codexHome:home,browseRoots:[home],runner:async job=>{
    jobs.push(job.run.task);
    if(job.run.task==='b'&&jobs.length===2)return {error:'unknown'};
    return {decision:'pass',text:'Ready',base:'conversation'};
  }},[roomsBundle]);
  try{
    const [entry]=(await host.rpc({apiVersion:1,action:'catalog'})).entries;
    const rpc={apiVersion:1,id:entry.id,expectedGeneration:entry.generation,expectedRevision:entry.revision};
    const {output:{id}}=await host.rpc({...rpc,action:'run',operation:'create',requestId:crypto.randomUUID(),confirmed:true,
      input:{title:'Inventory',goal:'Review both stores',members:{first:{name:'North'},second:{name:'South'}},
        tasks:[{id:'a',member:'first',title:'Warehouse A'},{id:'b',member:'second',title:'Warehouse B'}]}});
    await withPanel((m,p)=>m==='host/cagePlugins'?host.rpc(p):undefined,async page=>{
      await page.selectOption('#languageSelect','en',{force:true});
      await page.click('#roomsButton');
      const panel=page.locator('#agentRooms'),op=name=>panel.locator('[data-operation='+name+']');
      const scope=panel.locator('.room-revision');
      await scope.selectOption('a');
      await panel.locator('.room-composer textarea').fill('Recount');
      await op('start').click();
      await op('retry').waitFor();
      await panel.getByText(/A revision must cover/).waitFor();
      assert(await scope.locator('option[value=a]').isDisabled());
      assert(await scope.locator('option[value=b]').isEnabled());
      assert.equal(await scope.inputValue(),'a');
      await op('revise').click();
      assert.equal((await host.rpc({...rpc,action:'read',operation:'room',input:{id}})).output.status,'unknown');
      await scope.selectOption('b');
      page.once('dialog',d=>d.accept());
      await op('revise').click();
      await op('start').waitFor();
      assert.deepEqual(jobs,['a','b']);
      await op('start').click();await op('accept').waitFor();
      assert.deepEqual(jobs,['a','b','b']);
    });
  }finally{host.close()}
});

// A project can disappear after a successful save. Repair the same task room
// through a real coordinator without invoking a model.
await temporary(async home=>{
  const repo=join(home,'sample'),moved=join(home,'relocated');
  mkdirSync(repo);
  const git=(...args)=>assert.equal(Bun.spawnSync(['git',...args],{cwd:repo,
    env:{PATH:process.env.PATH,HOME:home,GIT_CONFIG_NOSYSTEM:'1'}}).exitCode,0);
  git('init','-q');
  const service=new WorkstationPlugins({home,codexHome:home,browseRoots:[home]},[roomsBundle]);
  try{
    await withPanel((method,p)=>method==='host/cagePlugins'?service.rpc(p):undefined,async page=>{
      await page.selectOption('#languageSelect','en',{force:true});
      await page.click('#roomsButton');
      const panel=page.locator('#agentRooms'),field=n=>panel.locator('[aria-label="'+n+'"]');
      const click=name=>panel.getByRole('button',{name,exact:true}).click();
      const root=field('Git project root');
      await field('Room name').fill('Delivery');
      await field('Project goal').fill('Plan a feature');
      await root.fill(home);await click('Create room');
      await panel.getByText(/whose parent folder/).waitFor();
      assert.equal(await field('Room name').inputValue(),'Delivery');
      await root.fill(repo);await click('Create room');
      await panel.getByText(/readable HEAD/).waitFor();
      git('-c','user.name=Fixture','-c','user.email=test@example.invalid','commit','--allow-empty','-qm','initial');
      await click('Create room');await panel.locator('[data-operation=start]').waitFor();
      const id=await page.evaluate(()=>history.state.cageRoom);
      renameSync(repo,moved);
      await panel.locator('[data-operation=start]').click();
      await panel.getByText(/Correct the Git project root/).waitFor();
      await panel.locator('.room-tools>summary').click();await click('Edit configuration');
      assert(await root.isEnabled());
      page.once('dialog',d=>d.accept());await click('Save configuration');
      await panel.getByText(/existing project directory/).waitFor();
      await root.fill(moved);
      page.once('dialog',d=>d.accept());await click('Save configuration');
      await panel.getByText('Configuration changed').waitFor();
      await page.reload();
      await panel.locator('[data-operation=start]').waitFor();
      assert.equal(await page.evaluate(()=>history.state.cageRoom),id);
      await panel.locator('.room-tools>summary').click();await click('Edit configuration');
      assert.equal(await root.inputValue(),moved);
      assert(await root.isDisabled());
    });
  }finally{service.close()}
});
