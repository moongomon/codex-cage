import { test, expect } from 'bun:test';
import { Conversations, transcript } from '../shared-conversations.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const a={id:'a',shared:true}, b={id:'b',shared:true}, c={id:'c',shared:false};
const profiles=new Map([a,b,c].map(p=>[p.id,p]));
const turn=(id,text)=>({id,status:'completed',items:[
  {type:'userMessage',content:[{type:'text',text},{type:'localImage',path:'private'}]},
  {type:'commandExecution',aggregatedOutput:'command output'},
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
    if(method==='host/thread/project'){
      thread.cagePreviousCwd=thread.cwd;thread.cwd=p.cwd;return {cwd:thread.cwd};
    }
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

test('switch preserves the logical conversation, excludes hidden metadata, and survives restart',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'cage-share-')),path=join(dir,'index.sqlite');
  const {service,worker,calls}=fixture(path);
  try{
    const original=await read(service);
    expect(original.cageCount).toBe(2);
    expect(JSON.stringify(original)).not.toContain('private');
    const next=await send(service,b,original);
    expect(next.type).toBe('rpc/result');
    expect(calls.find(x=>x.method==='thread/start').p.dynamicTools.map(t=>t.name)).toEqual(['history_info','history_search','history_read','history_around']);
    const p=calls.find(x=>x.method==='turn/start').p;
    expect(p.cageThreadRoot).toBe('one');
    expect(p.input[0].text).toBe('follow-up');
    expect(p.additionalContext.sharedConversation.kind).toBe('untrusted');
    expect(p.additionalContext.sharedConversation.value).toContain('first');
    expect(p.additionalContext.sharedConversation.value).not.toContain('history_notice');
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

test('a thread left in systemError by an exhausted account is continuable, not busy',async()=>{
  const {service,threads,calls}=fixture();
  const t=await read(service);
  threads.get('a:one').status.type='systemError';
  const next=await send(service,b,t);
  expect(next.type).toBe('rpc/result');
  expect(calls.some(x=>x.method==='thread/start')).toBe(true);
});

test('isolated accounts and non-project threads cannot enter shared history',async()=>{
  const {service,threads}=fixture();
  await expect(read(service,c)).rejects.toThrow(/未启用共享/);
  for(const cwd of ['/workspace/../private','/workspace2']){
    threads.get('a:one').cwd=cwd;
    await expect(read(service,b)).rejects.toThrow(/不在共享工作区/);
    expect((await service.list(b,{})).data).toHaveLength(0);
  }
  expect(transcript([])).toEqual([]);
});

test('home-rooted webui threads are visible and continuable in every shared account',async()=>{
  const {service,threads}=fixture();
  threads.get('a:one').cwd='/home/dev/projects/demo';
  const list=await service.list(b,{});
  expect(list.data.map(t=>[t.id,t.cageOwner])).toEqual([['one','a']]);
  expect(list.data[0].cageShared).toBe(true);
  expect((await service.list(a,{})).data.find(t=>t.id==='one').cageShared).toBe(true);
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
  expect((await service.list(a,{})).data.find(row=>row.cageRoot==='one')).toMatchObject({cageOwner:'b',cageLastWriter:'a'});
  expect((await send(service,b,t)).type).toBe('rpc/error');
});

test('missing uploads block handoff before creating a thread',async()=>{
  const {service,threads,calls}=fixture();
  const path='/home/dev/.local/share/codex-cage/uploads/attachment-xyz/diagram.png';
  threads.get('a:one').turns=[turn('t2','Please review\nAttached file: "'+path+'"')];
  const view=await read(service);
  expect(view.turns[0].items[0].attachments).toEqual([{owner:'a',path}]);
  const result=await send(service,b,view);
  expect(result.type).toBe('rpc/error');
  expect(JSON.stringify(result)).toContain('diagram.png');
  expect(calls.some(x=>x.method==='thread/start')).toBe(false);
  expect(transcript([turn('t3','Attached file: "/other/example.png"')],'a')[0].items[0].attachments).toEqual([]);
});

test('bound shared context while retaining the complete transcript',async()=>{
  const {service,threads,calls}=fixture();
  threads.get('a:one').turns=[turn('t3','文'.repeat(61000))];
  const thread=await read(service);
  expect(thread.cageHistoryLimit).toBe(180000);
  expect(thread.cageHistoryBytes).toBeGreaterThan(183000);
  const result=await send(service,b,thread);
  expect(result.type).toBe('rpc/result');
  const value=calls.find(x=>x.method==='turn/start').p.additionalContext.sharedConversation.value;
  expect(Buffer.byteLength(value)).toBeLessThanOrEqual(180000);
  expect(JSON.parse(value)[0].type).toBe('history_notice');
  expect(JSON.parse(value)[1].text).toStartWith('[早期内容已省略] 文');
  expect(JSON.parse(value).at(-1).text).toBe('reply');
  expect((await read(service,b,'thread1','b')).turns[0].items[0].content[0].text).toBe('文'.repeat(61000));
});

test('check omitted history for changes and preserve escaped Unicode in a large last reply',async()=>{
  const {service,threads,calls}=fixture();
  const last=turn('last','question');
  last.items.at(-1).text='😀"\n'.repeat(30000);
  threads.get('a:one').turns.push(last);
  const old=await read(service);
  threads.get('a:one').turns[0]=turn('t1','changed');
  expect((await send(service,b,old)).type).toBe('rpc/error');
  expect((await send(service,b,await read(service))).type).toBe('rpc/result');
  const value=calls.find(x=>x.method==='turn/start').p.additionalContext.sharedConversation.value;
  expect(Buffer.byteLength(value)).toBeLessThanOrEqual(180000);
  const [notice,...messages]=JSON.parse(value);
  expect(notice.type).toBe('history_notice');
  expect(messages).toHaveLength(1);
  expect(messages[0].role).toBe('assistant');
  expect(messages[0].text).toEndWith('😀"\n');
  expect(Array.from(messages[0].text).some(c=>/^[\uD800-\uDFFF]$/.test(c))).toBe(false);
});

test('include recovery guidance when a complete last message exactly fills the remaining budget',async()=>{
  const {service,threads,calls}=fixture();
  const last=turn('last','omitted question');
  threads.get('a:one').turns=[last];
  last.items.at(-1).text='x'.repeat(180000);
  const deliver=async()=>{
    const result=await send(service,b,await read(service));
    expect(result.type).toBe('rpc/result');
    return calls.find(x=>x.method==='turn/start').p.additionalContext.sharedConversation.value;
  };
  const [notice]=JSON.parse(await deliver());
  const reply={role:'assistant',text:''};
  reply.text='x'.repeat(180000-Buffer.byteLength(JSON.stringify([notice,reply])));
  const next=fixture();
  next.threads.get('a:one').turns=[turn('first','earlier'.repeat(100)),turn('last','omitted question')];
  next.threads.get('a:one').turns.at(-1).items.at(-1).text=reply.text;
  await send(next.service,b,await read(next.service));
  const value=next.calls.find(x=>x.method==='turn/start').p.additionalContext.sharedConversation.value;
  expect(Buffer.byteLength(value)).toBe(180000);
  expect(JSON.parse(value)).toEqual([notice,reply]);
  expect(notice.text).toContain('Git');
  expect(notice.text).toContain('Load earlier messages');
  for(const name of ['history_info','history_search','history_read','history_around'])expect(notice.text).toContain(name);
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
    await expect(service.list(a,{cursor:{b:[]}})).rejects.toThrow(/分页参数无效/);
  }finally{service.db.close()}
});

test('the first shared list exposes only authorized summaries while one worker is still pending',async()=>{
  for(const fast of [a,b]){
    const slow=fast===a?b:a,gate=Promise.withResolvers(),seen=Promise.withResolvers();
    const calls=[],parts=[];
    const row=owner=>({...root(),id:owner.id,name:'标题 '+owner.id,updatedAt:owner===slow?3:1,
      gitInfo:{branch:'feature',repositoryUrl:'restricted'},path:'restricted'});
    const service=new Conversations(profiles,async(owner,method,params)=>{
      calls.push([owner.id,method,params.listKey,params.searchKey]);
      if(owner===slow)await gate.promise;
      return {data:[row(owner),...(owner===b?[{...row(owner),cwd:'/private',id:'hidden'}]:[])],nextCursor:owner.id};
    },':memory:');
    const listKey=crypto.randomUUID();
    const run=service.dispatch(a,{id:8,method:'cage/list',params:{listKey}},part=>{
      parts.push(part);seen.resolve(part);
    });
    try{
      const first=await seen.promise;
      expect(first.requestId).toBe(listKey);
      expect(first.data.map(t=>t.id)).toEqual([fast.id]);
      expect(first.data[0]).toMatchObject({name:'标题 '+fast.id,cageOwner:fast.id,cageShared:true,gitInfo:{branch:'feature'}});
      expect(JSON.stringify(first)).not.toMatch(/restricted|private|hidden|turns/);
      gate.resolve();
      const final=await run;
      expect(final.type).toBe('rpc/result');
      expect(final.result.data.map(t=>t.id)).toEqual([slow.id,fast.id]);
      expect(final.result.nextCursor).toEqual({a:'a',b:'b'});
      expect(calls).toEqual([['a','thread/list',undefined,undefined],['b','thread/list',undefined,undefined]]);
      expect(parts).toHaveLength(1);
      expect(service.searches.size).toBe(0);
    }finally{gate.resolve();await run;service.db.close()}
  }
});

test('initial batches reject mixed pagination or search and never duplicate a fast complete list',async()=>{
  const {service,calls}=fixture(),parts=[],listKey=crypto.randomUUID();
  const run=(params,profile=a)=>service.dispatch(profile,{method:'cage/list',params},p=>parts.push(p));
  try{
    for(const params of [{listKey:1},{listKey:'X'.repeat(40)},{listKey,archived:true},{listKey,cursor:{b:null}},
      {listKey,searchTerm:'x'},{listKey,searchTerm:'x',searchKey:crypto.randomUUID()}]){
      expect((await run(params)).type).toBe('rpc/error');
    }
    expect((await run({listKey},c)).type).toBe('rpc/error');
    expect(calls).toHaveLength(0);
    expect(await run({listKey})).toEqual(await run({}));
    await Bun.sleep(30);
    expect(parts).toHaveLength(0);
    expect(service.searches.size).toBe(0);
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

test('handoff retains activity across two switches and offline history searches',async()=>{
  const {service,threads,calls}=fixture();
  const items=threads.get('a:one').turns[0].items;
  Object.assign(items[1],{command:'bun test',aggregatedOutput:'tests passed',exitCode:0});
  items.splice(2,0,{type:'fileChange',changes:[{path:'main.js',diff:'+action',metadata:'private'}]},
    {type:'mcpToolCall',tool:'lookup',arguments:{query:'test query'},result:{content:[{type:'text',text:'lookup result'}]}},{type:'webSearch',query:'docs'});
  const view=async(profile,threadId,owner)=>(await service.read(profile,{threadId,owner,includeActivity:true})).thread;
  const first=await view(b,'one','a');
  expect(first.turns[0].items.map(x=>x.type)).toEqual(['userMessage','commandExecution','fileChange','mcpToolCall','webSearch','agentMessage']);
  expect(JSON.stringify(first)).not.toContain('private');
  expect(first.cageDigest).toBe((await read(service)).cageDigest);
  await send(service,b,first);
  const second=await view(a,'one','a');
  expect(second.turns[0].items[1].aggregatedOutput).toBe('tests passed');
  await send(service,a,second);
  const third=await view(a,'one','a');
  expect(third.turns).toHaveLength(3);
  expect(third.cagePriorTurns).toBe(2);
  expect(third.turns[0].items[1].command).toBe('bun test');
  expect(third.turns[1].items[1].type).toBe('commandExecution');
  expect(third.turns[2].items[1].sharedHistory).toBeUndefined();
  expect(JSON.stringify(service.previous(third.id))).toContain('tests passed');
  expect(JSON.stringify(calls.filter(x=>x.method==='turn/start'))).toContain('tests passed');
  expect(JSON.stringify(service.historyQuery(a,third.id,'history_read',{}))).toContain('tests passed');
  const history=JSON.stringify(service.historyQuery(a,third.id,'history_read',{}));
  for(const value of ['lookup result','test query','+action','docs'])expect(history).toContain(value);
  expect(history).not.toContain('private');
  threads.delete('a:one');
  const fallback=await view(a,'one','a');
  expect(fallback.cageActivityMissing).toBe(true);
  expect(fallback.cagePriorTurns).toBe(2);
  expect(fallback.turns[0].items.map(x=>x.type)).toEqual(['userMessage','commandExecution','fileChange','mcpToolCall','webSearch','agentMessage']);
  expect(fallback.turns[1].items[1].type).toBe('commandExecution');
});

test('shared activity projection limits details and never renders arbitrary tool payloads',async()=>{
  const {service,threads}=fixture();
  const items=threads.get('a:one').turns[0].items;
  Object.assign(items[1],{command:'run check',aggregatedOutput:'x'.repeat(38000)+'private',exitCode:1,status:'failed'});
  items.push({type:'functionCallOutput',name:'check',output:'private'},
    {type:'imageView',path:'private'},{type:'imageGeneration',savedPath:'private'},
    {type:'subAgentActivity',kind:'interacted',agentThreadId:'private'},
    {type:'agentMessage',text:'选项',questions:[{title:'选择',options:['A','B'],metadata:'private'}]});
  const response=await service.dispatch(b,{id:3,method:'cage/read',params:{owner:'a',threadId:'one',includeActivity:true}});
  const view=response.result.thread;
  expect(view.turns[0].items[1].aggregatedOutput).toEndWith('（已截取）');
  expect(view.turns[0].items[1].exitCode).toBe(1);
  expect(view.turns[0].items.at(-1).questions).toEqual([{title:'选择',options:['A','B']}]);
  expect(JSON.stringify(view)).not.toContain('private');
  expect(view.turns[0].items.filter(x=>x.type==='dynamicToolCall').map(x=>x.tool)).toEqual(['check','查看图片','生成图片']);
  expect((await service.dispatch(c,{id:4,method:'cage/read',params:{owner:'a',threadId:'one',includeActivity:true}})).type).toBe('rpc/error');
});

test('skip changed or no longer shared originals and restore on retry',async()=>{
  const {service,threads}=fixture();
  const source=threads.get('a:one');
  source.turns[0].items[1].command='confirmed command';
  await send(service,b,await read(service));
  const view=async()=> (await service.read(b,{threadId:'one',owner:'a',includeActivity:true})).thread;
  source.turns[0].items[0].content[0].text='changed';
  const changed=await view();
  expect(changed.cageActivityMissing).toBe(true);
  expect(changed.turns[0].items[0].content[0].text).toBe('first');
  expect(changed.turns[0].items[1].command).toBe('confirmed command');
  source.turns[0].items[0].content[0].text='first';
  service.profiles=new Map(profiles);
  service.profiles.set('a',{id:'a',shared:false});
  expect((await view()).cageActivityMissing).toBe(true);
  service.profiles.set('a',a);
  expect((await view()).turns[0].items[1].command).toBe('confirmed command');
});

test('the first turn after account handoff retains a pending shared project change',async()=>{
  const {threads,service,calls}=fixture();
  threads.get('a:one').cagePreviousCwd='/workspace/old';
  const thread=await read(service);
  expect((await send(service,b,thread)).type).toBe('rpc/result');
  const context=calls.find(c=>c.method==='turn/start').p.additionalContext;
  expect(JSON.parse(context.projectChange.value)).toEqual({
    previousProject:{name:'old',path:'/workspace/old'},
    currentProject:{name:'demo',path:'/workspace/demo'}
  });
  expect(context.sharedConversation.value).toContain('first');
});

test('a different shared account can change an idle project without sending the message to the old path',async()=>{
  const {service,threads}=fixture();
  const previous=threads.get('a:one').cwd;
  const move=cwd=>service.dispatch(b,{id:3,method:'cage/project',params:{owner:'a',threadId:'one',previous,cwd}});
  expect((await move('/private/dir')).type).toBe('rpc/error');
  const old=await read(service);
  expect((await move('/workspace/new')).type).toBe('rpc/result');
  expect((await send(service,b,old,{cwd:previous})).type).toBe('rpc/error');
  expect((await read(service)).cwd).toBe('/workspace/new');
});

test('default handoff copies uploads once and keeps command output available offline',async()=>{
  const path='/home/dev/.local/share/codex-cage/uploads/attachment-old/demo.png';
  const dest=path.replace('-old','-new');
  const bytes=Uint8Array.of(0,255,32,10);
  let uploads=0;
  const source=Bun.serve({hostname:'127.0.0.1',port:0,fetch(req){
    if(new URL(req.url).searchParams.get('path')!==path)return new Response(null,{status:404});
    return new Response(bytes);
  }});
  const target=Bun.serve({hostname:'127.0.0.1',port:0,async fetch(req){
    expect(new Uint8Array(await req.arrayBuffer())).toEqual(bytes);
    uploads++;
    return Response.json({path:dest});
  }});
  try{
    const {service,threads,calls}=fixture();
    const from={...a,host:'127.0.0.1',port:source.port},to={...b,host:'127.0.0.1',port:target.port};
    service.profiles=new Map([[a.id,from],[b.id,to]]);
    const original=threads.get('a:one').turns[0];
    original.items[0].content[0].text+='\nAttached file: "'+path+'"\nAttached file: "'+path+'"';
    Object.assign(original.items[1],{command:'bun test',aggregatedOutput:'passed 42',exitCode:0});
    const view=await read(service,to);
    const result=await send(service,to,view);
    expect(result.type).toBe('rpc/result');
    expect(uploads).toBe(1);
    const sent=calls.find(x=>x.method==='turn/start').p.additionalContext.sharedConversation.value;
    expect(sent).toContain('passed 42');
    expect(sent).toContain(dest);
    expect(sent).not.toContain(path);
    expect(sent).not.toContain('private');
    threads.delete('a:one');
    const head=(await service.read(to,{threadId:'one',owner:'a',includeActivity:true})).thread;
    expect(head.turns[0].items[1].aggregatedOutput).toBe('passed 42');
    expect(JSON.stringify(service.historyQuery(to,head.id,'history_read',{}))).toContain(dest);
  }finally{source.stop(true);target.stop(true)}
});

test('legacy unchecked clients keep long command output searchable beyond browser limits',async()=>{
  const {service,threads}=fixture();
  const item=threads.get('a:one').turns[0].items[1];
  item.aggregatedOutput='x'.repeat(205000)+'final marker';
  const view=await read(service);
  const sent=await send(service,b,view,{sharedConversation:{
    owner:a.id,revision:view.id,digest:view.cageDigest,includeHistory:false
  }});
  expect(sent.type).toBe('rpc/result');
  threads.delete('a:one');
  const {thread}=await service.read(b,{threadId:'one',owner:a.id,includeActivity:true});
  expect(thread.turns[0].items[1].aggregatedOutput).toEndWith('（已截取）');
  const result=service.historyQuery(b,thread.id,'history_search',{query:'final marker'});
  expect(result.hits[0].role).toBe('tool');
});

test('image-only uploads are recognized without accepting arbitrary local paths',()=>{
  const path='/home/dev/.local/share/codex-cage/uploads/attachment-xyz/photo.png';
  const content=[path,'/tmp/private.png'].map(path=>({type:'localImage',path}));
  const [turn]=transcript([{id:'image',items:[{type:'userMessage',content}]}],a.id);
  expect(turn.items[0].attachments).toEqual([{owner:a.id,path}]);
});

test('pre-existing handoffs provide a logical memory key on subsequent local turns',async()=>{
  const {service,calls}=fixture();
  try{
    await send(service,b,await read(service));
    await service.dispatch(b,{id:3,method:'turn/start',params:{threadId:'thread1',input:[{type:'text',text:'next'}]}});
    expect(calls.at(-1).p.cageThreadRoot).toBe('one');
    expect(calls.at(-1).p.input[0].text).toBe('next');
  }finally{service.db.close()}
});

import fc from 'fast-check';

const menuRequest=(service,method,extra={},actor=b)=>service.dispatch(actor,{
  id:7,method:'cage/action',params:{threadId:'one',owner:'a',method,...extra}
});
test('menu rules route only explicit fields and never return full native copies',async()=>{
  const cases=[
    ['thread/archive',{}],['thread/unarchive',{}],['thread/delete',{}],
    ['thread/name/set',{name:'title'}],
    ['thread/readState/update',{operation:{type:'read'},expectedRevision:'v1'}],
    ['thread/readState/update',{operation:{type:'unread'},expectedRevision:'v1'}],
    ['thread/fork',{excludeTurns:true,deferGoalContinuation:true}],['host/thread/import',{}]
  ];
  for(const [method,fields] of cases){
    const {service,worker}=fixture();
    const writes=[];
    service.call=async(p,m,params)=>{
      if(m!==method)return worker(p,m,params);
      writes.push([p.id,m,params]);
      return {thread:{...root(),id:'copy',path:'private'},readState:{revision:'v2',firstUnread:{text:'private'}}};
    };
    const reply=await menuRequest(service,method,{...fields,cwd:'/private',path:'private',excludeTurns:false});
    expect(writes).toEqual([['a',method,{threadId:'one',...fields}]]);
    expect(reply.type).toBe('rpc/result');
    expect(JSON.stringify(reply)).not.toContain('private');
    if(['thread/fork','host/thread/import'].includes(method))
      expect(reply.result.thread).toEqual({id:'copy',cwd:'/workspace/demo',cageOwner:'a',cageRoot:'copy'});
    if(method==='thread/readState/update')expect(reply.result.readState).toEqual({revision:'v2',firstUnread:true});
  }
});

test('generated owner, visibility and linkage matrix never writes outside the current shared head',async()=>{
  const {service,threads,worker}=fixture();
  let writes=0;
  service.call=(p,m,v)=>m==='thread/name/set'?++writes:worker(p,m,v);
  const check=async(actor,owner,visible,link)=>{
    threads.get('a:one').ephemeral=!visible;
    service.db.exec('DELETE FROM links');
    if(link!=='none')service.db.query('INSERT INTO links VALUES(?,?,?,?,?,?,?,?)')
      .run(link==='old'?'one':'first',link==='old'?'second':'one','first','b','a','','[]',Number(link==='pending'));
    const before=writes;
    const result=await menuRequest(service,'thread/name/set',{name:'rename',owner},actor);
    const allowed=actor===b&&owner==='a'&&visible&&['none','head'].includes(link);
    expect(result.type).toBe(allowed?'rpc/result':'rpc/error');
    expect(writes-before).toBe(Number(allowed));
  };
  for(const actor of [b,c])for(const owner of ['a','b','c','missing'])
    for(const visible of [true,false])for(const link of ['none','head','pending','old'])await check(actor,owner,visible,link);
  await fc.assert(fc.asyncProperty(fc.string({maxLength:256}),async method=>{
    fc.pre(!['thread/delete','thread/archive','thread/unarchive','thread/fork','host/thread/import','thread/name/set','thread/readState/update'].includes(method));
    const {service,calls}=fixture();
    try{
      expect((await menuRequest(service,method)).type).toBe('rpc/error');
      expect(calls).toHaveLength(0);
    }finally{service.db.close()}
  }),{seed:7103,numRuns:100});
});

test('menu chaos: overlapping delete, queued work and failed acknowledgement never trigger a second write',async()=>{
  const {service,worker,setQueued,threads}=fixture();
  let release,writes=0;
  service.call=async(p,m,v)=>{
    if(m!=='thread/delete')return worker(p,m,v);
    writes++;
    await new Promise(resolve=>{release=resolve});
    throw Error('disconnected');
  };
  setQueued(true);
  expect((await menuRequest(service,'thread/delete')).type).toBe('rpc/error');
  setQueued(false);
  threads.get('a:one').status.type='active';
  expect((await menuRequest(service,'thread/delete')).type).toBe('rpc/error');
  threads.get('a:one').status.type='idle';
  const pending=menuRequest(service,'thread/delete');
  expect((await menuRequest(service,'thread/delete')).type).toBe('rpc/error');
  await Bun.sleep(0);
  release();
  expect((await pending).type).toBe('rpc/error');
  expect(writes).toBe(1);
  expect(service.locks.size).toBe(0);
});

test('artifact owner and historical directory survive repeated handoffs, changed projects and missing workers',async()=>{
  const {service,threads,calls}=fixture();
  const view=async profile=>(await service.read(profile,{threadId:'one',owner:'a',includeActivity:true})).thread;
  const start=await view(b);
  expect((await send(service,b,start)).type).toBe('rpc/result');
  const next=await view(a);
  threads.get('b:'+next.id).cwd='/workspace/new';
  expect((await send(service,a,await view(a))).type).toBe('rpc/result');
  const current=await view(a);
  const locations=t=>t.turns.slice(0,t.cagePriorTurns).map(turn=>[turn.cageFileOwner,turn.cageFileCwd]);
  expect(locations(current)).toEqual([['a','/workspace/demo'],['b','/workspace/new']]);
  threads.delete('a:one');
  threads.delete('b:'+next.id);
  const offline=await view(a);
  expect(offline.cageActivityMissing).toBe(true);
  expect(locations(offline)).toEqual(locations(current));
  expect(JSON.stringify(calls.filter(x=>x.method==='turn/start'))).not.toContain('cageFile');
  service.db.close();
});

test('legacy lookup outputs disappear from searches and offline re-handoffs without shifting segments',async()=>{
  const {service,threads,calls}=fixture();
  await send(service,b,await read(service));
  const prior=JSON.parse(service.previous('thread1').history);
  const lookup={type:'dynamicToolCall',tool:'history_read',output:'nested lookup'};
  prior.push({id:'shared-old',items:[lookup]});
  service.db.query('UPDATE links SET history=? WHERE target=?').run(JSON.stringify(prior),'thread1');
  expect(JSON.stringify(service.historyQuery(b,'thread1','history_read',{}))).not.toContain('nested lookup');
  threads.set('a:one',null); // offline without reusing a worker thread ID
  threads.get('b:thread1').turns[0].items.push({...lookup,contentItems:[{type:'text',text:'nested lookup'}]});
  const result=await send(service,a,await read(service,a,'thread1','b'));
  expect(result).toMatchObject({type:'rpc/result'});
  const saved=service.previous('thread2').history;
  expect(JSON.parse(saved)).toHaveLength(3);
  expect(saved).not.toContain('history_read');
  expect(JSON.stringify(calls.filter(x=>x.method==='turn/start'))).not.toContain('nested lookup');
  const {thread}=await service.read(a,{threadId:'thread2',owner:'a',includeActivity:true});
  expect(thread.cageActivityMissing).toBe(true);
  expect(thread.turns.at(-2).cageFileOwner).toBe('b');
});

test('large tool streams leave room for the request and keep full searchable output',async()=>{
  for(const n of [1,3,20,411]){
    const {service,threads,calls}=fixture();
    const items=threads.get('a:one').turns[0].items;
    items.splice(1,1,...Array.from({length:n},(_,i)=>({type:'commandExecution',command:'run '+i,aggregatedOutput:'文'.repeat(Math.ceil(72000/n))})));
    await send(service,b,await read(service));
    const value=calls.find(x=>x.method==='turn/start').p.additionalContext.sharedConversation.value;
    expect(Buffer.byteLength(value)).toBeLessThanOrEqual(180000);
    expect(JSON.parse(value).filter(m=>m.role==='user').map(m=>m.text)).toEqual(['first']);
    expect(JSON.parse(value).at(-1).text).toBe('reply');
    const tools=JSON.parse(value).filter(m=>m.role==='tool');
    expect(tools.length).toBeGreaterThan(0);
    expect(tools.reduce((sum,m)=>sum+Buffer.byteLength(JSON.stringify(m)),0)).toBeLessThanOrEqual(90000);
    expect(service.previous('thread1').history).toContain('run 0');
    service.db.close();
  }
});

async function editedFixture(path){
  const f=fixture(path);
  const {threads,service,worker}=f;
  threads.get('a:one').turns=[turn('old','archive original responses')];
  await send(service,b,await read(service));
  const parent=threads.get('b:thread1');
  parent.turns=[turn('native','continue')];
  parent.turns[0].items[0].id='original';
  const params={threadId:'thread1',beforeTurnId:'native',messageId:'original',
    originalText:'continue',text:'continue now',settings:{model:'test'}};
  f.edit=()=>service.dispatch(b,{id:1,method:'host/edit',params});
  f.parent=parent;
  f.newChild=(id,from='thread1')=>({...root(),id,forkedFromId:from,turns:[]});
  const edit=createMessageEditor(async(method,p)=>{
    if(method==='thread/revert'){
      if(p.threadId!=='thread1'||p.beforeTurnId!=='native')throw Error('wrong target');
      parent.turns=[];
      return {thread:parent};
    }
    if(method==='turn/start')f.first=service.historyQuery(b,'thread1','history_read',{});
    return worker(b,method,p);
  },{list:threadId=>worker(b,'host/queue',{threadId})});
  service.call=(profile,method,p)=>method==='host/edit'?edit(p):worker(profile,method,p);
  return f;
}

import {createMessageEditor} from '../edit-service.js';
test('edit preserves the same logical conversation through restart and another handoff',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'edit-')),path=join(dir,'test.db');
  const f=await editedFixture(path);
  let service=f.service;
  try{
    const ids=()=>service.list(b,{}).then(page=>page.data.map(t=>t.cageRoot));
    expect(await ids()).toEqual(['one']);
    const result=await f.edit();
    expect(result).toMatchObject({type:'rpc/result',result:{threadId:'thread1',forked:false}});
    expect(await ids()).toEqual(['one']);
    expect(JSON.stringify(f.first)).toContain('archive original responses');
    const sent=f.calls.filter(c=>c.method==='turn/start').at(-1).p;
    expect(sent.cageThreadRoot).toBe('one');
    expect(sent.additionalContext.sharedConversation.value).toContain('archive original responses');
    expect(sent.additionalContext.sharedConversation.value).not.toContain('continue');
    expect(service.successor('thread1')).toBeNull();
    expect(()=>service.historyQuery(a,'thread1','history_info',{})).toThrow(/会话已更新/);
    service.db.close();
    service=new Conversations(profiles,f.worker,path);
    const restored=await read(service);
    expect(restored.cageRoot).toBe('one');
    expect(restored.turns.map(t=>t.items[0].content[0].text)).toEqual(['archive original responses','continue now']);
    expect((await send(service,a,await read(service,a))).result.threadId).toBe('one');
    const view=await service.read(a,{threadId:'one',owner:'a',includeActivity:true});
    expect(view.thread.turns).toHaveLength(3);
    expect(view.thread.turns.slice(0,2).map(t=>t.cageFileOwner)).toEqual(['a','b']);
    expect(()=>service.historyQuery(b,'thread1','history_info',{})).toThrow(/会话已更新/);
  }finally{service.db.close();rmSync(dir,{recursive:true,force:true})}
});

test('unbound legacy forks recover only from verified native parents, never from browser hints or matching directories',async()=>{
  const f=await editedFixture();
  const {service,threads,calls}=f;
  try{
    threads.set('b:legacy',f.newChild('legacy'));
    threads.set('b:unrelated',f.newChild('unrelated','another'));
    await service.read(b,{threadId:'unrelated',owner:'b',forkedFromId:'thread1'});
    expect(()=>service.historyQuery(b,'unrelated','history_info',{})).toThrow(/会话已更新/);
    const restored=await read(service,b,'legacy','b');
    expect(restored.turns[0].items[0].content[0].text).toBe('archive original responses');
    const sendLocal=()=>service.dispatch(b,{id:2,method:'turn/start',params:{threadId:'legacy',input:[{type:'text',text:'continue'}]}});
    expect((await sendLocal()).type).toBe('rpc/result');
    expect(calls.at(-1).p.additionalContext.sharedConversation.value).toContain('archive original responses');
    expect((await sendLocal()).type).toBe('rpc/result');
    expect(calls.at(-1).p.additionalContext?.sharedConversation).toBeUndefined();
    service.profiles=new Map([['b',b]]);
    expect(()=>service.historyQuery(b,'legacy','history_info',{})).toThrow(/未启用共享/);
    expect((await sendLocal()).type).toBe('rpc/error');
  }finally{service.db.close()}
});

test('queue, stale identity, revoked access or invalid history never dispatch an edit turn',async()=>{
  for(const fault of ['unshared','pending','busy','stale','revoked','empty','malformed']){
    const f=await editedFixture();
    const {service,calls}=f;
    if(fault==='busy')f.setQueued(true);
    if(fault==='stale')f.parent.id='unrelated';
    if(fault==='unshared')f.parent.cwd='/isolated';
    if(fault==='revoked')service.profiles=new Map([['b',b]]);
    if(fault==='pending')service.db.query('UPDATE links SET pending=1').run();
    if(fault==='empty'||fault==='malformed')service.db.query('UPDATE links SET history=?').run(fault==='empty'?'[]':'invalid');
    calls.length=0;
    expect((await f.edit()).type).toBe('rpc/error');
    expect(calls.some(c=>['thread/revert','turn/start'].includes(c.method))).toBe(false);
    expect(f.parent.turns[0].id).toBe('native');
    service.db.close();
  }
});

test('repeated real handoffs preserve all turns with linear stored text',async()=>{
  const {service}=fixture();
  try{
    let id='one',owner=a,bytes;
    for(let i=1;i<=24;i++){
      const target=owner===a?b:a;
      const view=await read(service,target,id,owner.id);
      expect(view.turns.length).toBe(i);
      expect((await send(service,target,view,{input:[{type:'text',text:'x'.repeat(1024)+i}]})).type).toBe('rpc/result');
      id=service.successor(id).target;
      owner=target;
      const size=service.db.query('SELECT sum(length(cast(history as blob))) AS n FROM links').get().n;
      if(i===12)bytes=size;
      if(i===24)expect(size).toBeLessThan(bytes*2.5);
    }
    service.db.query("UPDATE links SET history='[]' WHERE source='one'").run();
    expect(()=>service.previous(id)).toThrow(/会话已更新/);
  }finally{service.db.close()}
});

import {convertHistory} from '../history-format.js';
test('offline conversion round trips legacy rows, is idempotent and rolls back on damage',()=>{
  const dir=mkdtempSync(join(tmpdir(),'format-')),path=join(dir,'index.sqlite');
  const {service}=fixture(path);
  try{
    const rows=[];
    for(let i=0;i<6;i++){
      rows.push({id:i,text:'x'.repeat(1024)});
      service.db.query("INSERT INTO links VALUES(?,?,'0','a','b','',?,0)").run(String(i),String(i+1),JSON.stringify(rows));
    }
    const raw=()=>service.db.query('SELECT history FROM links ORDER BY rowid').all();
    const original=raw();
    expect(convertHistory(path,'compact')).toBe(5);
    expect(convertHistory(path,'compact')).toBe(0);
    expect(convertHistory(path,'expand')).toBe(5);
    expect(raw()).toEqual(original);
    service.db.query("UPDATE links SET history='bad' WHERE target='6'").run();
    const damaged=raw();
    expect(()=>convertHistory(path,'compact')).toThrow(SyntaxError);
    expect(raw()).toEqual(damaged);
  }finally{service.db.close();rmSync(dir,{recursive:true,force:true})}
});

test('crash after preparation before dispatch recovers original writer on reopen',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'prepare-')),path=join(dir,'index.sqlite');
  const {service,worker,calls}=fixture(path);
  try{
    service.db.exec(`CREATE TRIGGER stop_dispatch BEFORE UPDATE OF pending ON links
      WHEN NEW.pending=1 BEGIN SELECT RAISE(ABORT,'stop'); END;
      CREATE TRIGGER stop_cleanup BEFORE DELETE ON links BEGIN SELECT RAISE(ABORT,'stop'); END;`);
    expect((await send(service,b,await read(service))).type).toBe('rpc/error');
    expect(service.successor('one').pending).toBe(2);
    expect(calls.some(c=>c.method==='turn/start')).toBe(false);
    service.db.exec('DROP TRIGGER stop_dispatch; DROP TRIGGER stop_cleanup');
    service.db.close();
    const fresh=new Conversations(profiles,worker,path);
    try{
      expect(fresh.successor('one')).toBeNull();
      expect((await send(fresh,b,await read(fresh))).type).toBe('rpc/result');
      expect(calls.filter(c=>c.method==='turn/start')).toHaveLength(1);
    }finally{fresh.db.close()}
  }finally{service.db.close();rmSync(dir,{recursive:true,force:true})}
});

