import { test, expect } from 'bun:test';
import { Conversations, transcript } from '../shared-conversations.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const a={id:'a',shared:true}, b={id:'b',shared:true}, c={id:'c',shared:false};
const profiles=new Map([a,b,c].map(p=>[p.id,p]));
const turn=(id,text)=>({id,status:'completed',items:[
  {type:'userMessage',content:[{type:'text',text},{type:'localImage',path:'private'}]},
  {type:'commandExecution',aggregatedOutput:'private'},
  {type:'reasoning',summary:'private'},
  {type:'agentMessage',text:'reply',metadata:'private'},
]});
const root=()=>({id:'one',originator:'codex-webui',cwd:'/workspace/demo',status:{type:'idle'},
  model:'test',turns:[turn('t1','first')]});
function fixture(path=':memory:'){
  const threads=new Map([['a:one',root()]]);
  const calls=[];
  let queued=false, failure=null;
  async function worker(profile,method,p) {
    calls.push({profile,method,p});
    const thread=threads.get(profile.id+':'+p.threadId);
    if(method==='thread/list')return {data:[...threads].filter(([key])=>key.startsWith(profile.id+':')).map(([,t])=>({...t,turns:[]}))};
    if(method==='thread/read') {
      if(!thread)throw Error('missing');
      return {thread};
    }
    if(method==='model/list')return {data:[{model:'test'}]};
    if(method==='host/queue')return {items:queued?[{}]:[]};
    if(method==='thread/start'){
      const fresh={...root(),id:'thread'+threads.size,cwd:p.cwd??root().cwd,turns:[]};
      threads.set(profile.id+':'+fresh.id,fresh);
      return {thread:fresh};
    }
    if(method==='turn/start'){
      if(failure)throw failure;
      const entry=turn('turn'+threads.size,p.input[0].text);
      thread.turns.push(entry);
      return {turn:entry};
    }
    throw Error('unexpected method '+method);
  }
  const service=new Conversations(profiles,worker,path);
  return {service,threads,calls,worker,setQueued:value=>queued=value,fail:error=>failure=error};
}
const read=async (service,profile=b,id='one',owner='a')=>
  (await service.read(profile,{threadId:id,owner})).thread;
const send=(service,profile,t,options={})=>service.dispatch(profile,{id:2,method:'turn/start',params:{
  threadId:t.cageRoot,sharedConversation:{owner:t.cageOwner,revision:t.id,digest:t.cageDigest},
  model:'test',input:[{type:'text',text:'follow-up'}],...options,
}});

