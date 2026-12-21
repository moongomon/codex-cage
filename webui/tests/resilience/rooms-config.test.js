import {sandboxArgs} from '../../plugins/rooms/execution-access.js';
import {upgrade} from '../../plugins/rooms/workflow.js';
import {test} from 'bun:test';
import {check,fc,fault,generated,matrix,rules} from './support.js';
import {traverse} from '../state-graph.js';
import {assignment} from '../../plugins/rooms/executor.js';
import {change,claim,configure,createRoom,finish,runs} from '../../plugins/rooms/workflow.js';

const people=n=>Object.fromEntries(Array.from({length:n},(_,i)=>['m'+i,{name:'Member '+i}]));
const task=(id,member='m0',dependsOn=[])=>({id,title:'Task '+id,member,dependsOn});
const project='/workspace/example';
const brief={title:'Release',goal:'Deliver independent features'};
const accounts=['owner','peer'];
const features=[task('A'),task('B','m1')];
const make=(extra={})=>createRoom({...brief,members:people(2),tasks:features,...extra},accounts,'owner');
const ref=({id,version})=>({id,version});
const act=(r,op,input={})=>change(r,op,{...ref(r),...input});
const report=(decision='pass')=>({base:'conversation',decision,text:'Report'});
const reload=r=>JSON.parse(JSON.stringify(r));

rules('custom members, task references, permissions and configuration limits',()=>{
  const many=n=>Array.from({length:n},(_,i)=>task('T'+i));
  const solo={members:people(1),tasks:[task('A')],budget:1};
  const r=make(solo);
  check.deepEqual(Object.keys(r.members),['m0']);
  check.deepEqual([r.tasks[0].member,r.tasks[0].access,r.tasks[0].reworkTo,r.stage,r.project],['m0','read','A','A','']);
  check.deepEqual([r.status,r.attempts,r.history.length],['paused',0,0]);
  const largest=make({members:people(12),tasks:many(24),parallelism:4,budget:40});
  check.equal(largest.tasks.length,24);
  check.equal(Object.keys(largest.members).length,12);
  const invalid=[
    {members:{}},{members:people(13)},{members:{m0:{name:' '}}},{members:{m0:{name:'ＡＬＬ'}}},
    {members:{m0:{name:'Alice'},m1:{name:' ａｌＩＣＥ '}}},{members:{m0:{name:'One',model:'--bad'}}},
    {tasks:many(25),budget:40},{tasks:[task('A'),task('A')]},{tasks:[task('A','absent')]},
    {tasks:[task('A','m0',['A']),task('B')]},{tasks:[task('A','m0',['B']),task('B','m0',['A'])]},
    {tasks:[task('A','m0',['B','B']),task('B'),task('C')]},{tasks:[task('A','m0',['other']),task('B')]},
    {tasks:[{...task('A'),reworkTo:'B'},task('B')]},{tasks:[{...task('A'),evidence:1}],project},
    {tasks:[{...task('A'),access:'admin'}],project},{tasks:[{...task('A'),additional:true}]},
    ...[0,-1,1.5,5,'2'].map(parallelism=>({parallelism})),
    ...[0,1,2.5,41,'2'].map(budget=>({tasks:features,budget})),
  ];
  for(const id of ['all','user','system','note','revision','constructor','__proto__','toString','', 'x'.repeat(41)]){
    invalid.push({tasks:[task(id)]},{members:{[id]:{name:'Agent'}},tasks:[]});
  }
  for(const input of invalid)check.throws(()=>make(input),{code:'plugin_invalid'},JSON.stringify(input));
  check.throws(()=>make({...solo,members:{m0:{name:'One',account:'private'}}}),{code:'plugin_forbidden'});
  for(const [root,access,evidence] of matrix(['',project],['read','write','append'],[false,true])){
    const create=()=>make({project:root,tasks:[{...task('A'),access,evidence}]});
    if(!root&&(access!=='read'||evidence))check.throws(create,{code:'plugin_invalid'});
    else check.deepEqual(create().tasks[0],{...task('A'),instructions:'',access,evidence,reworkTo:'A'});
  }
});

