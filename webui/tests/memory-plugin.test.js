import {traverse} from './state-graph.js';
import {test,spyOn} from 'bun:test';
import fs from 'node:fs';
import {join} from 'node:path';
import {check,generated,fc,fault,rules,temporary,matrix} from './resilience/support.js';
import {MemoryService} from '../plugins/memory/memory-mcp.js';
import {MemoryHost as WorkstationPlugins} from '../plugins/memory/memory-host.js';
import {activatePlugin} from '../plugin-runtime.js';
import {pluginClient,pluginTransport} from '../public/plugin-client.js';
import {parseBridgeMessage} from '../plugin-wire.js';
import {Conversations} from '../shared-conversations.js';
import manifest from '../plugins/memory/ui/cage-memory.manifest.json' with {type:'json'};

const id='cage.memory',write=()=>({requestId:crypto.randomUUID(),confirmed:true});
const text='Use red apples for examples';
const tools=Object.fromEntries(manifest.contributes.mcp.tools.map(k=>[k,{inputSchema:{type:'object'}}]));
const request=async(method,p)=>{
  if(method==='thread/list')return {data:[]};
  if(method==='thread/read')return {thread:{id:p.threadId,ephemeral:false,cwd:'/demo'}};
  if(method==='config/read')return {config:{mcp_servers:{cage_memory:{command:'bun',args:['fixture']}}}};
  if(method==='mcpServerStatus/list')return {data:[{name:'cage_memory',runtimeStatus:null,tools}]};
  throw Error(method);
};
function fixture(run){
  return temporary(async home=>{
    const services=[];
    function open(stationId){
      const service=new MemoryService(home,20);
      service.store.embed=async()=>null;
      const host=new WorkstationPlugins({stationId,request,command:'bun',script:'fixture',memory:()=>service});
      const api=pluginClient(pluginTransport((method,p)=>{
        check.equal(method,'host/cagePlugins');
        return host.rpc(p);
      }));
      const item={host,service,api,notes:async()=>(await service.change({action:'list'})).items};
      services.push(item);
      return item;
    }
    try{await run(open('a'),open('b'),open)}
    finally{for(const {host,service} of services){host.close();service.store.db.close()}}
  });
}
fault('failed first identity write leaves the station usable and never replaces a peer or damaged identity',()=>temporary(async home=>{
  const directory=join(home,'codex-cage'),path=join(directory,'plugin-instance');
  const service=new MemoryService(home);
  service.store.embed=async()=>null;
  const hosts=[];
  const open=()=>{
    const host=new WorkstationPlugins({codexHome:home,request,command:'bun',script:'fixture',memory:()=>service});
    hosts.push(host);
    return pluginClient(pluginTransport((method,p)=>host.rpc(p)));
  };
  const input={scope:'global',text},w=write();
  const realWrite=fs.writeFileSync;
  try{
    const api=open(),{entry}=await api.get(id);
    const failure=spyOn(fs,'writeFileSync').mockImplementationOnce((file,data,options)=>{
      realWrite(file,data.slice(0,5),options);
      throw Object.assign(Error('interrupted'),{code:'ENOSPC'});
    });
    try{await check.rejects(api.run(entry,'add',input,w),{code:'plugin_unavailable'})}
    finally{failure.mockRestore()}
    check.deepEqual(fs.readdirSync(directory),[]);
    check.deepEqual((await service.change({action:'list'})).items,[]);
    const winner=crypto.randomUUID(),realLink=fs.linkSync;
    const race=spyOn(fs,'linkSync').mockImplementationOnce((from,to)=>{
      check.equal(to,path);
      check.match(fs.readFileSync(from,'utf8'),/^[a-f0-9-]{36}$/);
      realWrite(path,winner,{flag:'wx',mode:0o600});
      realLink(from,to);
    });
    let receipt;
    try{({receipt}=await api.run(entry,'add',input,w))}
    finally{race.mockRestore()}
    check.equal(fs.readFileSync(path,'utf8'),winner);
    check.deepEqual(fs.readdirSync(directory),['plugin-instance']);
    check.deepEqual(await open().receipt(id,w.requestId),receipt);
    fs.writeFileSync(path,'partial');
    await check.rejects(open().receipt(id,w.requestId),{code:'plugin_unavailable'});
    check.equal(fs.readFileSync(path,'utf8'),'partial');
    check.equal((await service.change({action:'list'})).items.length,1);
  }finally{
    for(const host of hosts)host.close();
    service.store.db.close();
  }
}));

