import {test,expect} from 'bun:test';
import {TurnQueue} from '../turn-queue.js';
test('queue is scoped to the observed turn and advances once',async()=>{
  const calls=[];
  const q=new TurnQueue(async p=>{calls.push(p);return {turn:{id:'b'}}},()=>{});
  const threadId='one';
  q.started({threadId,turn:{id:'a'}});
  for(const text of ['first','second'])q.change({action:'add',threadId,turnId:'a',input:[{type:'text',text}]});
  const done={threadId,turn:{id:'a',status:'completed'}};
  await q.completed({...done,threadId:'two'});
  expect(calls).toHaveLength(0);
  await Promise.all([q.completed(done),q.completed(done)]);
  expect(calls.map(c=>c.input[0].text)).toEqual(['first']);
  await q.completed({threadId,turn:{id:'b',status:'interrupted'}});
  expect(q.list(threadId).error).toBeTruthy();
  expect(q.list(threadId).items[0].text).toBe('second');
});

test('remove the pending row before the start RPC returns and ignore a timeout after acceptance',async()=>{
  const updates=[],calls=[];
  let reject;
  const q=new TurnQueue(p=>{calls.push(p);return new Promise((_,fail)=>{reject=fail})},s=>updates.push(s));
  const threadId='one';
  q.started({threadId,turn:{id:'a'}});
  const add=()=>q.change({action:'add',threadId,turnId:'a',input:[{type:'text',text:'same'}]});
  const first=add().items[0], both=add();
  const starting=q.completed({threadId,turn:{id:'a',status:'completed'}});
  expect(updates.at(-1).revision).toBeGreaterThan(both.revision);
  expect(updates.at(-1).items).toEqual([both.items[1]]);
  expect(calls[0].clientUserMessageId).toBe(first.id);
  q.started({threadId,turn:{id:'b'}});
  q.accepted({threadId,turnId:'b',item:{type:'userMessage',clientId:first.id}});
  reject(Error('timeout'));
  await starting;
  expect(q.list(threadId).error).toBeFalsy();
  expect(q.list(threadId).items).toEqual([both.items[1]]);
});

test('restore an unconfirmed start failure, reconcile late receipt only by exact ID',async()=>{
  const q=new TurnQueue(async()=>{throw Error('timeout')},()=>{});
  const threadId='one';
  q.started({threadId,turn:{id:'a'}});
  const {items}=q.change({threadId,turnId:'a',action:'add',input:[{type:'text',text:'hello'}]});
  await q.completed({threadId,turn:{id:'a',status:'completed'}});
  const failed=q.list(threadId);
  expect(failed.items).toEqual(items);
  expect(failed.error).toBe('timeout');
  const ack=clientId=>q.accepted({threadId,turnId:'b',item:{type:'userMessage',clientId}});
  ack('other');
  expect(q.list(threadId)).toEqual(failed);
  ack(items[0].id);
  expect(q.list(threadId).items).toEqual([]);
  expect(q.list(threadId).revision).toBeGreaterThan(failed.revision);
});

test('a failed retry retains the last queued message for another attempt',async()=>{
  const q=new TurnQueue(async()=>{throw Error('not started')},()=>{});
  const threadId='one';
  q.started({threadId,turn:{id:'a'}});
  const {items}=q.change({threadId,turnId:'a',action:'add',input:[{type:'text',text:'hello'}]});
  await q.completed({threadId,turn:{id:'a',status:'interrupted'}});
  const sending=q.change({threadId,action:'retry',id:items[0].id});
  expect(sending.items).toEqual([]);
  await Promise.resolve();
  expect(q.list(threadId).items).toEqual(items);
  expect(q.list(threadId).error).toBe('not started');
});

test('background status is scoped and contains no message text',async()=>{
  const a=new TurnQueue(()=>{},()=>{}), b=new TurnQueue(()=>{},()=>{});
  a.started({threadId:'private',turn:{id:'first'}});
  expect(a.activity().running).toBe(1);
  expect(b.activity().running).toBe(0);
  await a.completed({threadId:'private',turn:{id:'first',status:'completed'}});
  expect(a.activity()).toEqual({running:0,lastFinished:{id:'first',status:'completed'}});
  a.started({threadId:'private',turn:{id:'second'}});
  a.disconnected();
  expect(a.hasWork()).toBe(false);
});