rules('a discussion without a project or tasks addresses only the configured members and never approves work',()=>{
  const r=make({members:people(5),tasks:[],budget:5});
  check.equal(r.stage,null);
  for(const op of ['start','accept','revise'])check.throws(()=>act(r,op,op==='revise'?{text:'Update'}:{}));
  act(r,'message',{target:'all',text:'Question'});
  for(let i=0;i<5;i++){
    claim(r,i);
    check.equal(r.run.role,'m'+i);
    check.equal(r.run.discussion,true);
    check.equal(assignment(r).question,'Question');
    finish(r,r.run.token,report());
    check.deepEqual(r.results,{});
    check.equal(r.status,i===4?'paused':'queued');
  }
  check.equal(r.attempts,5);
  check.throws(()=>act(r,'message',{target:'m1',text:'Over budget'}));
  check.equal(r.history.length,6);
});

const graphs=fc.record({
  nodes:fc.array(fc.record({parents:fc.nat(0xffffff),assignee:fc.nat(11),order:fc.nat(24)}),{minLength:1,maxLength:24}),
  count:fc.integer({min:1,max:12}),parallelism:fc.integer({min:1,max:4}),
  mode:fc.constantFrom('auto','approval','discussion'),
  waves:fc.array(fc.tuple(fc.integer({min:1,max:4}),fc.boolean()),{minLength:1,maxLength:24})
});

generated('arbitrary DAGs execute each task once, respect every dependency, member, capacity and approval',graphs,
  ({nodes,count,parallelism,mode,waves})=>{
    // Indices define a DAG independently of the order in the request.
    const tasks=nodes.map(({parents,assignee},i)=>task('T'+i,'m'+(assignee%count),
      nodes.slice(0,i).flatMap((_,j)=>parents&(1<<j)?['T'+j]:[])));
    const shuffled=tasks.map((t,i)=>[t,nodes[i].order]).sort((a,b)=>a[1]-b[1]).map(([t])=>t);
    let room=make({tasks:shuffled,members:people(count),mode,parallelism,budget:tasks.length});
    const done={},tokens=new Set();
    for(let i=0;tokens.size<tasks.length;i++){
      check.equal(room.status,i===0||mode!=='auto'?'paused':'queued');
      if(room.status==='paused')act(room,'start');
      const [capacity,reverse]=waves[i%waves.length];
      const eligible=tasks.filter(t=>!done[t.id]&&t.dependsOn.every(id=>done[id]));
      check(eligible.length>0);
      claim(room,i,capacity);
      const batch=[...runs(room)];
      check.equal(batch.length,Math.min(capacity,parallelism,eligible.length));
      check.equal(new Set(batch.map(a=>a.task)).size,batch.length);
      for(const run of batch){
        const spec=eligible.find(t=>t.id===run.task);
        check(spec);
        check.equal(run.role,spec.member);
        check(!tokens.has(run.token));
        tokens.add(run.token);
      }
      if(reverse)batch.reverse();
      for(const {task:id,token} of batch){
        check.equal(room.status,'running');
        room=reload(room);
        finish(room,token,report());
        done[id]=token;
        check.deepEqual(room.results,done);
        check.equal(room.attempts,tokens.size);
      }
    }
    check.equal(room.status,'review');
    check.equal(room.history.length,tasks.length);
    act(room,'accept');
    check.equal(room.status,'accepted');
  });

