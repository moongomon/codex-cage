import {test} from 'bun:test';
import {check,fc,fault,generated,matrix,rules,temporary} from './support.js';
import {traverse} from '../state-graph.js';
import {GoalLimits,parseLimits} from '../../goal-limits.js';
import {Conversations} from '../../shared-conversations.js';
import {Supervisor} from '../../plugins/supervisor/host.js';
import {TemporaryThreads} from '../../temporary-threads.js';

const threadId='task',base={threadId,origin:'user'},epoch=1700000000000;
const user=text=>({type:'userMessage',content:[{type:'text',text}]});
const answer=text=>({type:'agentMessage',phase:'final_answer',text});
const settle=()=>Bun.sleep(0);

function goals(path=':memory:'){
  const records=new Map(),calls=[],hooks={},clock={now:epoch};
  const native=async(method,p)=>{
    calls.push({method,...p});
    await hooks.before?.(method,p);
    if(method==='thread/goal/clear')return {cleared:records.delete(p.threadId)};
    if(method==='thread/goal/set')
      records.set(p.threadId,{createdAt:clock.now,...records.get(p.threadId),...p});
    await hooks.after?.(method,p);
    return {goal:structuredClone(records.get(p.threadId)??null)};
  };
  const open=()=>new GoalLimits(path,native,()=>clock.now);
  let worker=open();
  return {records,calls,hooks,clock,
    set:fields=>worker.rpc('thread/goal/set',{...base,...fields}),
    clear:()=>worker.rpc('thread/goal/clear',base),
    read:async()=>(await worker.rpc('thread/goal/get',{threadId})).goal,
    turn:id=>worker.observe('turn/started',{threadId,turn:{id}}),
    reconcile:()=>worker.observe('thread/goal/cleared',{threadId}),
    tick:async()=>{worker.tick();await settle()},
    reopen:async()=>{worker.db.close();worker=open();worker.tick(true);await settle()},
    close(){
      worker.db.close();
      check.ok(!calls.some(p=>p.cageLimits||p.cageCarry),'Cage fields leaked to the native server');
    }};
}

// Two possible native turn IDs. A second distinct start immediately pauses the
// goal. The paused goal retains both IDs. A non-existent goal has no Pause UI.
const actions=['activate','pause','a','b','refresh','lateClear','clear','invalid'];
const states=['off','active/','active/a','active/b','paused/','paused/a','paused/b','paused/ab'];
async function replay(trace,visit=()=>{}){
  const f=goals();
  let state='off';
  try{
    for(const action of trace){
      const [status,seen='']=state.split('/'),from=state,start=f.calls.length;
      let automatic=false;
      switch(action){
        case 'activate':{
          const request=f.set({objective:'draft',status:'active',cageLimits:{minutes:null,turns:2}});
          if(seen==='ab')await check.rejects(request);
          else{await request;state='active/'+seen}
          break;
        }
        case 'pause':
          if(status!=='off'){await f.set({status:'paused'});state='paused/'+seen}
          break;
        case 'a':case 'b':
          f.turn(action);
          if(status==='active'&&!seen.includes(action)){
            automatic=!!seen;
            state=automatic?'paused/ab':'active/'+action;
          }
          break;
        case 'refresh':await f.read();break;
        case 'lateClear':f.reconcile();break;
        case 'clear':await f.clear();state='off';break;
        case 'invalid':await check.rejects(f.set({cageLimits:{minutes:0,turns:2}}));break;
      }
      await settle();
      const goal=await f.read();
      check.equal(goal?.status??'off',state.split('/')[0]);
      check.equal(goal?.cageLimits?.usedTurns,state.split('/')[1]?.length);
      check.equal(f.calls.slice(start).filter(p=>p.method==='thread/goal/set'&&p.origin==='automatic').length,Number(automatic));
      visit({action,from,to:state});
    }
  }finally{f.close()}
}
test('graph: native goal starts, pause, clear, duplicates and stale events, 64 edges and 512 action pairs',
  ()=>traverse('off',states,actions,replay,{pairs:true}),15000);
generated('native goal remaining turns follow distinct starts across edits and stale events',
  fc.array(fc.constantFrom(...actions),{minLength:1,maxLength:50}),trace=>replay(trace));