test('commit, lost reply, independent peer, restart, canonical replay and conflict',()=>fixture(async(a,b,open)=>{
  const {entry}=await a.api.get(id),w=write();
  const input={scope:'global',text};
  const {receipt}=await a.api.run(entry,'add',input,w);
  check.equal(receipt.outcome,'committed');
  check.equal((await b.notes())[0].text,text);
  await check.rejects(b.api.receipt(id,w.requestId),{code:'plugin_unknown'});
  a.host.close();
  const c=open('a');
  check.deepEqual(await c.api.receipt(id,w.requestId),receipt);
  const again=await c.api.run(entry,'add',{text,scope:'global'},w);
  check.equal(again.output,undefined);
  check.deepEqual(again.receipt,receipt);
  await check.rejects(c.api.run(entry,'add',{...input,text:'other'},w));
  check.equal((await b.notes()).length,1);
  const rows=c.service.store.db.query('SELECT * FROM plugin_memory_receipts').all();
  check.equal(rows.length,1);
  check(!JSON.stringify(rows).includes(text));
}));
fault('receipt failure rolls back notes, closing or changing thresholds during comparison fences the write',()=>fixture(async(a,b)=>{
  const db=a.host.operations.db;
  db.exec("CREATE TRIGGER block BEFORE INSERT ON plugin_memory_receipts BEGIN SELECT RAISE(ABORT,'fail'); END");
  const first=await a.api.get(id);
  const add=entry=>a.api.run(entry,'add',{scope:'global',text},write());
  await check.rejects(add(first.entry));
  db.exec('DROP TRIGGER block');
  check.deepEqual(await b.notes(),[]);
  for(const close of [false,true]){
    const from=await a.api.get(id),gate=Promise.withResolvers(),entered=Promise.withResolvers();
    a.service.compare=()=>{entered.resolve();return gate.promise};
    const blocked=add(from.entry);
    await entered.promise;
    if(close)a.host.close();
    else{
      const peer=await b.api.get(id);
      peer.config.settings.thresholds.recallPermille++;
      await b.api.configure(peer,peer.config,write());
    }
    gate.resolve();
    await check.rejects(blocked,{code:'plugin_stale'});
    check.deepEqual(await b.notes(),[]);
  }
  await check.rejects(b.host.legacy({action:'add',text,scope:'global'}));
}));
rules('all capture, recall and learning transitions preserve existing notes and invalidate previous views',()=>fixture(async(a,b)=>{
  const initial=await a.api.get(id);
  await a.api.run(initial.entry,'add',{scope:'global',text},write());
  const notes=await b.notes();
  for(const [mode,recall,capture,learning] of matrix(['builtin','off'],[true,false],[true,false],[true,false])){
    const from=await a.api.get(id);
    const next={...from.config,mode,settings:{...from.config.settings,recall,capture,learning}};
    await a.api.configure(from,next,write());
    const peer=await b.api.get(id);
    check.deepEqual(peer.config,next);
    check.equal(peer.entry.views.includes('center'),mode==='builtin'&&recall);
    check.equal(b.service.learn.active()!==undefined,mode==='builtin'&&recall&&capture&&learning);
    if(peer.entry.revision!==from.entry.revision)await check.rejects(a.api.configure(from,next,write()),{code:'plugin_stale'});
    check.deepEqual(b.service.store.change({action:'list'}).items,notes);
  }
}));
test('pagination is bound to actual data and review jobs to the originating workstation',()=>fixture(async(a,b)=>{
  const {entry}=await a.api.get(id);
  await a.api.run(entry,'import',{items:['apple','pear','peach'].map(text=>({text,scope:'global'}))},write());
  const first=await a.api.read(entry,'list',{limit:1});
  const next=await a.api.read(entry,'list',{cursor:first.nextCursor});
  check.deepEqual([...first.items,...next.items],await b.notes());
  await a.api.run(entry,'delete',{id:first.items[0].id,version:1},write());
  await check.rejects(a.api.read(entry,'list',{cursor:first.nextCursor}),{code:'plugin_stale'});
  await check.rejects(a.api.run(entry,'history-review',{days:30},{...write(),confirmed:false}),{code:'plugin_confirmation'});
  const {receipt}=await a.api.run(entry,'history-review',{days:30},write());
  await Bun.sleep(5);
  check.equal((await a.api.job(id,receipt.jobId)).state,'completed');
  await check.rejects(b.api.job(id,receipt.jobId),{code:'plugin_unknown'});
}));
fault('late submit and completion cannot cross turn, thread, epoch or activation',()=>fixture(async(a,b)=>{
  const {host}=a;
  const p={threadId:'A',input:[{type:'text',text:'以后都用中文回答'}]};
  const finish=(threadId,id)=>host.complete({threadId,turn:{id,status:'completed'}});
  const old=host.begin(p);
  host.reset();host.resolve(old,'old');await finish('A','old');
  const late=host.begin(p);
  for(const mode of ['off','builtin']){
    const s=await b.api.get(id);
    await b.api.configure(s,{...s.config,mode},write());
  }
  host.resolve(late,'late');await finish('A','late');
  const accepted=host.begin(p);
  await finish('B','t');
  host.resolve(accepted,'t');
  host.invalidate('B',['t']);
  host.resolve(host.begin({...p,expectedTurnId:'t',input:[{type:'image'}]}),'t');
  for(let i=0;i<513;i++)await finish('other','noise'+i);
  await finish('B','t');
  check.deepEqual(await a.notes(),[]);
  await finish('A','t');
  check.deepEqual((await b.notes()).map(x=>x.text),['默认用中文回答。']);
}));
test('gateway rejects obsolete and pending writers including one stale row in a batch',()=>fixture(async(a,b)=>{
  const profiles=new Map(['a','b'].map(id=>[id,{id,shared:true}]));
  const hub=new Conversations(profiles,(profile,method,p)=>({a,b})[profile.id].host.rpc(p),':memory:');
  try{
    b.service.store.root('next','root');
    hub.db.exec("INSERT INTO links VALUES('root','next','root','a','b','title','[]',0)");
    const save=async(owner,threadId)=>hub.dispatch(profiles.get(owner),{method:'host/cagePlugins',
      params:{apiVersion:1,id,action:'run',operation:'import',expectedGeneration:owner==='a'?a.host.generation:b.host.generation,
        expectedRevision:a.service.pluginSettings().revision,...write(),input:{items:[
          {scope:'global',text:'unrelated'},{scope:'session',threadId,target:'root',text}]}}});
    check.equal((await save('a','root')).type,'rpc/error');
    check.equal((await save('a','next')).type,'rpc/error');
    hub.db.exec('UPDATE links SET pending=1');
    check.equal((await save('b','next')).type,'rpc/error');
    check.deepEqual(await a.notes(),[]);
    hub.db.exec('UPDATE links SET pending=0');
    check.equal((await save('b','next')).type,'rpc/result');
    check.equal((await a.notes()).length,2);
  }finally{hub.db.close()}
}));
generated('escaped duplicate keys fail before routing while arbitrary quoted content survives',fc.string(),value=>{
  const message={method:'host/cagePlugins',params:{input:{text:value}}};
  const raw=JSON.stringify(message);
  check.deepEqual(parseBridgeMessage(raw),message);
  check.throws(()=>parseBridgeMessage(raw.replace('"text":','"te\\u0078t":1,"text":')));
});
rules('plugin registration rejects duplicate handlers, missing grants and post-close calls',()=>{
  const grant={...manifest,permissions:new Set(manifest.permissions)};
  for(const key of ['undeclared','missing','duplicate','ok']){
    let closed=0;
    const open=()=>activatePlugin(manifest,key==='missing'?{...grant,permissions:new Set()}:grant,{activate(h){
      h.operation(key==='undeclared'?'extra':'list',()=>true);
      if(key==='duplicate')h.operation('list',()=>false);
      return ()=>closed++;
    }},'v');
    if(key!=='ok'){check.throws(open);continue}
    const active=open();
    check(active.invoke('operation','list'));
    active.close();active.close();
    check.equal(closed,1);
    check.throws(()=>active.invoke('operation','list'));
  }
});

