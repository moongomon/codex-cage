import {traverse} from './state-graph.js';
import {test,spyOn} from 'bun:test';
import fs from 'node:fs';
import {join} from 'node:path';
import {check,generated,fc,fault,rules,temporary,matrix} from './resilience/support.js';
import {validate} from '../plugins/memory/local-memory.js';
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

const socketPath='--socket=/run/testing-service-blue/daemon-service.sock';
const editNote=({id,version,enabled},text)=>({id,version,enabled,text});

rules('edits report actionable reasons, leave rejected records untouched and recover after restart',()=>fixture(async(a,b,open)=>{
  const {entry}=await a.api.get(id);
  await a.api.run(entry,'import',{items:[
    {scope:'global',text:'默认用中文回答。'},
    {scope:'global',text:'待编辑',pinned:true},
    {scope:'global',text:'已停用',enabled:false},
    {scope:'project',threadId:'t',target:'/demo',text:'新主题'}
  ]},write());
  const initial=await b.notes();
  const [project,disabled,live,language]=initial;
  const duplicate='存在重复或不可用的记忆。';
  const conflict='修改内容与其他偏好冲突，原记忆未更改。';
  const length='记忆内容需为 1–600 字。';
  const sensitive='内容可能含敏感信息，未保存。';
  const cases=[
    [live,language.text,duplicate],[live,'Reply in Chinese.',duplicate],
    [disabled,language.text,duplicate],[live,disabled.text,duplicate],
    [live,'请用英语回答',conflict],[live,'先给结论，回答时用英文',conflict],
    [live,'  ',length],[disabled,'🌿'.repeat(301),length],
    [live,'password=sample',sensitive],[disabled,'私钥：样例',sensitive],
    [live,socketPath+' '+'z'.repeat(40),sensitive],
    [live,'--socket=/run/demo/'+'a'.repeat(40)+'.sock',sensitive]
  ];
  for(const [row,value,message] of cases){
    const w=write();
    await check.rejects(a.api.run(entry,'edit',editNote(row,value),w),{code:'plugin_invalid',message});
    await check.rejects(a.api.receipt(id,w.requestId),{code:'plugin_unknown'});
    check.deepEqual(await b.notes(),initial);
  }
  // Another target can contain the same text. A disabled edit stays disabled.
  const changed=await a.api.run(entry,'edit',editNote(disabled,project.text),write());
  check.equal(changed.receipt.outcome,'committed');
  const next='启动方式 '+socketPath+' status';
  const w=write(),input=editNote(live,next);
  const {receipt}=await a.api.run(entry,'edit',input,w);
  const expected=[project,{...disabled,text:project.text,version:2},{...live,text:next,version:2},language];
  check.deepEqual(await b.notes(),expected);
  const peer=await b.api.get(id);
  await check.rejects(b.api.run(peer.entry,'edit',editNote(live,'stale'),write()),
    {code:'plugin_stale',message:'记忆已变化，请刷新后重试。'});
  a.host.close();
  const restarted=open('a');
  check.deepEqual(await restarted.api.receipt(id,w.requestId),receipt);
  check.deepEqual((await restarted.api.run(entry,'edit',input,w)).receipt,receipt);
  check.deepEqual(await restarted.notes(),expected);
}));

fault('an edit never exposes database errors and a failed receipt rolls back the changed record',()=>fixture(async(a,b)=>{
  const {entry}=await a.api.get(id);
  await a.api.run(entry,'add',{text,scope:'global',pinned:true},write());
  const initial=await b.notes(),db=a.host.operations.db,w=write();
  const input=editNote(initial[0],'New text, no extra fields');
  db.exec("CREATE TRIGGER edit_fault BEFORE INSERT ON plugin_memory_receipts BEGIN SELECT RAISE(ABORT,'private diagnostic'); END");
  for(let retry=0;retry<2;retry++){
    await check.rejects(a.api.run(entry,'edit',input,w),e=>{
      check.equal(e.code,'plugin_unavailable');
      check(!e.message.includes('private diagnostic'));
      check(!e.message.includes(input.text));
      return true;
    });
    check.deepEqual(await b.notes(),initial);
    await check.rejects(a.api.receipt(id,w.requestId),{code:'plugin_unknown'});
  }
  db.exec('DROP TRIGGER edit_fault');
  await a.api.run(entry,'edit',input,w);
  check.deepEqual(await b.notes(),[{...initial[0],text:input.text,version:2}]);
}));