rules('duration and turn limits are optional positive integers within their own bounds',()=>{
  const values=[undefined,null,-1,0,1,2,256,257,10080,10081,1.1,NaN,Infinity,Number.MAX_SAFE_INTEGER,'1',false,{},[]];
  for(const [minutes,turns] of matrix(values,values)){
    const input={minutes,turns};
    if([null,1,2,256,257,10080].includes(minutes)&&[null,1,2,256].includes(turns))check.deepEqual(parseLimits(input),input);
    else check.throws(()=>parseLimits(input));
  }
});

fault('native pause request or receipt lost, recovery interrupted again, and rejected edit racing the last start',async()=>{
  for(const failure of ['pause-request','pause-ack','edit'])await temporary(async dir=>{
    const f=goals(dir+'/worker.db'),cageLimits={minutes:1,turns:2};
    try{
      await f.set({status:'active',objective:'draft',cageLimits});
      await f.set({threadId:'other',status:'active',objective:'unrelated',cageLimits:{minutes:30,turns:2}});
      if(failure==='edit'){
        f.turn('a');
        const gate=Promise.withResolvers();
        f.hooks.before=async(method,p)=>{
          if(method==='thread/goal/set'&&p.origin==='user'){
            await gate.promise;
            throw Object.assign(Error('rejected'),{rejected:true});
          }
        };
        const edit=f.set({objective:'new draft'});
        f.turn('b');
        gate.resolve();
        await check.rejects(edit);
        delete f.hooks.before;
      }else{
        const drop=(method,p)=>{if(method==='thread/goal/set'&&p.status==='paused')throw Error('disconnected')};
        if(failure==='pause-request'){
          f.hooks.before=drop;
          await check.rejects(f.set({status:'paused'}));
          delete f.hooks.before;
        }else f.hooks.after=drop;
        f.clock.now+=60000;
      }
      await f.tick();
      check.equal(f.records.get(threadId).status,'paused');
      delete f.hooks.after;
      f.hooks.before=()=>{throw Error('read failed')};
      await f.reopen();
      delete f.hooks.before;
      await f.reopen();
      const goal=await f.read();
      check.equal(goal.status,'paused');
      check.equal(goal.objective,'draft');
      if(failure==='edit')check.equal(goal.cageLimits.usedTurns,2);
      check.equal(f.calls.filter(p=>p.origin==='automatic'&&p.method==='thread/goal/set').length,1);
      check.equal(f.records.get('other').status,'active');
    }finally{f.close()}
  });
});

