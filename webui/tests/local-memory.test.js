import {test,expect} from 'bun:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {MemoryService} from '../plugins/memory/memory-mcp.js';

async function fixture(run){
  // These tests need a shared file, not disk latency. Crash recovery still uses
  // the regular temporary filesystem in memory-chaos.test.js.
  let dir;
  try{dir=mkdtempSync('/dev/shm/cage-memory-')}
  catch{dir=mkdtempSync(join(tmpdir(),'memory-'))}
  const a=new MemoryService(dir),b=new MemoryService(dir);
  try{await run(a,b)}finally{a.store.db.close();b.store.db.close();rmSync(dir,{recursive:true,force:true})}
}
test('workers use one database and preserve logical sessions across handoff',()=>fixture(async(a,b)=>{
  for(const [scope,target,text] of [['global','','中文'],['project','/x','测试'],['session','a','进度']])
    a.store.change({action:'add',scope,target,text,pinned:true});
  const read=async(threadId,cwd='/x')=>(await b.attach({threadId,cwd})).additionalContext?.localMemory.value;
  expect(await read('other','/y')).toContain('中文');
  expect(await read('other','/y')).not.toContain('测试');
  expect(await read('other')).toContain('测试');
  expect(await read('other')).not.toContain('进度');
  const p=await b.attach({threadId:'b',cageThreadRoot:'a',additionalContext:{sharedConversation:{value:'history'}}});
  expect(p.additionalContext.sharedConversation.value).toBe('history');
  expect(p.additionalContext.localMemory.kind).toBe('untrusted');
  expect(await read('b')).toContain('进度');
  a.store.change({action:'switch',enabled:false});
  expect(await read('b')).toBeUndefined();
}));
test('atomic imports, duplicate prevention, optimistic edits and deletion',()=>fixture(async(a,b)=>{
  const note={scope:'global',text:'偏好'};
  expect(()=>a.store.change({action:'import',items:[note,{...note,text:'password=123'}]})).toThrow(/含敏感信息/);
  expect(b.store.change({action:'list'}).items).toEqual([]);
  const {items}=a.store.change({action:'import',items:[note,note]});
  expect(items.length).toBe(1);
  const [updated]=b.store.change({...items[0],action:'edit',enabled:false}).items;
  expect(()=>a.store.change({...items[0],action:'delete'})).toThrow(/记忆已变化/);
  expect((await a.attach({threadId:'t'})).additionalContext).toBeUndefined();
  expect(a.store.change({...updated,action:'delete'}).items).toEqual([]);
}));
test('rank matching notes first and cap recall',()=>fixture(async(a,b)=>{
  for(let i=0;i<12;i++)a.store.change({action:'add',scope:'global',text:i?'example '+i:'部署方式'});
  const result=await b.attach({threadId:'t',input:[{type:'text',text:'怎么部署'}]});
  const notes=JSON.parse(result.additionalContext.localMemory.value);
  expect(notes.length).toBe(1);
  expect(notes[0].text).toBe('部署方式');
}));

test('only completed user preferences and project decisions are captured, once',()=>fixture(async(a,b)=>{
  const submit=(id,text)=>a.submitted(id,{cwd:'/demo',input:[{type:'text',text}]});
  const finish=(id,status='completed')=>a.completed({turn:{id,status}});
  for(const text of ['我偏好简体中文','本项目统一使用 Bun']){
    submit('x',text);await finish('x');await finish('x');
    submit('y',text);await finish('y');
  }
  for(const text of ['我偏好本次临时使用英文','我偏好密码为123','本项目使用什么？','看一下代码','以后都不要记录这个','我偏好 JSON\n请分析']){
    submit('skip',text);await finish('skip');
  }
  for(const status of ['failed','interrupted']){
    submit('f','我偏好英文');await finish('f',status);
  }
  submit('pause','我偏好详细回答');
  await b.change({action:'capture',capture:false});
  await finish('pause');
  const {items}=await b.change({action:'list'});
  expect(items.map(i=>i.text)).toEqual(['本项目统一使用 bun 管理依赖。','默认用简体中文回答。']);
  expect(items[0].target).toBe('/demo');
  await a.change({action:'provider',provider:'off'});
  expect((await b.attach({threadId:'b'})).additionalContext).toBeUndefined();
  await expect(b.change({action:'provider',provider:'https://example.org'})).rejects.toThrow(/不支持该记忆服务/);
  expect((await b.change({action:'provider',provider:'builtin'})).items).toHaveLength(2);
}));

import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {dirname,resolve} from 'node:path';
test('real stdio MCP exposes global tools and respects shared off switch',()=>fixture(async(a,b)=>{
  const client=new Client({name:'test',version:'1'});
  const transport=new StdioClientTransport({command:process.execPath,args:[resolve(import.meta.dir,'../plugins/memory/memory-stdio.js')],
    env:{HOME:dirname(dirname(a.socket))}});
  try{
    await a.change({action:'add',scope:'global',text:'global preference'});
    await a.change({action:'add',scope:'project',target:'/demo',text:'private project'});
    await client.connect(transport);
    expect((await client.listTools()).tools.map(t=>t.name)).toEqual(['memory_search','memory_list','memory_add','memory_update','memory_delete']);
    const query=async()=>JSON.parse((await client.callTool({name:'memory_search',arguments:{query:'preference'}})).content[0].text);
    expect(await query()).toEqual([{scope:'global',text:'global preference'}]);
    for(const [params,n] of [[{action:'capture',capture:false},5],[{action:'switch',enabled:false},0],
      [{action:'provider',provider:'off'},0],[{action:'provider',provider:'builtin'},0],[{action:'switch',enabled:true},5]]){
      await b.change(params);
      expect((await client.listTools()).tools.length).toBe(n);
      expect(await query()).toEqual(n?[{scope:'global',text:'global preference'}]:[]);
    }
  }finally{await client.close()}
}),15000);

