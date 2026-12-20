import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {check,fault,fc,generated,matrix,rules,temporary} from './support.js';
import {canReviseTask} from '../../plugins/rooms/graph.js';
import {change,claim,createRoom,finish,runs,upgrade} from '../../plugins/rooms/workflow.js';
import {RoomsHost} from '../../plugins/rooms/host.js';
import {execute} from '../../plugins/rooms/executor.js';

const task=(id,dependsOn=[])=>({id,member:'dev',title:id,dependsOn});
const brief={title:'Release',goal:'Enable both features',members:{dev:{name:'Builder'}},budget:40,parallelism:4};
const make=tasks=>createRoom({...brief,tasks},['local'],'local');
const act=(r,op,input={})=>change(r,op,{id:r.id,version:r.version,...input});
const reload=r=>upgrade(JSON.parse(JSON.stringify(r)));
const pass={base:'conversation',decision:'pass',text:'Ready'};
const revise=(room,task)=>act(room,'revise',{task,text:'Update'});

// A scoped revision authorizes just that task and its consumers. Neither a
// known failure nor a previously authorized retry is a new lost execution.
rules('mixed failures, both reply orders and legacy snapshots preserve the unresolved scope',()=>{
  for(const [failure,other,reverse] of matrix(['interrupted','unknown','timeout'],
    ['pass','execution','blocked','rework','unknown'],[true,false])){
    const r=make([task('root'),task('A',['root']),task('B',['root']),task('gate',['A','B'])]);
    act(r,'start');claim(r,0);finish(r,r.run.token,pass);
    claim(r,1);
    const batch=[...runs(r)];
    if(reverse)batch.reverse();
    for(const job of batch){
      const outcome=job.task==='A'?failure:other;
      finish(r,job.token,['pass','blocked','rework'].includes(outcome)?{...pass,decision:outcome}:{error:outcome});
    }
    check.equal(r.status,'unknown');
    for(const legacy of [false,true]){
      const snapshot=reload(r);
      if(legacy)delete snapshot.unconfirmedTasks;
      for(const scope of [undefined,'root','A','B','gate','absent']){
        const room=reload(snapshot);
        const allowed=scope===undefined||scope==='root'||scope==='A'&&other!=='unknown';
        check.equal(canReviseTask(room,scope),allowed);
        if(allowed){
          revise(room,scope);
          check.equal(room.status,'paused');
          check.equal(room.unconfirmedTasks,undefined);
          check.equal(room.attempts,3);
          check.equal(room.results.B,scope==='A'&&other==='pass'?r.results.B:undefined);
        }else{
          check.throws(()=>revise(room,scope),{code:'plugin_invalid'});
          check.deepEqual(room,snapshot);
        }
      }
    }
  }
});

rules('an authorized retry waiting for capacity is not mistaken for a second lost reply',()=>{
  let room=make([task('A'),task('B')]);
  act(room,'start');claim(room,0);
  for(const run of [...runs(room)])finish(room,run.token,{error:'unknown'});
  act(room,'retry');room=reload(room);claim(room,1,1);
  check.equal(room.run.task,'A');
  finish(room,room.run.token,{error:'timeout'});
  room=reload(room);
  check.deepEqual(room.retryTasks,['A','B']);
  check.deepEqual(room.unconfirmedTasks,['A']);
  check.throws(()=>revise(room,'B'));
  revise(room,'A');act(room,'start');claim(room,2);
  check.deepEqual(runs(room).map(j=>j.task),['A','B']);
});

rules('lost discussion replies can be retried or cancelled by revision without replaying the question',()=>{
  let room=make([task('A'),task('B')]);
  act(room,'message',{target:'dev',text:'Is the plan clear?'});
  claim(room,0);finish(room,room.run.token,{error:'unknown'});
  const retry=reload(room);
  act(retry,'retry');claim(retry,1);
  check.equal(retry.run.discussion,true);
  finish(retry,retry.run.token,pass);
  check.deepEqual([retry.status,retry.pending,retry.results],['paused',[],{}]);
  room=reload(room);revise(room,'B');room=reload(room);
  check.deepEqual(room.pending,[]);
  act(room,'start');claim(room,1);
  check.deepEqual(runs(room).map(j=>j.task),['A','B']);
  check(!runs(room).some(j=>j.discussion));
});

