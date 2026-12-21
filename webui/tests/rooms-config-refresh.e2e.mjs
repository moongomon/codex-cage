import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {withPanel} from './panel-fixture.mjs';
import {ExpectedRejection} from './fixture-outcomes.mjs';
import {fc,matrix,temporary} from './resilience/support.js';
import {WorkstationPlugins} from '../cage-plugins.js';
import {roomsBundle} from '../plugins/rooms/host.js';
import {mergeConfiguration} from '../plugins/rooms/config-draft.js';

// All equality classes of one field, for both explicit conflict choices.
// The original value is neither newer nor preferred over a unilateral edit.
const initial={mode:'auto',project:'',budget:'12',parallelism:'2',
  members:{writer:{name:'Writer',avatar:0},lead:{name:'Lead',avatar:1}},
  tasks:[{id:'draft',title:'Draft',member:'writer',dependsOn:[],reworkTo:'draft'},
    {id:'review',title:'Review',member:'lead',dependsOn:['draft'],reworkTo:'draft'}]};
for(const [mine,other,useSaved] of matrix(['12','1','40'],['12','1','40'],[false,true])){
  const {config,conflicts}=mergeConfiguration(initial,{...initial,budget:mine},{...initial,budget:other},useSaved);
  const conflict=mine!=='12'&&other!=='12'&&mine!==other;
  assert.deepEqual(conflicts.map(c=>c.key),conflict?['budget']:[]);
  assert.deepEqual(config,{...initial,budget:mine==='12'||(conflict&&useSaved)?other:mine});
}
// Concurrent model/effort edits must keep one coherent assignment.
for(const useSaved of [false,true]){
  const base=structuredClone(initial);
  Object.assign(base.members.writer,{model:'a',effort:'',account:''});
  const mine=structuredClone(base),saved=structuredClone(base);
  mine.members.writer.effort='high';
  saved.members.writer.model='b';
  saved.members.writer.account='peer';
  const {config,conflicts}=mergeConfiguration(base,mine,saved,useSaved);
  assert.deepEqual(conflicts.map(c=>c.key).sort(),['account','effort','model']);
  assert.deepEqual(config,useSaved?saved:mine);
}
// A deletion competing with edits, ID reuse and an invalid combined graph
// require a choice of complete teams. A hybrid must never reroute a task.
for(const [scenario,useSaved] of matrix(['delete','id','cycle','avatar'],[false,true])){
  const base=structuredClone(initial);
  if(scenario==='cycle'){base.tasks[1].dependsOn=[];base.tasks[1].reworkTo='review'}
  const mine=structuredClone(base),other=structuredClone(base);
  mine.budget='40';other.parallelism='4';
  if(scenario==='delete'){
    mine.members.lead.name='Local';delete other.members.lead;
    other.tasks[1].member='writer';
  }else if(scenario==='id'){
    mine.members.m1={name:'New draft member',avatar:2};other.members.m1={name:'Another member',avatar:3};
    mine.tasks[0].member='m1';
  }else if(scenario==='cycle'){
    mine.tasks[0].dependsOn=['review'];
    other.tasks[1].dependsOn=['draft'];
  }else{
    mine.members.writer.avatar=23;other.members.lead.avatar=23;
  }
  const {config,conflicts}=mergeConfiguration(base,mine,other,useSaved);
  assert.deepEqual(conflicts.map(c=>c.key),['team'],scenario);
  assert.deepEqual(config,{...(useSaved?other:mine),budget:'40',parallelism:'4'},scenario);
}