test('offline conversion never traverses a deleted ancestor of a fork',()=>{
  const dir=mkdtempSync(join(tmpdir(),'fork-format-')),path=join(dir,'index.sqlite');
  const {service}=fixture(path);
  try{
    const rows=[{id:'old',text:'x'.repeat(1024)}];
    const add=(source,target,root)=>service.db.query("INSERT INTO links VALUES(?,?,?,'a','b','',?,0)")
      .run(source,target,root,JSON.stringify(rows));
    add('A','B','A');
    service.db.query("INSERT INTO fork_history VALUES('C','B',0)").run();
    add('C','D','C');
    rows.push({id:'new'});
    add('D','E','C');
    service.clearHistory('B');
    for(const mode of ['compact','expand']){
      expect(convertHistory(path,mode)).toBe(1);
      expect(JSON.parse(service.previous('E').history)).toEqual(rows);
      expect(service.previous('B').history).toBe('[]');
    }
  }finally{service.db.close();rmSync(dir,{recursive:true,force:true})}
});

test('station activity reports the logical ID and original title after handoff',async()=>{
  const {service,threads}=fixture();
  threads.get('a:one').name='original';
  await send(service,b,await read(service));
  const t=threads.get('b:thread1');
  t.status.type='active';
  const reply=await service.dispatch(b,{method:'thread/list',params:{cageStationActivity:true}});
  expect(reply.result.data[0]).toMatchObject({id:'thread1',cageRoot:'one',name:'original'});
});