// Three actual limit stores, one persistent gateway and simulated native
// workers. A missing attachment must never turn into a plain retry on C.
async function handoff(dir,failure){
  const profiles=new Map(['a','b','c'].map(id=>[id,{id,shared:true}]));
  const cwd='/workspace/project',model='demo',clock={now:epoch},sent=[];
  const thread=id=>({id,cwd,model,ephemeral:false,originator:'codex-webui',status:{type:'idle'},turns:[]});
  const root=thread(threadId),other=thread('other');
  const threads=new Map([[threadId,root],['other',other]]);
  const limited=['early','late'].includes(failure);
  const stop=used=>{
    const {t,turn}=sent.at(-1);
    Object.assign(turn,{status:'failed',limited:true,goalLimited:!!t.goal});
    if(t.goal)Object.assign(t.goal,{status:'usageLimited',tokensUsed:used});
    t.status.type='systemError';
  };
  const started=()=>{
    const {owner,t,turn}=sent.at(-1);
    workers.get(owner).observe('turn/started',{threadId:t.id,turn});
  };
  async function native(owner,method,p){
    const t=threads.get(p.threadId);
    switch(method){
      case 'host/continuation':{
        if(t)return {turn:structuredClone(t.turns.at(-1)??null)};
        const usedPercent=owner==='b'?1:50;
        return {signedIn:true,usage:{rateLimits:{primary:{windowDurationMins:300,usedPercent},
          secondary:{windowDurationMins:10080,usedPercent}}}};
      }
      case 'model/list':return {data:[{model}]};
      case 'host/queue':return {items:[]};
      case 'thread/read':return {thread:structuredClone(t)};
      case 'thread/goal/get':return {goal:structuredClone(t.goal??null)};
      case 'thread/goal/set':
        if(owner==='b'&&failure==='missing-goal')throw Error('request lost');
        t.goal={tokensUsed:0,createdAt:clock.now,...t.goal,...p};
        if(owner==='b'&&failure==='goal-ack')throw Error('receipt lost');
        return {goal:structuredClone(t.goal)};
      case 'thread/start':{
        const created=thread(owner+'New');
        threads.set(created.id,created);
        return {thread:structuredClone(created)};
      }
      case 'turn/start':{
        const turn={id:'turn'+sent.length,status:'inProgress',items:[user(p.input[0].text)]};
        sent.push({owner,p,t,turn});
        t.turns.push(turn);
        t.status.type='active';
        if(owner==='b'&&failure==='early')started();
        if(owner==='b'&&failure==='turn-ack')throw Error('receipt lost');
        if(owner==='b'&&failure==='fast-stop')stop(1);
        return {turn:structuredClone(turn)};
      }
      default:throw Error(method);
    }
  }
  const workers=new Map([...profiles.keys()].map(id=>[id,new GoalLimits(':memory:',(m,p)=>native(id,m,p),()=>clock.now)]));
  const invoke=({id},m,p)=>m.startsWith('thread/goal/')?workers.get(id).rpc(m,p):native(id,m,p);
  const open=()=>new Conversations(profiles,invoke,dir+'/hub.db');
  let hub=open();
  const rpc=(method,params)=>hub.dispatch(profiles.get('a'),{id:1,method,params});
  const poll=()=>Promise.all([hub.auto.tick(),hub.auto.tick()]);
  const reopen=async()=>{hub.db.close();hub=open();await poll()};
  const sandboxPolicy={type:'workspaceWrite',networkAccess:false,writableRoots:[cwd]};
  const turn={threadId,cwd,model,approvalPolicy:'on-request',sandboxPolicy,input:[{type:'text',text:'draft'}]};
  try{
    check.equal((await rpc('turn/start',{...turn,cageAutoContinue:true})).type,'rpc/result');
    check.equal((await rpc('thread/goal/set',{...base,status:'active',objective:'draft',tokenBudget:50,
      ...(limited?{cageLimits:{minutes:1,turns:3}}:{})})).type,'rpc/result');
    started();
    clock.now+=58000;
    stop(limited?25:49);
    await poll();
    check.deepEqual(sent.map(s=>s.owner),['a','b']);
    check.deepEqual(sent[1].p.sandboxPolicy,sandboxPolicy);
    const target=sent[1].t;
    if(limited){
      if(failure==='late')started();
      await settle();
      const {goal}=await workers.get('b').rpc('thread/goal/get',{threadId:target.id});
      check.equal(goal.tokenBudget,25);
      check.equal(goal.cageLimits.usedMs,58000);
      check.equal(goal.cageLimits.usedTurns,2);
      check.equal(goal.status,'active');
      clock.now+=2000;
      workers.get('b').tick();
      await settle();
      check.equal(target.goal.status,'paused');
    }else{
      await reopen();
      check.deepEqual(sent.map(s=>s.owner),['a','b']);
      if(failure==='goal-ack')check.equal(target.goal.tokenBudget,1);
      stop(1);
    }
    await reopen();
    await reopen();
    check.equal((await rpc('turn/start',turn)).type,'rpc/error');
    check.deepEqual(sent.map(s=>s.owner),['a','b']);
    check.deepEqual(other,thread('other'));
  }finally{
    hub.db.close();
    for(const worker of workers.values())worker.db.close();
  }
}
for(const failure of ['early','late','goal-ack','missing-goal','turn-ack','fast-stop'])
  fault('goal handoff preserves budget and the old writer fence: '+failure,()=>temporary(dir=>handoff(dir,failure)));