rules('a lost integration and a known conflict each allow a focused repair',()=>{
  for(const error of ['unknown','conflict']){
    const tasks=['A','B'].map(id=>({...task(id),access:'write'}));
    let room=createRoom({...brief,project:'/workspace/example',tasks},['local'],'local');
    act(room,'start');claim(room,0);
    const base='b'.repeat(40);
    for(const {token} of [...runs(room)])finish(room,token,{...pass,base,artifact:{base,token,inputs:[],sha:'a'.repeat(64)}});
    const saved=room.results.A;
    claim(room,1);check.equal(room.run.integrate,true);
    finish(room,room.run.token,{error});
    room=reload(room);
    check.equal(room.status,error==='unknown'?'unknown':'blocked');
    revise(room,'B');act(room,'start');claim(room,2);
    check.deepEqual(room.results,{A:saved});
    check.equal(room.run.task,'B');
    check.equal(room.attempts,3);
  }
});

// Build the expected affected set by walking forward over the supplied
// edges. Complete setup tasks one at a time, then lose up to four replies.
generated('a revision must reach every lost task regardless of DAG shape',fc.record({
  setup:fc.array(fc.nat(0xfffff),{maxLength:19}),leaves:fc.array(fc.nat(0xfffff),{minLength:1,maxLength:4}),
  lost:fc.nat(15),reverse:fc.boolean()
}),({setup,leaves,lost,reverse})=>{
  const tasks=[];
  const deps=mask=>setup.flatMap((_,i)=>mask&(1<<i)&&i<tasks.length?['T'+i]:[]);
  setup.forEach((mask,i)=>tasks.push(task('T'+i,deps(mask))));
  leaves.forEach((mask,i)=>tasks.push(task('L'+i,deps(mask))));
  const ids=leaves.map((_,i)=>'L'+i);
  tasks.push(task('gate',ids));
  const missing=ids.filter((_,i)=>!i||lost&(1<<i));
  const r=make(tasks);
  act(r,'start');
  for(let i=0;i<setup.length;i++){
    claim(r,i,1);check.equal(r.run.task,'T'+i);finish(r,r.run.token,pass);
  }
  claim(r,setup.length);
  const batch=[...runs(r)];
  check.deepEqual(batch.map(j=>j.task),ids);
  if(reverse)batch.reverse();
  for(const job of batch)finish(r,job.token,missing.includes(job.task)?{error:'unknown'}:pass);
  check.equal(r.status,'unknown');
  for(const {id} of tasks){
    const affected=new Set([id]);
    for(const task of tasks)if(task.dependsOn.some(dep=>affected.has(dep)))affected.add(task.id);
    const allowed=missing.every(task=>affected.has(task));
    const room=reload(r),before=structuredClone(room);
    check.equal(canReviseTask(room,id),allowed);
    if(allowed){
      revise(room,id);
      check.deepEqual(room.results,Object.fromEntries(Object.entries(before.results).filter(([key])=>!affected.has(key))));
    }else{
      check.throws(()=>revise(room,id));
      check.deepEqual(room,before);
    }
  }
});