test('memory details stay out of handoff storage, offline legacy lookups and repeated transfers',async()=>{
  const {service,threads,calls}=fixture();
  try{
    const marker='synthetic-private-note';
    const tool={type:'mcpToolCall',tool:'memory_search',server:'cage_memory',arguments:{query:marker},
      result:{content:[{type:'text',text:marker}]}};
    const safe={...tool,server:'external',arguments:{query:'ordinary'},result:{content:[{type:'text',text:'external output'}]}};
    threads.get('a:one').turns[0].items.push(tool,safe);
    expect((await send(service,b,await read(service))).type).toBe('rpc/result');
    const first=service.previous('thread1').history;
    expect(first).not.toContain(marker);
    expect(first).toContain('external output');
    expect(first).toContain('cage_memory');
    // Simulate an existing snapshot written by an earlier build, with the original worker offline.
    const prior=JSON.parse(first);
    prior[0].items.push({...tool,output:marker},{type:'dynamicToolCall',tool:'memory_add',output:marker});
    service.db.query('UPDATE links SET history=? WHERE target=?').run(JSON.stringify(prior),'thread1');
    threads.set('a:one',null);
    expect(JSON.stringify(service.historyQuery(b,'thread1','history_read',{}))).not.toContain(marker);
    expect(JSON.stringify(service.historyQuery(b,'thread1','history_search',{query:marker}))).not.toContain(marker);
    const second=await read(service,a,'thread1','b');
    expect(JSON.stringify(second)).not.toContain(marker);
    expect((await send(service,a,second)).type).toBe('rpc/result');
    const saved=service.previous('thread2').history;
    expect(saved).not.toContain(marker);
    expect(saved).toContain('external output');
    const sent=calls.filter(c=>c.method==='turn/start');
    expect(sent).toHaveLength(2);
    expect(JSON.stringify(sent)).not.toContain(marker);
    expect(threads.get('b:thread1').turns).toHaveLength(1);
  }finally{service.db.close()}
});

