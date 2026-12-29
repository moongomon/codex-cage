import {test,expect} from 'bun:test';
import fc from 'fast-check';
import {Conversations,transcript} from '../shared-conversations.js';
import {olderPage,itemReader} from '../public/history-reader.js';

const turns=n=>Array.from({length:n},(_,i)=>({id:String(i),status:'completed',items:[
  {type:'userMessage',content:[{type:'text',text:'hello '+i}]},
  {type:'commandExecution',command:'demo',aggregatedOutput:'x'.repeat(50000)},
  {type:'reasoning',summary:'restricted'},
  {type:'agentMessage',text:'done '+i}
]}));
function fixture(fault=''){
  const a={id:'a',shared:true},b={id:'b',shared:true};
  const profiles=new Map([['a',a],['b',b]]);
  const rows=turns(45),calls=[];
  let reads=0;
  const service=new Conversations(profiles,async(source,method,p)=>{
    calls.push({source:source.id,method,...p});
    if(method==='thread/read'){
      const head={id:p.threadId,cwd:'/workspace/example',originator:'codex-webui',updatedAt:fault==='change'?++reads:1};
      return {thread:{...head,turns:p.includeTurns?rows:p.cageRecent?rows.slice(-20):[],olderCursor:p.cageRecent?'20':undefined}};
    }
    if(method!=='thread/turns/list')throw Error(method);
    const offset=Number(p.cursor||0);
    if(fault==='revoke')profiles.delete('a');
    if(fault==='disconnect'&&offset)throw Error('offline');
    return {data:rows.slice(offset,offset+p.limit),nextCursor:fault==='cycle'?'20':offset+p.limit<rows.length?String(offset+p.limit):null};
  },':memory:');
  return {service,b,calls,rows,params:{threadId:'src',owner:'a',includeActivity:true,cageRecent:true}};
}

test('foreign projection retains the revision while bounding raw activity pages',async()=>{
  const {service,b,calls,params}=fixture();
  const {thread:full}=await service.read(b,{...params,cageRecent:false});
  calls.length=0;
  const {thread:preview}=await service.read(b,params);
  expect(preview.cageDigest).toBe(full.cageDigest);
  expect(preview.cageHistoryBytes).toBe(full.cageHistoryBytes);
  expect(preview.turns).toEqual(full.turns);
  expect(JSON.stringify(preview)).not.toContain('restricted');
  expect(calls.filter(c=>c.limit).map(c=>c.cursor)).toEqual([undefined,'20','40']);
  expect(calls.some(c=>c.includeTurns)).toBe(false);
  service.db.close();
});
test('preview never returns a partial or stale revision',async()=>{
  for(const fault of ['cycle','revoke','change','disconnect']){
    const {service,b,params}=fixture(fault);
    await expect(service.read(b,params)).rejects.toThrow(fault==='disconnect'?/^offline$/:fault==='revoke'?/未启用共享/:/会话已更新/);
    service.db.close();
  }
});
test('linked owner delays previous worker and only prepends immutable prefix',async()=>{
  for(const fault of ['','disconnect']){
    const {service,b,rows,calls}=fixture(fault);
    service.db.query('INSERT INTO links VALUES(?,?,?,?,?,?,?,?)').run('src','dst','src','a','b','test',JSON.stringify(transcript(rows,'a')),0);
    const {thread}=await service.read(b,{threadId:'dst',owner:'b',cageRecent:true,includeActivity:true});
    expect(thread.cagePriorPending).toBe(true);
    expect(calls.map(c=>c.source)).toEqual(['b']);
    thread.olderCursor=null;
    const {changes,older}=await olderPage((method,p)=>service.read(b,p),thread);
    expect(older.length).toBe(45);
    expect(older.every(turn=>turn.id.startsWith('shared-'))).toBe(true);
    expect(changes.cageActivityMissing).toBe(!!fault);
    expect(changes.cagePriorPending).toBe(false);
    expect(thread.turns.length).toBe(20);
    service.db.close();
  }
});
test('generated overlap and page boundaries preserve live turns',async()=>{
  await fc.assert(fc.asyncProperty(fc.array(fc.integer({min:0,max:22}),{maxLength:40}),async values=>{
    const thread={id:'t',olderCursor:'a',turns:[{id:22}]};
    const {older}=await olderPage(async()=>({data:values.map(id=>({id})),nextCursor:null}),thread);
    expect(older.map(t=>t.id)).toEqual([...new Set(values.slice().reverse())].filter(id=>id!==22));
    expect(thread.turns).toEqual([{id:22}]);
  }),{seed:270});
  await expect(olderPage(async()=>({nextCursor:'a'}),{olderCursor:'b',visitedCursors:['a']})).rejects.toThrow('游标');
});
test('item RPC rules cover scope, deferred output, ambiguity and mismatched identity',async()=>{
  const entry={turnId:'turn',item:{id:'item'}};
  for(const turn of ['','turn']){
    const reader=itemReader('thread',async(method,p)=>{
      expect(p.threadId).toBe('thread');
      if(method==='thread/items/list'){
        expect(!!p.deferOutput).toBe(!!turn);
        expect(p.limit).toBe(20);
      }else{
        expect(method).toBe('thread/items/read');
        expect(p.itemIds).toEqual(['item']);
      }
      return {data:[entry]};
    });
    expect((await reader.page(turn)).data[0]).toEqual(entry);
    expect(await reader.detail(entry)).toEqual(entry.item);
  }
  for(const data of [[],[entry,entry],[{...entry,outputDeferred:true}],[{...entry,turnId:'other'}],[{...entry,item:{id:'other'}}]]){
    await expect(itemReader('thread',async()=>({data})).detail(entry)).rejects.toThrow(/未能读取对应消息/);
  }
});