generated('short path components stay literal but never hide credentials',fc.record({
  base:fc.constantFrom('/run/','/home/','/var/','/opt/'),
  option:fc.constantFrom('','--socket=','--config='),
  component:fc.integer({min:13,max:23}),
  credential:fc.integer({min:40,max:120})
}),({base,option,component,credential})=>{
  const path=option+base+('a'.repeat(component)+'/').repeat(3)+'daemon.sock';
  const opaque='b'.repeat(credential);
  check.equal(validate(path),path);
  for(const value of [path+' '+opaque,opaque+' '+path,option+base+'daemon/'+opaque+'.sock',
    path+' api_key=fixture',path+' password=fixture',path+' 令牌',path+' sk-'+'x'.repeat(12)])
    check.throws(()=>validate(value),/敏感/);
});

fault('busy and full libraries reject edits atomically and allow a corrected retry',()=>fixture(async(a,b)=>{
  const {entry}=await a.api.get(id);
  const items=Array.from({length:1000},(_,i)=>({scope:'global',text:'记录'+i}));
  await a.service.change({action:'import',items});
  const before=await b.notes(),target=before.at(-1);
  const edit=text=>a.api.run(entry,'edit',editNote(target,text),write());
  a.service.store.db.exec('PRAGMA busy_timeout=20');
  const db=b.service.store.db;
  db.exec('BEGIN IMMEDIATE');
  try{
    await check.rejects(edit('普通修改'),{code:'plugin_busy'});
  }finally{db.exec('ROLLBACK')}
  check.deepEqual(await b.notes(),before);
  // Splitting a compound preference would require one more row. Even its
  // first clause must roll back, leaving the original version valid.
  await check.rejects(edit('用中文回答；回复简洁。'),{code:'plugin_invalid',message:'最多保存 1000 条记忆。'});
  check.deepEqual(await b.notes(),before);
  await edit('普通修改');
  check.deepEqual(await b.notes(),[...before.slice(0,-1),{...target,text:'普通修改',version:target.version+1}]);
}));

const injectionRead=async({api},root,turns,detail=false)=>
  api.read((await api.get(id)).entry,'injections',{root,turns,...(detail?{detail}: {})});

test('accepted prompt shows the actual ordered context after edits, handoff and restart',()=>fixture(async(a,b,open)=>{
  const root='original',threadId='successor',turn='first';
  await a.service.change({action:'capture',capture:false});
  for(const [scope,target,text] of [['global','','Oranges'],['project','/demo','Apples'],['session',root,'Pears'],['session','other','Plums']])
    await a.service.change({action:'add',scope,target,text,pinned:true});
  const p=await a.host.context({threadId,cageThreadRoot:root,cwd:'/demo',input:[{type:'text',text:'Apples'}]});
  const items=JSON.parse(p.additionalContext.localMemory.value);
  check.deepEqual(items.map(i=>i.text).sort(),['Apples','Oranges','Pears']);
  const attempt=a.host.begin(p);
  check.deepEqual(await injectionRead(b,root,[turn]),[]);
  a.host.resolve(attempt,turn);
  a.host.resolve(attempt,'duplicate');
  a.host.resolve(a.host.begin({threadId,expectedTurnId:turn},'turn/steer'),turn);
  check.equal(a.service.pending.size,0);
  for(const item of await b.notes())await b.service.change({action:'delete',id:item.id,version:item.version});
  a.host.resolve(a.host.begin(await a.host.context({threadId,cwd:'/demo',input:p.input})),'empty');
  a.host.close();
  const fresh=open('a');
  check.deepEqual(await injectionRead(fresh,root,['old',turn,'empty','duplicate']),[{turn,count:3},{turn:'empty',count:0}]);
  check.deepEqual(await injectionRead(fresh,root,[turn],true),[{turn,count:3,items}]);
  check.deepEqual(await injectionRead(b,threadId,[turn],true),[]);
  check.deepEqual(await fresh.notes(),[]);
  const before=await b.api.get(id);
  await b.service.change({action:'switch',enabled:false});
  await check.rejects(b.api.read(before.entry,'injections',{root,turns:[turn]}),{code:'plugin_stale'});
  await check.rejects(injectionRead(fresh,root,[turn]),{code:'plugin_disabled'});
  await b.service.change({action:'switch',enabled:true});
  fresh.host.invalidate(threadId,[turn]);
  check.deepEqual(await injectionRead(b,root,[turn,'empty']),[{turn:'empty',count:0}]);
}));