// Re-read many remote versions while the user keeps editing a different
// field. Empty and maximum-length drafts must survive without mutating input.
const text=fc.oneof(fc.string({maxLength:80}),fc.constantFrom('','x'.repeat(1500),'Keep · 中文 <i>'));
fc.assert(fc.property(fc.array(fc.tuple(text,text,fc.boolean()),{minLength:1,maxLength:30}),steps=>{
  let base=structuredClone(initial),draft=structuredClone(initial);
  for(const [local,remote,swap] of steps){
    draft.members.writer.instructions=local;
    const latest=structuredClone(base);
    latest.members.writer.name=remote;
    if(swap)latest.tasks[0].title=remote;
    else draft.tasks[1].title=local;
    const before=structuredClone([base,draft,latest]);
    const {config,conflicts}=mergeConfiguration(base,draft,latest);
    assert.deepEqual([base,draft,latest],before);
    assert.deepEqual(conflicts,[]);
    assert.deepEqual(config.members.writer,{name:remote,avatar:0,instructions:local});
    assert.deepEqual(config.tasks,[latest.tasks[0],draft.tasks[1]]);
    base=latest;draft=structuredClone(config);
  }
}),{seed:Number(process.env.CAGE_SEED??20261220),numRuns:80,path:process.env.CAGE_PATH??''});

async function editor(page){
  await page.selectOption('#languageSelect','en',{force:true});
  await page.fill('#prompt','Ordinary thread draft');
  await page.click('#roomsButton');
  const panel=page.locator('#agentRooms');
  const field=name=>panel.locator('[aria-label="'+name+'"]');
  const click=name=>panel.getByRole('button',{name,exact:true}).click();
  const idle=()=>page.waitForFunction(()=>!window.__codexWebuiDebug.state.pending.size&&!document.querySelector('.room-save [aria-busy=true]'));
  const edit=async()=>{
    await panel.locator('.room-tools>summary').click();
    await click('Edit configuration');
  };
  const save=async()=>{
    page.once('dialog',dialog=>dialog.accept());
    await click('Save configuration');
    await idle();
  };
  await field('Room message').fill('Separate room draft');
  await edit();
  const refresh=async()=>{await click('Refresh');await idle()};
  return {panel,field,click,save,edit,idle,refresh};
}

