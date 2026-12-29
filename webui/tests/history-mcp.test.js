import {test,expect} from 'bun:test';
import {historyCall,historyClient,serveHistory} from '../history-mcp.js';
import {queryHistory,historyTools} from '../history-tools.js';
import {Conversations,transcript} from '../shared-conversations.js';

function fixture(){
  const profiles=new Map(['a','b','c'].map(id=>[id,{id,secret:id.repeat(64),shared:true}]));
  const service=new Conversations(profiles,()=>{throw Error('unexpected worker RPC')},':memory:');
  const turns=transcript([{id:'t',items:[
    {type:'userMessage',content:[{type:'text',text:'第一条需求'},{type:'localImage',path:'private'}]},
    {type:'commandExecution',aggregatedOutput:'private'},
    {type:'reasoning',summary:'private'},
    {type:'agentMessage',text:'第二条需求'},
    {type:'agentMessage',text:'😀中文'.repeat(20000)}
  ]}],'a');
  service.db.query('INSERT INTO links VALUES(?,?,?,?,?,?,?,0)').run('old','current','old','a','b','',JSON.stringify(turns));
  const server=serveHistory(service,'127.0.0.1',0);
  const url=server.url+'mcp';
  const call=(tool,args={},threadId='current',id='b')=>historyCall(profiles.get(id).secret,{threadId,tool,arguments:args},url);
  return {profiles,service,url,call,close(){server.stop(true);service.db.close()}};
}
const data=result=>{
  expect(result.success).toBe(true);
  const text=result.contentItems[0].text;
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(24000);
  expect(text).not.toContain('private');
  return JSON.parse(text);
};

test('MCP handshake, tool discovery, search cursors and text-only context',async()=>{
  const f=fixture();
  const {client,transport}=historyClient(f.profiles.get('b').secret,'current',f.url);
  try{
    await client.connect(transport);
    expect((await client.listTools()).tools.map(t=>t.name)).toEqual(historyTools.map(t=>t.name));
    expect(data(await f.call('history_info'))).toMatchObject({count:3,truncated:true});
    const page=data(await f.call('history_search',{query:'需求',limit:1}));
    expect(page.hits[0].id).toBe(2);
    expect(data(await f.call('history_search',{query:'需求',before:page.nextBefore})).hits[0].id).toBe(1);
    expect(data(await f.call('history_around',{id:1,radius:1})).items.map(i=>i.role)).toEqual(['user','assistant']);
    expect(data(await f.call('history_read',{limit:1})).next).toEqual({start:2});
  }finally{await client.close();f.close()}
});

test('MCP denies unbound calls, other workers, revoked shares and deleted history',async()=>{
  const f=fixture();
  try{
    expect((await fetch(f.url,{method:'POST',body:'{}'})).status).toBe(403);
    for(const args of [['history_read',{threadId:'old'}],['history_read',{limit:99}],
      ['history_search',{query:''}],['history_read',{},'old'],['history_info',{},'current','c'],
      ['history_read',{start:3,offset:1}],['history_delete']]){
      expect((await f.call(...args)).success).toBe(false);
    }
    f.profiles.get('a').shared=false;
    expect((await f.call('history_info')).success).toBe(false);
    f.profiles.get('a').shared=true;
    f.service.db.query("UPDATE links SET history='[]'").run();
    expect((await f.call('history_info')).success).toBe(false);
  }finally{f.close()}
});

test('large escaped messages round-trip through byte-limited pages without splitting emoji',()=>{
  const text='😀\n"\\中文'.repeat(9000);
  const messages=[{text,role:'user'},{text:'target',role:'assistant'}];
  let args={},actual='';
  do{
    const page=queryHistory(messages,'history_read',args);
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(24000);
    for(const item of page.items){
      expect(item.text.isWellFormed()).toBe(true);
      actual+=item.text;
    }
    args=page.next;
  }while(args);
  expect(actual).toBe(text+'target');
  expect(queryHistory(messages,'history_around',{id:2}).items.some(i=>i.id===2)).toBe(true);
});

