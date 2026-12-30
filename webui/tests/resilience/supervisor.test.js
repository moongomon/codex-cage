import {check,generated,rules,fault,fc,matrix,temporary} from './support.js';
import {traverse} from '../state-graph.js';
import {WorkstationPlugins} from '../../cage-plugins.js';
import {supervisorBundle} from '../../plugins/supervisor/host.js';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(){
  const e={sent:[],reviews:[],queue:[],status:'inProgress',goal:null,decision:'complete',id:'first'};
  const temp={sessions:new Set(),async change({action,key,text}){
    if(action==='open'){this.sessions.add('key');return {key:'key'}}
    if(action==='close'){this.sessions.delete(key);return {}}
    const {turn}=JSON.parse(text);
    e.reviews.push(turn);
    await e.review?.();
    return {text:JSON.stringify({turn,decision:e.decision,finding:'check',evidence:'proof'})};
  }};
  const host=e.host=new WorkstationPlugins({temporary:()=>temp,blocked:()=>!!e.blocked,exclude:id=>id==='aside',
    request:async(method,p,gate)=>{
      check.equal(p.threadId,'main');
      if(method==='thread/goal/get')return {goal:e.goal};
      if(method==='thread/queue/list')return {data:e.queue};
      if(method==='thread/read'){
        await e.read?.();
        return {thread:{id:'main',status:{type:e.status==='inProgress'?'active':'idle'},ephemeral:false,
          turns:[{id:e.id,status:e.status,items:[{type:'userMessage',content:[{type:'text',text:'task'}]},
            {type:'agentMessage',text:'proof'}]}]}};
      }
      check.equal(method,'turn/start');
      await e.pre?.();
      gate();
      e.sent.push(p.threadId);
      await e.post?.();
      return {turn:{id:'next'+e.sent.length}};
    }},[supervisorBundle]);
  const s=e.s=host.live.get('cage.supervisor').instance;
  e.params=(operation='start')=>({operation,input:{threadId:'main'},action:'run',requestId:crypto.randomUUID(),
    expectedGeneration:s.generation,expectedRevision:String(s.revision)});
  e.phase=()=>s.state('main').phase;
  e.run=async op=>{await s.rpc(e.params(op));await tick()};
  e.end=(status='completed',id=e.id,threadId='main')=>s.complete({threadId,turn:{id,status}});
  return e;
}