// Two independent tasks, no project. '-' is unfinished, 's' passed in an
// earlier batch, '*' awaits a reply. p/b/u/r retain a partial pass, refusal,
// lost reply or rework request. Keep 'u' after the batch settles because
// a revision must cover each lost task, even alongside a known refusal.
// Archive and discussion are separate lifecycles. A budget of 40 cannot be
// exhausted on any shortest prefix plus two actions in this graph.
const callbacks={p:report(),b:report('blocked'),u:{error:'unknown'},r:report('rework')};
const live=['running','pausing','stopping'];
const idle=['paused','review','accepted','blocked','unknown'];
const sides=['A','B'];
const replace=(pair,i,ch)=>i===0?ch+pair[1]:pair[0]+ch;
function transition(state,op){
  const [status,pair]=state.split(' ');
  if(op==='reload')return state;
  if(op==='start'&&status==='paused')return 'queued '+pair;
  if(op==='retry'&&['blocked','unknown'].includes(status))return 'queued '+pair.replaceAll('u','-');
  if(op==='claim'&&status==='queued')return 'running '+pair.replaceAll('-','*');
  if(['pause','stop'].includes(op)&&status==='queued')return 'paused '+pair;
  if(op==='pause'&&status==='running')return 'pausing '+pair;
  if(op==='stop'&&['running','pausing'].includes(status))return 'stopping '+pair;
  if(op==='accept'&&status==='review')return 'accepted ss';
  const i=sides.indexOf(op.at(-1));
  if(op.startsWith('revise')&&idle.includes(status)){
    if(op==='reviseAll')return 'paused --';
    if(pair[1-i]==='u')return null;
    return 'paused '+replace(pair,i,'-');
  }
  if(op.length!==2||pair[i]!=='*')return null;
  const updated=replace(pair,i,status==='stopping'?'u':op[0]);
  if(updated.includes('*'))return status+' '+updated;
  const saved=updated.replaceAll('p','s').replace(/[br]/g,'-');
  // A lost reply supersedes a known failure. Rework never supersedes
  // an unrelated successful sibling.
  const next=updated.includes('u')?'unknown':updated.includes('b')?'blocked':
    saved==='ss'?'review':status==='pausing'?'paused':'queued';
  return next+' '+saved;
}

test('graph: 49 parallel task states, 931 edges and 17689 adjacent pairs',async()=>{
  const partial=['s',...Object.keys(callbacks)].flatMap(v=>['*'+v,v+'*']);
  const states=[
    ...matrix(live,['**',...partial]).map(parts=>parts.join(' ')),
    ...matrix(['paused','queued','blocked'],['--','s-','-s']).map(parts=>parts.join(' ')),
    ...['u-','-u','us','su','uu'].map(pair=>'unknown '+pair),
    'review ss','accepted ss'
  ];
  const ops=['start','claim','pause','stop','retry','accept','reviseA','reviseB','reviseAll','late','reload',
    ...matrix(Object.keys(callbacks),sides).map(parts=>parts.join(''))];
  check.equal(states.length,49);
  check.equal(ops.length,19);
  await traverse('paused --',states,ops,(trace,step)=>{
    let room=make({budget:40}),from='paused --',attempts=0,last;
    const assigned={};
    for(const action of trace){
      const expected=transition(from,action),to=expected??from;
      const [status,pair]=to.split(' '),id=action.at(-1);
      const apply=()=>{
        if(action==='reload')room=reload(room);
        else if(action==='claim')claim(room,attempts);
        else if(action==='late')finish(room,last??'obsolete',report());
        else if(action.length===2)finish(room,assigned[id],callbacks[action[0]]);
        else if(action==='reviseAll')act(room,'revise',{text:'Update'});
        else if(action.startsWith('revise'))act(room,'revise',{task:id,text:'Update'});
        else act(room,action);
      };
      if(expected===null){
        const before=JSON.stringify(room);
        check.throws(apply,e=>['plugin_busy','plugin_invalid','plugin_stale'].includes(e.code));
        check.equal(JSON.stringify(room),before);
      }else{
        apply();
        if(action==='claim'){
          attempts+=pair.split('*').length-1;
          for(const run of runs(room)){
            check.notEqual(run.token,assigned[run.task]);
            assigned[run.task]=run.token;
          }
        }else if(action.length===2)last=assigned[id];
      }
      check.equal(room.status,status);
      check.equal(room.attempts,attempts);
      const pending=runs(room);
      check.equal(pending.length,pair.split('*').length-1);
      for(const [i,side] of sides.entries()){
        check.equal(room.results[side],'sp'.includes(pair[i])?assigned[side]:undefined);
        check.equal(pending.find(t=>t.task===side)?.token,pair[i]==='*'?assigned[side]:undefined);
      }
      check.equal(room.history.filter(e=>e.token).length,attempts-pending.length);
      step({action,from,to});
      from=to;
    }
  },{pairs:true});
},30000);

