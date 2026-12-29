import {test,expect} from 'bun:test';
import {Conversations} from '../shared-conversations.js';
import {QuotaEvents} from '../quota-events.js';
import {temporary,fc,generated,fault,rules,matrix} from './resilience/support.js';
import {traverse} from './state-graph.js';

const usage=(h,w=100)=>({rateLimits:{primary:{windowDurationMins:300,usedPercent:100-h},
  secondary:{windowDurationMins:10080,usedPercent:100-w}}});
const cwd='/workspace/project';
const message=text=>({type:'userMessage',content:[{type:'text',text}]});
const input=[{type:'text',text:'original user request'}];
const settings={model:'test',effort:'high',cwd,approvalPolicy:'on-request'};
function setup(path=':memory:'){
  const profiles=new Map(['a','b','c','zero','expired','flagged','private'].map(id=>[id,{id,shared:id!=='private'}]));
  const a=profiles.get('a');
  const caps={a:usage(100),b:usage(99,7.825),c:usage(51),zero:usage(0)};
  const thread=id=>({id,cwd,model:'test',originator:'codex-webui',status:{type:'idle'},turns:[]});
  const root=thread('root'),other=thread('other');
  root.name='original';
  const threads=new Map([['a:root',root],['a:other',other]]);
  const sent=[],hooks={},warnings=new Map(),interrupts=[];
  const worker=async({id},method,p)=>{
    const t=threads.get(id+':'+p.threadId);
    await hooks.before?.(id,method,p);
    if(method==='host/continuation'){
      if(t)return {turn:structuredClone(t.turns.at(-1)??null),health:warnings.get(id),supervisor:hooks.supervision?.(id,p)};
      if(id==='private')throw Error('private account');
      return {signedIn:id!=='expired',health:id==='flagged'?{reason:'slow'}:warnings.get(id),usage:caps[id]||usage(100)};
    }
    if(method==='thread/goal/get')return {goal:structuredClone(t.goal??null)};
    if(method==='thread/goal/clear'){t.goal=null;return {cleared:true}}
    if(method==='thread/goal/set'){
      t.goal={tokensUsed:0,...t.goal,...p};
      return {goal:t.goal};
    }
    if(method==='turn/interrupt'){
      const turn=t.turns.at(-1);
      if(turn.id!==p.turnId||turn.status!=='inProgress')throw Error('stale interrupt');
      interrupts.push([id,t.id,turn.id]);
      if(hooks.stop)return hooks.stop(t,turn);
      turn.status='interrupted';t.status.type='idle';
      return {};
    }
    if(method==='thread/read'&&t)return {thread:structuredClone(t)};
    if(method==='host/queue')return {items:[]};
    if(method==='model/list')return {data:[{model:'test'}]};
    if(method==='thread/start'){
      const fresh=thread('new'+threads.size);
      threads.set(id+':'+fresh.id,fresh);
      return {thread:fresh};
    }
    if(method==='turn/start'){
      const turn={id:'t'+sent.length,status:'inProgress',items:[message(p.input[0].text),{type:'reasoning',summary:'private reasoning'}]};
      t.turns.push(turn);
      t.status.type='active';
      sent.push({id,p,t,turn});
      await hooks.after?.(id);
      return {turn};
    }
    throw Error(method);
  };
  const open=()=>new Conversations(profiles,worker,path);
  let hub=open();
  const rpc=(method,params)=>hub.dispatch(a,{id:1,method,params});
  const start=(enabled=true)=>rpc('turn/start',{threadId:'root',input,...settings,cageAutoContinue:enabled});
  const config=async(enabled,threadId='root',owner='a')=>{
    const reply=await rpc('cage/autoContinue',{threadId,owner,enabled});
    expect(reply.type).toBe('rpc/result');
    return reply.result;
  };
  const finish=(limited=true)=>{
    const {t,turn}=sent.at(-1);
    Object.assign(turn,{limited,status:limited?'failed':'completed'});
    t.status.type=limited?'systemError':'idle';
  };
  return {sent,hooks,rpc,warnings,interrupts,caps,open,start,finish,config,other,root,profiles,
    get hub(){return hub},restart(){hub.db.close();hub=open()},close(){hub.db.close()},
    owners:()=>sent.map(s=>s.id),tick:()=>hub.auto.tick(),
    read:async()=> (await hub.read(a,{threadId:'root'})).thread};
}