fault('a stale center cannot write after tool loss, even within the catalog cache TTL',()=>fixture(async(a,b)=>{
  const {entry}=await a.api.get(id);
  const center=pluginClient(pluginTransport((method,p)=>a.host.rpc(p)),'center');
  a.host.request=async(method,p)=>method==='mcpServerStatus/list'?{data:[]}:request(method,p);
  await check.rejects(center.run(entry,'add',{scope:'global',text},write()),{code:'plugin_disabled'});
  check.deepEqual(await b.notes(),[]);
  a.host.request=request;
  await center.run(entry,'add',{scope:'global',text},write());
  check.equal((await b.notes())[0].text,text);
}));

// A retired generation can never be reused. Reopening always creates a new
// instance. No pending work survives disposal in this synchronous fixture.
rules('activation graph: disposal, late calls, reactivation and denied registration',()=>traverse(
  'closed',['closed','open'],['open','call','close','invalid'],async(trace,edge)=>{
    const grant={...manifest,permissions:new Set(manifest.permissions)};
    let active,opens=0,closes=0,reads=0,expected=0,state='closed';
    const retired=[];
    const start=()=>activatePlugin(manifest,grant,{activate(h){
      h.operation('list',(_,call)=>{check(!call.signal.aborted);reads++});
      opens++;
      return ()=>{check(h.signal.aborted);closes++};
    }},crypto.randomUUID());
    for(const action of trace){
      const from=state;
      if(action==='open'&&state==='closed'){active=start();state='open'}
      if(action==='close'&&state==='open'){
        retired.push(active);active.close();active.close();state='closed';
      }
      if(action==='invalid')check.throws(()=>activatePlugin(manifest,{...grant,permissions:new Set()},{
        activate(){throw Error('unauthorized activation')}
      },'denied'),{code:'plugin_forbidden'});
      if(action==='call'&&state==='open'){active.invoke('operation','list',{});expected++}
      for(const old of retired)check.throws(()=>old.invoke('operation','list',{}),{code:'plugin_forbidden'});
      check.equal(reads,expected);
      check.equal(opens-closes,Number(state==='open'));
      edge({action,from,to:state});
    }
    active?.close();
    check.equal(opens,closes);
  },{pairs:true}
));