// A real temporary reviewer. Route usage first, then the native event, as
// the worker would. Both threads have independent cumulative counters.
function supervision(id=threadId){
  const clock={now:epoch},sent=[],reviews=[],hooks={};
  const thread={id,ephemeral:false,cwd:'/workspace/project',status:{type:'active'},
    turns:[{id:'initial',status:'inProgress',items:[user('draft')]}]};
  const meter=(threadId,turnId,totalTokens)=>{
    const params={threadId,turnId,tokenUsage:{total:{totalTokens}}};
    supervisor.usage(params);
    temp.observe({method:'thread/tokenUsage/updated',params});
  };
  const request=async(method,p,gate)=>{
    if(method==='thread/queue/list')return {data:[]};
    if(method==='thread/goal/get')return {goal:null};
    if(method==='thread/read'){await hooks.read?.();return {thread:structuredClone(thread)}}
    if(method==='thread/start'){
      check.equal(p.ephemeral,true);
      check.equal(p.sandbox,'read-only');
      check.equal(p.approvalPolicy,'never');
      return {thread:{id:'review',ephemeral:true}};
    }
    if(['thread/unsubscribe','turn/interrupt'].includes(method)){
      check.equal(p.threadId,'review');
      return {};
    }
    check.equal(method,'turn/start');
    if(p.threadId==='review'){
      const source=JSON.parse(p.input[0].text);
      const ordinal=reviews.push(source),turn='review'+ordinal;
      const review={turn:source.turn,decision:'continue',finding:'needs revision',evidence:''};
      if(hooks.review)hooks.review();
      else meter('review',turn,ordinal*5);
      temp.observe({method:'turn/completed',params:{threadId:'review',
        turn:{id:turn,status:'completed',items:[answer(JSON.stringify(review))]}}});
      return {turn:{id:turn}};
    }
    check.equal(p.threadId,id);
    hooks.beforeSend?.();
    gate();
    const turn={id:'next'+(sent.length+1),status:'inProgress',items:[user('follow up')]};
    sent.push(turn.id);
    thread.status.type='active';
    thread.turns.push(turn);
    supervisor.started({threadId:id,turn});
    hooks.afterSend?.();
    return {turn};
  };
  const temp=new TemporaryThreads(request,()=>clock.now);
  const supervisor=new Supervisor({exclude:()=>false,blocked:()=>false,request,temporary:()=>temp,clock:()=>clock.now});
  return {id,clock,sent,reviews,hooks,supervisor,meter,
    get state(){return supervisor.state(id)},
    async start({minutes=null,tokens=100,repeats=null}={}){
      meter(id,'past',9000);
      await supervisor.rpc({action:'run',operation:'start',requestId:'activate123',expectedGeneration:supervisor.generation,
        expectedRevision:String(supervisor.revision),input:{threadId:id,budget:{minutes,tokens,repeats},limit:5}});
      await settle();
    },
    async end(total,status='completed'){
      const turn=thread.turns.at(-1);
      if(total!==null)meter(id,turn.id,total);
      turn.status=status;
      if(status==='completed')turn.items.push(answer('draft ready'));
      thread.status.type='idle';
      await supervisor.complete({threadId:id,turn});
      await settle();
    },
    close(){supervisor.close();temp.reset()}
  };
}
fault('stale reviewer usage does not authorize a second unmetered review',async()=>{
  const f=supervision();
  try{
    f.hooks.review=()=>f.meter('review','review1',5);
    await f.start();
    await f.end(9010);
    check.deepEqual(f.sent,['next1']);
    await f.end(9020);
    check.equal(f.reviews.length,2);
    check.deepEqual(f.sent,['next1']);
    check.equal(f.state.reason,'unmetered');
  }finally{f.close()}
});
fault('unmetered worker completes before initial read returns',async()=>{
  const f=supervision(),read=Promise.withResolvers();
  try{
    f.hooks.read=()=>read.promise;
    await f.start();
    await f.end(null);
    read.resolve();
    await settle();
    check.deepEqual(f.sent,[]);
    check.equal(f.state.reason,'unmetered');
  }finally{f.close()}
});
fault('late worker usage can exhaust the remaining allowance before the switch',async()=>{
  const f=supervision();
  try{
    await f.start({tokens:20});
    await f.end(9010,'failed');
    check.equal(f.supervisor.continuation(f.id).transfer.budget.used,10);
    f.meter(f.id,'initial',9020);
    check.equal(f.supervisor.continuation(f.id).transfer,undefined);
    check.equal(f.supervisor.continuation(f.id).exhausted,true);
  }finally{f.close()}
});
test('a new owner inherits the absolute deadline and both kinds of spending',async()=>{
  const a=supervision(),b=supervision('destination');
  try{
    await a.start({tokens:30,minutes:1});
    await a.end(9005);
    a.clock.now+=59000;
    await a.end(9010,'failed');
    const previous=a.supervisor.continuation(a.id).transfer;
    check.equal(previous.budget.used,15);
    b.clock.now=a.clock.now;
    const staged=b.supervisor.stage(b.id,a.id,{...previous,prior:[{user:'draft'}]});
    staged.receipt='initial';
    b.supervisor.confirm(b.id,a.id,'initial');
    check.equal(b.state.budget.until,epoch+60000);
    check.equal(b.state.count,1);
    b.meter('unrelated','initial',10000);
    b.meter(b.id,'initial',10);
    b.meter(b.id,'initial',10);
    b.meter(b.id,'initial',8);
    check.equal(b.state.budget.used,25);
    await b.end(10);
    check.deepEqual(b.sent,[]);
    check.equal(b.state.budget.used,30);
    check.equal(b.state.reason,'tokens');
  }finally{a.close();b.close()}
});
fault('review deadline in the send gate and a lost receipt both prevent subsequent deliveries',async()=>{
  for(const deadline of [true,false]){
    const f=supervision();
    try{
      if(deadline)f.hooks.beforeSend=()=>f.clock.now+=60000;
      else f.hooks.afterSend=()=>{throw Error('disconnected')};
      await f.start({minutes:1});
      await f.end(9010);
      check.equal(f.state.reason,deadline?'deadline':'unknown');
      check.equal(f.sent.length,deadline?0:1);
      f.supervisor.reset();
      await f.end(9020);
      check.equal(f.sent.length,deadline?0:1);
    }finally{f.close()}
  }
});
rules('worker and reviewer totals, elapsed time and identical findings gate the next delivery',async()=>{
  for(const [deadline,tokens,repeats] of matrix([false,true],[null,9,10,14,15,16],[null,1,2])){
    const f=supervision();
    try{
      await f.start({minutes:1,tokens,repeats});
      f.clock.now+=deadline?60000:59999;
      await f.end(9010);
      const allow=!deadline&&(tokens===null||tokens>15)&&repeats!==1;
      check.equal(f.sent.length,Number(allow));
      if(allow&&repeats===2&&tokens===null){
        await f.end(9020);
        check.equal(f.state.reason,'repeated');
        check.equal(f.sent.length,1);
      }
    }finally{f.close()}
  }
});