test('continues the opted-in chat in quota order until exhausted, ignoring stale positives',async()=>{
  const f=setup();
  await f.start();
  expect(f.sent[0].p.cageAutoContinue).toBeUndefined();
  for(const owner of ['c','b']){
    f.finish();
    await f.tick();
    const {p,id}=f.sent.at(-1);
    expect(id).toBe(owner);
    expect(p).toMatchObject({...settings,cageThreadRoot:'root'});
    expect(p.additionalContext.sharedConversation.value).toContain(input[0].text);
    expect(JSON.stringify(p)).not.toContain('private reasoning');
    expect(await f.read()).toMatchObject({name:'original',cwd,cageOwner:id,cageRoot:'root',cageAutoContinue:true});
  }
  f.finish();
  await f.tick();
  expect((await f.config()).status).toBe('exhausted');
  expect(f.owners()).toEqual(['a','c','b']);
  expect(f.other.turns).toEqual([]);
  f.close();
});

fault('lost acceptance followed by two gateway restarts, stale writer and another quota stop',()=>temporary(async dir=>{
  const f=setup(dir+'/db');
  await f.start();
  f.finish();
  f.hooks.after=()=>{throw Error('disconnected')};
  await f.tick();
  delete f.hooks.after;
  expect(f.owners()).toEqual(['a','c']);
  for(let i=0;i<2;i++){
    f.restart();
    await f.tick();
    expect(await f.config()).toMatchObject({owner:'c',enabled:true,status:'watching'});
    expect((await f.read()).cageOwner).toBe('c');
    expect((await f.start()).type).toBe('rpc/error');
    expect(f.owners()).toEqual(['a','c']);
  }
  f.finish();
  await f.tick();
  expect(f.owners()).toEqual(['a','c','b']);
  f.close();
}));

fault('interruption before acceptance is unknown, rejection alone permits failover',async()=>{
  for(const rejected of [false,true]){
    const f=setup();
    await f.start();f.finish();
    let attempts=0;
    f.hooks.before=(id,method)=>{
      if(id==='c'&&method==='turn/start'){
        attempts++;
        throw Object.assign(Error('interrupted'),{rejected});
      }
    };
    await Promise.all([f.tick(),f.tick()]);
    await f.tick();
    expect(attempts).toBe(1);
    expect(f.owners()).toEqual(rejected?['a','b']:['a']);
    expect((await f.config()).status).toBe(rejected?'watching':'uncertain');
    f.close();
  }
});

fault('disable fences delayed opt-in, quota check and writer confirmation',async()=>{
  for(const phase of ['enable','quota','ack']){
    const f=setup(),gate=Promise.withResolvers(),started=Promise.withResolvers();
    await f.start(phase!=='enable');f.finish();
    const pause=()=>{started.resolve();return gate.promise};
    if(phase==='ack')f.hooks.after=pause;
    else f.hooks.before=(id,m)=>m==='host/continuation'&&id===(phase==='enable'?'a':'c')?pause():null;
    const pending=phase==='enable'?f.hub.dispatch(f.profiles.get('a'),{method:'cage/autoContinue',params:{enabled:true,threadId:'root'}}):f.tick();
    await started.promise;
    expect((await f.config(false)).enabled).toBe(false);
    gate.resolve();await pending;
    if(phase==='ack')f.finish();
    await f.tick();
    expect(f.owners()).toEqual(phase==='ack'?['a','c']:['a']);
    expect((await f.config()).enabled).toBe(false);
    f.close();
  }
});

fault('restart after stale turn page, candidate timeout or final read timeout',()=>temporary(async dir=>{
  for(const phase of [0,1,2]){
    const f=setup(dir+'/db'+phase);
    await f.start();f.finish();
    let count=0,created=0;
    f.caps.b=usage(0);
    f.hooks.before=(id,m)=>{
      if(m==='thread/start')created++;
      if(id==='c'&&m==='host/continuation'&&++count===phase)throw Error('timeout');
    };
    if(!phase)f.root.turns.push({id:'previous',status:'completed',items:[]});
    await f.tick();
    expect(created).toBe(0);
    if(!phase)f.root.turns.pop();
    expect(f.owners()).toEqual(['a']);
    f.restart();
    await f.tick();
    expect(f.owners()).toEqual(['a','c']);
    f.close();
  }
}));