import {mkdtempSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
test('durable queue restores order and in-flight items paused, drops acknowledged messages',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'cage-queue-'));
  try{
    const file=join(dir,'jobs.json'),threadId='t',turnId='a';
    let resolve;
    const calls=[];
    const load=()=>new TurnQueue(p=>{calls.push(p);return new Promise(done=>resolve=done)},()=>{},file);
    const q=load();
    q.started({threadId,turn:{id:turnId}});
    const add=text=>q.change({action:'add',threadId,turnId,input:[{type:'text',text}],settings:{model:'m'}});
    add('one');
    const {items:[one,two]}=add('two');
    q.change({threadId,action:'up',id:two.id});
    q.change({threadId,action:'edit',id:two.id,text:'changed'});
    expect(statSync(file).mode&0o777).toBe(0o600);
    expect(load().list(threadId).items).toEqual([{...two,text:'changed'},one]);
    const started=q.completed({threadId,turn:{id:turnId,status:'completed'}});
    const afterCrash=load().list(threadId);
    expect(afterCrash.error).toBeTruthy();
    expect(afterCrash.items[0].id).toBe(two.id);
    expect(calls).toHaveLength(1);
    q.accepted({threadId,turnId:'next',item:{type:'userMessage',clientId:two.id}});
    resolve({turn:{id:'next'}});await started;
    const restored=load();
    expect(restored.list(threadId).items).toEqual([one]);
    restored.change({threadId,id:one.id,action:'remove'});
    expect(load().hasWork()).toBe(false);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

import {Attention} from '../attention.js';
test('pending requests are scoped to the active thread and clear on resolution or completion',()=>{
  const state=new Attention();
  const request=(id,method,threadId)=>state.observe({id,method,params:{threadId,turnId:'t',text:'private details'}});
  request(1,'item/tool/requestUserInput','a');
  request(2,'item/commandExecution/requestApproval','b');
  request(3,'unsupported','a');
  expect(JSON.stringify(state.snapshot(null))).not.toContain('private details');
  expect(state.snapshot('a').requests.map(r=>r.id)).toEqual([1,3]);
  expect(state.snapshot('a').waiting).toEqual([{threadId:'b',kind:'approval'}]);
  state.observe({method:'serverRequest/resolved',params:{requestId:1}});
  expect(state.snapshot('a').requests.map(r=>r.id)).toEqual([3]);
  state.observe({method:'serverRequest/resolved',params:{requestId:3}});
  expect(state.snapshot('a').requests).toEqual([]);
  state.observe({method:'turn/completed',params:{threadId:'b',turn:{id:'t',status:'completed',items:['private']}}});
  expect(state.snapshot(null)).toEqual({requests:[],waiting:[],finished:[{threadId:'b',turnId:'t',status:'completed'}]});
  state.observe({method:'turn/started',params:{threadId:'b'}});
  expect(state.snapshot(null).finished).toEqual([]);
});

test('station activity includes jobs outside the recent page and drops late replies',async()=>{
  const q=new TurnQueue(()=>{},()=>{});
  for(const threadId of ['active','missing','failed','late'])q.started({threadId,turn:{id:threadId}});
  const rows=Array.from({length:50},(_,i)=>({id:i?String(i):'active',status:{type:'active'}}));
  const gate=Promise.withResolvers();
  const pending=q.includeRunning(rows,async(method,{threadId,includeTurns})=>{
    if(threadId==='failed')throw Error('offline');
    if(threadId==='late')await gate.promise;
    return {thread:{name:method+String(includeTurns),turns:['private']}};
  });
  await q.completed({threadId:'late',turn:{id:'late',status:'completed'}});
  gate.resolve();
  await pending;
  expect(rows.slice(50).map(t=>t.id)).toEqual(['missing','failed']);
  expect(rows[50].name).toBe('thread/readfalse');
  expect(rows[50].turns).toBeUndefined();
});

test('child completions resolve their requests without reporting a finished user task',async()=>{
  const spawn={parent_thread_id:'main',depth:1};
  for(const evidence of [
    {method:'thread/started',params:{thread:{id:'child',parentThreadId:'main'}}},
    ...['subAgent','subagent'].map(key=>({method:'thread/started',params:{
      thread:{id:'child',source:{[key]:{thread_spawn:spawn}}}}})),
    {method:'thread/started',params:{thread:{id:'main',turns:[{items:[
      {type:'subAgentActivity',kind:'started',agentThreadId:'child'}
    ]}]}}},
    {method:'item/started',params:{threadId:'main',item:{
      type:'collabAgentToolCall',tool:'spawnAgent',receiverThreadIds:['child']}}},
    {method:'item/completed',params:{threadId:'main',item:{
      type:'subAgentActivity',kind:'started',agentThreadId:'child'}}},
  ]){
    const a=new Attention(),q=new TurnQueue(()=>{throw Error('unexpected send')},()=>{});
    const start=(threadId,id)=>{
      const params={threadId,turn:{id}};
      a.observe({method:'turn/started',params});
      q.started(params);
    };
    const end=async(threadId,id)=>{
      const params={threadId,turn:{id,status:'completed'}};
      const announce=a.observe({method:'turn/completed',params});
      await q.completed({...params,cageSilentCompletion:!announce});
      return announce;
    };
    start('main','root');
    start('child','leaf');
    a.observe(evidence);
    a.observe({method:'item/completed',params:{threadId:'child',item:{
      type:'collabAgentToolCall',tool:'sendMessage',receiverThreadIds:['main']}}});
    for(const [id,threadId,turnId] of [[1,'main','root'],[2,'child','leaf']]){
      a.observe({id,method:'item/commandExecution/requestApproval',params:{threadId,turnId}});
    }
    expect(a.snapshot().waiting).toHaveLength(2);
    expect(await end('child','leaf')).toBe(false);
    expect(a.snapshot().finished).toEqual([]);
    expect(a.snapshot().waiting).toEqual([{threadId:'main',kind:'approval'}]);
    expect(q.activity()).toEqual({running:1,lastFinished:null});
    expect(await end('main','root')).toBe(true);
    expect(await end('main','root')).toBe(false);
    expect(a.snapshot().finished).toEqual([{threadId:'main',turnId:'root',status:'completed'}]);
    expect(q.activity()).toEqual({running:0,lastFinished:{id:'root',status:'completed'}});
    expect(a.snapshot().waiting).toEqual([]);
  }
});

test('masking reconnect leaves a paused follow-up intact and never auto-retries',async()=>{
  let sent=0;
  const q=new TurnQueue(async()=>{sent++;throw Error('paused')},()=>{});
  const threadId='fictional';
  q.started({threadId,turn:{id:'initial'}});
  q.change({action:'add',threadId,turnId:'initial',input:[{type:'text',text:'retain'}]});
  expect(q.hasWork(true)).toBe(true);
  await q.completed({threadId,turn:{id:'initial',status:'completed'}});
  expect(q.hasWork()).toBe(true);
  expect(q.hasWork(true)).toBe(false);
  q.disconnected();
  expect(q.list(threadId).items[0].text).toBe('retain');
  expect(sent).toBe(1);
});
