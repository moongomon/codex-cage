import {test} from 'bun:test';
import {createHash,randomUUID} from 'node:crypto';
import {chmodSync,existsSync,mkdirSync,readFileSync,statSync,unlinkSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {check,fault,fc,generated,rules,temporary} from './resilience/support.js';
import {RoomsHost} from '../plugins/rooms/host.js';
import {assignment,execute} from '../plugins/rooms/executor.js';
import {change,claim,createRoom,finish,runs} from '../plugins/rooms/workflow.js';

const file=(cwd,path='settings.txt')=>readFileSync(join(cwd,path),'utf8');
const save=(cwd,path,text)=>writeFileSync(join(cwd,path),text);
const original='search=off\n1\n2\n3\n4\n5\n6\n7\n8\n9\nexport=off\n';
const first=original.replace('search=off','search=on');
const second=original.replace('export=off','export=on');
const both=first.replace('export=off','export=on');
const features=[
  {id:'search',title:'Search',member:'alpha',access:'write'},
  {id:'export',title:'Export',member:'beta',access:'write'}
];
const members={alpha:{name:'Ada',account:'owner'},beta:{name:'Lee',account:'peer'}};
const pass={decision:'pass',text:'Done'};
const patch=entry=>join(dirname(entry.workspace),'candidate.patch');

function git(cwd,...args){
  const result=Bun.spawnSync(['git',...args],{cwd,env:{PATH:process.env.PATH,
    GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'}});
  check.equal(result.exitCode,0,result.stderr.toString());
  return result.stdout.toString().trim();
}

// Only the worker transport is held. The host persists each reply in SQLite,
// and jobs use the real checkout, patch capture, replay and integration code.
function fixture(run){
  return temporary(async home=>{
    const project=join(home,'sample project');
    mkdirSync(project);
    git(project,'init','-q');
    save(project,'settings.txt',original);
    save(project,'.gitignore','*.cache\n');
    git(project,'add','.');
    git(project,'-c','user.name=Fixture','-c','user.email=test@example.invalid','commit','-qm','initial');
    const base=git(project,'rev-parse','HEAD');
    save(project,'settings.txt','local index\n');
    git(project,'add','settings.txt');
    save(project,'settings.txt','local draft\n');
    save(project,'private.txt','untracked');
    const outbox=[],hub=new Map(['owner','peer'].map(id=>[id,{id,shared:true,name:id,secret:randomUUID()}]));
    let now=0;
    const options={home,codexHome:home,browseRoots:[home],manual:true,hub,clock:()=>now,
      runner:(job,signal)=>new Promise(reply=>outbox.push({job,signal,reply}))};
    let host=new RoomsHost(options);
    function request(operation,input,owner='owner'){
      const read=operation==='room';
      return host.rpc({id:'cage.rooms',apiVersion:1,operation,input,expectedRevision:'1',
        expectedGeneration:host.snapshot(owner).entry.generation,
        ...(read?{action:'read'}:{action:'run',confirmed:true,requestId:randomUUID()})},owner).output;
    }
    const create=(tasks,extra={})=>request('create',{title:'Features',goal:'Enable both',project,members,tasks,...extra}).id;
    const read=(id,owner)=>request('room',{id},owner);
    const edit=(id,op,input={})=>request(op,{id,version:read(id).version,...input});
    const restart=()=>{host.close();host=new RoomsHost(options)};
    function dispatch(...expected){
      host.tick();
      const sent=outbox.splice(0);
      check.deepEqual(sent.map(({job})=>job.run.integrate?'join':job.run.task),expected);
      return sent.map(({job,signal,reply})=>async (agent,beforeReply)=>{
        let outcome;
        try{outcome=await execute(job,options,signal,async (job,cwd)=>{
          check(agent,'Integration must not invoke a member');
          check(!existsSync(join(cwd,'private.txt')));
          return await agent(cwd,job)??pass;
        })}catch(e){
          if(!e.reason)throw e;
          outcome={error:e.reason,conflict:e.conflict};
        }
        beforeReply?.(outcome);
        reply(outcome);
        await new Promise(resolve=>setImmediate(resolve));
        return outcome;
      });
    }
    async function implement(id,exportText=second){
      edit(id,'start');
      const [search,exportJob]=dispatch('search','export');
      await Promise.all([search(cwd=>save(cwd,'settings.txt',first)),exportJob(cwd=>save(cwd,'settings.txt',exportText))]);
      return read(id).results;
    }
    function applyCombined(room){
      check.equal(room.status,'review');
      check.equal(room.base,base);
      const entry=room.history.find(e=>e.token===room.combined);
      check(entry?.integrate&&entry.artifact);
      const output=patch(entry),clean=join(home,randomUUID());
      check.equal(createHash('sha256').update(readFileSync(output)).digest('hex'),entry.artifact.sha);
      git(home,'clone','--quiet','--no-local',project,clean);
      git(clean,'checkout','--quiet','--detach',base);
      git(clean,'apply','--check',output);
      git(clean,'apply',output);
      return clean;
    }
    try{
      const other=create(features),before=read(other);
      await run({create,read,edit,dispatch,restart,applyCombined,implement,expire:()=>{now+=46000}});
      check.deepEqual(read(other),before);
      check.equal(git(project,'rev-parse','HEAD'),base);
      check.equal(git(project,'show',':settings.txt'),'local index');
      check.equal(file(project),'local draft\n');
      check.equal(file(project,'private.txt'),'untracked');
      check.equal(git(project,'status','--porcelain'),'MM settings.txt\n?? private.txt');
    }finally{host.close()}
  });
}

test('three parallel features merge disjoint edits, replay only dependencies and deliver one applicable patch',()=>fixture(async ({
  create,read,edit,dispatch,restart,applyCombined
})=>{
  const id=create([
    {id:'reviewAll',member:'alpha',title:'Review',dependsOn:['search','exportTests','theme'],evidence:true},
    ...features,
    {id:'theme',member:'alpha',title:'Theme',access:'write'},
    {id:'exportTests',member:'beta',title:'Export tests',access:'append',dependsOn:['export']}
  ],{parallelism:3,budget:5});
  check.throws(()=>read(id,'peer'),{code:'plugin_forbidden'});
  edit(id,'start');
  const [search,exportJob,theme]=dispatch('search','export','theme');
  await Promise.all([
    exportJob((cwd,job)=>{
      check.equal(job.member.account,'peer');
      check.equal(file(cwd),original);
      save(cwd,'settings.txt',second);
      save(cwd,'format.bin',Buffer.from([0,1,255]));
    }),
    theme(cwd=>save(cwd,'palette.txt','dark'))
  ]);
  check.equal(read(id).status,'running');
  dispatch();
  await search(cwd=>{
    check.equal(file(cwd),original);
    check(!existsSync(join(cwd,'format.bin')));
    save(cwd,'settings.txt',first);
    chmodSync(join(cwd,'settings.txt'),0o755);
    save(cwd,'logs.cache','excluded');
  });
  restart();
  const [tests]=dispatch('exportTests');
  await tests(cwd=>{
    check.equal(file(cwd),second);
    check(!existsSync(join(cwd,'palette.txt')));
    save(cwd,'export.test','check format');
  });
  const [review]=dispatch('reviewAll');
  function checkDelivery(cwd){
    check.equal(file(cwd),both);
    check.equal(statSync(join(cwd,'settings.txt')).mode&0o100,0o100);
    check.equal(file(cwd,'palette.txt'),'dark');
    check.deepEqual(readFileSync(join(cwd,'format.bin')),Buffer.from([0,1,255]));
    check.equal(file(cwd,'export.test'),'check format');
    check(!existsSync(join(cwd,'logs.cache')));
  }
  await review(cwd=>{
    checkDelivery(cwd);
    return {...pass,commands:[{command:'check',exit:0}]};
  });
  check.throws(()=>edit(id,'accept'));
  restart();
  const [combine]=dispatch('join');
  await combine();
  const room=read(id);
  check.equal(room.attempts,5);
  checkDelivery(applyCombined(room));
  edit(id,'accept');
  restart();
  dispatch();
  check.equal(read(id).status,'accepted');
  check.equal(read(id).combined,room.combined);
}),15000);

fault('independent edits of the same line stay blocked until the conflicting feature is revised',()=>fixture(async ({
  create,read,edit,dispatch,restart,applyCombined,implement
})=>{
  const id=create(features);
  const before=await implement(id,original.replace('search=off','search=custom'));
  for(let attempt=0;attempt<2;attempt++){
    restart();
    if(attempt)edit(id,'retry');
    const [combine]=dispatch('join');
    await combine();
    const room=read(id);
    check.equal(room.status,'blocked');
    check.equal(room.error,'conflict');
    check.equal(room.history.at(-1).conflict,before.export);
    check.equal(room.combined,undefined);
    check.deepEqual(room.results,before);
    check.equal(room.attempts,2);
    check.throws(()=>edit(id,'accept'));
  }
  edit(id,'revise',{task:'export',text:'Only change export'});
  check.deepEqual(read(id).results,{search:before.search});
  edit(id,'start');
  const [fix]=dispatch('export');
  await fix((cwd,job)=>{
    check.equal(job.revision,'Only change export');
    check.equal(file(cwd),original);
    save(cwd,'settings.txt',second);
  });
  const [combine]=dispatch('join');
  await combine();
  const room=read(id);
  check.equal(room.attempts,3);
  check.equal(room.results.search,before.search);
  check.notEqual(room.results.export,before.export);
  check.equal(file(applyCombined(room)),both);
}));

// Native Git treats a mode-only edit opposite a deletion as modify/delete.
// The file's blob is unchanged, so checking content alone misses the conflict.
rules('deleting an independently chmodded file must conflict in either task order',async()=>{
  for(const reverse of [true,false])await fixture(async ({create,read,edit,dispatch})=>{
    const tasks=reverse?[...features].reverse():features,id=create(tasks);
    edit(id,'start');
    const jobs=dispatch(...tasks.map(t=>t.id));
    const [search,exportJob]=reverse?jobs.reverse():jobs;
    await Promise.all([
      search(cwd=>chmodSync(join(cwd,'settings.txt'),0o755)),
      exportJob(cwd=>unlinkSync(join(cwd,'settings.txt')))
    ]);
    const before=read(id).results;
    check.equal(Object.keys(before).length,2);
    const [combine]=dispatch('join');
    await combine();
    const room=read(id);
    check.equal(room.status,'blocked',tasks.map(t=>t.id).join(' then '));
    check.equal(room.error,'conflict');
    check.equal(room.combined,undefined);
    check.deepEqual(room.results,before);
    check.throws(()=>edit(id,'accept'));
  });
});

// A and C form one branch. B can appear before or after C in the editor.
// If C also depends on B it intentionally supersedes both earlier outputs.
// Otherwise compare the two branch tips, never C with an intermediate merge.
const revised=first.replace('search=on','search=custom');
for(const [name,shared,other,conflict] of [
  ['can replace both declared inputs',true,first,false],
  ['conflicts with an unseen branch even if the initial edits matched',false,first,true],
  ['accepts identical final results even if an intermediate edit differed',false,revised,false]
])rules('a downstream edit '+name,async()=>{
  for(const interleave of shared?[true]:[false,true])await fixture(async ({create,read,dispatch,implement,applyCombined})=>{
    const dependsOn=shared?['search','export']:['search'];
    const polish={id:'polish',member:'alpha',title:'Polish',access:'write',dependsOn};
    const [a,b]=features,id=create(interleave?[a,b,polish]:[a,polish,b]);
    await implement(id,other);
    const [update]=dispatch('polish');
    await update(cwd=>{
      check.equal(file(cwd),first);
      save(cwd,'settings.txt',revised);
    });
    const [combine]=dispatch('join');
    await combine();
    const room=read(id);
    if(conflict){
      check.equal(room.status,'blocked');
      check.equal(room.error,'conflict');
      check.equal(room.combined,undefined);
    }else check.equal(file(applyCombined(room)),revised);
  });
});

fault('a damaged feature patch blocks review and stays blocked across retries until restored',()=>fixture(async ({
  create,read,edit,dispatch,restart,applyCombined,implement
})=>{
  const id=create([...features,{id:'inspect',member:'beta',title:'Inspect',dependsOn:['search','export']}]);
  await implement(id);
  const before=read(id),path=patch(before.history.find(e=>e.task==='search')),bytes=readFileSync(path);
  writeFileSync(path,Buffer.from(bytes.toString().replace('search=on','search=other')));
  for(let attempt=0;attempt<2;attempt++){
    restart();
    const [inspect]=dispatch('inspect');
    await inspect(()=>check.fail('Must not review an unverified patch'));
    const room=read(id);
    check.deepEqual(room.results,before.results);
    check.equal(room.status,'blocked');
    check.equal(room.error,'artifact');
    check.throws(()=>edit(id,'accept'));
    edit(id,'retry');
  }
  writeFileSync(path,bytes);
  restart();
  const [inspect]=dispatch('inspect');
  await inspect(cwd=>check.equal(file(cwd),both));
  const [combine]=dispatch('join');
  await combine();
  check.equal(file(applyCombined(read(id))),both);
}));

for(const access of ['read','append'])rules(access+' tasks cannot replace tracked content from either feature',()=>
  fixture(async ({create,read,edit,dispatch,applyCombined,implement})=>{
    const id=create([...features,{id:'check',member:'alpha',title:'Check',access,dependsOn:['search','export']}]);
    const before=await implement(id);
    for(const stage of [false,true]){
      const [inspect]=dispatch('check');
      await inspect(cwd=>{
        check.equal(file(cwd),both);
        save(cwd,'settings.txt','changed');
        if(stage)git(cwd,'add','settings.txt');
      });
      const room=read(id);
      check.equal(room.status,'blocked');
      check.equal(room.error,'artifact');
      check.deepEqual(room.results,before);
      edit(id,'retry');
    }
    const [inspect]=dispatch('check');
    await inspect(cwd=>check.equal(file(cwd),both));
    const [combine]=dispatch('join');
    await combine();
    check.equal(file(applyCombined(read(id))),both);
  }));

fault('lost acknowledgments after writing the combined patch never publish or rerun it implicitly',()=>fixture(async ({
  create,read,edit,dispatch,restart,applyCombined,implement,expire
})=>{
  const id=create(features,{budget:2});
  const before=await implement(id),unconfirmed=[];
  for(let attempt=0;attempt<2;attempt++){
    const [combine]=dispatch('join');
    const result=await combine(undefined,restart);
    check(existsSync(patch(result)));
    unconfirmed.push(result.artifact.token);
    dispatch();
    check.equal(read(id).status,'running');
    expire();
    dispatch();
    restart();
    dispatch();
    const room=read(id);
    check.equal(room.status,'unknown');
    check.equal(room.combined,undefined);
    check.deepEqual(room.results,before);
    check.throws(()=>edit(id,'accept'));
    edit(id,'retry');
  }
  const [combine]=dispatch('join');
  await combine();
  const room=read(id);
  check.equal(new Set([...unconfirmed,room.combined]).size,3);
  check.deepEqual(room.results,before);
  check.equal(room.attempts,2);
  check.equal(file(applyCombined(room)),both);
}));

// Build the expected patch ancestry from the original edges. Both independent
// roots produce patches, so each cycle must end with exactly one combined file.
generated('only current ancestor patches reach a task, even after selective rework and reordered replies',
  fc.record({target:fc.nat(19),nodes:fc.array(fc.record({
    mask:fc.nat(0xfffff),access:fc.constantFrom('read','write','append'),output:fc.boolean()
  }),{maxLength:18})}),({target,nodes})=>{
    const tasks=[...features],patches=new Set(['search','export']),parents={search:[],export:[]};
    for(const {mask,access,output} of nodes){
      const id='t'+tasks.length,dependsOn=tasks.filter((_,i)=>mask&(1<<i)).map(t=>t.id);
      parents[id]=dependsOn;
      if(access==='write'||access==='append'&&output)patches.add(id);
      tasks.push({id,member:'alpha',title:id,access,dependsOn});
    }
    function inputs(id){
      const seen=new Set();
      function visit(key){if(!seen.has(key)){seen.add(key);parents[key].forEach(visit)}}
      (id?parents[id]:Object.keys(parents)).forEach(visit);
      return [...patches].filter(key=>seen.has(key));
    }
    const r=createRoom({members,tasks,project:'/workspace/sample',title:'Room',goal:'Changes',parallelism:4,budget:40},
      ['owner','peer'],'owner');
    const base='1'.repeat(40),done={},root=tasks[target%tasks.length].id;
    const act=(op,input={})=>change(r,op,{id:r.id,version:r.version,...input});
    for(let cycle=0;cycle<2;cycle++){
      if(cycle){
        act('revise',{task:root,text:'Update'});
        const invalid=new Set([root]);
        for(const t of tasks)if(parents[t.id].some(id=>invalid.has(id)))invalid.add(t.id);
        for(const id of invalid)delete done[id];
        check.deepEqual(r.results,done);
        check.equal(r.combined,undefined);
      }
      act('start');
      let joins=0;
      while(r.status==='queued'){
        claim(r,0);
        for(const run of [...runs(r)].reverse()){
          const job=assignment(r,run),tokens=inputs(run.task).map(id=>done[id]);
          check.deepEqual(job.parts.map(part=>part.token),tokens);
          const artifact=run.integrate||patches.has(run.task)?
            {base,token:run.token,inputs:tokens,sha:'f'.repeat(64)}:undefined;
          finish(r,run.token,{...pass,base,artifact});
          if(run.integrate){joins++;check.equal(r.combined,run.token)}
          else done[run.task]=run.token;
        }
      }
      check.equal(joins,1);
      check.equal(r.status,'review');
      check.deepEqual(r.results,done);
    }
  });
fault('automatic rework explanation survives 8 notes while another reviewer is still working',()=>fixture(async ({create,read,edit,dispatch,restart})=>{
  const id=create([features[0],{id:'security',member:'alpha',title:'Gate A',reworkTo:'search',dependsOn:['search']},{id:'performance',member:'beta',title:'Gate B',reworkTo:'search',dependsOn:['search']}]);
  edit(id,'start');
  const [search]=dispatch('search');
  await search(cwd=>save(cwd,'settings.txt',first));
  const [a,b]=dispatch('security','performance');
  await a(()=>({decision:'rework',text:'Missing Unicode normalization in search'}));
  for(let i=0;i<8;i++)edit(id,'message',{target:'note',text:'note '+i});
  await b(()=>({decision:'pass',text:'performance ok'}));
  restart();
  const [redo]=dispatch('search');
  await redo((cwd,job)=>{
    check.equal(file(cwd),first);
    check.deepEqual(job.rework,[{task:'security',author:'Ada',text:'Missing Unicode normalization in search'}]);
    save(cwd,'settings.txt',first.replace('on','normalized'));
  });
}));
fault('downstream acceptance receives both independent revision requests after delayed wave',()=>fixture(async ({create,read,edit,dispatch,restart})=>{
  const id=create([...features,{id:'gate',member:'alpha',title:'Gate',dependsOn:['search','export']}]);
  edit(id,'revise',{task:'search',text:'Unicode normalization for search'});
  edit(id,'revise',{task:'export',text:'Export CSV in UTF-8'});
  edit(id,'start');
  const [search,other]=dispatch('search','export');
  for(let i=0;i<8;i++)edit(id,'message',{target:'note',text:'note '+i});
  await search(cwd=>save(cwd,'settings.txt',first));
  await other(cwd=>save(cwd,'settings.txt',second));
  restart();
  const [gate]=dispatch('gate');
  await gate((cwd,job)=>{
    check.equal(file(cwd),both);
    check.deepEqual(job.revisions,[{task:'search',text:'Unicode normalization for search'},{task:'export',text:'Export CSV in UTF-8'}]);
  });
}));