rules('only a final quota failure for this exact thread and turn survives worker restart',()=>temporary(async dir=>{
  const signals=['usageLimitExceeded','usage_limit_reached','serverOverloaded','rateLimitExceeded','other',undefined];
  let n=0;
  for(const [code,status,willRetry] of matrix(signals,['failed','interrupted','completed','inProgress'],[true,false])){
    const events=new QuotaEvents(dir),threadId='chat'+n++,turn={id:'t',status};
    const signal={method:'error',params:{threadId,turnId:turn.id,error:{codexErrorInfo:code,message:'429'},willRetry}};
    events.observe(signal);events.observe(signal);
    events.observe({method:'turn/completed',params:{threadId,turn}});
    const reopened=new QuotaEvents(dir);
    expect(reopened.latest(threadId,turn).limited).toBe(status==='failed'&&!willRetry&&signals.slice(0,2).includes(code));
    expect(reopened.latest('sibling',turn).limited).toBe(false);
    expect(reopened.latest(threadId,{...turn,id:'other'}).limited).toBe(false);
  }
}));

generated('rank stable ties and weekly caps with overlapping scheduler ticks',
  fc.array(fc.tuple(fc.integer({min:0,max:100}),fc.integer({min:0,max:100})),{minLength:1,maxLength:9}),async levels=>{
    const f=setup();
    f.caps.b=f.caps.c=usage(0);
    const candidates=levels.map(([h,w],i)=>{
      const id='extra'+i;
      f.profiles.set(id,{id,shared:true});
      f.caps[id]=usage(h,w);
      return {id,score:Math.min(h*1565,w*10000)};
    }).filter(c=>c.score>0).sort((a,b)=>b.score-a.score);
    await f.start();
    for(let i=0;i<=candidates.length;i++){
      f.finish();await Promise.all([f.tick(),f.tick(),f.tick()]);
    }
    expect(f.owners()).toEqual(['a',...candidates.map(c=>c.id)]);
    expect((await f.config()).status).toBe('exhausted');
    f.close();
  });

// No other eligible account in this graph. Handoffs and in-flight transport
// failures are exercised separately above. 6 states, 36 edges, 216 pairs.
test('graph: per-chat consent, terminal events and next request',async()=>{
  const states=['off-active','off-limited','off-done','watching','exhausted','idle'];
  const actions=['on','off','quota','done','send','poll'];
  await traverse('off-active',states,actions,async(trace,report)=>{
    const f=setup();
    f.caps.b=f.caps.c=usage(0);
    await f.start(false);
    let enabled=false,phase='active',sends=1,from='off-active';
    try{
      for(const action of trace){
        if(action==='on'||action==='off'){
          enabled=action==='on';
          await f.config(enabled);
        }
        if((action==='quota'||action==='done')&&phase==='active'){
          phase=action==='quota'?'limited':'done';
          f.finish(phase==='limited');
        }
        if(action==='send'){
          const result=await f.start(false);
          expect(result.type).toBe(phase==='active'?'rpc/error':'rpc/result');
          if(phase!=='active'){sends++;phase='active'}
        }
        await f.tick();
        const to=enabled?({active:'watching',limited:'exhausted',done:'idle'})[phase]:'off-'+phase;
        expect(await f.config()).toMatchObject({enabled,status:enabled?to:'off'});
        expect(f.owners()).toEqual(Array(sends).fill('a'));
        expect(f.other.turns).toEqual([]);
        report({from,action,to});from=to;
      }
    }finally{f.close()}
  },{pairs:true});
},15000);

fault('live start outranks a provisional interrupted page until the real terminal',()=>temporary(async dir=>{
  const events=new QuotaEvents(dir),threadId='root',turn={id:'turn',status:'interrupted'};
  events.observe({method:'turn/started',params:{threadId,turn:{id:turn.id,status:'inProgress'}}});
  expect(events.latest(threadId,turn)).toEqual({id:'turn',status:'inProgress',limited:false});
  expect(events.latest(threadId,null)?.id).toBe(turn.id);
  expect(events.latest('other',turn)?.status).toBe('interrupted');
  events.observe({method:'turn/completed',params:{threadId,turn:{...turn,status:'failed',error:{codexErrorInfo:'usageLimitExceeded'}}}});
  expect(events.latest(threadId,turn)).toEqual({id:turn.id,status:'failed',limited:true});
  const next={id:'next',status:'interrupted'};
  events.observe({method:'turn/started',params:{threadId,turn:next}});
  events.reset();
  expect(events.latest(threadId,next)).toEqual({...next,limited:false});
}));