// Two independent browser sessions share only the fixture's room database.
await temporary(async home=>{
  const hub=new Map(['local','peer'].map(id=>[id,{id,name:id,shared:true,secret:randomUUID()}]));
  let models=[{model:'fast',displayName:'Same'},{model:'deep',displayName:'Same',supportedReasoningEfforts:[{reasoningEffort:'max'}]},{model:'fast'},{model:'--bad'}];
  let holdModels;
  const start=()=>new WorkstationPlugins({home,codexHome:home,browseRoots:[home],manual:true,hub,call:async()=>holdModels?.promise??{data:models}},[roomsBundle]);
  let host=start(),intercept;
  const hold=()=>{
    const held=Promise.withResolvers(),release=Promise.withResolvers();
    intercept=async p=>{
      assert.equal(p.operation,'room');
      const value=await host.rpc(p);
      held.resolve();
      await release.promise;
      return value;
    };
    return {ready:held.promise,release:release.resolve};
  };
  try{
    const [entry]=(await host.rpc({apiVersion:1,action:'catalog'})).entries;
    const base={apiVersion:1,id:entry.id,expectedGeneration:entry.generation,expectedRevision:entry.revision};
    const write=async(operation,input)=>(await host.rpc({...base,action:'run',confirmed:true,requestId:randomUUID(),operation,input})).output;
    const {id}=await write('create',{title:'Release',goal:'Prepare a release',members:initial.members,tasks:initial.tasks});
    const read=async()=>(await host.rpc({...base,action:'read',operation:'room',input:{id}})).output;
    const elsewhere=async change=>{
      const {version,members,tasks,mode,budget,parallelism}=await read();
      const config={id,version,members,tasks,mode,budget,parallelism};
      change(config);
      await write('configure',config);
      return read();
    };
    const rpc=async(method,p)=>{
      if(method==='model/list')return {data:[{model:'deep',isDefault:true,supportedReasoningEfforts:[{reasoningEffort:'high'}]}]};
      if(method!=='host/cagePlugins')return;
      if(intercept&&p.operation!=='list'&&p.operation!=='models'){
        const next=intercept;intercept=null;
        return next(p);
      }
      try{return await host.rpc(p)}
      catch(e){
        if(e.code!=='plugin_stale')throw e;
        throw Object.assign(new ExpectedRejection(e.message),{code:e.code});
      }
    };
    await withPanel(rpc,async(first,calls)=>{
      const a=await editor(first);
      await a.field('Room permissions').selectOption('sandbox');
      await a.field('Member name').first().fill('Local writer');
      assert.equal(await a.field('Use account').first().inputValue(),'');
      await a.field('Default effort').first().selectOption('high');
      holdModels=Promise.withResolvers();
      try{
        await a.field('Use account').first().selectOption('peer');
        await a.click('Save configuration');
        await a.panel.getByText(/new account’s model list/).waitFor();
        assert.equal((await read()).members.writer.account,'');
        await a.click('Add member');
        await a.panel.getByRole('button',{name:'Remove member'}).last().click();
      }finally{holdModels.resolve({data:models});holdModels=null}
      await a.idle();
      assert.equal(await a.field('Default effort').first().inputValue(),'');
      const model=a.field('Default model').first();
      assert.deepEqual(await model.locator('option').allTextContents(),['Default model','Same (fast)','Same (deep)']);
      await model.selectOption('deep');
      const effort=a.field('Default effort').first();
      await effort.selectOption('max');
      models=[{model:'fast'}];
      await a.field('Task instructions').last().fill('Check the release');
      await withPanel(rpc,async second=>{
        const b=await editor(second);
        await b.field('Execution budget').fill('40');
        await b.save();
        await b.panel.getByText('Configuration changed',{exact:true}).waitFor();
      });
      const remote=await read();
      assert.equal(remote.budget,40);
      await a.save();
      assert.deepEqual(await read(),remote,'A stale write must not reset the other editor’s changes.');
      await a.refresh();
      assert.equal(await a.field('Member name').first().inputValue(),'Local writer');
      assert.equal(await a.field('Execution budget').inputValue(),'40');
      assert.equal(await a.field('Use account').first().inputValue(),'peer');
      await a.save();
      const attempts=calls.filter(c=>c.params.operation==='configure');
      assert.deepEqual(attempts.map(c=>c.params.input.version),[remote.version-1,remote.version]);
      const saved=await read();
      assert.equal(saved.executionAccess,'sandbox');
      assert.equal(saved.members.writer.name,'Local writer');
      assert.equal(saved.members.writer.account,'peer');
      assert.equal(saved.members.writer.model,'deep');
      assert.equal(saved.members.writer.effort,'max');
      assert.equal(saved.members.lead.account,'');
      assert.equal(saved.tasks[1].instructions,'Check the release');
      assert.equal(saved.budget,40);
      assert.equal(saved.history.length,2);
      assert.equal(await a.field('Room message').inputValue(),'Separate room draft');

      // Both windows modify one field and each modifies an unrelated field.
      // Force another refresh before selecting a side. A stale form must
      // not become writable just because it read the same version twice.
      for(const chooseSaved of [false,true]){
        await a.edit();
        const local='Local · <i> '+chooseSaved,other='Remote · <b> '+chooseSaved;
        await a.field('Role instructions').first().fill(local);
        await a.field('Task title').last().fill(local);
        const snapshot=await elsewhere(c=>{c.members.writer.instructions=other;c.members.lead.name=other});
        await a.refresh();await a.refresh();
        const comparison=a.panel.locator('.room-review');
        assert.equal(await comparison.locator('i,b').count(),0);
        assert.deepEqual(await comparison.locator('.room-grid .ui-value[data-i18n-ignore]').allTextContents(),[local,other]);
        assert.equal(await a.panel.getByRole('button',{name:'Save configuration'}).count(),0);
        if(chooseSaved){
          await first.selectOption('#languageSelect','zh-CN',{force:true});
          await comparison.getByText('采用已保存的修改',{exact:true}).waitFor();
          assert.deepEqual(await comparison.locator('.room-grid .ui-value').allTextContents(),[local,other]);
          await first.selectOption('#languageSelect','en',{force:true});
        }
        await a.click(chooseSaved?'Use saved changes':'Keep my changes');
        assert.deepEqual(await read(),snapshot,'Choosing a side must not save.');
        assert.equal(await a.field('Role instructions').first().inputValue(),chooseSaved?other:local);
        assert.equal(await a.field('Member name').last().inputValue(),other);
        assert.equal(await a.field('Task title').last().inputValue(),local);
        await a.save();
        const result=await read();
        assert.equal(result.version,snapshot.version+1);
        assert.equal(result.members.writer.instructions,chooseSaved?other:local);
        assert.equal(result.members.lead.name,other);
        assert.equal(result.tasks[1].title,local);
      }

      await a.edit();
      await a.click('Add member');
      await a.field('Member name').last().fill('Late addition');
      await a.click('Add task');
      await a.field('Task title').last().fill('New task');
      await a.field('Assigned member').last().selectOption({label:'Late addition'});
      const version=(await read()).version;
      const archived=await write('archive',{id,version});
      await a.save();
      for(let attempt=0;attempt<2;attempt++){
        intercept=async p=>{assert.equal(p.operation,'room');throw new ExpectedRejection('Read interrupted')};
        await a.refresh();
        await a.panel.getByText(/Could not load/).waitFor();
        assert.equal(await a.field('Task title').last().inputValue(),'New task');
      }
      await a.refresh();
      await a.panel.getByText(/cannot be edited/).waitFor();
      assert.equal((await read()).version,archived.version);
      await write('restore',archived);
      const delayed=hold();
      try{
        await a.click('Refresh');await delayed.ready;
        await a.field('Member name').last().fill('Changed during refresh');
        await elsewhere(c=>{c.budget=13});
        await a.click('Refresh');
        await first.waitForFunction(()=>document.querySelector('[aria-label="Execution budget"]').value==='13');
      }finally{delayed.release()}
      await a.idle();
      assert.equal(await a.field('Execution budget').inputValue(),'13');
      assert.equal(await a.field('Assigned member').last().locator(':checked').textContent(),'Changed during refresh');
      const before=await read();
      intercept=async p=>{
        assert.equal(p.operation,'configure');
        await host.rpc(p);
        throw new ExpectedRejection('Lost acknowledgement');
      };
      await a.save();
      const final=await read();
      assert.equal(final.version,before.version+1);
      assert.equal(final.history.length,before.history.length+1);
      assert.equal(final.tasks.length,3);
      assert.equal(final.members[final.tasks[2].member].name,'Changed during refresh');
      assert.equal(final.budget,13);
      assert.equal(final.attempts,0);

      // Navigation invalidates both the read in flight and its review UI.
      await a.edit();
      const late=hold();
      try{
        await a.click('Refresh');await late.ready;
        await a.click('New room');
        await a.field('Room name').fill('Unrelated draft');
      }finally{late.release()}
      await a.idle();
      assert.equal(await a.field('Room name').inputValue(),'Unrelated draft');
      assert.equal(await a.panel.locator('.room-review').isVisible(),false);
      await first.keyboard.press('Escape');
      assert.equal(await first.inputValue('#prompt'),'Ordinary thread draft');
      await first.reload();
      await first.click('#roomsButton');
      await a.panel.getByText('Changed during refresh',{exact:true}).first().waitFor();
      assert.equal(await a.panel.locator('.room-log .room-system').count(),final.history.length);
      assert.equal(calls.filter(c=>c.params.operation==='configure').length,6);
      assert(!calls.some(c=>['turn/start','thread/start','host/memory'].includes(c.method)));
      assert.deepEqual(await read(),final);
    });
    const stored=await read();
    host.close();host=start();
    const rooms=host.live.get(entry.id).instance;
    assert.throws(()=>rooms.rpc({...base,action:'read',operation:'room',input:{id}}),{code:'plugin_stale'});
    base.expectedGeneration=rooms.snapshot('local').entry.generation;
    assert.deepEqual(await read(),stored);
    const peer={...base,expectedGeneration:rooms.snapshot('peer').entry.generation,action:'read'};
    assert.deepEqual(rooms.rpc({...peer,operation:'list',input:{}},'peer').output.rooms,[]);
    assert.throws(()=>rooms.rpc({...peer,operation:'room',input:{id}},'peer'),{code:'plugin_forbidden'});
  }finally{host.close()}
});
