import {test,expect} from 'bun:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {MemoryService} from '../memory-mcp.js';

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
  const p=await b.attach({threadId:'b',cageMemoryRoot:'a',additionalContext:{sharedConversation:{value:'history'}}});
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
  const transport=new StdioClientTransport({command:process.execPath,args:[resolve(import.meta.dir,'../memory-stdio.js')],
    env:{HOME:dirname(dirname(a.socket))}});
  try{
    await a.change({action:'add',scope:'global',text:'global preference'});
    await a.change({action:'add',scope:'project',target:'/demo',text:'private project'});
    await client.connect(transport);
    expect((await client.listTools()).tools.map(t=>t.name)).toEqual(['memory_search','memory_list','memory_add','memory_update','memory_delete']);
    const query=async()=>JSON.parse((await client.callTool({name:'memory_search',arguments:{query:'preference'}})).content[0].text);
    expect(await query()).toEqual([{scope:'global',text:'global preference'}]);
    await b.change({action:'provider',provider:'off'});
    expect(await query()).toEqual([]);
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
import {searchServer} from '../memory-mcp.js';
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
    for(const [scope,target] of [['global',''],['project','/demo'],['session','demo']]){
      for(const enabled of [true,false])for(const stale of [true,false])for(const op of ['update','delete']){
        const text=[scope,enabled,stale,op].join(' ');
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

import {rank} from '../memory-ranking.js';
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
  for(const action of ['edit','delete','disable','provider']){
    const {id,version}=await add('pending '+action);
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

import {BackgroundRecall} from '../memory-background.js';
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
  const bg=new BackgroundRecall(dirname(dirname(b.socket)),join(import.meta.dir,'../memory-worker.js'),1);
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