fault('replayed old quota stop and duplicated start preserve the latest terminal across restarts',()=>temporary(async dir=>{
  const threadId='one',events=new QuotaEvents(dir);
  for(const id of ['old','new','old']){
    events.observe({method:'turn/completed',params:{threadId,turn:{id,status:'failed',error:{codexErrorInfo:'usageLimitExceeded'}}}});
  }
  for(const tracker of [events,new QuotaEvents(dir),new QuotaEvents(dir)]){
    tracker.observe({method:'turn/started',params:{threadId,turn:{id:'old'}}});
    expect(tracker.latest(threadId,{id:'new',status:'interrupted'})).toEqual({id:'new',status:'failed',limited:true});
  }
}));

fault('start receipt before the first notification and after a fast terminal',()=>temporary(async dir=>{
  const tracker=new QuotaEvents(dir),threadId='root',turn={id:'t',status:'inProgress'};
  tracker.accepted(threadId,turn);
  expect(tracker.latest(threadId,{...turn,status:'interrupted'}).status).toBe('inProgress');
  tracker.observe({method:'turn/completed',params:{threadId,turn:{...turn,status:'completed'}}});
  tracker.accepted(threadId,turn);
  expect(tracker.latest(threadId,{...turn,status:'completed'}).status).toBe('completed');
}));

async function handedOff(path){
  const f=setup(path);
  await f.start();f.finish();await f.tick();
  expect(f.owners()).toEqual(['a','c']);
  return f;
}

fault('late health alert fences the exact automatic turn until a confirmed stop, across restart',()=>temporary(async dir=>{
  const f=await handedOff(dir+'/index');
  const {turn,t}=f.sent.at(-1);
  f.warnings.set('c',{reason:'capacity'});
  f.hooks.stop=()=>{throw Error('lost interrupt receipt')};
  const peer=f.open();
  await Promise.all([f.tick(),peer.auto.tick()]);
  peer.db.close();
  expect(f.interrupts).toEqual([['c',t.id,turn.id]]);
  expect((await f.config()).status).toBe('stopping');
  f.restart();
  await f.tick();
  expect(f.owners()).toEqual(['a','c']);
  expect(f.interrupts).toHaveLength(1);
  f.warnings.clear();
  turn.status='interrupted';t.status.type='idle';
  f.restart();await f.tick();
  expect(f.owners()).toEqual(['a','c','b']);
  expect(f.sent.at(-1).p.input[0].text).not.toContain('额度已耗尽');
  expect((await f.read()).cageRoot).toBe('root');
  expect(f.other.turns).toEqual([]);
  f.close();
}));

// Focus on the first automatic writer. Later writers are covered by the
// generated chains below. 6 states, 36 transitions, 216 adjacent pairs.
test('graph: interrupt receipt is not proof of termination, human decisions win',async()=>{
  await traverse('live',['live','stopping','resumed','done','cancelled','off'],
    ['flag','poll','terminal','complete','cancel','disable'],async(trace,report)=>{
      const f=await handedOff(),{t,turn}=f.sent.at(-1);
      let state='live',interrupts=0,delivered=false;
      f.hooks.stop=()=>({});
      try{
        for(const action of trace){
          const from=state;
          if(action==='disable'){
            await f.config(false);
            state='off';
          }
          if(action==='flag'){
            f.warnings.set('c',{reason:'slow'});
            if(state==='live'){state='stopping';interrupts++}
          }
          if(action==='terminal'&&state==='stopping'){
            turn.status='interrupted';t.status.type='idle';
            state='resumed';delivered=true;
          }
          if(state==='stopping'||state==='live'){
            if(action==='complete'){f.finish(false);state='done'}
            if(action==='cancel'){
              delete f.hooks.stop;
              const result=await f.hub.dispatch(f.profiles.get('c'),{method:'turn/interrupt',params:{threadId:t.id,turnId:turn.id}});
              expect(result.type).toBe('rpc/result');
              interrupts++;state='cancelled';
            }
          }
          await f.tick();
          const expected={live:'watching',stopping:'stopping',resumed:'watching',done:'idle',cancelled:'idle',off:'off'};
          expect((await f.config()).status).toBe(expected[state]);
          expect(f.interrupts).toEqual(Array(interrupts).fill(['c',t.id,turn.id]));
          expect(f.owners()).toEqual(delivered?['a','c','b']:['a','c']);
          report({action,from,to:state});
        }
      }finally{f.close()}
    },{pairs:true});
},15000);