import {threadEvents} from '../public/thread-events.js';
function eventFixture(rpc){
  const local={id:'one',readState:{revision:'v1',firstUnread:null}};
  const foreign={id:'other',remote:true,readState:{revision:'f'}};
  const state={active:local,threads:[local,foreign]};
  const calls=[];
  const events=threadEvents({state,rpc,foreign:t=>t.remote,refresh:()=>calls.push('refresh'),
    render:()=>calls.push('render'),remove:t=>calls.push('remove:'+t.id),
    leave:()=>{state.active=null;calls.push('leave')},archiveChanged:()=>calls.push('archive'),toast:()=>calls.push('toast')});
  return {events,calls,state,local,foreign};
}
import {browserReading} from '../public/browser-reading.js';
test('account receipts cannot mark browser conversations or dispatch writes',()=>{
  const {events,local,calls}=eventFixture(()=>{throw Error('unexpected write')});
  events.notify('thread/readState/changed',{threadId:'one',readState:{revision:'v2',firstUnread:{}}});
  expect(local.readState.revision).toBe('v1');
  expect(calls).toEqual([]);
});
test('logical reading position survives handoff and reload, isolated from another browser',()=>{
  const data=new Map(),db={getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v)};
  const first={id:'root',name:'private title'},next={id:'copy',cageRoot:'root',cageOwner:'second'};
  const a=browserReading(db),other=browserReading({getItem:()=>null});
  a.observe(first,{id:'old',at:1});
  expect(a.unread(first)).toBe(false);
  a.observe(next,{id:'new',at:2});
  expect(a.unread(first)).toBe(true);
  expect(other.unread(first)).toBe(false);
  browserReading(db).read(next,true);
  a.observe(first,{id:'old',at:1});
  expect(a.unread(first)).toBe(false);
  expect(data.size).toBe(1);
  expect([...data.values()][0]).not.toContain('private title');
});
test('generated duplicate archive and delete events leave active at most once',()=>{
  fc.assert(fc.property(fc.array(fc.constantFrom('archived','unarchived','deleted','closed'),{maxLength:60}),actions=>{
    const {events,calls,local,foreign}=eventFixture();
    let visible=true,removed=false;
    for(const action of actions){
      events.notify('thread/'+action,{threadId:'one'});
      if(action!=='closed')visible=action==='unarchived';
      if(!visible)removed=true;
      expect(events.visible(local)).toBe(visible);
      expect(events.visible(foreign)).toBe(true);
    }
    expect(calls.filter(c=>c==='leave').length).toBe(Number(removed));
  }),{seed:2051});
});