test('the published clock module runs with no memory grant and is isolated from memory handlers',async()=>{
  const {clock}=await import('../../docs/cage-plugins/v1/clock.ts');
  const {default:definition}=await import('../../docs/cage-plugins/v1/clock.manifest.json');
  const {default:config}=await import('../../docs/cage-plugins/v1/clock.config.json');
  const grant={...definition,permissions:new Set()};
  check.throws(()=>activatePlugin(definition,grant,clock,'v1',{...config,id:'cage.memory'}));
  const plugin=activatePlugin(definition,grant,clock,'v1',config);
  try{
    const result=await plugin.invoke('operation','now',{input:{}});
    check.equal(result.timeZone,'UTC');
    check.match(result.time,/^\d\d:\d\d$/);
    check.throws(()=>plugin.invoke('operation','list',{}));
    check.throws(()=>plugin.invoke('mcp','cage_memory'));
  }finally{plugin.close()}
  check.throws(()=>plugin.invoke('operation','now',{input:{}}));
});

fault('a legacy write needs the original activation even if two homes have identical IDs and epochs',()=>fixture(async(a,b)=>{
  const view=await a.host.legacy({action:'list'});
  const add={action:'add',scope:'global',text,expectedEpoch:view.epoch,
    expectedGeneration:view.expectedGeneration,expectedRevision:view.expectedRevision};
  await check.rejects(b.host.legacy(add),{code:'plugin_stale'});
  await check.rejects(a.host.legacy({...add,expectedGeneration:undefined}),{code:'plugin_stale'});
  check.deepEqual(await b.notes(),[]);
  await a.host.legacy(add);
  const [item]=await b.notes();
  const remove={...add,action:'delete',id:item.id,version:item.version};
  a.host.reset();
  await check.rejects(a.host.legacy(remove),{code:'plugin_stale'});
  check.deepEqual(await b.notes(),[item]);
}));