generated('health signals only stop automatic writers and never recycle an attempted account',
  fc.array(fc.constantFrom('slow','capacity','backoff'),{minLength:1,maxLength:5}),async reasons=>{
    const f=setup();
    try{
      f.warnings.set('a',{reason:'slow'});
      await f.start();await f.tick();
      expect(f.interrupts).toEqual([]);
      f.finish();await f.tick();
      for(const [index,id] of ['c','b'].entries()){
        f.warnings.clear();
        f.warnings.set(id,{reason:reasons[index%reasons.length]});
        await Promise.all([f.tick(),f.tick()]);
        expect(f.interrupts.map(r=>r[0])).toEqual(['c','b'].slice(0,index+1));
        expect(f.owners().at(-1)).toBe(id);
        await f.tick();
      }
      expect((await f.config()).status).toBe('exhausted');
      expect(f.owners()).toEqual(['a','c','b']);
    }finally{f.close()}
  });

rules('terminal eligibility under late response health alerts',async()=>{
  for(const [status,flagged] of matrix(['failed','interrupted','completed'],[true,false])){
    const f=await handedOff();
    const {turn,t}=f.sent.at(-1);
    turn.status=status;t.status.type='idle';
    if(flagged)f.warnings.set('c',{reason:'backoff'});
    await f.tick();
    expect(f.owners()).toEqual(status==='failed'&&flagged?['a','c','b']:['a','c']);
    expect(f.interrupts).toEqual([]);
    f.close();
  }
});

fault('upgrade an opted-in writer, retry an unobserved stop only after rereading the same live turn',()=>temporary(async dir=>{
  const f=await handedOff(dir+'/index');
  try{
    const before=f.hub.auto.row('root');
    f.hub.db.exec('ALTER TABLE auto_continue DROP COLUMN interrupt_at');
    f.restart();f.restart();
    expect(f.hub.auto.row('root')).toEqual(before);
    f.warnings.set('c',{reason:'slow'});
    f.hooks.stop=()=>({});
    await f.tick();await f.tick();
    expect(f.interrupts).toHaveLength(1);
    expect(f.owners()).toEqual(['a','c']);
    f.hub.db.exec('UPDATE auto_continue SET interrupt_at=interrupt_at-16000');
    delete f.hooks.stop;
    await f.tick();
    expect(f.interrupts).toEqual([f.interrupts[0],f.interrupts[0]]);
    expect(f.owners()).toEqual(['a','c']);
    await f.tick();
    expect(f.owners()).toEqual(['a','c','b']);
  }finally{f.close()}
}));

const goal={threadId:'root',objective:'finish the requested checks',tokenBudget:500,status:'active'};
function limitGoal(t,id='native'){
  t.goal={...t.goal,status:'usageLimited',tokensUsed:123};
  t.status.type='systemError';
  t.turns.push({id,status:'failed',limited:true,items:[]});
}

test('goal quota: a native turn after an idle gap continues the same chat with the remaining budget',async()=>{
  const f=setup();
  try{
    await f.start();f.finish(false);await f.tick();
    await f.rpc('thread/goal/set',goal);
    await f.tick();
    limitGoal(f.root);
    await Promise.all([f.tick(),f.tick()]);await f.tick();
    expect(f.owners()).toEqual(['a','c']);
    const {p,t}=f.sent[1];
    expect(p.cageThreadRoot).toBe('root');
    expect(p.additionalContext.sharedConversation.value).toContain(input[0].text);
    expect(p.input[0].text).toContain(goal.objective);
    expect(t.goal).toMatchObject({threadId:t.id,objective:goal.objective,status:'active',tokenBudget:377,origin:'automatic'});
    expect(f.other.turns).toEqual([]);
  }finally{f.close()}
});

fault('goal quota: reconcile lost completion only after both native reads agree, never another thread or turn',()=>temporary(async dir=>{
  const q=new QuotaEvents(dir),threadId='root',turnId='g';
  const update={method:'thread/goal/updated',params:{threadId,turnId,goal:{...goal,status:'usageLimited'}}};
  q.accepted(threadId,{id:turnId,status:'inProgress'});
  q.observe(update);q.observe(update);
  const page=async()=>({id:turnId,status:'completed'});
  const read=async()=>({id:threadId,status:{type:'idle'}});
  expect((await q.snapshot(threadId,page,async()=>({id:threadId,status:{type:'active'}}))).status).toBe('inProgress');
  expect((await q.snapshot(threadId,async()=>({id:'old',status:'completed'}),read)).status).toBe('inProgress');
  expect((await q.snapshot(threadId,page,read)).goalLimited).toBe(true);
  const reopened=new QuotaEvents(dir);
  expect(reopened.latest(threadId,await page()).goalLimited).toBe(true);
  expect(reopened.latest('other',await page()).goalLimited).toBeUndefined();
  expect(reopened.latest(threadId,{id:'other',status:'completed'}).goalLimited).toBeUndefined();
  reopened.observe({method:'thread/goal/cleared',params:{threadId}});
  expect(new QuotaEvents(dir).latest(threadId,await page()).goalLimited).toBeUndefined();
}));