// Atomic external commands at quiescence. Checking, reviewing and sending
// are split at their await boundaries in the fault matrix below.
rules('graph: 5 stable states, 9 actions, 45 edges and 405 adjacent action pairs',async()=>{
  const states=['empty','waiting','paused','complete','off'];
  const actions=['start','stop','success','interrupt','stale','foreign','reset','reload','invalid'];
  await traverse('empty',states,actions,async(trace,step)=>{
    const e=fixture();
    let state='empty',reviews=0;
    for(const action of trace){
      const from=state;
      if(action==='reset'){e.host.reset();state='empty'}
      else if(action==='reload'){
        const before=e.s.state('main'),generation=e.s.generation;
        e.host.reloadMcp();
        check.deepEqual(e.s.state('main'),before);
        check.equal(e.s.generation,generation);
      }
      else if(action==='start'&&state!=='waiting'){
        e.status='inProgress';await e.run();state='waiting';
      }else if(action==='stop'&&state!=='empty'){
        await e.run('stop');state=state==='waiting'?'off':'empty';
      }else if(['start','stop','invalid'].includes(action))await check.rejects(e.s.rpc(e.params(action)));
      else if(action==='stale')await e.end('completed','old');
      else if(action==='foreign')await e.end('completed','first','other');
      else{
        e.status=action==='success'?'completed':'interrupted';
        await e.end(e.status);
        if(from==='waiting'){state=action==='success'?'complete':'paused';reviews+=Number(action==='success')}
      }
      check.equal(e.phase(),state==='empty'?'off':state);
      check.equal(e.reviews.length,reviews);
      check.deepEqual(e.sent,[]);
      check.equal(e.s.state('other').phase,'off');
      step({from,action,to:state});
    }
  },{pairs:true});
});
rules('queue, native goal, local work and failed terminal status outrank continuation',async()=>{
  for(const [queued,goal,blocked,status] of matrix([false,true],[false,true],[false,true],['completed','failed','interrupted'])){
    const e=fixture();e.status=status;e.decision='continue';
    if(queued)e.queue.push({});
    if(goal)e.goal={status:'active'};
    e.blocked=blocked;
    await e.run();
    const ready=!queued&&!goal&&!blocked&&status==='completed';
    check.equal(e.phase(),ready?'waiting':'paused');
    check.equal(e.sent.length,Number(ready));
    check.equal(e.reviews.length,Number(ready));
  }
});
fault('stop, reset, rejection and lost response on both sides of dispatch',async()=>{
  for(const [point,action] of matrix(['read','review','pre','post'],['reset','stop','reject','blocked'])){
    const e=fixture();e.decision='continue';e.status='completed';
    const old=e.params(),gate=Promise.withResolvers();
    e[point]=async()=>{await gate.promise;if(action==='reject')throw Error('disconnected')};
    await e.run();
    if(action==='reset'){e.s.reset();e.s.reset()}
    if(action==='stop')await e.run('stop');
    if(action==='blocked')e.blocked=true;
    gate.resolve();
    await tick();
    check.equal(e.sent.length,Number(point==='post'));
    check.equal(e.phase(),['reset','stop'].includes(action)?'off':'paused');
    if(point==='post'&&e.phase()==='paused')check.equal(e.s.state('main').reason,'unknown');
    await check.rejects(e.s.rpc(old));
    e.s.reset();e.blocked=false;e.decision='complete';delete e[point];
    await e.run();
    check.equal(e.phase(),'complete');
    check.equal(e.sent.length,Number(point==='post'));
  }
});
fault('MCP reloads during inspection, review and delivery preserve exactly one accepted follow-up',async()=>{
  for(const [point,expected] of [['read','checking'],['review','reviewing'],['pre','sending'],['post','sending']]){
    const e=fixture(),gate=Promise.withResolvers();
    e.decision='continue';e.status='completed';e[point]=()=>gate.promise;
    await e.run();
    const before=e.s.state('main');
    check.equal(before.phase,expected);
    e.host.reloadMcp();e.host.reloadMcp();
    check.deepEqual(e.s.state('main'),before);
    gate.resolve();await tick();
    check.equal(e.phase(),'waiting');
    check.equal(e.s.state('main').count,1);
    check.equal(e.s.state('main').session,before.session);
    check.deepEqual(e.sent,['main']);
    e.id='next1';e.decision='complete';
    await e.end();await e.end();
    check.equal(e.phase(),'complete');
    check.deepEqual(e.reviews,['first','next1']);
    check.deepEqual(e.sent,['main']);
  }
});
fault('early completion survives duplicate predecessor before receipt and repeated late deliveries',async()=>{
  const e=fixture();e.status='completed';e.decision='continue';
  e.post=async()=>{e.decision='complete';e.id='next1';await e.end();await e.end('completed','first')};
  await e.run();await e.end();
  check.deepEqual(e.reviews,['first','next1']);
  check.equal(e.phase(),'complete');
  check.deepEqual(e.sent,['main']);
});
fault('deadline during review revokes a late continuation',async()=>{
  const e=fixture();e.status='completed';e.decision='continue';
  const gate=Promise.withResolvers();
  e.s.options.timeout=5;e.review=()=>gate.promise;
  await e.run();await Bun.sleep(25);gate.resolve();await tick();
  check.equal(e.phase(),'paused');check.deepEqual(e.sent,[]);
});
generated('duplicate and unrelated completions never exceed one dispatch per worker turn or five per activation',
  fc.array(fc.constantFrom('same','next','other','old','reload'),{maxLength:100}),async events=>{
    const e=fixture();e.status='completed';e.decision='continue';await e.run();
    let n=0;
    for(const a of [...events,...Array(7).fill('next')]){
      if(a==='reload')e.host.reloadMcp();
      else if(a==='next')e.id='next'+(++n);
      if(a!=='reload')await e.end('completed',a==='old'?'first':e.id,a==='other'?'foreign':'main');
      check.equal(e.sent.length,Math.min(5,n+1));
      check.equal(e.reviews.length,Math.min(6,n+1));
    }
    check.equal(e.phase(),'paused');check.equal(e.s.state('main').reason,'limit');
  });