import {groupStore} from '../public/thread-groups.js';
test('group changes persist across handoffs without changing project identity, survive failed writes',()=>{
  const data=new Map();
  let fault=false;
  const storage={getItem:k=>data.get(k),setItem(k,v){if(fault)throw Error('full');data.set(k,v)}};
  const store=groupStore(storage,'workspace');
  const id=store.change('create',{name:'Example'});
  const second=store.change('create',{name:'Next'});
  expect(()=>store.change('rename',{id,name:'Next'})).toThrow(/不重复的分组名称/);
  store.change('order',{id:second,delta:-1});
  expect(store.rank(second)).toBe(0);
  store.change('move',{id,threadId:'root'});
  const thread={id:'new',cageRoot:'root',cwd:'/workspace/demo'};
  expect(groupStore(storage,'workspace').group(thread).id).toBe(id);
  expect(groupStore(storage,'other').group(thread)).toBeUndefined();
  fault=true;
  expect(()=>store.change('move',{id:second,threadId:'root'})).toThrow('full');
  expect(store.group(thread).id).toBe(id);
  fault=false;
  store.change('rename',{id,name:'Renamed'});
  expect(store.name(id)).toBe('Renamed');
  store.change('remove',{id});
  expect(store.group(thread)).toBeUndefined();
  expect(thread.cwd).toBe('/workspace/demo');
});
test('generated group operations preserve unique membership and contiguous order',()=>{
  fc.assert(fc.property(fc.array(fc.nat(80),{maxLength:60}),values=>{
    let value;
    const store=groupStore({getItem:()=>value,setItem:(_,v)=>value=v},'workspace');
    const groups=['A','B'].map(name=>store.change('create',{name}));
    for(const n of values){
      const threadId=String(n%5);
      const id=groups[n%3]||null;
      store.change('move',{id,threadId});
      if(id)store.change('order',{id,threadId,delta:n%2?1:-1});
      const ids=store.all.flatMap(g=>g.ids);
      expect(new Set(ids).size).toBe(ids.length);
      expect(store.group({id:threadId})?.id??null).toBe(id);
      if(id)expect(store.position({id:threadId})).toBe(store.group({id:threadId}).ids.indexOf(threadId));
    }
  }),{seed:116});
});

test('shared partials use the display projection, cancellation targets only pending workers in the requester scope',async()=>{
  const a={id:'a',shared:true},b={id:'b',shared:true};
  const profiles=new Map([['a',a],['b',b]]);
  const result=owner=>({data:[{thread:{id:'t'+owner,originator:'codex-webui',cwd:'/workspace/demo',secret:'restricted'},snippet:'text'},
    {thread:{id:'private',cwd:'/home',originator:'codex-webui'},snippet:'secret'}]});
  for(const action of ['complete','cancel','revoke']){
    const slow=Promise.withResolvers(),first=Promise.withResolvers(),parts=[],cancel=[];
    const service=new Conversations(profiles,async(worker,method,p)=>{
      if(method==='thread/search/cancel'){cancel.push([worker.id,p.requestId]);return {}}
      if(method!=='thread/search')throw Error(method);
      if(worker===b)return slow.promise;
      return result('a');
    },':memory:');
    const searchKey=crypto.randomUUID();
    const run=service.dispatch(b,{id:1,method:'cage/list',params:{searchKey,searchTerm:'text'}},p=>{
      parts.push(p);first.resolve();
    });
    await first.promise;
    expect(parts.length).toBe(1);
    expect(parts[0].data.map(t=>t.id)).toEqual(['ta']);
    expect(JSON.stringify(parts)).not.toContain('restricted');
    const interrupt={id:2,method:'cage/search/cancel',params:{requestId:searchKey}};
    await service.dispatch(a,interrupt);
    expect(cancel.length).toBe(0);
    if(action==='cancel'){
      await service.dispatch(b,interrupt);
      await service.dispatch(b,interrupt);
      expect(cancel.length).toBe(1);
      expect(cancel[0][0]).toBe('b');
      expect(cancel[0][1]).not.toBe(searchKey);
    }
    if(action==='revoke')profiles.delete('b');
    slow.resolve(result('b'));
    const reply=await run;
    expect(reply.type).toBe(action==='complete'?'rpc/result':'rpc/error');
    expect(parts.length).toBe(action==='complete'?2:1);
    expect(service.searches.size).toBe(0);
    profiles.set('b',b);
    service.db.close();
  }
});