rules('a rejected prerequisite invalidates every consumer and preserves independent features in either reply order',()=>{
  for(const [first,other] of matrix(['audit','docs'],['pass','rework','blocked','unknown'])){
    const tasks=[
      task('release','m0',['audit','docs','B']),
      {...task('audit','m0',['spec']),reworkTo:'A'},
      {...task('docs','m1',['spec']),reworkTo:'spec'},
      task('spec','m1',['A']),...features
    ];
    const r=make({tasks});
    act(r,'start');
    claim(r,0);
    for(const run of [...runs(r)])finish(r,run.token,report());
    const keep=r.results.B;
    claim(r,1);
    check.equal(r.run.task,'spec');
    finish(r,r.run.token,report());
    claim(r,2);
    const jobs=Object.fromEntries(runs(r).map(j=>[j.task,j.token]));
    const reply=id=>finish(r,jobs[id],id==='audit'?report('rework'):other==='unknown'?{error:'unknown'}:report(other));
    reply(first);
    check.equal(r.status,'running');
    check.throws(()=>claim(r,3));
    reply(first==='audit'?'docs':'audit');
    check.deepEqual(r.results,{B:keep});
    check.equal(r.cycle,2);
    check.equal(r.status,['unknown','blocked'].includes(other)?other:'queued');
    if(r.status!=='queued')act(r,'retry');
    claim(r,4);
    check.equal(r.run.task,'A');
    check.equal(r.results.B,keep);
  }
});

fault('a retry cannot spend the failed task’s approval or last budget slot on a newly eligible stage',()=>{
  const tasks=[task('B','m1'),task('C','m1',['B']),task('A')];
  for(const [mode,budget,capacity,error,reverse] of matrix(
    ['approval','discussion','auto'],[3,4],[1,2],['timeout','execution'],[false,true])){
    let r=make({tasks,mode,budget,parallelism:2});
    act(r,'start');
    claim(r,0);
    const batch=[...runs(r)];
    check.deepEqual(batch.map(j=>j.task),['B','A']);
    if(reverse)batch.reverse();
    for(const job of batch)finish(r,job.token,job.task==='A'?{error}:report());
    const saved=r.results.B;
    check.equal(r.status,error==='timeout'?'unknown':'blocked');
    r=reload(r);
    act(r,'retry');
    r=reload(r);
    claim(r,1,capacity);
    check.deepEqual(runs(r).map(j=>j.task),['A']);
    check.equal(r.attempts,3);
    finish(r,r.run.token,report());
    check.equal(r.results.B,saved);
    check.equal(r.status,mode==='auto'&&budget>3?'queued':'paused');
    if(budget===3){
      const before=structuredClone(r);
      check.throws(()=>act(r,'start'));
      check.deepEqual(r,before);
      act(r,'extend');
      check.equal(r.budget,7);
    }
    if(r.status==='paused')act(r,'start');
    claim(r,2);
    check.equal(r.run.task,'C');
    finish(r,r.run.token,report());
    check.equal(r.status,'review');
    check.equal(r.attempts,4);
    check.equal(r.results.B,saved);
  }
});

rules('editing an accepted graph keeps old names and charges while replacing its roles and approvals',()=>{
  let r=make();
  const edit=extra=>configure(r,{...ref(r),members:{develop:{name:'Green',account:'peer'}},
    tasks:[task('develop','develop')],budget:4,...extra},accounts,'owner');
  const reject=(input,code)=>{
    const before=structuredClone(r);
    check.throws(()=>edit(input),{code});
    check.deepEqual(r,before);
  };
  act(r,'message',{target:'m1',text:'Question'});
  claim(r,0);
  finish(r,r.run.token,report());
  act(r,'start');
  reject({},'plugin_busy');
  claim(r,1);
  const [a,b]=runs(r);
  finish(r,b.token,report());
  reject({},'plugin_busy');
  finish(r,a.token,report());
  act(r,'accept');
  reject({version:r.version-1},'plugin_stale');
  reject({members:{develop:{name:'Green',account:'private'}}},'plugin_forbidden');
  reject({budget:2},'plugin_invalid');
  reject({tasks:[task('C','develop',['C'])]},'plugin_invalid');
  edit();
  r=reload(r);
  check.deepEqual([r.status,r.attempts,r.cycle,r.results],['paused',3,2,{}]);
  check.equal(r.history[0].recipient,'Member 1');
  check.equal(r.history.find(e=>e.task==='A').taskTitle,'Task A');
  check.equal(r.history.find(e=>e.task==='B').author,'Member 1');
  check.deepEqual(Object.keys(r.members),['develop']);
  act(r,'start');
  claim(r,2);
  const job=assignment(r);
  check.equal(job.member.account,'peer');
  check.equal(job.spec.access,'read');
  check.deepEqual([job.recent,job.delivered,job.parts],[[],{},[]]);
  finish(r,job.run.token,report());
  check.equal(r.status,'review');
  check.deepEqual(r.results,{develop:job.run.token});
});

