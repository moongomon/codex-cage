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
test('real stdio MCP exposes read-only global recall and respects shared off switch',()=>fixture(async(a,b)=>{
  const client=new Client({name:'test',version:'1'});
  const transport=new StdioClientTransport({command:process.execPath,args:[resolve(import.meta.dir,'../memory-stdio.js')],
    env:{HOME:dirname(dirname(a.socket))}});
  try{
    await a.change({action:'add',scope:'global',text:'global preference'});
    await a.change({action:'add',scope:'project',target:'/demo',text:'private project'});
    await client.connect(transport);
    expect((await client.listTools()).tools.map(t=>t.name)).toEqual(['memory_search']);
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