rules('goal quota: only a bound terminal with remaining budget and consent can replace the writer',async()=>{
  for(const [status,terminal,bound,enabled] of matrix(
    ['usageLimited','budgetLimited','paused','complete','blocked','active',null],
    ['inProgress','interrupted','completed','failed'],[false,true],[false,true])){
    const f=setup();
    try{
      await f.start(enabled);f.finish(false);
      if(status)f.root.goal={...goal,status,tokensUsed:22};
      f.root.turns.push({id:'native',items:[],status:terminal,goalLimited:bound});
      f.root.status.type=terminal==='inProgress'?'active':'idle';
      await f.tick();await f.tick();
      const send=enabled&&bound&&status==='usageLimited'&&['completed','failed'].includes(terminal);
      expect(f.owners()).toEqual(send?['a','c']:['a']);
      expect(f.interrupts).toEqual([]);
      expect(f.other.turns).toEqual([]);
    }finally{f.close()}
  }
});

generated('goal quota: new native IDs, duplicate polls and bounded or unlimited token budgets',
  fc.tuple(fc.integer({min:0,max:5}),fc.constantFrom(null,1,122,123,124,Number.MAX_SAFE_INTEGER),
    fc.integer({min:0,max:5})),async([count,budget,polls])=>{
    const f=setup();
    try{
      await f.start();f.finish(false);
      f.root.goal={...goal,tokenBudget:budget};
      for(let i=0;i<count;i++){
        f.root.turns.push({id:'goal'+i,status:'completed',items:[]});
        await f.tick();
      }
      limitGoal(f.root);
      const turn=f.root.turns.at(-1);
      turn.status='inProgress';f.root.status.type='active';
      for(let i=0;i<polls;i++)await f.tick();
      expect(f.owners()).toEqual(['a']);
      turn.status='failed';f.root.status.type='systemError';
      await Promise.all([f.tick(),f.tick()]);await f.tick();
      const send=budget==null||budget>123;
      expect(f.owners()).toEqual(send?['a','c']:['a']);
      if(send)expect(f.sent[1].t.goal.tokenBudget).toBe(budget==null?null:budget-123);
    }finally{f.close()}
  });

fault('goal quota: opt in after stop, restart, goal change during creation or missing delivery receipt',()=>temporary(async dir=>{
  for(const phase of ['clear','pause','read','ack','attach']){
    const f=setup(dir+'/'+phase);
    try{
      await f.start(false);f.finish(false);
      f.root.goal={...goal};limitGoal(f.root);
      await f.config(true);f.restart();
      f.hooks.before=(id,m)=>{
        if(m==='thread/start'&&phase==='clear')f.root.goal=null;
        if(m==='thread/start'&&phase==='pause')f.root.goal.status='paused';
        if(phase==='read'&&m==='thread/goal/get')throw Error('lost snapshot');
        if(phase==='attach'&&m==='thread/goal/set')throw Error('worker disconnected');
      };
      if(phase==='ack')f.hooks.after=()=>{throw Error('lost receipt')};
      await f.tick();
      if(phase==='read')expect(f.owners()).toEqual(['a']);
      delete f.hooks.before;delete f.hooks.after;
      for(let i=0;i<2;i++){f.restart();await f.tick()}
      expect(f.owners()).toEqual(['clear','pause'].includes(phase)?['a']:['a','c']);
      if(f.sent[1])expect(f.sent[1].p.input[0].text).toContain(goal.objective);
      expect(f.other.turns).toEqual([]);
    }finally{f.close()}
  }
}));