import {attachmentInput,editable,recordPage,reorder} from '../public/thread-records.js';
test('record rules validate attachment JSON, exclude rich edits and scope owner lookups',async()=>{
  for(const args of [['','x','{}'],['x',' ','{}'],['x','y','{']])expect(()=>attachmentInput(...args)).toThrow(args[2]==='{'?/有效的 JSON/:/类型和标识/);
  const attachment=attachmentInput(' note ',' key ','{"n":1}');
  expect(attachment).toEqual({attachmentType:'note',identityKey:'key',payload:{n:1}});
  for(const [input,allowed] of [[[],false],[[{type:'text',text:'ok'}],true],[[{type:'text',text_elements:[{}]}],false],[[{type:'image'}],false],[[{type:'text'},{type:'image'}],false]]){
    expect(editable({input})).toBe(allowed);
  }
  for(const view of ['queue','metadata','attachments','owners']){
    await recordPage(async(method,p)=>{
      expect(p.cursor).toBe('c');
      expect(p.threadId).toBe(view==='owners'?undefined:'thread');
      expect(p.identityKey).toBe(view==='owners'?'key':undefined);
      expect(p.payload).toBeUndefined();
      return {data:[]};
    },'thread',view,'c',attachment);
  }
});
test('generated queue moves preserve full membership across page boundaries',async()=>{
  await fc.assert(fc.asyncProperty(fc.integer({min:2,max:99}),fc.nat(99),fc.constantFrom(-1,1),async(n,k,d)=>{
    const ids=Array.from({length:n},(_,i)=>String(i)),index=k%n;
    let result=ids;
    await reorder(async(method,p)=>{
      if(method==='thread/queue/reorder'){result=p.queuedSubmissionIds;return {}}
      const offset=Number(p.cursor||0);
      return {data:ids.slice(offset,offset+20).map(id=>({id})),nextCursor:offset+20<n?String(offset+20):null};
    },'test',ids[index],d);
    expect([...result].sort()).toEqual([...ids].sort());
    expect(result.indexOf(ids[index])).toBe(Math.max(0,Math.min(n-1,index+d)));
  }),{seed:314});
  for(const mode of ['offline','duplicate','cycle']){
    let writes=0;
    await expect(reorder(async(method,p)=>{
      if(method!=='thread/queue/list')writes++;
      if(mode==='offline'&&p.cursor)throw Error('offline');
      return {data:[{id:mode==='cycle'&&p.cursor?'2':'1'}],nextCursor:'c'};
    },'thread','1',1)).rejects.toThrow({offline:/^offline$/,duplicate:/队列已变化/,cycle:/分页游标重复/}[mode]);
    expect(writes).toBe(0);
  }
});

import {TemporaryThreads} from '../temporary-threads.js';
import {recapRows} from '../public/aside.js';
import {turnPage} from '../turn-pages.js';