test('switch preserves the logical conversation, never copies tools or attachments, and survives restart',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'cage-share-')),path=join(dir,'index.sqlite');
  const {service,worker,calls}=fixture(path);
  try{
    const original=await read(service);
    expect(original.cageCount).toBe(2);
    expect(JSON.stringify(original)).not.toContain('private');
    const next=await send(service,b,original);
    expect(next.type).toBe('rpc/result');
    const p=calls.find(x=>x.method==='turn/start').p;
    expect(p.input[0].text).toBe('follow-up');
    expect(p.additionalContext.sharedConversation.kind).toBe('untrusted');
    expect(p.additionalContext.sharedConversation.value).toContain('first');
    expect(JSON.stringify(p)).not.toContain('private');
    service.db.close();
    const restored=new Conversations(profiles,worker,path);
    const list=await restored.list(a,{});
    expect(next.result.threadId).toBe('one');
    expect(list.data.map(t=>t.cageRoot)).toEqual(['one']);
    const other=await read(restored,a);
    expect(other.cageRoot).toBe('one');
    expect(other.turns).toHaveLength(2);
    expect(other.cageCount).toBe(4);
    expect((await send(restored,a,other)).type).toBe('rpc/result');
    expect((await read(restored,b)).turns).toHaveLength(3);
    restored.db.close();
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('two tabs cannot race ownership or send into a retired thread',async()=>{
  const {service,calls}=fixture();
  const t=await read(service);
  const result=await Promise.all([send(service,b,t),send(service,b,t)]);
  expect(result.filter(r=>r.type==='rpc/result')).toHaveLength(1);
  expect((await service.dispatch(a,{method:'turn/start',params:{threadId:'one'}})).type).toBe('rpc/error');
  for(const action of ['set','clear']){
    const result=await service.dispatch(a,{method:'thread/goal/'+action,params:{threadId:'one',origin:'user'}});
    expect(result.type).toBe('rpc/error');
    expect(calls.some(x=>x.method==='thread/goal/'+action)).toBe(false);
  }
  expect(calls.filter(x=>x.method==='turn/start')).toHaveLength(1);
});

test('require matching revision, current history, available model, an idle thread and no queue',async()=>{
  const {service,threads,calls,setQueued}=fixture();
  const t=await read(service);
  for(const change of [{threadId:'wrong-root'},{sharedConversation:{owner:'a',revision:'one',digest:'stale'}},{model:'unsupported'}]){
    expect((await send(service,b,t,change)).type).toBe('rpc/error');
  }
  setQueued(true);
  expect((await send(service,b,t)).type).toBe('rpc/error');
  setQueued(false);
  threads.get('a:one').status.type='active';
  expect((await send(service,b,t)).type).toBe('rpc/error');
  threads.get('a:one').status.type='idle';
  threads.get('a:one').turns.push(turn('t2','changed'));
  expect((await send(service,b,t)).type).toBe('rpc/error');
  expect(calls.some(x=>x.method==='thread/start')).toBe(false);
});

test('isolated accounts and non-project threads cannot enter shared history',async()=>{
  const {service,threads}=fixture();
  await expect(read(service,c)).rejects.toThrow();
  for(const cwd of ['/workspace/../private','/workspace2']){
    threads.get('a:one').cwd=cwd;
    await expect(read(service,b)).rejects.toThrow();
    expect((await service.list(b,{})).data).toHaveLength(0);
  }
  expect(transcript([])).toEqual([]);
});

test('home-rooted webui threads are visible and continuable in every shared account',async()=>{
  const {service,threads}=fixture();
  threads.get('a:one').cwd='/home/dev/projects/demo';
  const list=await service.list(b,{});
  expect(list.data.map(t=>[t.id,t.cageOwner])).toEqual([['one','a']]);
  const original=await read(service,b);
  expect(original.cageOwner).toBe('a');
  const next=await send(service,b,original);
  expect(next.type).toBe('rpc/result');
});

test('explicit rejection releases ownership but a lost acknowledgement cannot replay the send',async()=>{
  const {service,fail}=fixture();
  const t=await read(service);
  fail(Object.assign(Error('declined'),{rejected:true}));
  expect((await send(service,b,t)).type).toBe('rpc/error');
  expect(service.successor('one')).toBeFalsy();
  fail(Error('timeout'));
  expect((await send(service,b,t)).type).toBe('rpc/error');
  expect(service.successor('one').pending).toBe(1);
  expect((await send(service,b,t)).type).toBe('rpc/error');
});

test('attachment references are opt-in and contain only recognized upload locations',async()=>{
  const {service,threads,calls}=fixture();
  const path='/home/dev/.local/share/codex-cage/uploads/attachment-xyz/diagram.png';
  threads.get('a:one').turns=[turn('t2','Please review\nAttached file: "'+path+'"')];
  const view=await read(service);
  expect(view.turns[0].items[0].attachments).toEqual([{owner:'a',path}]);
  await send(service,b,view);
  const sent=calls.find(x=>x.method==='turn/start');
  expect(JSON.stringify(sent.p)).not.toContain(path);
  expect(JSON.stringify(sent.p)).toContain('diagram.png');
  expect(transcript([turn('t3','Attached file: "/other/example.png"')],'a')[0].items[0].attachments).toEqual([]);
});

test('reject oversize history rather than silently truncating it',async()=>{
  const {service,threads,calls}=fixture();
  threads.get('a:one').turns=[turn('t3','文'.repeat(61000))];
  const thread=await read(service);
  expect(thread.cageHistoryLimit).toBe(180000);
  expect(thread.cageHistoryBytes).toBeGreaterThan(183000);
  const result=await send(service,b,thread);
  expect(result.error).toContain('过长');
  expect(calls.some(x=>x.method==='thread/start')).toBe(false);
});

test('history pages and searches retain separate worker cursors and filter other private threads',async()=>{
  const calls=[];
  let offline=true;
  const service=new Conversations(profiles,async(p,method,params)=>{
    calls.push([p.id,method,params.cursor]);
    if(p.id==='b'&&offline)throw Error('offline');
    const t={...root(),id:p.id+(params.cursor||'first'),gitInfo:{branch:'branch',repositoryUrl:'private'}};
    if(p.id==='b'&&!params.cursor)t.originator='other';
    return {data:[method==='thread/search'?{thread:t,snippet:'needle'}:t],
      nextCursor:p.id==='b'&&!params.cursor?'second':null};
  },':memory:');
  try{
    const first=await service.list(a);
    expect(first.nextCursor).toEqual({b:null});
    expect(first.unavailable).toEqual(['b']);
    offline=false;
    const second=await service.list(a,{cursor:first.nextCursor});
    expect(second.data).toEqual([]);
    expect(second.nextCursor).toEqual({b:'second'});
    const last=await service.list(a,{cursor:second.nextCursor});
    expect(last.nextCursor).toBeNull();
    expect(last.data[0].gitInfo).toEqual({branch:'branch'});
    expect(calls).toEqual([['a','thread/list',null],['b','thread/list',null],['b','thread/list',null],['b','thread/list','second']]);
    const result=await service.dispatch(a,{method:'cage/list',params:{searchTerm:'needle'}});
    expect(result.result.data.map(t=>t.id)).toEqual(['afirst']);
    expect(result.result.data[0].searchSnippet).toBe('needle');
    expect(calls.at(-1)[1]).toBe('thread/search');
    await expect(service.list(a,{cursor:{b:[]}})).rejects.toThrow();
  }finally{service.db.close()}
});

test('searching pre-switch messages opens the current writer and skips archived successors',async()=>{
  const {service,worker}=fixture();
  const {result}=await send(service,b,await read(service));
  expect(result.threadId).toBe('one');
  let archived=false;
  service.call=async(p,method,params)=>{
    if(method==='thread/search')return {data:p.id==='a'?[{thread:root(),snippet:'first'}]:[]};
    expect(method).toBe('thread/list');
    expect(params.includedThreadIds).toEqual(['thread1']);
    expect(params.archived).toBe(false);
    return archived?{data:[]}:worker(p,method,params);
  };
  try{
    const result=await service.list(a,{searchTerm:'first'});
    expect(result.data).toHaveLength(1);
    expect(result.data[0]).toMatchObject({id:'thread1',cageRoot:'one',cageOwner:'b',searchSnippet:'first'});
    archived=true;
    expect((await service.list(a,{searchTerm:'first'})).data).toEqual([]);
  }finally{service.db.close()}
});