fault('Stop remains valid across a phase change but never crosses an activation',async()=>{
  const e=fixture(),gate=Promise.withResolvers();
  e.review=()=>gate.promise;e.decision='continue';
  await e.run();
  const stop=e.params('stop');stop.input.session=e.s.state('main').session;
  e.status='completed';
  const checking=e.end();
  await tick();
  check.equal(e.phase(),'reviewing');
  await e.s.rpc(stop);
  e.status='inProgress';await e.run();
  await check.rejects(e.s.rpc({...stop,expectedRevision:String(e.s.revision)}));
  gate.resolve();await checking;
  check.deepEqual(e.sent,[]);
  check.equal(e.phase(),'waiting');
});
fault('an accepted turn briefly appears idle and interrupted before its start notification',async()=>{
  for(const outcome of ['running','fast finish','interrupted','replaced','stop','reset']){
    const e=fixture(),again=Promise.withResolvers(),resume=Promise.withResolvers();
    e.status='interrupted';
    e.s.options.turnRunning=id=>id==='first';
    let reads=0;
    e.read=async()=>{
      if(++reads!==2)return;
      again.resolve();
      await resume.promise;
    };
    await e.run();
    check.equal(e.phase(),'checking');
    await again.promise;
    e.s.started({threadId:'main',turn:{id:e.id}});
    if(outcome==='stop')await e.run('stop');
    if(outcome==='reset')e.host.reset();
    if(outcome==='replaced')e.id='different';
    if(outcome==='fast finish'||outcome==='interrupted'){
      e.status=outcome==='fast finish'?'completed':'interrupted';
      await e.end(e.status);
    }else e.status='inProgress';
    resume.resolve();await tick();
    const expected={running:'waiting','fast finish':'complete',interrupted:'paused',replaced:'paused',stop:'off',reset:'off'};
    check.equal(e.phase(),expected[outcome]);
    check.deepEqual(e.reviews,outcome==='fast finish'?['first']:[]);
    check.deepEqual(e.sent,[]);
    if(outcome==='running'){
      e.status='completed';await e.end();await e.end();
      check.equal(e.phase(),'complete');
      check.deepEqual(e.reviews,['first']);
    }
  }
});
fault('turn start while binding plus completion before initial read are reconciled by id',async()=>{
  const e=fixture(),gate=Promise.withResolvers();
  e.read=()=>gate.promise;
  await e.run();
  e.s.started({threadId:'main',turn:{id:e.id}});
  e.status='completed';await e.end();await e.end('completed','stale');
  gate.resolve();await tick();
  check.equal(e.phase(),'complete');
  check.deepEqual(e.reviews,['first']);
});

rules('limit is positive or explicitly unlimited; changing it is bound to a live activation',async()=>{
  const e=fixture();
  for(const limit of [0,-1,1.01,Number.MAX_SAFE_INTEGER+1,false,{},'3','']){
    const p=e.params();p.input.limit=limit;
    await check.rejects(e.s.rpc(p));
    check.equal(e.phase(),'off');
  }
  e.status='completed';e.decision='continue';
  const start=e.params();start.input.limit=null;
  await e.s.rpc(start);await tick();
  for(let n=1;n<=25;n++){e.id='next'+n;await e.end()}
  check.equal(e.sent.length,26);
  check.equal(e.s.state('main').history.length,20);
  const update=e.params('setLimit');update.input.session=e.s.state('main').session;
  update.input.limit=25;
  await check.rejects(e.s.rpc(update));
  update.input.limit=26;
  await e.s.rpc(update);
  await check.rejects(e.s.rpc(update));
  e.id='next26';await e.end();
  check.equal(e.s.state('main').reason,'limit');
  check.equal(e.sent.length,26);
});