test('only unmaterialized first pages count as empty',async()=>{
  for(const [message,cursor,empty] of [['not materialized yet; thread/turns/list is unavailable before first user message',null,true],
    ['not materialized yet; unavailable before first user message','a',false],['access denied',null,false]]){
    const read=turnPage(async()=>{throw Error(message)},{cursor});
    if(empty)expect((await read).data).toEqual([]);
    else await expect(read).rejects.toThrow(message);
  }
});
test('temporary sessions isolate replies and approvals and close on expiry',async()=>{
  let now=0,count=0;
  const calls=[];
  const service=new TemporaryThreads(async(method,p)=>{
    calls.push([method,p]);
    if(method==='thread/read')return {thread:{id:'main',ephemeral:false,cwd:'/tmp'}};
    if(method==='thread/turns/list')return {data:turns(9).reverse()};
    if(method==='thread/start'){
      expect(p.ephemeral).toBe(true);
      expect(p.config.mcp_servers.cage_memory.enabled).toBe(false);
      expect(p.deferGoalContinuation).toBeUndefined();
      return {thread:{id:String(++count),ephemeral:true,cwd:'/tmp'}};
    }
    if(method==='turn/start')return {turn:{id:'t'+p.threadId}};
    return {};
  },()=>now);
  const {key}=await service.change({action:'open',source:'main'});
  const other=await service.change({action:'open'});
  expect(calls.map(c=>c[0])).toEqual(['thread/read','thread/turns/list','thread/start','thread/start']);
  await service.change({key,action:'send',text:'a'});
  const history=JSON.parse(calls.at(-1)[1].additionalContext.asideHistory.value);
  expect(history).toEqual(turns(9).slice(1).flatMap(t=>[
    {role:'user',text:'hello '+t.id},{role:'assistant',text:'done '+t.id}
  ]));
  await expect(service.change({key,action:'send',text:'b'})).rejects.toThrow(/等待回答结束/);
  expect(service.observe({method:'turn/started',params:{threadId:'main'}})).toBe(false);
  let denied=0;
  expect(service.observe({method:'unknown',params:{threadId:'1'}},()=>denied++)).toBe(true);
  expect(denied).toBe(1);
  for(const id of ['old','t1','old'])service.observe({method:'item/agentMessage/delta',params:{threadId:'1',turnId:id,delta:id}});
  expect((await service.change({key,action:'read'})).text).toBe('t1');
  expect((await service.change({...other,action:'read'})).text).toBe('');
  service.observe({method:'turn/completed',params:{threadId:'1',turn:{id:'t1',items:[{type:'agentMessage',text:'done'}]}}});
  expect(await service.change({key,action:'read'})).toEqual({busy:false,text:'done',error:''});
  await service.change({key,action:'close'});
  expect(service.observe({method:'turn/completed',params:{threadId:'1'}})).toBe(true);
  await expect(service.change({key,action:'read'})).rejects.toThrow(/临时会话不存在或已过期/);
  now=16*60000;service.sweep();await Bun.sleep(1);
  expect(service.sessions.size).toBe(0);
  expect(calls.filter(c=>c[0]==='thread/unsubscribe').length).toBe(2);
});
test('uncertain send stays locked until native completion and restart discards handles',async()=>{
  const service=new TemporaryThreads(async method=>{
    if(method==='thread/start')return {thread:{id:'temp',ephemeral:true}};
    throw Error('timed out');
  });
  const {key}=await service.change({action:'open'});
  await expect(service.change({key,action:'send',text:'hi'})).rejects.toThrow(/timed out/);
  expect((await service.change({key,action:'read'})).busy).toBe(true);
  service.reset();
  await expect(service.change({key,action:'read'})).rejects.toThrow(/临时会话不存在或已过期/);
});
test('generated recaps use only eight recent turns and exclude raw tool results',()=>{
  fc.assert(fc.property(fc.integer({min:0,max:24}),n=>{
    const rows=recapRows({turns:turns(n)});
    expect(rows.length).toBe(Math.min(n,8));
    expect(JSON.stringify(rows)).not.toContain('restricted');
    expect(JSON.stringify(rows)).not.toContain('xxxxx');
    if(n)expect(rows.at(-1).reply).toBe('done '+(n-1));
  }),{seed:224});
});

test('a delayed transcript cannot acknowledge a newer reply',()=>{
  const data=new Map(),t={id:'a'};
  const r=browserReading({getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v)});
  r.observe(t,{id:'1',at:1});
  r.observe(t,{id:'2',at:2},{live:true});
  r.observe(t,{id:'3',at:3},{live:true});
  for(const opened of [true,false]){
    expect(r.read(t,opened,'2')).toBe(false);
    expect(r.unread(t)).toBe(true);
  }
  expect(r.read(t,true,'3')).toBe(true);
  expect(r.unread(t)).toBe(false);
});