// One opted-in chat. Repeated stops on later owners are covered separately.
// Six states, 36 edges and all 216 adjacent pairs, including terminal self-loops.
test('graph: native goal pause, live limit notification, terminal and late polls',async()=>{
  const states=['idle','active','paused','limited-live','sent','off'];
  await traverse('idle',states,['run','pause','limit','end','poll','off'],async(trace,report)=>{
    const f=setup();
    try{
      await f.start();f.finish(false);await f.tick();
      let state='idle';
      for(const action of trace){
        const from=state;
        if(!['sent','off'].includes(state)){
          if(action==='off'){await f.config(false);state='off'}
          else if(action==='run'&&['idle','paused'].includes(state)){
            await f.rpc('thread/goal/set',goal);state='active';
          }else if(action==='pause'&&state==='active'){
            await f.rpc('thread/goal/set',{...goal,status:'paused'});state='paused';
          }else if(action==='limit'&&state==='active'){
            limitGoal(f.root);f.root.status.type='active';
            f.root.turns.at(-1).status='inProgress';state='limited-live';
          }else if(action==='end'&&state==='limited-live'){
            f.root.status.type='systemError';f.root.turns.at(-1).status='failed';state='sent';
          }
        }
        await f.tick();
        expect(f.owners()).toEqual(state==='sent'?['a','c']:['a']);
        expect((await f.config()).status).toBe(({idle:'idle',paused:'idle',off:'off'})[state]||'watching');
        report({from,action,to:state});
      }
    }finally{f.close()}
  },{pairs:true});
},15000);

fault('goal quota: one stale page at initial read, selection or final delivery cannot strand the opted-in chat',async()=>{
  for(const lag of [1,2,3]){
    const f=setup();
    try{
      f.caps.b=usage(0);
      await f.start();f.finish(false);
      await f.rpc('thread/goal/set',goal);
      limitGoal(f.root);
      const call=f.hub.call;
      let reads=0;
      f.hub.call=(profile,method,p,...rest)=>{
        if(profile.id==='a'&&method==='host/continuation'&&++reads===lag)
          return {turn:f.root.turns[0]};
        return call(profile,method,p,...rest);
      };
      await f.tick();
      expect(f.owners()).toEqual(['a']);
      await f.tick();await f.tick();
      expect(f.owners()).toEqual(['a','c']);
    }finally{f.close()}
  }
});

test('goal quota: an empty goal-only chat carries its objective even when the activation reply was lost',async()=>{
  const f=setup();
  try{
    await f.config(true);
    const call=f.hub.call;
    f.hub.call=async(profile,method,p,...rest)=>{
      const result=await call(profile,method,p,...rest);
      if(profile.id==='a'&&method==='thread/goal/set')throw Error('lost activation reply');
      return result;
    };
    expect((await f.rpc('thread/goal/set',goal)).type).toBe('rpc/error');
    limitGoal(f.root);
    await f.tick();await f.tick();
    expect(f.owners()).toEqual(['c']);
    expect(f.sent[0].p.input[0].text).toContain(goal.objective);
    expect(f.sent[0].t.goal.tokenBudget).toBe(377);
    expect((await f.read()).cageRoot).toBe('root');
  }finally{f.close()}
});

test('goal quota: interrupting a native replacement fences a late quota failure',async()=>{
  const f=setup();
  try{
    await f.start();f.finish(false);
    await f.rpc('thread/goal/set',goal);
    f.root.turns.push({id:'next',items:[],status:'inProgress'});
    f.root.status.type='active';
    await f.tick();
    expect((await f.rpc('turn/interrupt',{threadId:'root',turnId:'next'})).type).toBe('rpc/result');
    f.root.goal.status='usageLimited';
    Object.assign(f.root.turns.at(-1),{status:'failed',limited:true});
    await f.tick();await f.tick();
    expect(f.owners()).toEqual(['a']);
    expect((await f.config()).status).toBe('idle');
  }finally{f.close()}
});