generated('handoffs preserve remaining allowance and consume only acknowledged original-chat follow-ups',
  fc.record({cap:fc.oneof(fc.constant(null),fc.integer({min:1,max:15})),used:fc.integer({min:0,max:15})}),async({cap,used})=>{
    const e=fixture(),count=cap===null?used:Math.min(used,cap);
    e.status='completed';e.decision='continue';
    const s=e.s.stage('main','root',{prior:[{user:'original goal'}],limit:cap,count,history:[]});
    s.receipt='first';
    await e.end();
    e.s.confirm('main','wrong','first');e.s.confirm('main','root','old');
    check.equal(e.reviews.length,0);
    e.s.confirm('main','root','first');e.s.confirm('main','root','first');
    await tick();
    check.deepEqual(e.reviews,['first']);
    const state=e.s.state('main');
    check.equal(state.goal,'original goal');
    check.equal(state.limit,cap);
    check.equal(e.sent.length,Number(cap===null||count<cap));
    check.equal(state.count,count+e.sent.length);
    check.equal(e.phase(),count===cap?'paused':'waiting');
  });

fault('reset or stop during unconfirmed handoff never revives a delayed completion',async()=>{
  for(const reset of [true,false]){
    const e=fixture();e.status='completed';e.decision='continue';
    const s=e.s.stage('main','root',{prior:[{user:'original'}],limit:null,count:7,history:[]});
    s.receipt='first';
    await e.end();
    if(reset){e.s.reset();e.s.reset()}else await e.run('stop');
    e.s.confirm('main','root','first');await e.end();await tick();
    check.equal(e.phase(),'off');check.equal(e.sent.length,0);check.equal(e.reviews.length,0);
  }
});

import {snapshot} from '../../plugins/supervisor/review.js';
import {transcript} from '../../shared-conversations.js';
import {messages} from '../../public/session-tools.js';
const prompt=(text,clientId)=>({type:'userMessage',clientId,content:[{type:'text',text}]});
const followId=()=>'cage-supervisor-'+crypto.randomUUID();
rules('source follows the item, independent of text and order, across both history formats',()=>{
  const marker=followId();
  for(const [id,text,first,shared] of matrix([marker,undefined,null,0,crypto.randomUUID(),marker+'x','cage-supervisor-invalid'],
    ['Supervisor','【Cage 监工】','[Cage Supervisor]','a'.repeat(32000)],[true,false],[true,false])){
    const items=[prompt(text,id),prompt(text)];
    if(!first)items.reverse();
    const turns=[{id:'turn',items}];
    const expected=[id===marker?'Supervisor':'User','User'];
    if(!first)expected.reverse();
    const history=shared?transcript(turns,'source'):turns;
    check.deepEqual(messages({turns:history},'en').map(m=>m.role),expected);
    if(shared)check.ok(!JSON.stringify(history).includes(marker));
  }
});

generated('copied follow-ups preserve user corrections after multiple history reads',
  fc.array(fc.tuple(fc.boolean(),fc.string({unit:'grapheme',maxLength:32})),{minLength:1,maxLength:32}),sequence=>{
    const items=sequence.map(([auto,value])=>prompt('copy '+value+'!',auto?followId():crypto.randomUUID()));
    const turns=[{id:'t',items:[prompt('goal'),...items,{type:'agentMessage',text:'answer'}]}];
    const expected=sequence.filter(([auto])=>!auto).map(([,v])=>'copy '+v+'!');
    for(const rows of [turns,transcript(turns,'left'),transcript(transcript(turns,'left'),'right')]){
      const source=snapshot(JSON.parse(JSON.stringify(rows)));
      check.equal(source.goal,'goal');
      check.deepEqual(JSON.parse(source.text).history.filter(r=>r.user).map(r=>r.user),['goal',...expected]);
    }
  });

import {RedactionHistory} from '../../redaction-history.js';
fault('lost send receipt and repeated history reopens keep checks on the correct author',()=>temporary(async dir=>{
  const open=owner=>new RedactionHistory(dir+'/log.sqlite','fixture',owner);
  const machine=followId(),human=crypto.randomUUID();
  let log=open('source');
  try{
    log.add('chat',{stage:'inbound',count:1},machine);
    log.add('chat',{stage:'inbound',count:0},human);
    for(const owner of ['other','source','source']){
      log.close();
      log=open(owner);
      log.recover('chat','manual',human);
      log.recover('chat','automatic',machine);
      log.recover('chat','automatic',machine);
      for(const [turn,count] of [['manual',0],['automatic',1]]){
        const rows=log.page({thread:'chat',turn}).rows;
        check.deepEqual(rows.map(r=>r.count),owner==='other'?[]:[count]);
        check.ok(!JSON.stringify(rows).includes(machine));
      }
    }
  }finally{log.close()}
}));