rules('injection reads require one root, unique bounded turns and a single detail target',()=>fixture(async({api,host})=>{
  const {entry}=await api.get(id),root='one',turns=Array.from({length:64},(_,i)=>String(i));
  const read=input=>api.read(entry,'injections',input);
  check.deepEqual(await read({root,turns}),[]);
  for(const input of [{root,turns:[]},{root,turns:[...turns,'64']},{root,turns:['x','x']},
    {root,turns,detail:true},{root,turns,detail:false},{root:'',turns},{root,turns:[1]},{root,turns,extra:true}])
    await check.rejects(read(input),{code:'plugin_invalid'});
  await check.rejects(api.run(entry,'injections',{root,turns},write()),{code:'plugin_invalid'});
  await check.rejects(host.legacy({action:'injections',root,turns}),{code:'plugin_invalid'});
}));

// One start per trace. Rejected and disposed attempts cannot regain an
// acknowledgement. A steer shares the turn but cannot replace its receipt.
rules('injection graph: acknowledgement, duplicate, rejection, replacement and reset',()=>fixture(async(a,b)=>{
  const threadId='chat',p={threadId,input:[]};
  let n=0;
  await traverse('pending',['pending','accepted','lost','removed'],
    ['ack','reject','reset','revert','steer'],async(trace,edge)=>{
      const turn='trace'+n++,attempt=a.host.begin(p);
      let state='pending';
      for(const action of trace){
        const from=state;
        if(action==='ack'){
          a.host.resolve(attempt,turn);
          if(state==='pending')state='accepted';
        }else if(action==='reject'||action==='reset'){
          if(action==='reject')a.host.resolve(attempt);
          else a.host.reset();
          if(state==='pending')state='lost';
        }else if(action==='revert'){
          b.host.invalidate(threadId,[turn]);
          state='removed';
        }else a.host.resolve(a.host.begin({...p,expectedTurnId:turn},'turn/steer'),turn);
        check.deepEqual(b.service.injections('builtin',{root:threadId,turns:[turn]}),
          state==='accepted'?[{turn,count:0}]:[]);
        edge({action,from,to:state});
      }
    },{pairs:true});
  check.equal(n,120);
  check.deepEqual(await b.notes(),[]);
}));

test('generated: interleaved acknowledgements preserve scope, order and text',()=>fixture(async(a,b)=>{
  let n=0,items;
  a.service.remote=async name=>name==='memory_recall'?items:{enabled:true,items:[]};
  await a.service.change({action:'provider',provider:'socket'});
  const note=fc.record({scope:fc.constantFrom('project','session','global'),
    text:fc.oneof(fc.constant('字'.repeat(600)),fc.constant('Edit · <b>样例</b>'),fc.stringMatching(/^[a-j]{1,24}$/))});
  await fc.assert(fc.asyncProperty(fc.array(note,{maxLength:8}),async sample=>{
    items=sample.map(({scope,text})=>({scope,text}));
    const threadId='home'+n,turn='first'+n,other='second'+n++;
    const first=a.host.begin(await a.host.context({threadId,cwd:'/demo',input:[]}));
    a.host.resolve(a.host.begin({threadId,input:[]}),other);
    a.host.resolve(first,turn);
    check.deepEqual(await injectionRead(b,threadId,[turn],true),[{turn,count:items.length,items}]);
    check.deepEqual(await injectionRead(b,threadId,[other,turn]),[{turn:other,count:0},{turn,count:items.length}]);
    check.deepEqual(await injectionRead(b,'other',[turn]),[]);
  }),{seed:Number(process.env.CAGE_SEED??20261214),numRuns:Number(process.env.CAGE_RUNS??80),
    path:process.env.CAGE_PATH??'',verbose:true});
}),15000);