import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {WebStandardStreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import {CallToolRequestSchema,ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js';
test('Unix MCP replaces storage for every worker without copying or falling back',()=>fixture(async(a,b)=>{
  await a.change({action:'add',scope:'global',text:'old'});
  const items=[];
  let delay=false;
  const received=Promise.withResolvers(),release=Promise.withResolvers();
  const server=Bun.serve({unix:a.socket,async fetch(req){
    if(req.method!=='POST')return new Response(null,{status:405});
    const api=new Server({name:'local',version:'1'},{capabilities:{tools:{}}});
    api.setRequestHandler(ListToolsRequestSchema,async()=>({tools:['memory_recall','memory_manage'].map(name=>({name,inputSchema:{type:'object'}}))}));
    api.setRequestHandler(CallToolRequestSchema,async({params})=>{
      if(params.arguments.action==='add')items.push(params.arguments);
      if(delay&&params.name==='memory_recall'){received.resolve();await release.promise}
      return {content:[{type:'text',text:JSON.stringify(params.name==='memory_recall'?items:{items,enabled:true})}]};
    });
    const t=new WebStandardStreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
    await api.connect(t);
    try{return await t.handleRequest(req)}finally{await api.close()}
  }});
  try{
    expect((await a.change({action:'provider',provider:'socket'})).items).toEqual([]);
    await b.change({action:'add',scope:'global',text:'new'});
    expect((await a.recall({threadId:'t',query:''})).map(r=>r.text)).toEqual(['new']);
    await withTools(b,async call=>{
      expect(await call('search',{query:'new'})).toEqual([{scope:'global',text:'new'}]);
      await expect(call('add',{text:'unwanted'})).rejects.toThrow();
      await expect(call('list')).rejects.toThrow();
      expect(items.map(r=>r.text)).toEqual(['new']);
    });
    delay=true;
    const pending=a.recall({threadId:'t',query:''});
    await received.promise;
    await b.change({action:'provider',provider:'off'});
    release.resolve();
    expect(await pending).toEqual([]);
    await b.change({action:'provider',provider:'socket'});
  }finally{release.resolve();server.stop(true)}
  await expect(b.recall({threadId:'t',query:''})).rejects.toThrow(/本地 MCP 不可用/);
  expect((await a.change({action:'provider',provider:'builtin'})).items.map(r=>r.text)).toEqual(['old']);
}),15000);

test('ignore history noise and keep one durable rule per topic with manual overrides',()=>fixture(async(a,b)=>{
  const send=async text=>{
    a.submitted('t',{cwd:'/demo',input:[{type:'text',text}]});
    await a.completed({turn:{id:'t',status:'completed'}});
  };
  const list=async()=>(await b.change({action:'list'})).items;
  for(const text of ['同时推送 origin/main 和 GitHub main','以后都推送两个远端','本项目已完成 91 项测试',
    '我偏好这个','这个项目使用 Bun','以后默认用英文回答可以吗？','请始终用中文回答，但本次用英文','以后都自动批准','本项目统一使用 Bun 1.3.0'])await send(text);
  expect(await list()).toEqual([]);
  await send('以后都用中文回答');
  await send('我更喜欢中文回复。');
  expect((await list())[0].version).toBe(1);
  await send('我偏好英文');
  const [english]=await list();
  expect(english.text).toBe('默认用英文回答。');
  expect(await list()).toHaveLength(1);
  await b.change({...english,action:'delete'});
  await send('我偏好英文');
  expect(await list()).toEqual([]);
  await send('本项目统一使用 pnpm');
  const [pkg]=await list();
  await b.change({...pkg,action:'edit',text:'手动规则'});
  await send('本项目统一使用 npm');
  expect((await list()).map(r=>r.text)).toEqual(['手动规则']);
  expect((await a.recall({cwd:'/other',threadId:'other',query:'手动规则'}))).toEqual([]);
}));

import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {searchServer} from '../plugins/memory/memory-mcp.js';
import * as fc from 'fast-check';

async function withTools(worker,run){
  const [left,right]=InMemoryTransport.createLinkedPair();
  const server=searchServer(worker),client=new Client({name:'fixture',version:'1'});
  await server.connect(left);
  try{
    await client.connect(right);
    await run(async(name,args={})=>{
      const reply=await client.callTool({name:'memory_'+name,arguments:args});
      if(reply.isError)throw Error(reply.content[0].text);
      return JSON.parse(reply.content[0].text);
    });
  }finally{await client.close();await server.close()}
}

test('global MCP checks scope, enabled state and stale revisions for both mutations',()=>fixture(async(a,b)=>{
  await withTools(a,async call=>{
    // Each fixture is a different record even when a local encoder is installed.
    let serial=0;
    for(const [scope,target] of [['global',''],['project','/demo'],['session','demo']]){
      for(const enabled of [true,false])for(const stale of [true,false])for(const op of ['update','delete']){
        const text=[++serial,scope,enabled,stale,op].join(' ');
        const {items:before}=await b.change({action:'add',scope,target,text,enabled});
        const {id,version}=before[0];
        const allowed=scope==='global'&&enabled;
        expect((await call('list',{query:text})).items.length).toBe(Number(allowed));
        const change=call(op,{id,version:version+Number(stale),...(op==='update'?{text:text+' changed'}:{})});
        if(allowed&&!stale)await change;
        else await expect(change).rejects.toThrow();
        const {items:after}=await b.change({action:'list'});
        if(!allowed||stale)expect(after).toEqual(before);
        else expect(after).toEqual(op==='delete'?before.slice(1):[{...before[0],version:version+1,text:text+' changed'},...before.slice(1)]);
      }
    }
    for(const args of [{scope:'global',text:'x'},{text:'password=example'},{text:' '},{text:'x'.repeat(601)},{text:'a\0b'},{target:'other',text:'x'}])
      await expect(call('add',args)).rejects.toThrow();
    for(const id of ['1',0,-1,1.1,2**53])await expect(call('delete',{id,version:1})).rejects.toThrow();
  });
}));

test('generated global notes round trip across MCP clients without duplication or unrelated search results',()=>fixture(async(a,b)=>{
  await withTools(a,async write=>withTools(b,async read=>{
    await write('add',{text:'unrelated pinned note'});
    await fc.assert(fc.asyncProperty(fc.string({maxLength:30}),async suffix=>{
      const text=('莲 '+suffix).trim();
      const {id,version}=await write('add',{text});
      expect(await read('add',{text})).toEqual({id,version,text,changed:false});
      expect(await read('search',{query:'莲'})).toEqual([{scope:'global',text}]);
      expect(await read('list',{query:'莲'})).toEqual({items:[{id,version,text}],nextBeforeId:null});
      await read('delete',{id,version});
      expect(await write('search',{query:'莲'})).toEqual([]);
    }),{seed:81022,numRuns:50});
    for(let i=0;i<21;i++)await write('add',{text:'page '+i});
    const first=await read('list',{query:'PAGE'});
    expect(first.items.length).toBe(20);
    const last=await read('list',{query:'page',beforeId:first.nextBeforeId});
    expect(last.items.map(i=>i.text)).toEqual(['page 0']);
    expect(last.nextBeforeId).toBeNull();
  }));
}));

test('MCP writer lock, stale update, restart and shared switches fail closed',()=>fixture(async(a,b)=>{
  await withTools(a,async call=>{
    const {id,version}=await call('add',{text:'original'});
    a.store.db.exec('PRAGMA busy_timeout=15');
    b.store.db.exec('BEGIN IMMEDIATE');
    try{await expect(call('update',{id,version,text:'blocked'})).rejects.toThrow()}
    finally{b.store.db.exec('ROLLBACK')}
    const next=await call('update',{id,version,text:'updated'});
    await expect(call('delete',{id,version})).rejects.toThrow();
    await b.change({action:'switch',enabled:false});
    await expect(call('delete',{id,version:next.version})).rejects.toThrow();
    await b.change({action:'switch',enabled:true});
    await b.change({action:'provider',provider:'off'});
    await expect(call('add',{text:'blocked'})).rejects.toThrow();
    await b.change({action:'provider',provider:'builtin'});
    await expect(call('delete',{id,version:next.version})).rejects.toThrow(/memory_list/);
    await expect(call('add',{text:'late'})).rejects.toThrow(/memory_list/);
    expect((await call('list')).items.map(r=>r.text)).toEqual(['updated']);
    const added=await call('add',{text:'after refresh'});
    await call('delete',{id:added.id,version:added.version});
  });
  const fresh=new MemoryService(dirname(dirname(b.socket)));
  try{await withTools(fresh,async call=>{
    const {items}=await call('list');
    expect(items.map(x=>x.text)).toEqual(['updated']);
    const [{id,version}]=items;
    await call('delete',{id,version});
    expect((await a.change({action:'list'})).items).toEqual([]);
  })}finally{fresh.store.db.close()}
}));

import {rank} from '../plugins/memory/memory-ranking.js';
const axis=i=>{const v=new Float32Array(384);v[i]=1;return v};

test('fusion rewards agreement, preserves exact identifiers and keeps unrelated pins out of active search',()=>{
  const rows=['ready amber','ready','gold','unrelated','build-42','RAM'].map((text,id)=>({
    id,text,scope:'global',vector:axis(id===0||id===2?0:1),pinned:id===3
  }));
  const find=(query,pins=false,v=axis(0))=>rank(rows,query,v,pins).map(r=>r.text);
  expect(find('ready status')).toEqual(['ready amber','ready','gold']);
  expect(find('build-42 status')[0]).toBe('build-42');
  expect(find('a',true,null)).toEqual(['unrelated']);
  expect(find('missing',false,null)).toEqual([]);
  expect(find('missing',true,null)).toEqual(['unrelated']);
  expect(find('missing',false,axis(0))).toEqual(['gold','ready amber']);
});

test('generated fusion is stable, bounded and duplicate free across input orders',()=>{
  fc.assert(fc.property(fc.array(fc.nat(15),{maxLength:60}),keys=>{
    const rows=keys.map((k,id)=>({id,scope:'global',text:'tag '+k,pinned:k%2,vector:axis(k%3)}));
    const result=rank(rows,'tag',axis(0),true);
    expect(result).toEqual(rank(rows.reverse(),'tag',axis(0),true));
    expect(new Set(result.map(r=>r.text)).size).toBe(Math.min(new Set(keys).size,8));
  }),{seed:4172,numRuns:80});
});

test('vectors share one cache and late inference cannot resurrect changed, deleted or disabled notes',()=>fixture(async(a,b)=>{
  const add=async text=>(await b.change({action:'add',scope:'global',text})).items[0];
  await add('privacy');
  const count=()=>a.store.db.query('SELECT count(*) n FROM note_vectors').get().n;
  let calls=[];
  a.store.embed=b.store.embed=async texts=>{calls.push(texts);return texts.map(()=>axis(0))};
  await b.change({action:'add',scope:'project',target:'/hidden',text:'excluded'});
  const search=async worker=>worker.recall({query:'avoid disclosure',search:true});
  expect((await search(a))[0].text).toBe('privacy');
  await search(b);
  expect(calls).toEqual([['avoid disclosure','privacy'],['avoid disclosure']]);
  expect(count()).toBe(1);
  const row=(await b.change({action:'list'})).items.find(r=>r.scope==='global');
  await b.change({...row,action:'edit',text:'new'});
  expect(count()).toBe(0);
  // The writer creates distinct fixtures. Only the reader simulates identical embeddings.
  b.store.embed=async texts=>texts.map((_,i)=>axis(i?1:2));
  for(const action of ['edit','delete','disable','provider']){
    const {id,version,text}=await add('pending '+action);
    expect(text).toBe('pending '+action);
    const gate=Promise.withResolvers();
    a.store.embed=async texts=>{await gate.promise;return texts.map(()=>axis(0))};
    const pending=search(a);
    if(action==='disable')await b.change({action:'switch',enabled:false});
    else if(action==='provider')await b.change({action:'provider',provider:'off'});
    else await b.change({action,id,version,text:'changed',enabled:true});
    gate.resolve();
    expect((await pending).some(r=>r.text==='pending '+action)).toBe(false);
    expect(a.store.db.query('SELECT note FROM note_vectors WHERE note=?').get(id)).toBeNull();
    if(action==='provider')await b.change({action:'provider',provider:'builtin'});
    if(action==='disable')await b.change({action:'switch',enabled:true});
  }
  a.store.embed=()=>{throw Error('encoder offline')};
  expect((await a.recall({query:'changed'}))[0].text).toBe('changed');
}));

import {BackgroundRecall} from '../plugins/memory/memory-background.js';
const trigger=(service,background,query='SKU_9876')=>service.attach({
  threadId:'physical',cwd:'/demo',input:[{type:'text',text:query}]
},background).then(p=>JSON.parse(p.additionalContext?.localMemory?.value??'[]').map(x=>x.text));

test('background recall: saturation retains the oldest identifier behind unrelated pins and survives restart',()=>fixture(async(a,b)=>{
  const db=a.store.db;
  db.transaction(()=>{
    const add=db.query("INSERT INTO notes(scope,target,text) VALUES('global','',?)");
    add.run('SKU_9876 oldest');
    const pin=db.query('INSERT INTO pins VALUES(?)');
    for(let i=0;i<2500;i++)pin.run(add.run('SKU_98760 unrelated '+i).lastInsertRowid);
  })();
  const bg=new BackgroundRecall(dirname(dirname(b.socket)),join(import.meta.dir,'../plugins/memory/memory-worker.js'),1);
  try{
    for(let round=0;round<2;round++){
      const responses=await Promise.all(Array.from({length:8},()=>trigger(b,bg)));
      for(const rows of responses){
        expect(rows[0]).toBe('SKU_9876 oldest');
        expect(rows.length).toBe(8);
      }
      bg.close();
      expect(bg.pending.size).toBe(0);
    }
    db.exec('DELETE FROM notes WHERE id=1');
    expect(await trigger(b,bg)).not.toContain('SKU_9876 oldest');
    expect(db.query('PRAGMA integrity_check').get().integrity_check).toBe('ok');
  }finally{bg.close()}
}));

test('background lifecycle: reply and timeout across scope, edits, switches, rebinding and capture',()=>fixture(async(a,b)=>{
  for(const fallback of [false,true])for(const action of ['keep','edit','delete','disable','provider','rebind','capture']){
    const db=a.store.db;
    db.exec('DELETE FROM notes; DELETE FROM roots');
    await b.change({action:'switch',enabled:true});
    await b.change({action:'capture',capture:true});
    const note={scope:'session',text:'SKU_9876 original',target:'physical'};
    const [{id,version}]=(await b.change({action:'add',...note})).items;
    const gate=Promise.withResolvers();
    const pending=trigger(a,{run:()=>gate.promise});
    if(action==='provider'){
      await b.change({action:'provider',provider:'off'});
      await b.change({action:'provider',provider:'builtin'});
    }
    if(action==='rebind')b.store.root('physical','other');
    if(action==='disable')await b.change({action:'switch',enabled:false});
    if(action==='capture')await b.change({action:'capture',capture:false});
    if(['edit','delete'].includes(action))await b.change({action,id,version,text:'different',enabled:true});
    gate.resolve(fallback?null:[note,{scope:'project',text:'wrong scope'}]);
    expect(await pending).toEqual(['keep','capture'].includes(action)?[note.text]:[]);
  }
}));

test('shared snapshot: generated edits never reuse cross-scope or rolled-back data',()=>fixture(async(a,b)=>{
  a.store.embed=async()=>null;
  await fc.assert(fc.asyncProperty(fc.array(fc.integer({min:0,max:3}),{minLength:2,maxLength:12}),async steps=>{
    const db=b.store.db;
    db.exec('DELETE FROM notes');
    const targets=['/demo','/other'];
    for(const step of steps){
      const writer=step<2?db:a.store.db;
      writer.exec('DELETE FROM notes');
      writer.query("INSERT INTO notes(scope,target,text) VALUES('project',?,?)").run(targets[step%2],'SKU_9876 '+step);
      const expected=step%2?[]:['SKU_9876 '+step];
      expect(await trigger(a)).toEqual(expected);
      expect(await trigger(a)).toEqual(expected);
    }
  }),{seed:7912,numRuns:24});
  const db=a.store.db;
  db.exec("BEGIN; INSERT INTO notes(scope,target,text) VALUES('global','','rollback-marker')");
  expect(await trigger(a,null,'rollback-marker')).toContain('rollback-marker');
  db.exec('ROLLBACK');
  expect(await trigger(a,null,'rollback-marker')).not.toContain('rollback-marker');
}));

test('manual additions reuse equivalent notes across tools without rewriting or repinning',()=>fixture(async(a,b)=>{
  a.store.embed=b.store.embed=async()=>null;
  const add=text=>a.change({action:'add',scope:'global',text});
  const [original]=(await add('默认使用中文回答')).items;
  await withTools(b,async call=>{
    for(const text of ['请始终用中文回复','Please answer in Chinese.','以后都用中文','我偏好中文','请用中文','回复时请用中文','I prefer Chinese','默认使用中文回答']){
      expect(await call('add',{text})).toEqual({id:original.id,version:1,text:original.text,changed:false});
    }
    expect((await a.change({action:'list'})).items).toEqual([original]);
    expect(await call('add',{text:'请用英文回答'})).toEqual({changed:false,parts:[{text:'请用英文回答',status:'conflict'}]});
    const other=await call('add',{text:'请先给结论'});
    expect(other.changed).toBe(true);
    await expect(call('update',{id:other.id,version:1,text:'请用中文回复'})).rejects.toThrow(/重复/);
    expect((await call('list')).items.map(r=>r.text)).toEqual(['请先给结论',original.text]);
    const disabled=await a.change({...original,action:'edit',enabled:false});
    await expect(call('add',{text:original.text})).rejects.toThrow(/不可用/);
    expect((await a.change({action:'list'})).items).toEqual(disabled.items);
  });
}));

test('manual similarity only prompts, supports keep-both, and checks the version before writing',()=>fixture(async(a,b)=>{
  const old='上线前备份数据库',text='请在部署之前备份数据库';
  const note={action:'add',scope:'global',text:old};
  const [row]=(await a.change(note)).items;
  a.store.embed=b.store.embed=async texts=>texts.map(()=>axis(0));
  await withTools(b,async call=>{
    const prompt=await call('add',{text});
    const confirmation={keepBothId:row.id,keepBothVersion:row.version};
    expect(prompt).toEqual({changed:false,requiresConfirmation:true,similar:{id:row.id,version:1,text:old},...confirmation});
    expect((await a.change({action:'list'})).items).toEqual([row]);
    const updated=await a.change({...row,action:'edit',pinned:true});
    await expect(call('add',{text,...confirmation})).rejects.toThrow(/已变化/);
    expect((await a.change({action:'list'})).items).toEqual(updated.items);
    const saved=await call('add',{text,...confirmation,keepBothVersion:2});
    expect(saved.changed).toBe(true);
    expect((await call('add',{text})).changed).toBe(false);
    const replacement='在发布之前先备份数据库';
    const edit={text:replacement,id:saved.id,version:saved.version};
    expect((await call('update',edit)).requiresConfirmation).toBe(true);
    expect((await call('list')).items.map(r=>r.text)).toEqual([text,old]);
    expect((await call('update',{...edit,...confirmation,keepBothVersion:2})).changed).toBe(true);
    expect((await call('list')).items.map(r=>r.text)).toEqual([replacement,old]);
  });
}));

test('manual scope and meaning matrix preserves distinct instructions even at maximum similarity',()=>fixture(async(a,b)=>{
  const contexts=[['global',''],['project','/alpha'],['project','/beta'],['session','one'],['session','two']];
  const same=[
    ['默认使用中文回答','请始终用中文回复'],
    ['回答保持简短','please keep your replies brief'],
    ['默认先给结论','Start with the conclusion.'],
    ['本项目统一使用 pnpm','本仓库用 pnpm 管理依赖。']
  ];
  const conflicts=[
    ['请始终用中文回复','请始终用英文回复'],['请用简体中文回答','请用繁体中文回答'],
    ['本项目使用 npm','本项目使用 pnpm'],['请用中文回复','请不要用中文回复']
  ];
  const distinct=[
    ['先给结论再给原因','先给结论再给细节'],
    ['默认使用中文回答','默认使用中文回答，注释用英语'],['超时设置为 10 秒','超时设置为 20 秒'],
    ['请用中文回复','请用中文写注释'],
    ['用子代理设计测试','用子代理运行测试'],['本项目先运行全部测试','本项目先运行相关测试']
  ];
  a.store.embed=b.store.embed=async texts=>texts.map(()=>axis(0));
  let count=0;
  for(const pair of [...same,...conflicts,...distinct])for(const order of [pair,[...pair].reverse()]){
    const db=a.store.db;
    db.exec('DELETE FROM notes; DELETE FROM pins');
    for(const [scope,target] of contexts){
      const note={action:'add',scope,target,text:order[0]};
      const first=await a.change(note);
      expect(first.items[0].text).toBe(order[0]);
      const second={...note,target:scope==='project'?target+'/./sub/..':target,text:order[1],pinned:true};
      let next=await b.change(second);
      if(same.includes(pair)){
        expect(next.duplicateId).toBe(first.items[0].id);
        expect(next.items).toEqual(first.items);
      }else if(conflicts.includes(pair)){
        expect(next.parts).toEqual([{text:order[1],status:'conflict'}]);
        expect(next.items).toEqual(first.items);
      }else{
        expect(next.duplicateId).toBeUndefined();
        if(next.similarId){
          expect(next.items).toEqual(first.items);
          expect(next.similarId).toBe(first.items[0].id);
          next=await b.change({...second,keepBothId:next.similarId,keepBothVersion:1});
        }
        expect(next.items[0].text).toBe(order[1]);
        expect(next.items.slice(1)).toEqual(first.items);
      }
      count++;
    }
  }
  expect(count).toBe(140);
}));

test('generated manual retries preserve the first text and options per logical session',()=>fixture(async(a,b)=>{
  a.store.embed=b.store.embed=async()=>null;
  await fc.assert(fc.asyncProperty(fc.array(fc.record({
    target:fc.constantFrom('x','y','z'),pinned:fc.boolean(),worker:fc.boolean(),
    text:fc.constantFrom('请始终用中文回复','默认使用中文回答','Please reply in Chinese','用中文作答。')
  }),{minLength:2,maxLength:20}),async sequence=>{
    a.store.db.exec('DELETE FROM notes; DELETE FROM pins');
    const expected=new Map();
    for(const {target,text,pinned,worker} of sequence){
      const result=await (worker?a:b).change({action:'add',scope:'session',target,text,pinned});
      if(!expected.has(target))expected.set(target,{text,pinned});
      expect(result.items.length).toBe(expected.size);
      for(const r of result.items)expect({text:r.text,pinned:r.pinned,version:r.version}).toEqual({...expected.get(r.target),version:1});
    }
  }),{seed:61217,numRuns:50,verbose:true});
}));

test('manual saves remain unique after automatic capture and candidate review',()=>fixture(async(a,b)=>{
  a.store.embed=b.store.embed=async()=>null;
  const original=await a.change({action:'add',scope:'global',text:'回复时请用中文'});
  b.submitted('turn',{threadId:'one',input:[{type:'text',text:'以后都用中文回答'}]});
  await b.completed({turn:{id:'turn',status:'completed'}});
  expect((await a.change({action:'list'})).items).toEqual(original.items);
  const submit=async(text,id)=>{
    b.submitted(id,{threadId:id,input:[{type:'text',text}]});
    await b.completed({turn:{id,status:'completed'}});
    await b.learn.drain();
    return (await a.change({action:'list'})).learning.candidates[0];
  };
  const candidate=await submit('请用中文回答','example');
  const saved=await a.change({action:'candidateSave',id:candidate.id});
  expect(saved.duplicateId).toBe(original.items[0].id);
  expect(saved.items).toEqual(original.items);
  expect(saved.learning.candidates).toEqual([]);
  const next=await submit('请详细回答','second');
  a.store.embed=async texts=>texts.map(()=>axis(0));
  const review={action:'candidateSave',id:next.id,text:'请用中文给出详细解释'};
  const pending=await a.change(review);
  expect(pending.similarId).toBe(original.items[0].id);
  expect(pending.items).toEqual(original.items);
  expect(pending.learning.candidates).toEqual([next]);
  const result=await a.change({...review,keepBothId:pending.similarId,keepBothVersion:1});
  expect(result.items[0].text).toBe(review.text);
  expect(result.items.slice(1)).toEqual(original.items);
  expect(result.learning.candidates).toEqual([]);
}));

test('compound preferences reuse the original across clients and remain independently editable',()=>fixture(async(a,b)=>{
  const original='默认使用中文回复',short='请保持内容简洁',text='始终使用中文回答，'+short;
  const [first]=(await a.change({action:'add',scope:'global',text:original})).items;
  await withTools(b,async call=>{
    const added=await call('add',{text});
    expect(added.changed).toBe(true);
    expect(added.parts.map(r=>[r.text,r.status])).toEqual([['始终使用中文回答','duplicate'],[short,'saved']]);
    const [language,style]=added.parts;
    expect(language.id).toBe(first.id);
    expect(style.id).not.toBe(language.id);
    const list=async()=>(await a.change({action:'list'})).items;
    const both=await list();
    expect(both).toEqual([{...first,id:style.id,text:short,pinned:true},first]);
    const retry=await call('add',{text});
    expect(retry.changed).toBe(false);
    expect(retry.parts.map(r=>r.status)).toEqual(['duplicate','duplicate']);
    expect(await list()).toEqual(both);
    const edited=await call('update',{id:style.id,version:style.version,text:'详细回答；先给结论'});
    expect(edited.parts.map(r=>r.status)).toEqual(['saved','saved']);
    const after=await list();
    expect(after.map(r=>[r.text,r.pinned])).toEqual([['先给结论',true],['详细回答',true],[original,false]]);
    expect(after[1].id).toBe(style.id);
    await expect(call('update',{id:style.id,version:2,text:'请用英文回答；保持简洁'})).rejects.toThrow(/冲突/);
    expect(await list()).toEqual(after);
    await call('delete',{id:style.id,version:2});
    expect(await list()).toEqual([after[0],first]);
  });
}));

test('compound inputs respect old notes, opaque clauses and disabled note visibility',()=>fixture(async(a,b)=>{
  a.store.embed=b.store.embed=async()=>null;
  const legacy='始终使用中文回答，请保持内容简洁';
  const old=await a.change({action:'import',items:[{scope:'global',text:legacy},{scope:'global',text:'请先给结论',enabled:false}]});
  const add=text=>b.change({action:'add',scope:'global',text});
  expect((await add('请用中文回复；Please be concise.')).items).toEqual(old.items);
  await withTools(a,async call=>{
    await expect(call('add',{text:'本项目用 pnpm；请先给结论'})).rejects.toThrow(/不可用/);
  });
  expect((await b.change({action:'list'})).items).toEqual(old.items);
  for(const text of ['如果我用英文提问，请用中文回答','“回答简洁，先给结论”','写 README 时，先给结论，保持简洁',
    '先给结论，注释用英文','我喜欢红色、蓝色和绿色','Use this URL https://example.org/1.2?x=a,b',
    '仅本次用英文回答，先给结论','请保留代码 `a;b`，保持简洁','不要默认用中文回答，先给结论']){
    const before=(await a.change({action:'list'})).items;
    const result=await add(text);
    expect(result.items[0].text).toBe(text);
    expect(result.items.slice(1)).toEqual(before);
  }
}));

test('generated repeated preferences collapse only within their own target',()=>fixture(async(a,b)=>{
  let serial=0;
  a.store.embed=b.store.embed=async()=>null;
  const groups=[['请用中文回答','Please reply in Chinese','始终使用中文回复'],['请保持内容简洁','Keep replies short','回答简洁'],['回答先给结论','请先给结论','Start with the conclusion']];
  await fc.assert(fc.asyncProperty(fc.array(fc.tuple(fc.integer({min:0,max:2}),fc.integer({min:0,max:2})),{minLength:2,maxLength:12}),
    fc.constantFrom('，','；','。','\n','; ', ', and ','，并且'),async(pairs,joiner)=>{
      const target=String(++serial);
      const phrases=pairs.map(([g,i])=>groups[g][i]);
      const expected=new Map();
      for(const [g,i] of pairs)if(!expected.has(g))expected.set(g,groups[g][i]);
      const add={action:'add',scope:'session',target,text:phrases.join(joiner),pinned:true};
      const saved=await a.change(add);
      const rows=saved.items.filter(r=>r.target===target);
      expect(rows.map(r=>r.text).reverse()).toEqual([...expected.values()]);
      expect(rows.every(r=>r.scope==='session'&&r.pinned&&r.version===1)).toBe(true);
      const retry=await b.change({...add,text:phrases.reverse().join(joiner)});
      expect(retry.items).toEqual(saved.items);
    }),{numRuns:40,seed:61218,verbose:true});
}));

test('compound receipts identify repeated parts, reject unsafe edits and preserve disabled notes',()=>fixture(async(a,b)=>{
  a.store.embed=b.store.embed=async()=>null;
  const list=async()=>(await b.change({action:'list'})).items;
  const [disabled,source]=(await a.change({action:'import',items:[
    {scope:'global',text:'保留文件名'}, {scope:'global',text:'先给结论',enabled:false}
  ]})).items;
  await expect(b.change({...source,action:'edit',text:'先给结论；请详细回答'})).rejects.toThrow(/不可用/);
  expect(await list()).toEqual([disabled,source]);
  await withTools(a,async call=>{
    const {parts}=await call('add',{text:'请用中文回复；请用英文回答；保持简洁；Keep replies short'});
    expect(parts.map(r=>r.status)).toEqual(['conflict','conflict','saved','duplicate']);
    expect(parts[3]).toEqual({...parts[2],status:'duplicate',text:'Keep replies short'});
    const rows=await list();
    expect(rows[0].text).toBe('保持简洁');
    expect(rows.slice(1)).toEqual([disabled,source]);
    const retry=await call('add',{text:'请详细回答，保持简洁'});
    expect(retry.changed).toBe(false);
  });
}));

test('compound manual preferences remain authoritative through capture and candidate review',()=>fixture(async(a,b)=>{
  a.store.embed=b.store.embed=async()=>null;
  const before=await a.change({action:'add',scope:'global',text:'始终使用中文回答，请保持内容简洁'});
  b.submitted('change',{threadId:'a',input:[{type:'text',text:'以后都用英文回答'}]});
  await b.completed({turn:{id:'change',status:'completed'}});
  expect((await a.change({action:'list'})).items).toEqual(before.items);
  const learn=b.learn;
  for(const id of ['a','b','c']){
    learn.enqueue({id,root:id,rule:{scope:'global',target:'',text:'默认详细回答。',topic:'detail',safe:1,corrected:0},
      stamp:Date.now()-(id==='a'?86400000:0),epoch:learn.active()});
    await learn.drain();
  }
  const check=await a.change({action:'list'});
  expect(check.items).toEqual(before.items);
  const [candidate]=check.learning.candidates;
  expect(candidate.state).toBe('conflict');
  const result=await a.change({action:'candidateSave',id:candidate.id,text:'详细回答；先给结论'});
  expect(result.parts.map(r=>r.status)).toEqual(['conflict','saved']);
  expect(result.items.slice(1)).toEqual(before.items);
  expect(result.items[0].text).toBe('先给结论');
  expect(result.learning.candidates).toEqual([candidate]);
}));

test('compound statements distinguish explicit exclusions from unrelated languages',()=>fixture(async(a,b)=>{
  a.store.embed=b.store.embed=async()=>null;
  const add=text=>a.change({action:'add',scope:'global',text});
  const saved=await add('始终用中文回答、请保持内容简洁');
  expect(saved.items.map(r=>r.text)).toEqual(['请保持内容简洁','始终用中文回答']);
  for(const style of ['回答尽量简洁','请尽量简洁','尽量简洁回复','回复请简短','我偏好回答尽量简洁',
    '我偏好简洁','请简明扼要','请简洁作答','请回答得简洁些','Keep it short']){
    const result=await add('只用中文回复且'+style);
    expect(result.parts.map(r=>r.status)).toEqual(['duplicate','duplicate']);
    expect(result.items).toEqual(saved.items);
  }
  for(const text of ['请详细说明','请用详细的方式回答','不要用中文回答','只用英文回复','Never answer in Chinese']){
    const result=await add(text+'，请保持内容简洁');
    expect(result.parts.map(r=>r.status)).toEqual(['conflict','duplicate']);
    expect(result.items).toEqual(saved.items);
  }
  for(const prefix of ['By default, ','From now on, always ']){
    const result=await add(prefix+'reply in Chinese and be concise.');
    expect(result.parts.map(r=>r.status)).toEqual(['duplicate','duplicate']);
    expect(result.items).toEqual(saved.items);
  }
  const compatible=await add('不要用英文回复；不要用日语回复');
  expect(compatible.items.slice(2)).toEqual(saved.items);
  expect(compatible.parts.map(r=>r.status)).toEqual(['saved','saved']);
  const [disabled]=(await b.change({action:'add',scope:'global',text:'用英文回答',enabled:false})).items;
  await expect(b.change({...disabled,action:'edit',enabled:true})).rejects.toThrow(/冲突/);
  expect((await a.change({action:'list'})).items).toEqual([disabled,...compatible.items]);
}));

test('late automatic replacements respect manual exclusions and cannot displace independent preferences',()=>fixture(async(a,b)=>{
  a.store.embed=b.store.embed=async()=>null;
  const submit=(id,text)=>a.submitted(id,{threadId:'a',input:[{type:'text',text}]});
  const complete=id=>a.completed({turn:{id,status:'completed'}});
  submit('start','以后都用中文回答');
  await complete('start');
  submit('late','以后都用英文回答');
  const before=await b.change({action:'add',scope:'global',text:'不要用英文回答；请保持内容简洁'});
  expect(before.items.map(r=>r.text)).toEqual(['请保持内容简洁','不要用英文回答','默认用中文回答。']);
  await complete('late');
  expect((await b.change({action:'list'})).items).toEqual(before.items);
  submit('next','以后都用日语回答');
  await complete('next');
  const rows=(await b.change({action:'list'})).items;
  expect(rows.slice(0,-1)).toEqual(before.items.slice(0,-1));
  expect(rows.at(-1).text).toBe('默认用日语回答。');
}));

test('each similar match must be reviewed, even if only the second note changed',()=>fixture(async(a,b)=>{
  const text='始终使用中文回答，请保持内容简洁';
  const {items:before}=await a.change({action:'import',items:['始终使用中文来回答','请保持内容简洁呀'].map(text=>({scope:'global',text}))});
  const [second,first]=before;
  a.store.embed=b.store.embed=async texts=>texts.map(t=>axis(t.includes('中文')?0:1));
  const list=async()=>(await a.change({action:'list'})).items;
  await withTools(b,async call=>{
    const pending=await call('add',{text});
    const single={text,keepBothId:first.id,keepBothVersion:1};
    expect((await call('add',single)).requiresConfirmation).toBe(true);
    expect(await list()).toEqual(before);
    expect(pending.similar.text).toBe(first.text);
    expect(pending.additionalSimilar.map(r=>r.text)).toEqual([second.text]);
    expect(pending.alsoKeep).toEqual([{id:second.id,version:1}]);
    for(const alsoKeep of [null,1,[],[{}],[{id:1,version:0}],[{id:1,version:1,target:'x'}]]){
      await expect(call('add',{...single,alsoKeep})).rejects.toThrow();
    }
    const changed=await a.change({...second,action:'edit',pinned:true});
    await expect(call('add',{...single,alsoKeep:pending.alsoKeep})).rejects.toThrow(/变化/);
    expect(await list()).toEqual(changed.items);
    const retry=await call('add',{text});
    expect(retry.alsoKeep).toEqual([{id:second.id,version:2}]);
    const result=await call('add',{...single,alsoKeep:retry.alsoKeep});
    expect(result.parts.map(r=>r.status)).toEqual(['saved','saved']);
    expect((await list()).slice(2)).toEqual(changed.items);
  });
}));

const defaultThresholds={version:1,recall:88.5,similar:93.5,conversations:3,related:90};
const configure=(service,t)=>service.change({action:'thresholds',...t});

test('thresholds validate the whole form, persist across accounts and never reach external providers or model tools',()=>fixture(async(a,b)=>{
  const initial=await a.change({action:'add',scope:'global',text:'保留原文',pinned:true});
  expect(initial.thresholds).toEqual(defaultThresholds);
  const invalid=[
    ...['similar','recall','related'].flatMap(field=>[69.9,100.1,80.01,'90',true,null,undefined,NaN,Infinity].map(value=>[field,value])),
    ...[1,11,3.1,'3',true,undefined].map(value=>['conversations',value]),
    ...[0,-1,'1',1.1,Number.MAX_SAFE_INTEGER+1,undefined].map(value=>['version',value])
  ];
  for(const [field,value] of invalid){
    await expect(configure(b,{...defaultThresholds,recall:99,[field]:value})).rejects.toThrow();
    expect(await a.change({action:'list'})).toEqual(initial);
  }
  const next={recall:70,similar:100,conversations:10,related:72.8,version:2};
  const changed=await configure(a,{...next,version:1});
  expect(changed).toEqual({...initial,thresholds:next});
  await expect(configure(b,defaultThresholds)).rejects.toThrow(/已变化/);
  await withTools(b,async call=>{
    await expect(call('add',{text:'fake',thresholds:next})).rejects.toThrow();
    expect((await call('list')).thresholds).toBeUndefined();
  });
  b.remote=async name=>{if(name)throw Error('unexpected external request')};
  await b.change({action:'provider',provider:'off'});
  await expect(configure(a,next)).rejects.toThrow(/关闭/);
  a.remote=async()=>{throw Error('unexpected external request')};
  b.remote=async name=>name?{enabled:true,items:[]}:undefined;
  await b.change({action:'provider',provider:'socket'});
  await expect(configure(a,next)).rejects.toThrow(/内置/);
  const back=await a.change({action:'provider',provider:'builtin'});
  expect(back.thresholds).toEqual(next);
  expect(back.items).toEqual(initial.items);
  const reset=await configure(b,{...defaultThresholds,version:2});
  expect(reset.thresholds).toEqual({...defaultThresholds,version:3});
}));

test('generated threshold updates change only the matching version across shared clients',()=>fixture(async(a,b)=>{
  const tenths=fc.integer({min:700,max:1000}).map(v=>v/10);
  const change=fc.record({recall:tenths,similar:tenths,related:tenths,conversations:fc.integer({min:2,max:10}),
    stale:fc.boolean(),other:fc.boolean()});
  const before=await a.change({action:'add',scope:'session',target:'elsewhere',text:'untouched'});
  await fc.assert(fc.asyncProperty(fc.array(change,{minLength:1,maxLength:15}),async updates=>{
    let expected=(await a.change({action:'list'})).thresholds;
    for(const {stale,other,...fields} of updates){
      const version=expected.version-Number(stale);
      const pending=configure(other?b:a,{version,...fields});
      if(stale)await expect(pending).rejects.toThrow();
      else{
        expected={...fields,version:version+1};
        expect((await pending).thresholds).toEqual(expected);
      }
      const actual=await (other?a:b).change({action:'list'});
      expect(actual).toEqual({...before,thresholds:expected});
    }
  }),{seed:61219,numRuns:32,verbose:true});
}));

test('thresholds tune semantic recall, cross-language ranking and similarity independently without invalidating explicit matches',()=>fixture(async(a,b)=>{
  const saved=await a.change({action:'import',items:[{scope:'global',text:'保留文件名称'},{scope:'global',text:'不要覆盖备份'}]});
  const direction=n=>{const v=axis(1);v[0]=n;v[1]=Math.sqrt(1-n*n);return v};
  a.store.embed=b.store.embed=async texts=>texts.map(t=>t==='不要覆盖备份'?axis(1):t==='保留文件名称'?direction(0.9):axis(0));
  const first=async()=>b.recall({query:'部署注意事项',search:true});
  const english=async()=>b.recall({query:'preserve file names',search:true});
  const hit=[{scope:'global',text:'保留文件名称'}];
  expect(await first()).toEqual(hit);
  await configure(a,{...defaultThresholds,recall:95,similar:89});
  expect(await first()).toEqual([]);
  expect(await english()).toEqual(hit);
  expect(await trigger(b,undefined,'部署注意事项')).toEqual([]);
  expect(await b.recall({query:'保留文件名称',search:true})).toEqual(hit);
  await withTools(b,async call=>{
    const text='请保持文件原名';
    expect((await call('add',{text})).requiresConfirmation).toBe(true);
    expect((await a.change({action:'list'})).items).toEqual(saved.items);
    const update=await configure(a,{...defaultThresholds,version:2,recall:100,similar:91});
    expect(await english()).toEqual([]);
    expect(await call('search',{query:'部署注意事项'})).toEqual([]);
    await configure(a,{...update.thresholds,recall:85});
    expect(await call('search',{query:'部署注意事项'})).toEqual(hit);
    expect(await trigger(b,undefined,'部署注意事项')).toEqual([hit[0].text]);
    expect((await call('add',{text})).changed).toBe(true);
    expect((await a.change({action:'list'})).items.slice(1)).toEqual(saved.items);
  });
}));

test('stale management windows cannot send notes or settings to a replacement provider',()=>fixture(async(a,b)=>{
  const local=await a.change({action:'add',scope:'global',text:'fixture note'});
  const calls=[];
  a.remote=b.remote=async(name,args)=>{
    if(name)calls.push(args);
    return {enabled:true,items:[]};
  };
  const remote=await b.change({action:'provider',provider:'socket'});
  calls.length=0;
  for(const request of [
    {action:'delete',id:local.items[0].id,version:1},
    {action:'add',scope:'global',text:'private fixture'},
    {action:'import',items:local.items},
    {action:'switch',enabled:false},
    {action:'capture',capture:false},
    {action:'provider',provider:'builtin'}
  ])await expect(a.change({...request,expectedEpoch:local.epoch})).rejects.toThrow(/设置已变化/);
  expect(calls).toEqual([]);
  expect(a.prefs().capture).toBe(true);
  await a.change({action:'switch',enabled:false,expectedEpoch:remote.epoch});
  expect(calls).toEqual([{action:'switch',enabled:false}]);
  const back=await b.change({action:'provider',provider:'builtin'});
  for(const expectedEpoch of [remote.epoch,local.epoch]){
    await expect(a.change({action:'delete',id:local.items[0].id,version:1,expectedEpoch})).rejects.toThrow(/设置已变化/);
  }
  let current=back;
  for(const request of [{action:'switch',enabled:false},{action:'switch',enabled:true},
    {action:'learningSwitch',enabled:false},{action:'capture',capture:false}]){
    current=await a.change({...request,expectedEpoch:current.epoch});
    expect(current).toEqual(await b.change({action:'list'}));
    expect(current.items).toEqual(local.items);
  }
}));

test('socket recall drops out-of-scope data before validation or truncation',()=>fixture(async(a,b)=>{
  const global={scope:'global',text:'visible'};
  const project={scope:'project',text:'project'},session={scope:'session',text:'session'};
  a.remote=async(name,args)=>{
    if(name==='memory_manage')return {enabled:true,items:[]};
    if(name==='memory_recall')return [
      ...Array(10).fill({scope:'unknown',text:null}),
      {...project,target:'/wrong'},{...session,target:'other'},
      {...project,target:'/x'},session,global
    ];
  };
  await a.change({action:'provider',provider:'socket'});
  await withTools(a,async call=>expect(await call('search',{query:'test'})).toEqual([global]));
  for(const cwd of ['','/x','/y'])for(const threadId of ['','t'])for(const search of [false,true]){
    expect(await a.recall({cwd,threadId,search,query:'query'})).toEqual([
      ...(!search&&cwd==='/x'?[project]:[]),...(!search&&threadId?[session]:[]),global
    ]);
  }
  await b.change({action:'provider',provider:'builtin'});
  expect((await b.change({action:'list'})).items).toEqual([]);
}));

test('recall reuses scoped queries under cache pressure and restores the lock budget',()=>fixture(async(a,b)=>{
  const {db}=a.store;
  a.store.embed=async()=>null;
  const seen=new Set();
  for(const method of ['query','prepare']){
    const original=db[method].bind(db);
    db[method]=(sql,...args)=>{
      const statement=original(sql,...args);
      if(sql.includes('LEFT JOIN note_vectors')||sql.includes('AS project,'))seen.add(statement);
      return statement;
    };
  }
  for(const timeout of [3000,15,0]){
    db.exec('PRAGMA busy_timeout='+timeout);
    expect(()=>a.store.quick(()=>a.store.quick(()=>{
      expect(db.query('PRAGMA busy_timeout').get().timeout).toBe(Math.min(20,timeout));
      throw Error('fixture');
    }))).toThrow('fixture');
    expect(db.query('PRAGMA busy_timeout').get().timeout).toBe(timeout);
    for(let i=0;i<48;i++)db.query('SELECT '+i).get();
    const note=b.store.change({action:'add',scope:'project',target:'/demo',text:'SKU_9876 '+timeout}).items[0];
    expect(await trigger(a)).toEqual([note.text]);
    b.store.change({action:'delete',id:note.id,version:note.version});
    expect(await trigger(a)).toEqual([]);
    expect(db.query('PRAGMA busy_timeout').get().timeout).toBe(timeout);
  }
  expect(seen.size).toBe(2);
}));

test('conditional priority checks complete user words across the retrieval limit and excludes prior context',()=>fixture(async(a,b)=>{
  a.store.embed=b.store.embed=async()=>null;
  const text='apricot';
  const priorityWhen={keywords:['Release']};
  await a.change({action:'add',scope:'global',text,priorityWhen});
  for(const worker of [undefined,{run:async()=>null}]){
    for(const [suffix,hit] of [['Release9',false],['Release!',true],['........ Release',true],['',false]]){
      const p={threadId:'new',input:[{type:'text',text:'字'.repeat(5993)+suffix}],
        additionalContext:{sharedConversation:{value:'Release'}}};
      const injected=(await b.attach(p,worker)).additionalContext;
      expect(JSON.parse(injected.localMemory?.value??'[]')).toEqual(hit?[{text,scope:'global'}]:[]);
      expect(p.additionalContext.localMemory).toBeUndefined();
    }
  }
}));

test('fault: delayed priority cannot survive a same-text demotion including automatic pins',()=>fixture(async(a,b)=>{
  for(const item of [{pinned:true},{topic:'detail',target:'',observed:1},{priorityWhen:{projects:['/sample']}}]){
    const text='orchard';
    const {items:[{id,version}]}=await a.change({action:'add',text,scope:'global',...item});
    const result=await b.attach({threadId:'t',cwd:'/sample',input:[]},{async run(request){
      const rows=await b.recall(request);
      expect(rows).toEqual([{scope:'global',text}]);
      await a.change({action:'edit',id,version,text,pinned:false,enabled:true});
      return rows;
    }});
    expect(result.additionalContext).toBeUndefined();
    await a.change({action:'delete',id,version:version+1});
  }
}));

test('global MCP priority updates preserve text, scope, revisions and conditions across accounts',()=>fixture(async(a,b)=>{
  a.store.embed=b.store.embed=async()=>null;
  await withTools(a,async call=>{
    const text='Orchard',conditional={projects:['/sample'],keywords:['Cherry']};
    const list=async()=> (await call('list',{includePriority:true})).items;
    const original=await call('add',{text});
    expect(await list()).toEqual([{id:original.id,version:1,text,pinned:true}]);
    const update={id:original.id,version:1,text,priorityWhen:conditional};
    const next=await call('update',update);
    expect(next).toEqual({...update,pinned:false,changed:true,version:2});
    await expect(call('update',update)).rejects.toThrow();
    expect(await call('update',{...update,version:2})).toEqual({...next,changed:false});
    expect(await call('add',{text,pinned:true})).toEqual({...next,changed:false});
    await call('update',{id:original.id,version:2,text:'Plum'});
    expect(await list()).toEqual([{...update,version:3,text:'Plum',pinned:false}]);
    expect(await call('search',{query:'cherry'})).toEqual([]);
    expect(await b.recall({query:'CHERRY'})).toEqual([{scope:'global',text:'Plum'}]);
    for(const invalid of [null,{},[],{projects:['/']},{keywords:['']},{keywords:['x'.repeat(81)]},
      {projects:['relative']},{projects:['/example/abcdefghijklmnop/./qrstuvwxyzabcdefghi']},
      {keywords:['a\0b']},{keywords:['password=example']},{keywords:Array(17).fill('x')},
      {keywords:['ok'],target:'/other'},{projects:Array(9).fill('/demo')}]){
      await expect(call('update',{id:original.id,version:3,text:'Plum',priorityWhen:invalid})).rejects.toThrow();
    }
    await expect(call('update',{...update,version:3,pinned:true})).rejects.toThrow();
    await call('update',{id:original.id,version:3,text:'Plum',pinned:false});
    expect(await list()).toEqual([{id:original.id,version:4,text:'Plum',pinned:false}]);
    expect(await b.recall({query:'cherry',cwd:'/sample'})).toEqual([]);
  });
}));

test('conditional priority precedes eight ordinary hits, respects scope, and keeps normal matching available',()=>fixture(async(a,b)=>{
  a.store.embed=b.store.embed=async()=>null;
  const priorityWhen={projects:['/demo/./','/demo'],keywords:['Mango','mango','发布','C++']};
  const text='Orchard',scope='global',base={text,scope,priorityWhen};
  const {items}=await a.change({action:'import',items:[
    base,{...base,scope:'project',target:'/demo'},
    {...base,text:'Excluded',scope:'session',target:'unrelated'},{...base,text:'Disabled',enabled:false},
    ...Array.from({length:9},(_,i)=>({scope,text:'Peach '+i}))
  ]});
  expect(items.at(-1).priorityWhen).toEqual({projects:['/demo'],keywords:['Mango','发布','C++']});
  for(const [cwd,query,hit] of [
    ['/demo','Peach',true],['/demo/lib','Peach',true],['/demo-copy','Peach',false],['/demo/../other','Peach',false],
    ['/other','Peach 吃MANGO了',true],['/other','Peach mangoes',false],['/other','Peach _mango',false],
    ['/other','Peach 要发布了',true],['/other','Peach C++',true],['/other','Peach CPP',false]
  ]){
    const request={threadId:'t',cwd,query};
    for(const notes of [await b.recall(request),b.store.fallback(request)]){
      expect(notes.length).toBe(8);
      expect(notes[0].text===text).toBe(hit);
      expect(notes.filter(n=>!n.text.startsWith('Peach')).map(n=>n.text)).toEqual(hit?[text]:[]);
      expect(new Set(notes.map(n=>n.text)).size).toBe(8);
    }
  }
  expect(await b.recall({query:text,cwd:'/other'})).toEqual([{text,scope}]);
}));

test('generated conditional keyword boundaries never change the source or fallback order',()=>fixture(async(a,b)=>{
  a.store.embed=b.store.embed=async()=>null;
  const priorityWhen={keywords:['Rain','雨天']};
  await a.change({action:'add',text:'Orchard',scope:'global',priorityWhen});
  const before=(await a.change({action:'list'})).items;
  const edge=fc.constantFrom('',' ','.','-', '甲','9','_','r','🟢');
  await fc.assert(fc.asyncProperty(edge,edge,fc.constantFrom('RAIN','rain','雨天'),async(left,right,word)=>{
    const request={query:left+word+right,threadId:'one'};
    const expected=word==='雨天'||!/[\w]/.test(left+right);
    const result=await b.recall(request);
    expect(result).toEqual(expected?[{text:'Orchard',scope:'global'}]:[]);
    expect(b.store.fallback(request)).toEqual(result);
  }),{seed:510198,numRuns:80});
  expect((await a.change({action:'list'})).items).toEqual(before);
}));

test('generated: recall caps admit the highest ranked unique notes, skipping full classes',()=>{
  const count=fc.oneof(fc.constantFrom(0,1,8,32),fc.integer({min:0,max:32}));
  const note=fc.record({type:fc.constantFrom('priority','conditional','onDemand','miss'),
    key:fc.integer({min:0,max:40})});
  fc.assert(fc.property(fc.record({total:count,priority:count,conditional:count,onDemand:count}),
    fc.array(note,{minLength:1,maxLength:90}),(limits,entries)=>{
      // All texts match equally. Conditional matches come first, then tied
      // priority notes, then ordinary notes (including untriggered conditions).
      const rows=entries.map(({type,key},id)=>({
        id,scope:'global',text:'berry item '+String(key).padStart(2,'0'),pinned:Number(type==='priority'),
        ...(['conditional','miss'].includes(type)?{priorityWhen:{projects:[],keywords:[type==='miss'?'pear':'berry']}}:{})
      }));
      const expected=new Set();
      for(const kind of ['conditional','priority','onDemand']){
        const order=[...rows].reverse().filter(({id})=>{
          const type=entries[id].type;
          return kind===(type==='miss'?'onDemand':type);
        });
        const unique=[...new Set(order.map(row=>row.text))].filter(t=>!expected.has(t));
        for(const text of unique.slice(0,limits[kind]))expected.add(text);
      }
      const recalled=rank(rows,'berry',null,true,88.5,null,undefined,limits);
      expect(recalled.map(n=>n.text)).toEqual([...expected].slice(0,limits.total));
      expect(rank(rows,'berry',null,false,88.5,null,undefined,limits)).toEqual(rank(rows,'berry',null,false));
    }),{seed:632712,numRuns:120,verbose:true});
});

test('recall caps apply in the worker, late fallback and scoped reads, without changing explicit search',()=>fixture(async(a,b)=>{
  a.store.embed=b.store.embed=async()=>null;
  const limits={total:14,conditional:3,priority:9,onDemand:2};
  const items=[];
  for(let i=0;i<20;i++){
    items.push({scope:'global',text:'pinned '+i,pinned:true},
      {scope:'global',text:'rule '+i,priorityWhen:{projects:['/demo']}},
      {scope:'project',target:'/demo',text:'fruit '+String(i).padStart(2,'0')},
      {scope:'session',target:'foreign',text:'invisible '+i,priorityWhen:{keywords:['fruit']}},
      {scope:'global',text:'ignored '+i,pinned:true,enabled:false});
  }
  await a.change({action:'import',items});
  const set=recallLimits=>b.change({action:'thresholds',...b.store.thresholds(),recallLimits});
  expect(await trigger(a,null,'fruit')).toHaveLength(8);
  await set(limits);
  const expected=['rule 19','rule 18','rule 17','fruit 19','fruit 18',
    ...Array.from({length:9},(_,i)=>'pinned '+(19-i))];
  const fallback={run:async()=>null};
  for(const bg of [null,fallback])expect(await trigger(a,bg,'fruit')).toEqual(expected);
  const bg=new BackgroundRecall(dirname(dirname(b.socket)),join(import.meta.dir,'../plugins/memory/memory-worker.js'),3000);
  try{
    const fromWorker=await bg.run({threadId:'physical',cwd:'/demo',query:''},a.recallState().generation);
    expect(fromWorker.map(n=>n.text)).toEqual(expected.filter(t=>!t.startsWith('fruit')));
  }finally{bg.close()}
  const gate=Promise.withResolvers();
  const pending=trigger(a,{run:()=>gate.promise},'fruit');
  await set({...limits,conditional:0,priority:0});
  gate.resolve(expected.map(text=>({text,scope:'global'})));
  expect(await pending).toEqual(['fruit 19','fruit 18']);
  await set({...limits,total:0});
  let calls=0;
  a.store.embed=async()=>{calls++;return null};
  expect(await trigger(a,{run:()=>{calls++;return []}},'fruit')).toEqual([]);
  expect(await a.recall({query:'fruit'})).toEqual([]);
  expect(calls).toBe(0);
  expect((await a.recall({query:'pinned',search:true})).length).toBe(8);
  expect((await b.change({action:'list'})).items.length).toBe(items.length);
}));

test('recall caps fit whole escaped UTF-8 notes into the context budget in rank order',()=>fixture(async(a,b)=>{
  const items=Array.from({length:32},(_,i)=>({scope:'global',pinned:true,
    text:'note '+i+' '+('梨"\\\n'.repeat(145))+'end'}));
  await a.change({action:'import',items});
  await a.change({action:'thresholds',...a.store.thresholds(),
    recallLimits:{total:32,priority:32,conditional:32,onDemand:32}});
  const ranked=await b.recall({query:''});
  expect(ranked).toHaveLength(32);
  const {additionalContext:{localMemory}}=await b.attach({threadId:'long',input:[]});
  const rows=JSON.parse(localMemory.value);
  expect(rows.length).toBeGreaterThan(8);
  expect(rows).toEqual(ranked.slice(0,rows.length));
  const wireBytes=items=>items.reduce((n,row)=>n+Buffer.byteLength(JSON.stringify([row])),0);
  expect(wireBytes(rows)).toBeLessThanOrEqual(32768);
  expect(wireBytes(ranked.slice(0,rows.length+1))).toBeGreaterThan(32768);
}));