fault('a persisted patch with a lost reply is fenced across failed recovery, stale writers and a focused revision',()=>temporary(async home=>{
  const project=join(home,'project');
  mkdirSync(project);
  const git=(...args)=>{
    const result=Bun.spawnSync(['git',...args],{cwd:project,env:{PATH:process.env.PATH,
      GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'}});
    check.equal(result.exitCode,0,result.stderr.toString());
    return result.stdout.toString().trim();
  };
  git('init','-q');
  git('-c','user.name=Fixture','-c','user.email=test@example.invalid','commit','--allow-empty','-qm','initial');
  const baseline=git('rev-parse','HEAD'),calls=[];
  let now=0;
  const options={home,codexHome:home,browseRoots:[home],manual:true,clock:()=>now,
    runner:(job,signal)=>new Promise(reply=>calls.push({job,signal,reply}))};
  const first=new RoomsHost(options);
  let host=first;
  const restart=()=>{if(host!==first)host.close();host=new RoomsHost(options)};
  const request=(operation,input,requestId=randomUUID())=>host.rpc({
    apiVersion:1,id:'cage.rooms',expectedRevision:'1',expectedGeneration:host.snapshot().entry.generation,operation,input,
    ...operation==='room'?{action:'read'}:{action:'run',confirmed:true,requestId}
  }).output;
  const work=async({job,signal,reply})=>{
    const result=await execute(job,options,signal,async({run},cwd)=>{
      check(!run.integrate);
      writeFileSync(join(cwd,run.task+'.txt'),run.task);
      return {text:'Done',decision:'pass'};
    });
    const patch=join(dirname(result.workspace),'candidate.patch');
    check(existsSync(patch));
    return {result,patch,deliver:async()=>{reply(result);await new Promise(resolve=>setImmediate(resolve))}};
  };
  try{
    const tasks=['search','export'].map(id=>({...task(id),access:'write'}));
    const room=request('create',{...brief,project,tasks}),id=room.id;
    const other=request('create',{...brief,tasks:[]}),before=request('room',{id:other.id});
    const read=()=>request('room',{id});
    request('start',room);first.tick();
    check.deepEqual(calls.map(c=>c.job.run.task),['search','export']);
    const [search,lost]=await Promise.all(calls.map(work));
    await search.deliver();
    restart();now+=46000;
    host.db.exec("CREATE TRIGGER reject_update BEFORE INSERT ON rooms BEGIN SELECT RAISE(ABORT,'fixture'); END");
    host.tick();check.equal(read().status,'running');
    host.db.exec('DROP TRIGGER reject_update');
    restart();host.tick();
    const snapshot=read(),args={id,version:snapshot.version};
    check.equal(snapshot.status,'unknown');
    check.deepEqual(snapshot.results,{search:search.result.artifact.token});
    check.deepEqual(snapshot.unconfirmedTasks,['export']);
    check.equal(snapshot.attempts,2);
    const key=randomUUID();
    check.throws(()=>request('revise',{...args,text:'Change only search',task:'search'},key),{code:'plugin_invalid'});
    check.equal(host.rpc({id:'cage.rooms',apiVersion:1,action:'receipt',requestId:key}).receipt.outcome,'unknown');
    check.throws(()=>request('start',args));
    restart();host.tick();
    check.deepEqual(read(),snapshot);
    check.equal(calls.length,2);
    const retryId=randomUUID(),ack=request('retry',args,retryId);
    restart();check.deepEqual(request('retry',args,retryId),ack);
    host.tick();check.equal(calls.length,3);check.equal(calls[2].job.run.task,'export');
    const active=read();
    await lost.deliver();
    check.deepEqual(read(),active);
    const retry=await work(calls[2]);
    await retry.deliver();
    host.tick();
    check.equal(calls.length,4);
    check.equal(calls[3].job.run.integrate,true);
    const merged=await work(calls[3]);
    await merged.deliver();
    restart();host.tick();
    check.equal(read().status,'review');
    check.equal(read().attempts,3);
    check.equal(calls.length,4);
    check.deepEqual(merged.result.artifact.inputs,[search.result.artifact.token,retry.result.artifact.token]);
    check.notEqual(lost.result.artifact.token,retry.result.artifact.token);
    check(existsSync(lost.patch));
    for(const feature of ['search','export'])
      check.equal(readFileSync(join(merged.result.workspace,feature+'.txt'),'utf8'),feature);
    check.equal(git('rev-parse','HEAD'),baseline);
    check.equal(git('status','--porcelain'),'');
    check.deepEqual(request('room',{id:other.id}),before);
  }finally{if(host!==first)host.close();first.close()}
}));