fault('history failures never block learning retraction, accepted sends or lock recovery',()=>fixture(async(a,b,open)=>{
  const threadId='chat',p={threadId,input:[{type:'text',text:'请用中文回答'}]},db=a.service.store.db;
  const send=async id=>{
    a.host.resolve(a.host.begin(p),id);
    await a.host.complete({threadId,turn:{id,status:'completed'}});
  };
  db.exec("CREATE TRIGGER fail_record BEFORE INSERT ON memory_injections BEGIN SELECT RAISE(ABORT,'failure'); END");
  await send('failed');
  db.exec('DROP TRIGGER fail_record');
  check.equal(a.service.learn.snapshot().pending,1);
  a.host.invalidate(threadId,['failed']);
  await send('ok');
  check.deepEqual(await injectionRead(b,threadId,['failed','ok']),[{turn:'ok',count:0}]);
  db.exec("CREATE TRIGGER fail_cleanup BEFORE UPDATE ON memory_injections BEGIN SELECT RAISE(ABORT,'failure'); END");
  a.host.invalidate(threadId,['ok']);
  check.deepEqual(await injectionRead(b,threadId,['ok'],true),[]);
  db.exec('DROP TRIGGER fail_cleanup');
  a.host.close();
  const c=open('c');
  check.equal(c.service.store.db.query('SELECT payload FROM memory_injections WHERE turn=?').get('ok').payload,null);
  check.deepEqual(await injectionRead(c,threadId,['ok']),[]);
  await c.service.learn.drain();
  check.deepEqual(c.service.learn.snapshot().candidates,[]);
  c.host.resolve(c.host.begin({threadId,input:[]}),'later');
  check.deepEqual(await injectionRead(b,threadId,['later']),[{turn:'later',count:0}]);
  b.service.store.db.exec('BEGIN IMMEDIATE');
  try{c.host.deleted(threadId)}
  finally{b.service.store.db.exec('ROLLBACK')}
  c.host.close();
  check.deepEqual(await injectionRead(b,threadId,['later']),[]);
  b.host.resolve(b.host.begin({threadId:'next',input:[]}),'new');
  check.deepEqual(await injectionRead(b,'next',['new']),[{turn:'new',count:0}]);
}));

test('injection history is bounded across workers and survives repeated storage reopen',()=>fixture(async(a,b,open)=>{
  const threadId='bounded',p={threadId,input:[]};
  for(const [start,end] of [[0,1],[1,4096],[4096,4101]]){
    a.service.store.db.transaction(()=>{
      for(let i=start;i<end;i++)a.host.resolve(a.host.begin(p),'t'+i);
    }).immediate();
    const fresh=open('a');
    check.equal(fresh.service.store.db.query('SELECT count(*) n FROM memory_injections').get().n,Math.min(end,4096));
    check.deepEqual(await injectionRead(fresh,threadId,['t'+(end-1)]),[{turn:'t'+(end-1),count:0}]);
  }
  check.deepEqual(await injectionRead(b,threadId,['t0','t4','t5']),[{turn:'t5',count:0}]);
}),15000);

fault('deleting a chat retries local cleanup after two failures without touching other chats',()=>fixture(async(a,b,open)=>{
  for(const threadId of ['gone','kept'])
    a.host.resolve(a.host.begin({threadId,input:[]}),threadId+'-turn');
  const read=(station,root)=>injectionRead(station,root,[root+'-turn']);
  check.equal((await read(b,'gone')).length,1);
  const forget=a.service.forgetInjections.bind(a.service);
  let attempts=0;
  a.service.forgetInjections=(threadId,ids)=>{
    if(++attempts<=2)throw Error('busy');
    return forget(threadId,ids);
  };
  a.host.deleted('gone');
  for(let i=0;i<60&&attempts<3;i++)await Bun.sleep(30);
  check.equal(attempts,3);
  a.host.close();
  check.equal(attempts,3);
  const fresh=open('a');
  check.deepEqual(await read(fresh,'gone'),[]);
  check.deepEqual(await read(fresh,'kept'),[{turn:'kept-turn',count:0}]);
}));