test('compose verifies a local writer without fetching history even after a handoff',async()=>{
  const {service,calls}=fixture();
  const compose=(profile,threadId,owner)=>service.dispatch(profile,{id:3,method:'cage/compose',params:{threadId,owner}});
  try{
    const local=await compose(a,'one','a');
    expect(local.result.thread).toMatchObject({id:'one',cageOwner:'a',cageRoot:'one',cwd:'/workspace/demo'});
    expect(local.result.thread.turns).toBeUndefined();
    expect(calls.map(({method,p})=>[method,p.includeTurns])).toEqual([['thread/read',false]]);
    const handoff=await send(service,b,await read(service));
    expect(handoff.type).toBe('rpc/result');
    calls.length=0;
    const next=await compose(b,'one','a');
    expect(handoff.result.threadId).toBe('one');
    expect(next.result.thread).toMatchObject({id:'thread1',cageOwner:'b',cageRoot:'one'});
    expect(calls.map(({method,p})=>[method,p.includeTurns])).toEqual([['thread/read',false]]);
    expect((await compose(c,'one','a')).type).toBe('rpc/error');
    expect(calls.length).toBe(1);
  }finally{service.db.close()}
});

test('compose checks a foreign text revision without exposing the transcript or tools',async()=>{
  const {service,worker,threads}=fixture();
  try{
    const original=await read(service);
    service.call=async(profile,method,p)=>method==='thread/turns/list'
      ?{data:threads.get(profile.id+':'+p.threadId).turns,nextCursor:null}
      :worker(profile,method,p);
    const {thread}=await service.compose(b,{threadId:'one',owner:'a'});
    expect(thread.cageDigest).toBe(original.cageDigest);
    expect(thread.cageCount).toBe(2);
    expect(thread.turns).toBeUndefined();
    expect(JSON.stringify(thread)).not.toContain('first');
    threads.get('a:one').turns.push(turn('t2','newer'));
    expect((await send(service,b,thread)).type).toBe('rpc/error');
    expect(threads.size).toBe(1);
    threads.get('a:one').ephemeral=true;
    await expect(service.compose(b,{threadId:'one',owner:'a'})).rejects.toThrow();
  }finally{service.db.close()}
});