const affected={
  A:['A','api','ship'],B:['B','ui','ship'],api:['api','ship'],ui:['ui','ship'],ship:['ship'],
  all:['A','B','api','ui','ship']
};
generated('repeated revisions keep independent approvals and never spend beyond an extended budget',
  fc.array(fc.constantFrom(...Object.keys(affected)),{minLength:1,maxLength:20}),targets=>{
    const tasks=[...features,task('api','m0',['A']),task('ui','m1',['B']),task('ship','m0',['api','ui'])];
    let r=make({tasks,budget:5}),spent=0;
    const done={};
    for(const target of [null,...targets]){
      const revise=()=>act(r,'revise',{text:'Update',...target==='all'?{}:{task:target}});
      if(target){
        if(spent===r.budget){
          const before=structuredClone(r);
          check.throws(revise);
          check.deepEqual(r,before);
          if(spent===40){check.throws(()=>act(r,'extend'));break}
          act(r,'extend');
          check.equal(r.budget,Math.min(40,spent+4));
        }
        revise();
        for(const id of affected[target])delete done[id];
        check.deepEqual(r.results,done);
      }
      while(Object.keys(done).length<tasks.length){
        if(spent===r.budget){
          check.equal(r.status,'paused');
          if(spent===40){
            check.throws(()=>act(r,'extend'));
            check.throws(()=>act(r,'start'));
            check.deepEqual(r.results,done);
            return;
          }
          act(r,'extend');
        }
        if(r.status==='paused')act(r,'start');
        const eligible=tasks.filter(t=>!done[t.id]&&t.dependsOn.every(id=>done[id]));
        claim(r,spent);
        const batch=[...runs(r)];
        check.equal(batch.length,Math.min(2,r.budget-spent,eligible.length));
        spent+=batch.length;
        check.equal(r.attempts,spent);
        for(const job of batch.reverse()){
          check(eligible.some(t=>t.id===job.task));
          check(!done[job.task]);
          finish(r,job.token,report());
          done[job.task]=job.token;
        }
        r=reload(r);
        check.deepEqual(r.results,done);
      }
      check.equal(r.status,'review');
      act(r,'accept');
    }
  });

rules('only an unpinned project failure in a task-free room allows changing the root',()=>{
  for(const [tasks,pinned,error,archived] of matrix([[],features],[false,true],['project','execution','unknown'],[false,true])){
    const r=make({tasks,project});
    if(pinned){
      act(r,'message',{target:'m1',text:'First'});claim(r,0);
      finish(r,r.run.token,{...report(),base:'a'.repeat(40)});
    }
    act(r,'message',{target:'m0',text:'Discuss'});claim(r,1);
    finish(r,r.run.token,{error});
    if(archived)act(r,'archive');
    const snapshot=structuredClone(r);
    const reset=(extra={})=>configure(r,{...ref(r),members:people(2),tasks:[],project:'',...extra},accounts,'owner');
    check.throws(()=>reset({version:-1}),{code:'plugin_stale'});
    check.throws(()=>reset({tasks:[{...task('A'),access:'write'}]}));
    if(tasks.length||pinned||error!=='project'||archived){
      check.throws(()=>reset());
      check.deepEqual(r,snapshot);continue;
    }
    check.throws(()=>reset({project:' '}));
    check.deepEqual(r,snapshot);
    reset();
    check.deepEqual([r.status,r.project,r.attempts,r.pending,r.history[0].text],['paused','',1,[],'Discuss']);
    act(r,'message',{target:'m1',text:'New request'});claim(r,2);
    check.deepEqual(assignment(r).recent.map(e=>e.text),['New request']);
    finish(r,r.run.token,report());
    check.equal(r.base,'conversation');
  }
});