// Orthogonal scope and keyword cases live in local-memory.test.js. Here the
// same note survives every mode change and a rejected request is a self-loop.
test('rules: priority graph: all mode changes, invalid writes and adjacent retries',()=>fixture(async(a,b)=>{
  const modes=['ordinary','pinned','conditional'],actions=[...modes,'reject'];
  const scope='global',priorityWhen={projects:['/orchard'],keywords:['Harvest']};
  const config={ordinary:{pinned:false},pinned:{pinned:true},conditional:{priorityWhen},reject:{priorityWhen:{}}};
  let runs=0;
  await traverse('ordinary',modes,actions,async(trace,edge)=>{
    runs++;
    let state='ordinary';
    const {items:[note]}=await a.service.change({action:'add',scope,text});
    let version=note.version;
    for(const action of trace){
      const from=state;
      const mutation=a.service.change({action:'edit',text,id:note.id,version,enabled:true,...config[action]});
      if(action==='reject')await check.rejects(mutation);
      else{await mutation;version++;state=action}
      const expected={...note,version,pinned:state==='pinned',...(state==='conditional'?{priorityWhen}:{})};
      check.deepEqual(await b.notes(),[expected]);
      for(const [cwd,query,hit] of [['/other','',false],['/orchard/sub','',true],['/other','harvest',true]]){
        const included=state==='pinned'||state==='conditional'&&hit;
        check.deepEqual(await b.service.recall({cwd,query}),included?[{scope,text}]:[]);
      }
      edge({action,from,to:state});
    }
    await a.service.change({action:'delete',id:note.id,version});
  },{pairs:true});
  check.equal(runs,12+48);
  check.equal(a.service.store.db.query('SELECT count(*) n FROM note_priority').get().n,0);
}),30000);

fault('conditional priority and receipt commit together across a second failure, replay and restart',()=>fixture(async(a,b,open)=>{
  const {entry}=await a.api.get(id),db=a.host.operations.db;
  const row=(await a.service.change({action:'add',scope:'global',text,pinned:true})).items[0];
  const input={id:row.id,version:row.version,text,enabled:true,priorityWhen:{keywords:['Harvest']}};
  const w=write();
  for(const table of ['note_priority','plugin_memory_receipts']){
    db.exec("CREATE TEMP TRIGGER fail BEFORE INSERT ON "+table+" BEGIN SELECT RAISE(ABORT,'fail'); END");
    try{await check.rejects(a.api.run(entry,'edit',input,w))}
    finally{db.exec('DROP TRIGGER fail')}
    await check.rejects(a.api.receipt(id,w.requestId),{code:'plugin_unknown'});
    check.deepEqual(await b.notes(),[row]);
  }
  const {receipt}=await a.api.run(entry,'edit',input,w);
  a.host.close();
  const c=open('a');
  check.deepEqual((await c.api.run(entry,'edit',input,w)).receipt,receipt);
  check.deepEqual(await b.notes(),[{...row,version:2,pinned:false,priorityWhen:{projects:[],keywords:['Harvest']}}]);
  check.deepEqual(await c.service.recall({query:''}),[]);
  check.deepEqual(await c.service.recall({query:'Harvest'}),[{text,scope:'global'}]);
  const before=await b.notes();
  await check.rejects(b.api.run((await b.api.get(id)).entry,'import',{items:[
    {scope:'global',text:'safe'},{scope:'global',text:'invalid',priorityWhen:{projects:['relative']}}
  ]},write()));
  check.deepEqual(await c.notes(),before);
}));

const defaultLimits={total:8,priority:8,conditional:8,onDemand:8};
const larger={total:13,priority:12,conditional:0,onDemand:1};
const withLimits=(config,recallLimits)=>({...config,settings:{...config.settings,recallLimits}});

rules('recall limits validate all four fields and preserve legacy writes and snapshots',()=>fixture(async(a,b,open)=>{
  const original=await a.api.get(id);
  check.deepEqual(original.config.settings.recallLimits,defaultLimits);
  const invalid=[null,[],{}, {...larger,other:1}];
  for(const key of Object.keys(larger)){
    const partial={...larger};delete partial[key];
    invalid.push(partial);
    for(const value of [-1,33,0.5,'1',false,null])invalid.push({...larger,[key]:value});
  }
  for(const limits of invalid){
    await check.rejects(a.api.configure(original,withLimits(original.config,limits),write()),{code:'plugin_invalid'});
    await check.rejects(b.service.change({action:'thresholds',...b.service.store.thresholds(),recallLimits:limits}));
  }
  check.deepEqual(await a.api.get(id),original);
  const old=await b.api.get(id);
  await a.api.configure(original,withLimits(original.config,larger),write());
  await check.rejects(b.api.configure(old,old.config,write()),{code:'plugin_stale'});
  const fresh=open('clean');
  const view=await fresh.api.get(id);
  check.deepEqual(view.config.settings.recallLimits,larger);
  const next=structuredClone(view.config);
  delete next.settings.recallLimits;
  next.settings.thresholds.similarPermille=901;
  await fresh.api.configure(view,next,write());
  const result=await b.service.change({action:'thresholds',...b.service.store.thresholds(),recall:89});
  check.deepEqual(result.recallLimits,larger);
  check.equal(result.thresholds.similar,90.1);
  check.equal(result.thresholds.recall,89);
  check.deepEqual((await a.api.get(id)).config.settings.recallLimits,larger);
}));