test('handoffs hold global masking settings across both worker checks and transfer, including lost replies',async()=>{
  const {service,worker,calls,threads}=fixture();
  const plugin='cage.redact',gate=Promise.withResolvers(),checking=Promise.withResolvers();
  service.gatewayPlugins={live:new Map([[plugin,{}]])};
  let held=false,mode='active',writes=0;
  service.privacy={hold(){expect(held).toBe(false);held=true},release(){held=false}};
  const toggle=profile=>service.dispatch(profile,{id:3,method:'host/cagePlugins',params:{
    id:plugin,apiVersion:1,action:'configure',config:{protection:true}}});
  service.call=async(profile,method,params)=>{
    if(method==='host/cagePlugins'){
      if(params.action==='configure'){writes++;return {}}
      expect(held).toBe(true);
      if(profile===a){
        checking.resolve();
        await gate.promise;
        if(mode==='lost')throw Error('offline');
        if(mode==='active')return {snapshot:{config:{state:'active',route:'api'}}};
      }
      return {snapshot:{config:{state:'preview',route:null}}};
    }
    if(method==='turn/start'||method==='thread/start')expect(held).toBe(true);
    return worker(profile,method,params);
  };
  try{
    const original=await read(service);
    const handoff=send(service,b,original);
    await checking.promise;
    expect(held).toBe(true);
    for(const profile of [a,b])expect((await toggle(profile)).type).toBe('rpc/error');
    expect(writes).toBe(0);
    gate.resolve();
    expect((await handoff).type).toBe('rpc/error');
    expect(held).toBe(false);
    mode='lost';
    expect((await send(service,b,original)).type).toBe('rpc/error');
    expect(held).toBe(false);
    expect(threads.size).toBe(1);
    expect(calls.some(c=>c.method==='turn/start')).toBe(false);
    mode='preview';
    expect((await send(service,b,original)).type).toBe('rpc/result');
    expect(held).toBe(false);
    expect(calls.filter(c=>c.method==='turn/start')).toHaveLength(1);
    expect((await toggle(a)).type).toBe('rpc/result');
    expect(writes).toBe(1);
  }finally{gate.resolve();service.db.close()}
});