fault('a final start overtaking an older native read pauses without a timer tick',async()=>{
  const f=goals(),gate=Promise.withResolvers();
  try{
    await f.set({objective:'draft',status:'active',cageLimits:{turns:1,minutes:null}});
    f.hooks.before=()=>gate.promise;
    f.reconcile();
    f.turn('last');
    delete f.hooks.before;
    gate.resolve();
    await settle();
    check.equal(f.records.get(threadId).status,'paused');
    check.equal(f.calls.filter(p=>p.origin==='automatic').length,1);
    check.equal((await f.read()).cageLimits.usedTurns,1);
  }finally{gate.resolve();f.close()}
});

fault('the active clock survives store reopens and ignores paused intervals',()=>temporary(async dir=>{
  const f=goals(dir+'/clock.db');
  try{
    await f.set({objective:'draft',status:'active',cageLimits:{turns:null,minutes:1}});
    f.clock.now+=18000;
    await f.set({status:'paused'});
    f.clock.now+=3600000;
    await f.reopen();
    check.equal((await f.read()).cageLimits.usedMs,18000);
    await f.set({status:'active'});
    f.clock.now+=41999;
    await f.reopen();
    check.equal((await f.read()).status,'active');
    f.clock.now++;
    await f.tick();
    check.equal((await f.read()).status,'paused');
    await check.rejects(f.set({status:'active'}));
    await f.set({status:'active',cageLimits:{turns:null,minutes:2}});
    check.equal((await f.read()).cageLimits.usedMs,60000);
    await f.clear();await f.reopen();
    check.equal(await f.read(),null);
  }finally{f.close()}
}));