test('a long foreign writer sends only the recent window, preserves delivery proof and scans at most once more on expansion',async()=>{
  const {service,b,calls,params,rows}=fixture();
  try{
    const {thread:full}=await service.read(b,{...params,cageRecent:false});
    calls.length=0;
    const {thread}=await service.read(b,{...params,cageWindow:true});
    expect(thread.updatedAt).toBe(1);
    expect(thread.cageDigest).toBe(full.cageDigest);
    expect(thread.cageHistoryBytes).toBe(full.cageHistoryBytes);
    expect(thread.cageActivityRevision).toBe(full.cageActivityRevision);
    expect(thread.turns).toEqual(full.turns.slice(-20));
    const {older,changes}=await olderPage((_,p)=>service.read(b,p),thread);
    expect(older.concat(thread.turns)).toEqual(full.turns);
    expect(changes.cageWriterCursor).toBeNull();
    expect(calls.filter(c=>c.limit).length).toBe(2*Math.ceil(rows.length/20));
    rows[0].items[0].content[0].text='changed since open';
    await expect(olderPage((_,p)=>service.read(b,p),thread)).rejects.toThrow(/变化/);
    expect(thread.turns).toEqual(full.turns.slice(-20));
    await expect(olderPage(()=>({thread:full}),thread)).rejects.toThrow(/变化/);
  }finally{service.db.close()}
});

test('a legacy prefix after gateway rollback must match already displayed handoffs',async()=>{
  const previous=turns(7),thread={id:'t',cageRoot:'root',cageOwner:'a',cagePriorTurns:3,
    cagePriorPending:true,cagePriorCursor:3,turns:[...previous.slice(-3),{id:'current'}]};
  const rpc=async()=>({thread:{id:'t',cageRoot:'root',cageOwner:'a',turns:previous,cagePriorTurns:7}});
  const {older,changes}=await olderPage(rpc,thread);
  expect(older.concat(thread.turns).map(t=>t.id)).toEqual([...previous.map(t=>t.id),'current']);
  expect(changes.cagePriorTurns).toBe(7);
  expect(changes.cagePriorPending).toBe(false);
  previous[4]={id:'other'};
  await expect(olderPage(rpc,thread)).rejects.toThrow(/变化/);
});

test('reopening foreign history revalidates the writer, skips stable pages and rejects a mid-scan rewrite',async()=>{
  const {service,b,params,calls,rows}=fixture();
  const worker=service.call;
  let version='one',rotate=false;
  service.call=async(source,method,p)=>{
    const result=await worker(source,method,p);
    if(p.cageProjection){
      result.thread.status={type:'idle'};
      result.cageProjectionRevision=version;
    }
    if(method==='thread/turns/list'&&rotate){rotate=false;version='different'}
    return result;
  };
  const read=async()=>(await service.read(b,{...params,cageWindow:true})).thread;
  try{
    const first=await read();
    expect(first.turns).toHaveLength(20);
    calls.length=0;
    const second=await read();
    expect(second).toEqual(first);
    expect(calls.map(c=>c.method)).toEqual(['thread/read']);
    calls.length=0;
    rows[0].items[0].content[0].text='changed behind the same listing timestamp';
    version='two';rotate=true;
    await expect(read()).rejects.toThrow(/已更新/);
    const after=await read();
    expect(after.cageDigest).not.toBe(first.cageDigest);
    expect(after.turns).toEqual(first.turns);
    expect(calls.filter(c=>c.limit)).toHaveLength(6);
    service.profiles.delete('a');
    await expect(read()).rejects.toThrow(/未启用共享/);
  }finally{service.db.close()}
});

test('only a native user turn on the new writer confirms an uncertain handoff during a foreign read',async()=>{
  const {service,b,params,rows}=fixture();
  const prior=transcript(rows.slice(0,1),'b');
  service.db.query('INSERT INTO links VALUES(?,?,?,?,?,?,?,1)').run('old','src','old','b','a','test',JSON.stringify(prior));
  const pending=()=>service.successor('old').pending;
  try{
    const prompt=rows[0].items[0];
    for(const row of rows)row.items=row.items.filter(item=>item.type!=='userMessage');
    await service.read(b,{...params,cageWindow:true});
    expect(pending()).toBe(1);
    rows[0].items.unshift(prompt);
    await service.read(b,{...params,cageWindow:true});
    expect(pending()).toBe(0);
  }finally{service.db.close()}
});