fault('supervised follow-up exhausts quota between polls, binding survives a lost probe and auto opt-out',()=>temporary(async dir=>{
  const f=setup(dir+'/switch.sqlite');
  try{
    await f.start();
    f.finish(false);
    const first=f.sent[0].turn.id;
    let monitor={root:'root',turn:first,active:true};
    const probes=[];
    f.hooks.supervision=(id,p)=>{
      if(id==='a')return monitor;
      if(p.confirmSupervisor)probes.push(p.confirmSupervisor);
    };
    await f.tick();
    expect((await f.config()).status).toBe('watching');
    const clientId='cage-supervisor-'+crypto.randomUUID();
    const next={id:'review-follow-up',status:'failed',limited:true,items:[
      {...message('check totals'),clientId},message('check totals')]};
    f.root.turns.push(next);
    f.root.status.type='systemError';
    monitor={root:'root',turn:next.id,transfer:{count:1,limit:2,history:[]}};
    f.hooks.before=(id,m,p)=>{
      if(id==='c'&&p.confirmSupervisor)throw Error('lost confirmation');
    };
    await f.tick();
    expect(f.owners()).toEqual(['a','c']);
    const {p,turn}=f.sent[1];
    expect(p.cageSupervisor).toMatchObject({limit:2,count:1,prior:[{user:input[0].text},{supervisor:'check totals'},{user:'check totals'}]});
    expect(JSON.stringify(p.cageSupervisor)).not.toContain('private reasoning');
    const history=JSON.parse(p.additionalContext.sharedConversation.value);
    expect(history.slice(-2).map(x=>x.role)).toEqual(['supervisor','user']);
    expect(JSON.stringify(history)).not.toContain(clientId);
    expect(probes).toEqual([]);
    await f.config(false);
    f.restart();
    delete f.hooks.before;
    await f.tick();await f.tick();await f.read();
    const restored=(await f.read()).turns.flatMap(t=>t.items).filter(i=>i.content?.[0]?.text==='check totals');
    expect(restored.map(i=>i.cageSource)).toEqual(['supervisor',undefined]);
    expect(probes).toEqual([{root:'root',turn:turn.id}]);
    expect(f.owners()).toEqual(['a','c']);
    expect((await f.config()).enabled).toBe(false);
    expect(f.other.turns).toEqual([]);
  }finally{f.close()}
}));

test('private handoff controls are not accepted from browser RPCs',async()=>{
  const f=setup();
  try{
    for(const [method,extra] of [['turn/start',{cageSupervisor:{}}],['turn/interrupt',{cageAutoStop:true}],
      ['host/continuation',{confirmSupervisor:{root:'root',turn:'test'}}],
      ['host/cagePlugins',{id:'cage.supervisor',prior:[]}]]){
      expect((await f.rpc(method,{threadId:'root',...extra})).type).toBe('rpc/error');
    }
    expect(f.sent).toEqual([]);expect(f.interrupts).toEqual([]);
  }finally{f.close()}
});

test('automatic computer handoff follows two committed turns without transferring prior frames or typed data',async()=>{
  const {ComputerHub}=await import('../computer.js');
  const f=setup(),h=f.hub.computer=new ComputerHub(':memory:',{valid:(owner,id)=>!f.hub.successor(id)});
  const {id,credential}=h.agent(h.ui({action:'pair'}).code,{action:'pair',name:'Test'});
  const {connection}=h.agent(credential,{action:'connect'});
  const agent=p=>h.agent(credential,{connection,...p});
  const {ticket}=h.ui({action:'prepare',owner:'a',id,revision:0});
  h.worker('a',{action:'bind',threadId:'root',ticket});
  const openings=[];
  f.hooks.before=(owner,method,p)=>{if(method==='thread/start')openings.push([owner,p.cageComputerTransfer])};
  const observe=(row,callId)=>h.worker(row.id,{action:'tool',threadId:row.t.id,turnId:row.turn.id,
    callId,tool:'cage_computer_observe',arguments:{}});
  try{
    await f.start();
    let first;
    for(const [i,owner] of ['a','c','b'].entries()){
      const row=f.sent.at(-1);
      expect(row.id).toBe(owner);
      expect(JSON.stringify(row.p)).not.toContain('private-fixture');
      expect(JSON.stringify(row.p)).not.toContain('data:image/');
      const request=observe(row,'read'+i);
      const {session,generation,job}=agent({action:'poll'});
      first??=session;
      expect(session).toBe(first);
      expect(generation).toBe(i+1);
      expect(job.kind).toBe('observe');
      const proof={session,generation,job:job.id};
      agent({action:'claim',...proof});
      const image='data:image/jpeg;base64,/9j/AAAA';
      agent({action:'result',...proof,image,ok:true});
      expect((await request).success).toBe(true);
      row.turn.items.push({type:'dynamicToolCall',tool:'cage_computer_type',arguments:{text:'private-fixture'},contentItems:[{type:'inputImage',imageUrl:image}]});
      h.worker(owner,{action:'end',threadId:row.t.id,turnId:row.turn.id,failed:i<2});
      f.finish(i<2);
      await f.tick();
      expect((await observe(row,'late')).success).toBe(false);
    }
    expect(openings).toEqual([['c',true],['b',true]]);
    expect(agent({action:'poll'}).session).toBe(null);
    expect(f.other.turns).toEqual([]);
  }finally{h.reset();h.db.close();f.close()}
});