fault('socket receipt after worker loss becomes unknown without replay, even across restarts',()=>fixture(async(a,b,open)=>{
  let calls=0;
  a.service.remote=async name=>{
    if(!name)return;
    calls++;
    throw Error('reply lost');
  };
  const view=await a.api.get(id);
  await a.api.configure(view,{...view.config,mode:'socket'},write());
  const {entry}=await a.api.get(id),w=write(),input={scope:'global',text};
  const db=a.host.operations.db;
  // Interrupt the final status update after the provider has seen the write.
  db.exec("CREATE TRIGGER interrupted BEFORE UPDATE OF outcome ON plugin_memory_receipts BEGIN SELECT RAISE(ABORT,'stop'); END");
  await check.rejects(a.api.run(entry,'add',input,w));
  db.exec('DROP TRIGGER interrupted');
  check.equal(calls,1);
  check.equal((await a.api.receipt(id,w.requestId)).outcome,'pending');
  a.host.close();
  for(const age of [60000,2*86400000,30*86400000]){
    db.query('UPDATE plugin_memory_receipts SET stamp=? WHERE id=?').run(Date.now()-age,w.requestId);
    const c=open('a');
    c.service.remote=a.service.remote;
    const receipt=await c.api.receipt(id,w.requestId);
    check.equal(receipt.outcome,'unknown');
    check.deepEqual((await c.api.run(entry,'add',input,w)).receipt,receipt);
    await check.rejects(b.api.receipt(id,w.requestId),{code:'plugin_unknown'});
    c.host.close();
  }
  check.equal(calls,1);
}));

test('organization operations require consent and current shared data',()=>fixture(async(a,b)=>{
  const {entry}=await a.api.get(id);
  await a.api.run(entry,'import',{items:[{scope:'global',text:'中文回答，先给结论'}]},write());
  const {dataRevision}=await a.api.read(entry,'list',{limit:100});
  const input={enabled:true,dataRevision};
  await check.rejects(a.api.run(entry,'organization-switch',input,{...write(),confirmed:false}));
  await a.api.run(entry,'organization-switch',input,write());
  await b.service.learn.drain();
  check.equal((await b.notes()).length,2);
  await check.rejects(a.api.run(entry,'organization-switch',{...input,enabled:false},write()));
  const data=await a.api.read(entry,'list',{limit:100});
  const undo={id:data.learning.organization.undoId,dataRevision:data.dataRevision},w=write();
  for(let i=0;i<2;i++)await a.api.run(entry,'organization-undo',undo,w);
  check.deepEqual((await b.notes()).map(n=>n.text),['中文回答，先给结论']);
}));