generated('named replies survive a paused team round, notes and reload without exposing peer settings',
  fc.tuple(fc.integer({min:2,max:12}),fc.integer({min:0,max:14})),([count,notes])=>{
    const members=people(count);
    members.m0={name:'研发 🧭',instructions:'Private role detail',account:'peer',model:'peer-only'};
    let r=make({members,tasks:[],budget:count});
    act(r,'message',{target:'all',text:'Question'});
    for(let i=0;i<count;i++){
      claim(r,i);
      const job=assignment(r);
      check.deepEqual(job.roster,Object.fromEntries(Object.entries(members).map(([id,m])=>[id,m.name])));
      check.equal(job.question,'Question');
      check.deepEqual(job.recent.filter(e=>e.role!=='user').map(e=>e.author),
        Object.values(members).slice(0,i).map(m=>m.name));
      if(i)check.doesNotMatch(JSON.stringify(job),/Private role detail|peer-only|"peer"/);
      if(!i)act(r,'pause');
      finish(r,r.run.token,{...report(),text:'Answer '+i});
      if(!i){
        for(let j=0;j<notes;j++)act(r,'message',{text:'Note '+j});
        r=reload(r);act(r,'start');
      }
    }
    check.equal(r.attempts,count);
    check.equal(r.status,'paused');
  });

fault('dependency author survives note bursts and a reused member ID starts with fresh context',()=>{
  const r=make({tasks:[task('A'),task('B','m1',['A'])]});
  act(r,'message',{target:'m1',text:'Review'});claim(r,0);
  check.equal(assignment(r).recent[0].recipient,'Member 1');
  finish(r,r.run.token,report());
  act(r,'start');claim(r,1);finish(r,r.run.token,report());
  for(let i=0;i<10;i++)act(r,'message',{text:'Note '+i});
  claim(r,2);
  check.equal(assignment(r).delivered.A.author,'Member 0');
  finish(r,r.run.token,report());
  configure(r,{...ref(r),members:{m0:{name:'New name'}},tasks:[]},accounts,'owner');
  act(r,'message',{target:'m0',text:'New question'});claim(r,3);
  check.doesNotMatch(JSON.stringify(assignment(r)),/Member [01]|Note |Review/);
  check.equal(r.history[0].recipient,'Member 1');
});

rules('room permissions apply independently to all task file policies, old rooms and discussions',()=>{
  for(const value of [null,false,1,{},'','danger-full-access','FULL','other']){
    check.throws(()=>make({executionAccess:value}),{code:'plugin_invalid'});
    check.equal(upgrade({...make(),executionAccess:value}).executionAccess,'sandbox');
  }
  for(const [permission,access] of matrix([undefined,'full','sandbox'],['read','append','write','discussion'])){
    const r=make({project,tasks:[{...task('sample'),access:access==='discussion'?'read':access}],
      ...(permission?{executionAccess:permission}:{})});
    check.equal(r.executionAccess,permission??'full');
    if(!permission)delete r.executionAccess;
    const restored=upgrade(reload(r));
    if(access==='discussion')act(restored,'message',{target:'m0',text:'Discuss'});
    else act(restored,'start');
    claim(restored,1);
    const job=assignment(restored);
    check.equal(job.executionAccess,permission??'full');
    check.equal(job.spec?.access,access==='discussion'?undefined:access);
    const args=sandboxArgs(job.executionAccess,job.spec?.access);
    check.deepEqual(args,permission==='sandbox'?
      ['--sandbox',['append','write'].includes(access)?'workspace-write':'read-only','-c','sandbox_workspace_write.network_access=false']:
      ['--sandbox','danger-full-access','-c','approval_policy="never"']);
  }
});

generated('configure, reload and older editors preserve the last explicit room permission',
  fc.array(fc.constantFrom('full','sandbox','omit','invalid','reload'),{minLength:1,maxLength:32}),steps=>{
    let r=make(),expected='full';
    for(const step of steps){
      const before=reload(r);
      if(step==='reload')r=upgrade(reload(r));
      else{
        const edit=()=>configure(r,{...ref(r),members:r.members,tasks:r.tasks,
          ...(step==='omit'?{}:{executionAccess:step})},accounts,'owner');
        if(step==='invalid'){
          check.throws(edit,{code:'plugin_invalid'});check.deepEqual(r,before);
        }else{
          edit();
          if(step!=='omit')expected=step;
        }
      }
      check.equal(r.executionAccess,expected);
      check.deepEqual(r.tasks,before.tasks);check.equal(r.attempts,0);
    }
  });
