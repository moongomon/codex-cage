import {test} from 'bun:test';
import {existsSync,mkdirSync,readFileSync,readdirSync,renameSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {check,fault,fc,generated,matrix,rules,temporary} from './resilience/support.js';
import {traverse} from './state-graph.js';
import {assignment,execute} from '../plugins/rooms/executor.js';
import {change,claim,configure,createRoom,finish,runs,upgrade} from '../plugins/rooms/workflow.js';
import {presets} from '../plugins/rooms/graph.js';
import {RoomsHost} from '../plugins/rooms/host.js';

const owner='owner',accounts=[owner,'other'];
const project='/workspace/sample',replacement='/workspace/other';
const members=Object.fromEntries(Object.entries(presets.delivery.members).map(([id,name])=>[id,{name}]));
const delivery={members,tasks:presets.delivery.tasks,budget:4};
const make=extra=>createRoom({title:'Release',goal:'Build a feature',project,...extra},accounts,owner);
const ref=({id,version})=>({id,version});
const act=(r,op,input)=>change(r,op,{...ref(r),...input});
const repair=(r,path,extra)=>configure(r,{...ref(r),members:r.members,tasks:r.tasks,
  mode:r.mode,budget:r.budget,parallelism:r.parallelism,project:path,...extra},accounts,owner);
const reopen=r=>upgrade(JSON.parse(JSON.stringify(r)));
const pass={decision:'pass',text:'Done',base:'a'.repeat(40)};
const unused=['project_path','project_parent','project_root','project_head','project_checkout'];

function git(cwd,...args){
  const result=Bun.spawnSync(['git',...args],{cwd,env:{PATH:process.env.PATH,
    GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'}});
  check.equal(result.exitCode,0,result.stderr.toString());
  return result.stdout.toString().trim();
}
function repository(home){
  const repo=join(home,'sample project');
  mkdirSync(repo);
  git(repo,'init','-q');
  git(repo,'-c','user.name=Fixture','-c','user.email=test@example.invalid','commit','-qm','initial','--allow-empty');
  return repo;
}
async function dispatch(r,home,agent){
  const {token}=r.run;
  let outcome;
  try{outcome=await execute(assignment(r),{home,browseRoots:[home]},new AbortController().signal,agent)}
  catch(e){if(!e.reason)throw e;outcome={error:e.reason}}
  finish(r,token,outcome);
}

test('two home-directory failures leave all four turns available after correcting the same room',()=>temporary(async home=>{
  let room=make({...delivery,project:home});
  const {id,goal}=room,calls=[];
  const agent=({run},cwd)=>{
    calls.push(run.task);
    if(run.task==='develop')writeFileSync(join(cwd,'feature'),'implemented');
    if(run.task==='test'||run.task==='verify')check.equal(readFileSync(join(cwd,'feature'),'utf8'),'implemented');
    return {decision:'pass',text:'Done',commands:[{command:'check',exit:0}]};
  };
  for(const op of ['start','retry']){
    act(room,op);claim(room,0);
    await dispatch(room,home,agent);
    room=reopen(room);
    check.deepEqual(calls,[]);
    check.deepEqual([room.status,room.stage,room.attempts,room.base],['blocked','plan',0,null]);
    check(unused.includes(room.error));
    check.deepEqual(readdirSync(home),[]);
  }
  const repo=repository(home);
  repair(room,repo);
  room=reopen(room);
  check.deepEqual([room.id,room.goal,room.project,room.status,room.stage],[id,goal,repo,'paused','plan']);
  check.equal(room.history.filter(e=>e.error).length,2);
  act(room,'start');
  for(let i=0;i<4;i++){
    claim(room,i);
    await dispatch(room,home,agent);
    room=reopen(room);
    check.equal(room.attempts,i+1);
  }
  check.deepEqual(calls,['plan','develop','test','verify']);
  check.deepEqual([room.status,room.base],['review',git(repo,'rev-parse','HEAD')]);
  check.equal(git(repo,'status','--porcelain'),'');
}),15000);

rules('only unpinned project failures allow changing the root, even for legacy four-role rooms',()=>{
  // A legacy project error could follow agent execution. It permits correction but cannot prove a refund.
  const errors=[...unused,'project','execution','unknown'];
  for(const [config,pin,archive,error] of matrix([{members},delivery,{members,tasks:[]}],[false,true],[false,true],errors)){
    const r=make(config);
    if(pin){
      act(r,'message',{target:'develop',text:'Discuss'});claim(r,0);finish(r,r.run.token,pass);
    }
    if(r.tasks.length)act(r,'start');
    else act(r,'message',{target:'plan',text:'Discuss'});
    claim(r,1);finish(r,r.run.token,{error});
    const spent=Number(pin)+Number(!unused.includes(error));
    check.equal(r.attempts,spent);
    if(archive)act(r,'archive');
    const before=structuredClone(r);
    check.throws(()=>repair(r,replacement,{version:-1}),{code:'plugin_stale'});
    check.throws(()=>repair(r,' '));
    if(r.tasks.length)check.throws(()=>repair(r,''));
    check.deepEqual(r,before);
    if(pin||archive||!(unused.includes(error)||error==='project')){
      check.throws(()=>repair(r,replacement));check.deepEqual(r,before);
      continue;
    }
    repair(r,replacement);
    check.deepEqual([r.status,r.project,r.attempts,r.stage,r.pending],['paused',replacement,spent,before.stage,[]]);
    check.equal(r.history.findLast(e=>e.token).error,error);
    check.equal(r.error,undefined);
    check.deepEqual(r.tasks,before.tasks);
  }
});

fault('checkout collisions preserve existing files and refund only work rejected before the agent',()=>temporary(async home=>{
  const repo=repository(home),r=make({...delivery,project:repo});
  act(r,'start');claim(r,0);
  const folder=join(home,'.cage-room-'+r.run.token);
  mkdirSync(folder);writeFileSync(join(folder,'prior'),'preserve');
  let calls=0;
  await dispatch(r,home,()=>{calls++;return pass});
  check.deepEqual([r.status,r.error,r.attempts,calls],['blocked','project_checkout',0,0]);
  check.equal(readFileSync(join(folder,'prior'),'utf8'),'preserve');
  act(r,'retry');claim(r,1);
  await dispatch(r,home,(_,cwd)=>{
    calls++;
    renameSync(join(cwd,'.git'),join(cwd,'metadata'));
    return pass;
  });
  check.deepEqual([r.status,r.attempts,calls],['blocked',1,1]);
  check(!unused.includes(r.error));
  check(existsSync(join(repo,'.git')));
}));

generated('only confirmed pre-agent failures are free across parallel waves, retries and late duplicate replies',
  fc.record({size:fc.integer({min:1,max:4}),budget:fc.constantFrom(4,12,40),
    waves:fc.array(fc.array(fc.constantFrom(...unused,'project','unknown','execution','pass'),{minLength:1,maxLength:4}),
      {minLength:1,maxLength:20})}),({size,budget,waves})=>{
    const tasks=Array.from({length:size},(_,i)=>({id:'t'+i,member:'plan',title:'Task '+i}));
    let r=make({members,tasks,budget,parallelism:size}),spent=0;
    const done={};
    for(const errors of waves){
      if(spent===budget||Object.keys(done).length===size)break;
      act(r,r.history.length?'retry':'start');
      claim(r,0);
      const batch=[...runs(r)].reverse();
      check.equal(batch.length,Math.min(size-Object.keys(done).length,budget-spent));
      const failures=[];
      spent+=batch.length;
      for(const [i,{token,task}] of batch.entries()){
        check(!done[task]);
        const error=errors[i%errors.length],outcome=error==='pass'?pass:{error};
        r=reopen(r);
        finish(r,token,outcome);
        if(unused.includes(error))spent--;
        if(error==='pass')done[task]=token;
        else failures.push(error);
        check.equal(r.attempts,spent);
        check.deepEqual(r.results,done);
        const before=structuredClone(r);
        check.throws(()=>finish(r,token,{error:'project_root'}),{code:'plugin_stale'});
        check.deepEqual(r,before);
      }
      // All tasks are independent. The only capacity limit is remaining budget.
      const complete=Object.keys(done).length===size;
      check.equal(r.status,failures.includes('unknown')?'unknown':failures.length?'blocked':complete?'review':'paused');
      if(spent===budget&&r.error)check.throws(()=>act(r,'retry'));
    }
  });

// One read task, one available turn. Only the project error leaves credit for
// retry. Success pins a base. Losing the worker reply requires human review.
// Archive, extensions and multi-task batches are outside this reduced graph.
test('graph: repair, retry and restart around a one-turn project failure',async()=>{
  const transitions={
    paused:{start:'queued'},queued:{claim:'running'},
    running:{reject:'blocked',lost:'unknown',pass:'review'},
    blocked:{repair:'paused',retry:'queued'},unknown:{},review:{}
  };
  const actions=['start','claim','reject','lost','pass','repair','retry','reopen'];
  const answers={reject:{error:'project_head'},lost:{error:'unknown'},pass};
  await traverse('paused',Object.keys(transitions),actions,async(trace,visit)=>{
    let r=make({members,tasks:[presets.delivery.tasks[0]],budget:1}),state='paused',root=project;
    for(const action of trace){
      const target=transitions[state][action],next=target??state;
      const apply=()=>{
        if(action==='reopen')r=reopen(r);
        else if(action==='claim')claim(r,1);
        else if(action==='repair')repair(r,replacement);
        else if(action in answers)finish(r,r.run?.token??'absent',answers[action]);
        else act(r,action);
      };
      if(target||action==='reopen'){
        apply();
        if(action==='repair')root=replacement;
      }else{
        const before=structuredClone(r);
        check.throws(apply);
        check.deepEqual(r,before);
      }
      check.deepEqual([r.status,r.project,!!r.run],[next,root,next==='running']);
      check.equal(r.attempts,Number(['running','unknown','review'].includes(next)));
      check.equal(r.base,next==='review'?pass.base:null);
      check.equal(r.error,({blocked:'project_head',unknown:'unknown'})[next]);
      visit({action,from:state,to:next});
      state=next;
    }
  },{pairs:true});
});

fault('a failed integration has no turn to refund and can retry at the exact budget',()=>{
  const tasks=['plan','develop'].map(id=>({id,member:id,title:id,access:'write'}));
  let r=make({members,tasks,budget:2});
  act(r,'start');claim(r,0);
  for(const {token} of [...runs(r)])finish(r,token,{...pass,artifact:{token,inputs:[],base:pass.base,sha:'b'.repeat(64)}});
  const results=structuredClone(r.results);
  for(const error of unused){
    claim(r,1);check(r.run.integrate);
    finish(r,r.run.token,{error});
    r=reopen(r);
    check.deepEqual([r.attempts,r.status,r.base,r.results],[2,'blocked',pass.base,results]);
    check.throws(()=>repair(r,replacement));
    act(r,'retry');
  }
  claim(r,2);
  const {token}=r.run;
  finish(r,token,{...pass,artifact:{token,inputs:Object.values(results),base:pass.base,sha:'c'.repeat(64)}});
  check.deepEqual([r.attempts,r.status,r.combined],[2,'review',token]);
});

fault('project checks preserve receipts through restart and cannot overwrite a concurrent edit',()=>temporary(async home=>{
  const options={home,codexHome:home,browseRoots:[home],manual:true};
  let host=new RoomsHost(options);
  const common={apiVersion:1,id:'cage.rooms'};
  const rpc=(operation,input,requestId)=>host.rpc({...common,operation,input,expectedRevision:'1',
    expectedGeneration:host.snapshot().entry.generation,
    ...(requestId?{action:'run',confirmed:true,requestId}:{action:'read'})});
  const receipt=requestId=>host.rpc({...common,action:'receipt',requestId}).receipt;
  const draft={...delivery,title:'New project',goal:'Check',project:join(home,'sample project')};
  try{
    const rejected=await rpc('create',draft,'missing_path');
    check.equal(rejected.receipt.error,'project_path');
    host.close();host=new RoomsHost(options);
    const repo=repository(home);
    check.deepEqual(receipt('missing_path'),rejected.receipt);
    check.deepEqual(await rpc('create',draft,'missing_path'),rejected);
    check.deepEqual(rpc('list',{}).output.rooms,[]);
    const [first,duplicate]=await Promise.all([1,2].map(()=>rpc('create',draft,'same_request')));
    check.deepEqual(duplicate,first);
    check.equal(rpc('list',{}).output.rooms.length,1);
    const {id}=first.output,read=()=>rpc('room',{id}).output;
    renameSync(repo,repo+' moved');
    rpc('start',first.output,'start_room');
    host.tick();
    for(let i=0;i<100&&read().status==='running';i++)await Bun.sleep(10);
    const blocked=read();
    check.equal(blocked.error,'project_path');
    const update={...ref(blocked),members:blocked.members,tasks:blocked.tasks,project:repo+' moved'};
    const pending=rpc('configure',update,'late_save');
    rpc('message',{...ref(blocked),text:'Keep this note'},'post_note');
    const latest=read();
    await check.rejects(pending,{code:'plugin_stale'});
    check.equal(receipt('late_save').outcome,'unknown');
    check.deepEqual(read(),latest);
    check.equal(latest.project,repo);
    check.equal(latest.attempts,0);
    check.equal(latest.history.at(-1).text,'Keep this note');
  }finally{host.close()}
}));