test('MCP describes limits, distinguishes invalid arguments and pages past ten matches',async()=>{
  const f=fixture();
  const {client,transport}=historyClient(f.profiles.get('b').secret,'current',f.url);
  try{
    await client.connect(transport);
    const tools=(await client.listTools()).tools;
    for(const [name,field,range] of [['history_search','limit','1–10'],['history_read','limit','1–20'],['history_around','radius','0–9']]){
      const description=tools.find(t=>t.name===name).description;
      expect(description).toContain(range);
      const args=name==='history_search'?{query:'需求'}:name==='history_around'?{id:1}:{};
      const result=await f.call(name,{...args,[field]:Number(range.split('–')[1])+1});
      expect(result.success).toBe(false);
      expect(result.contentItems[0].text).toContain(range);
    }
    const items=Array.from({length:12},(_,i)=>({type:'agentMessage',text:'需求'+i}));
    f.service.db.query('UPDATE links SET history=?').run(JSON.stringify([{id:'t',items}]));
    const first=data(await f.call('history_search',{query:'需求',limit:10}));
    const next=data(await f.call('history_search',{query:'需求',before:first.nextBefore}));
    expect(first.hits.length).toBe(10);
    expect([...first.hits,...next.hits].map(h=>h.id)).toEqual(Array.from({length:12},(_,i)=>12-i));
  }finally{await client.close();f.close()}
});

test('fork history is readable by its own worker through MCP, never by an unrelated account',async()=>{
  const f=fixture();
  try{
    const profile=f.profiles.get('b');
    f.service.bindFork(profile,{id:'child',forkedFromId:'current',cwd:'/workspace',originator:'codex-webui'},'current');
    expect(data(await f.call('history_info',{},'child')).count).toBe(3);
    expect(data(await f.call('history_read',{limit:1},'child')).items[0].text).toBe('第一条需求');
    expect((await f.call('history_info',{},'child','c')).success).toBe(false);
    f.profiles.get('a').shared=false;
    expect((await f.call('history_info',{},'child')).success).toBe(false);
  }finally{f.close()}
});

test('signed computer jobs are scoped to a worker, including workers without shared history',async()=>{
  const {computerCall}=await import('../history-mcp.js');
  const {ComputerHub}=await import('../computer.js');
  const f=fixture(),hub=f.service.computer=new ComputerHub(':memory:');
  const url=f.url.replace(/mcp$/,'computer');
  const call=(owner,p)=>computerCall(f.profiles.get(owner).secret,p,url);
  try{
    f.profiles.get('c').shared=false;
    const {id,credential}=hub.agent(hub.ui({action:'pair'}).code,{action:'pair',name:'Local fixture'});
    const {connection}=hub.agent(credential,{action:'connect'});
    const {ticket}=hub.ui({action:'prepare',owner:'c',id,revision:0});
    const bind={action:'bind',threadId:'work',owner:'c',ticket};
    await expect(call('a',bind)).rejects.toThrow();
    await expect(computerCall('invalid',bind,url)).rejects.toThrow();
    await expect(computerCall(f.profiles.get('c').secret,bind,f.url)).rejects.toThrow();
    await call('c',bind);
    await expect(call('c',bind)).rejects.toThrow();
    const job={action:'tool',threadId:'work',owner:'c',turnId:'turn',callId:'read',tool:'cage_computer_observe',arguments:{}};
    expect((await call('a',job)).success).toBe(false);
    expect(hub.agent(credential,{action:'poll',connection}).job).toBeUndefined();
    const reading=call('c',job);
    for(let i=0;!hub.tasks.get(id)?.job&&i<100;i++)await Bun.sleep(5);
    expect(hub.agent(credential,{action:'poll',connection}).job.kind).toBe('observe');
    hub.ui({action:'stop',id});
    expect((await reading).success).toBe(false);
  }finally{f.close();hub.reset();hub.db.close()}
});