fault('recall limits rollback, receipt replay, restart and a concurrent in-flight turn',()=>fixture(async(a,b,open)=>{
  const db=a.host.operations.db;
  await b.service.change({action:'import',items:Array.from({length:16},(_,i)=>({text:'Pear '+i,pinned:true,scope:'global'}))});
  const before=await a.api.get(id),next=withLimits(before.config,larger),w=write();
  const send=()=>b.host.context({threadId:'pending',input:[]});
  const context=await send(),attempt=b.host.begin(context);
  const items=JSON.parse(context.additionalContext.localMemory.value);
  check.equal(items.length,8);
  for(const point of ['UPDATE ON memory_thresholds','UPDATE ON memory_recall_limits','UPDATE ON note_clock','INSERT ON plugin_memory_receipts']){
    db.exec("CREATE TEMP TRIGGER stop AFTER "+point+" BEGIN SELECT RAISE(ABORT,'fixture'); END");
    try{await check.rejects(a.api.configure(before,next,w))}
    finally{db.exec('DROP TRIGGER stop')}
    await check.rejects(a.api.receipt(id,w.requestId),{code:'plugin_unknown'});
    check.deepEqual(await a.api.get(id),before);
    check.deepEqual(await send(),context);
  }
  const {receipt}=await a.api.configure(before,next,w);
  a.host.close();
  const fresh=open('a');
  check.deepEqual((await fresh.api.configure(before,next,w)).receipt,receipt);
  check.equal(fresh.service.store.thresholds().version,2);
  b.host.resolve(attempt,'earlier');
  check.deepEqual(await injectionRead(fresh,'pending',['earlier'],true),[{turn:'earlier',count:8,items}]);
  check.equal(JSON.parse((await send()).additionalContext.localMemory.value).length,12);
  check.equal((await b.notes()).length,16);
}));

test('rules: recall limits graph: shared changes, disabled classes, reset and invalid retries',()=>fixture(async(a,b)=>{
  const items=Array.from({length:16},(_,i)=>({scope:'global',text:'seed '+i,pinned:true}));
  const baseline=(await a.service.change({action:'import',items})).items;
  const states={defaults:defaultLimits,larger,none:{...larger,priority:0}};
  const counts={defaults:8,larger:12,none:0};
  // A lookup and an invalid update never change stored values. A successful
  // replacement selects its own state, irrespective of previous limits.
  let paths=0;
  const change=recallLimits=>a.service.change({action:'thresholds',...a.service.store.thresholds(),recallLimits});
  await traverse('defaults',Object.keys(states),[...Object.keys(states),'read','invalid'],async(trace,edge)=>{
    paths++;
    await change(defaultLimits);
    let state='defaults';
    for(const action of trace){
      const from=state;
      if(action==='invalid')await check.rejects(change({...larger,total:33}));
      else if(action!=='read'){await change(states[action]);state=action}
      const peer=await b.service.change({action:'list'});
      check.deepEqual(peer.recallLimits,states[state]);
      check.deepEqual(peer.items,baseline);
      check.equal((await b.service.recall({query:''})).length,counts[state]);
      edge({action,from,to:state});
    }
  },{pairs:true});
  check.equal(paths,15+75);
}),30000);

test('supervisor recall has a receipt but only a human copy can teach a preference',()=>fixture(async a=>{
  const threadId='source',input=[{type:'text',text:'以后都用中文回答'}];
  for(const automated of [true,false]){
    const turn=automated?'followup':'manual';
    const p=await a.host.context({threadId,cwd:'/demo',input,clientUserMessageId:(automated?'cage-supervisor-':'')+crypto.randomUUID()});
    a.host.resolve(a.host.begin(p),turn);
    await a.host.complete({threadId,turn:{id:turn,status:'completed'}});
    check.equal((await injectionRead(a,threadId,[turn])).length,1);
    check.deepEqual((await a.notes()).map(x=>x.text),automated?[]:['默认用中文回答。']);
  }
}));
