import {test} from 'bun:test';
import {check,generated,fc,fault,rules,temporary,matrix} from './resilience/support.js';
import {traverse} from './state-graph.js';
import {MemoryHost as WorkstationPlugins,managedMemoryReady,memoryBundle} from '../plugins/memory/memory-host.js';
import {PluginCatalog as Catalog,catalogTransport,pluginEntry} from '../public/cage-plugins.js';
import {MemoryService} from '../plugins/memory/memory-mcp.js';
import {memoryCatalog} from './plugin-fixture.mjs';
import manifest from '../plugins/memory/ui/cage-memory.manifest.json' with {type:'json'};
const memoryEntry=entries=>pluginEntry(entries,manifest);
class PluginCatalog extends Catalog{constructor(load){super(load,manifest)}}
import example from '../../docs/cage-plugins/v1/memory.manifest.json' with {type:'json'};
import defaults from '../../docs/cage-plugins/v1/memory.config.json' with {type:'json'};

const catalog={apiVersion:1,action:'catalog'},get={apiVersion:1,action:'get',id:'cage.memory'};
const command='bun',script='memory-stdio.js';
const config={mcp_servers:{cage_memory:{command,args:[script],enabled:true,environment_id:'local'}}};
const names=['memory_search','memory_list','memory_add','memory_update','memory_delete'];
const tools=Object.fromEntries(names.map(name=>[name,{inputSchema:{type:'object'}}]));
const row={name:'cage_memory',runtimeStatus:null,environmentId:null,toolsError:null,tools};
const ready=(rows=[row],source={})=>managedMemoryReady(
  {mcp_servers:{cage_memory:{...config.mcp_servers.cage_memory,...source}}},{data:rows},command,script);

function fixture(run){
  return temporary(async home=>{
    const a=new MemoryService(home),b=new MemoryService(home);
    const probes=[];
    const control={respond:async()=>({data:[row]}),time:0};
    const host=new WorkstationPlugins({command,script,memory:()=>a,timeout:100,now:()=>control.time,
      request:async(method,params)=>{
        if(method==='config/read')return {config};
        check.equal(method,'mcpServerStatus/list');
        probes.push(params);
        return control.respond();
      }});
    a.remote=b.remote=async name=>name?{enabled:true,items:[]}:undefined;
    try{await run({a,b,host,probes,control})}
    finally{a.store.db.close();b.store.db.close()}
  });
}

test('read-only plugin protocol matches the published configuration and does not list private data',()=>fixture(async({host,b,probes})=>{
  check.deepEqual(manifest,example);
  const {snapshot}=await host.rpc(get);
  check.deepEqual(snapshot.config,defaults);
  check.deepEqual(snapshot.entry.views,['center']);
  const note=(await b.change({action:'add',scope:'global',text:'synthetic private text'})).items;
  const reply=await host.rpc(catalog);
  check.deepEqual(reply.entries,[snapshot.entry]);
  check(!JSON.stringify([reply,snapshot]).includes('synthetic private text'));
  check(!Object.hasOwn(reply.entries[0],'config'));
  check.equal(probes.length,1);
  for(const params of [{...catalog,apiVersion:2},{...catalog,id:get.id},{...get,scope:'home'},{...get,id:'x'},
    {...catalog,accountId:'foreign'},...['configure','read','run','receipt','job'].map(action=>({...get,action}))]){
    await check.rejects(host.rpc(params),e=>e.code.startsWith('plugin_'));
  }
  check.deepEqual((await b.change({action:'list'})).items,note);
  check.deepEqual((await host.rpc(get)).snapshot,snapshot);
}));

rules('managed registration and all five tools are required',()=>{
  for(const status of ['ready','connected',null,'failed','disabled','starting',undefined])
    for(const environmentId of [null,'local','foreign'])
      for(const error of [null,'fault'])
        check.equal(ready([{...row,runtimeStatus:status,toolsError:error,environmentId}]),
          [null,'ready','connected'].includes(status)&&environmentId!=='foreign'&&!error);
  for(const patch of [{command:'other'},{args:['other']},{args:[script,'more']},{environment_id:'remote'},{enabled:false},{url:'foreign'},{enabled_tools:names.slice(1)},{disabled_tools:['memory_delete']}])
    check(!ready([row],patch));
  for(const rows of [[],[row,row],[{...row,name:'other'}],[{...row,enabled:false}],...names.map(name=>[{...row,tools:{...tools,[name]:null}}])])
    check(!ready(rows));
});

rules('provider, recall, capture, learning and MCP health independently gate the catalog',()=>fixture(async({a,b,host,control})=>{
  for(const [mode,recall,capture,learning,ok] of matrix(['off','builtin','socket'],[true,false],[true,false],[true,false],[true,false])){
    await b.change({action:'provider',provider:'builtin'});
    await b.change({action:'switch',enabled:recall});
    await b.change({action:'capture',capture});
    await b.change({action:'learningSwitch',enabled:learning});
    await b.change({action:'provider',provider:mode});
    host.reset();
    control.respond=async()=>({data:ok?[row]:[]});
    a.remote=async()=>{if(!ok)throw Error('unavailable')};
    const {snapshot:{entry,config}}=await host.rpc(get);
    check.equal(config.mode,mode);
    check.deepEqual(config.settings,{...defaults.settings,recall,capture,learning});
    check.deepEqual(entry.views,mode==='builtin'&&recall&&ok?['center']:[]);
    check.deepEqual(entry.commands,mode==='builtin'||mode==='socket'&&ok?['remember']:[]);
    check.equal(entry.phase,mode==='off'?'off':!ok&&(mode==='socket'||recall)?'degraded':'active');
  }
}));

fault('shared settings, stale dialogs, restart, delayed probes and timeouts fail closed',()=>fixture(async({a,b,host,control,probes})=>{
  const gate=Promise.withResolvers();
  control.respond=()=>gate.promise;
  const waiting=Array.from({length:32},()=>host.rpc(catalog));
  await b.change({action:'provider',provider:'off'});
  check.equal((await host.rpc(catalog)).entries[0].phase,'off');
  gate.resolve({data:[row]});
  for(const result of await Promise.all(waiting))check.deepEqual(result.entries[0].views,[]);
  check.equal(probes.length,1);
  const delayed=Promise.withResolvers();
  await b.change({action:'provider',provider:'builtin'});
  control.respond=()=>delayed.promise;
  check.equal((await host.rpc(catalog)).entries[0].phase,'degraded');
  delayed.resolve({data:[row]});
  check.deepEqual((await host.rpc(catalog)).entries[0].views,[]);
  control.time+=5001;
  control.respond=async()=>({data:[row]});
  const [entry]=(await host.rpc(catalog)).entries;
  check.deepEqual(entry.views,['center']);
  const guard={source:'center',revision:entry.revision,generation:entry.generation};
  const epoch=await host.authorize(guard,'delete');
  check.equal(epoch,a.prefs().epoch);
  await check.rejects(host.authorize({...guard,source:'remember'},'delete'));
  await b.change({action:'provider',provider:'socket'});
  await check.rejects(host.authorize(guard,'list'));
  await check.rejects(a.change({action:'list',expectedEpoch:epoch}));
  await b.change({action:'provider',provider:'builtin'});
  const fresh=(await host.rpc(get)).snapshot.entry;
  host.reset();
  await check.rejects(host.authorize({...guard,revision:fresh.revision},'delete'));
  check.notEqual((await host.rpc(get)).snapshot.entry.generation,entry.generation);
  host.memory=()=>{throw Error('private storage error')};
  const failure=await host.rpc(catalog);
  check.equal(failure.entries[0].phase,'failed');
  check(!JSON.stringify(failure).includes('private'));
  await check.rejects(host.rpc(get),e=>e.code==='plugin_unavailable');
  host.memory=()=>a;
  check.deepEqual((await host.rpc(get)).snapshot.entry.views,['center']);
}));

generated('untrusted catalog identity cannot publish or displace built-in memory',fc.array(fc.string(),{maxLength:24}),ids=>{
  const active=memoryCatalog().entries[0];
  const entries=ids.map(id=>({...active,id:'other.'+id}));
  check.equal(memoryEntry(entries),null);
  check.equal(memoryEntry([...entries,active]),active);
  for(const patch of [{version:'2.0.0'},{scope:'account'},{phase:'off'},{generation:''},{commands:null},{views:['center',null]},{views:['center','center']},{commands:[{}]},{revision:'x '.repeat(72)}]){
    check.equal(memoryEntry([...entries,{...active,...patch}]),null);
  }
  check.deepEqual(memoryEntry([{...active,phase:'degraded'}]).views,[]);
  check.equal(memoryEntry([active,...entries,active]),null);
});

// The registry publishes only active projections. Pending transport races are
// checked separately below. A disconnected page cannot apply a refresh.
rules('catalog graph: transport, provider changes, hidden entries and recovery',()=>traverse(
  'initial',['initial','offline','active','manual','off','failed'],['connect','disconnect','active','manual','off','failed'],
  async(trace,edge)=>{
    let status='initial',response;
    const view=new PluginCatalog(catalogTransport(async(method,params)=>{
      check.equal(method,'host/cagePlugins');check.deepEqual(params,catalog);
      if(response==='failed')throw Error('offline');
      return memoryCatalog(response==='off'?'off':'builtin',response!=='manual',response);
    }));
    for(const action of trace){
      const from=status;
      if(action==='disconnect'){view.disconnect();status='offline'}
      else if(action==='connect'){response='active';await view.connect();status='active'}
      else{
        response=action;
        await view.refresh(true);
        if(status!=='initial'&&status!=='offline')status=action;
      }
      check.equal(!!view.unavailable,status==='failed'||status==='offline');
      check.equal(!!view.guard('center'),status==='active');
      check.equal(!!view.guard('remember'),['active','manual'].includes(status));
      edge({action,from,to:status});
    }
  },{pairs:true}
));

fault('late pre-disconnect catalog replies cannot republish the old worker',async()=>{
  const first=Promise.withResolvers(),second=Promise.withResolvers();
  const pending=[first,second];
  const catalog=new PluginCatalog(()=>pending.shift()?.promise??Promise.resolve(memoryCatalog('off').entries));
  const old=catalog.connect();
  catalog.disconnect();
  const newer=catalog.connect();
  await catalog.refresh(true);
  for(const [gate,task] of [[second,newer],[first,old]]){
    gate.resolve(memoryCatalog().entries);
    await task;
    check.equal(catalog.guard('center'),null);
  }
});

fault('center operations recheck lost tools and reject damaged stored settings',()=>fixture(async({host,control,a})=>{
  const [entry]=(await host.rpc(catalog)).entries;
  const guard={source:'center',revision:entry.revision,generation:entry.generation};
  control.respond=async()=>({data:[]});
  await check.rejects(host.authorize(guard,'delete'));
  check.deepEqual((await host.rpc(catalog)).entries[0].views,[]);
  control.respond=async()=>({data:[row]});
  check.equal(await host.authorize(guard,'list'),a.prefs().epoch);
  const db=a.store.db;
  for(const patch of ['settings SET enabled=2','learning_config SET enabled=NULL','preferences SET capture=-1',
    "memory_thresholds SET recall='invalid'",'memory_thresholds SET similar=999','memory_clock SET epoch=NULL']){
    db.exec('BEGIN');
    try{
      db.exec('UPDATE '+patch);
      const [bad]=(await host.rpc(catalog)).entries;
      check.equal(bad.phase,'failed');
      check.deepEqual([bad.views,bad.commands],[[],[]]);
      await check.rejects(host.rpc(get));
      await check.rejects(host.authorize(guard,'add'));
    }finally{db.exec('ROLLBACK')}
    check.deepEqual((await host.rpc(catalog)).entries,[entry]);
  }
}));

rules('existing thread tools intersect current grants without changing unrelated inventory',()=>fixture(async({host,b})=>{
  const other={name:'external',tools},cached={data:[row,other],nextCursor:'more'};
  for(const [mode,recall] of matrix(['builtin','off','socket'],[true,false])){
    await b.change({action:'provider',provider:'builtin'});
    await b.change({action:'switch',enabled:recall});
    await b.change({action:'provider',provider:mode});
    const result=host.inventory(cached);
    check.deepEqual(Object.keys(result.data[0].tools),mode==='socket'?['memory_search']:mode==='builtin'&&recall?names:[]);
    check.equal(result.data[1],other);
    check.equal(result.nextCursor,'more');
    check.deepEqual(Object.keys(row.tools),names);
    check.deepEqual(host.inventory({data:[{...row,tools:{}}]}).data[0].tools,{});
  }
  host.memory=()=>{throw Error('offline')};
  check.deepEqual(host.inventory(cached).data,[{...row,tools:{}},other]);
}));

test('a fresh page can restore a disabled plugin through the versioned configuration API',()=>fixture(async({host,b})=>{
  await b.change({action:'provider',provider:'off'});
  const view=new PluginCatalog(catalogTransport((_,params)=>host.rpc(params)));
  await view.connect();
  check.equal(view.guard('center'),null);
  check.equal(view.writable,true);
  const {memoryAccess}=await import('../plugins/memory/ui/memory-plugin-client.js');
  const access=memoryAccess({plugins:view,rpc:(method,p)=>{
    check.equal(method,'host/cagePlugins');
    return host.rpc(p);
  }});
  check.equal((await access({action:'list'})).provider,'off');
  check.equal((await access({action:'provider',provider:'builtin'})).provider,'builtin');
  await view.refresh();
  check(view.guard('center'));
}));

import {WorkstationPlugins as Host} from '../cage-plugins.js';
import {readOnlyBundle} from '../plugin-runtime.js';
import {pluginTransport,pluginClient} from '../public/plugin-client.js';
import {clock} from '../../docs/cage-plugins/v1/clock.ts';
import clockManifest from '../../docs/cage-plugins/v1/clock.manifest.json' with {type:'json'};
import clockConfig from '../../docs/cage-plugins/v1/clock.config.json' with {type:'json'};

test('MCP reload refreshes the managed inventory and revokes only MCP credentials',()=>fixture(async({a})=>{
  const changes=[];
  const clockBundle=readOnlyBundle(clockManifest,{...clockManifest,permissions:new Set()},clock,clockConfig);
  let ready=true;
  const host=new Host({command,script,memory:()=>a,changed:event=>changes.push(event.id),
    request:async method=>method==='config/read'?{config}:{data:ready?[row]:[]}},[memoryBundle,clockBundle]);
  const api=pluginClient(pluginTransport((_,params)=>host.rpc(params)));
  try{
    const [memory,other]=await api.catalog();
    check.equal(memory.phase,'active');
    for(const active of [false,true]){
      ready=active;
      host.reloadMcp();
      const [next,unchanged]=await api.catalog();
      check.notEqual(next.generation,memory.generation);
      check.equal(next.phase,active?'active':'degraded');
      check.deepEqual(unchanged,other);
      check.equal((await api.read(other,'now',{})).timeZone,'UTC');
    }
    check.deepEqual(changes,['cage.memory','cage.memory']);
  }finally{host.close()}
}));

test('a workstation with only the clock exposes its own API and no other contributions',async()=>{
  const bundle=readOnlyBundle(clockManifest,{...clockManifest,permissions:new Set()},clock,clockConfig);
  const host=new Host({},[bundle]);
  const api=pluginClient(pluginTransport((_,params)=>host.rpc(params)));
  try{
    const [entry]=await api.catalog();
    check.deepEqual(entry.operations,['now']);
    check.deepEqual((await api.get(entry.id)).config,clockConfig);
    check.equal((await api.read(entry,'now',{})).timeZone,'UTC');
    await check.rejects(api.get('cage.memory'));
    await check.rejects(api.run(entry,'now',{}, {confirmed:true,requestId:crypto.randomUUID()}));
    check.deepEqual(host.nativeFlags(),[]);
    check.equal(host.begin({threadId:'demo'}),undefined);
    host.reset();
    await check.rejects(api.read(entry,'now',{}),{code:'plugin_stale'});
    check.throws(()=>new Host({},[bundle,bundle]),{code:'plugin_invalid'});
  }finally{host.close()}
  check.deepEqual(await api.catalog(),[]);
});

fault('provider timeout, exceptions, late results and collisions cannot alter a user turn',async()=>{
  const turn={threadId:'a',input:[{type:'text',text:'original'}],additionalContext:{original:{value:'keep'}}};
  const gate=Promise.withResolvers();
  const provider=(key,answer)=>({manifest:{id:key,contributes:{}},contextKey:key,
    create:()=>({async context(p){
      p.input[0].text='changed';
      return {additionalContext:{[key]:{kind:'untrusted',value:await answer()}}};
    }})});
  const host=new Host({},[provider('error',()=>{throw Error('failed')}),provider('slow',()=>gate.promise),
    provider('huge',()=>'a'.repeat(32769)),provider('original',()=>'replace'),provider('ok',()=>'safe')]);
  try{
    const result=await host.context({...turn,cageThreadRoot:'root',cageReplacedTurns:['old']});
    gate.resolve('late');await Bun.sleep(5);
    check.equal(turn.input[0].text,'original');
    check.deepEqual(result,{...turn,additionalContext:{...turn.additionalContext,ok:{kind:'untrusted',value:'safe'}}});
  }finally{host.close()}
});

test('generated: native memory keys survive reordering and keep equal text in different scopes separate',()=>fixture(async({a,b})=>{
  let rows;
  const read=async name=>name==='memory_recall'?rows:{enabled:true,items:[]};
  a.remote=b.remote=read;
  await a.change({action:'provider',provider:'socket'});
  const hosts=[a,b].map(service=>new Host({command,script,memory:()=>service},[memoryBundle]));
  const sharedConversation={kind:'untrusted',name:'prior_conversation',value:'prior'};
  async function send(host,items){
    rows=items;
    const p=await host.context({threadId:'demo',cwd:'/demo',input:[],additionalContext:{sharedConversation}});
    const {sharedConversation:other,...blocks}=host.nativeTurn(p).additionalContext;
    check.deepEqual(other,sharedConversation);
    check.deepEqual(JSON.parse(p.additionalContext.localMemory.value),items);
    check.equal(Object.keys(blocks).length,items.length);
    for(const [i,[key,block]] of Object.entries(blocks).entries()){
      check.match(key,/^localMemory\.[a-z0-9.]+$/);
      check.deepEqual(block,{kind:'untrusted',name:'local_memory',value:JSON.stringify([items[i]])});
    }
    return blocks;
  }
  try{
    await fc.assert(fc.asyncProperty(fc.array(fc.constantFrom('alpha','beta','字"\\\n🌲'),{maxLength:5}),async words=>{
      const items=[...['global','project','session'].map(scope=>({scope,text:'common'})),
        ...words.map(text=>({scope:'global',text}))];
      const first=await send(hosts[0],items);
      check.deepEqual(await send(hosts[1],items.toReversed()),first);
      const edited=await send(hosts[0],[{scope:'global',text:'edited'},...items.slice(1)]);
      check.equal(Object.keys(first).filter(k=>Object.hasOwn(edited,k)).length,items.length-1);
    }),{seed:20261227,numRuns:40});
  }finally{for(const host of hosts)host.close()}
}),15000);

fault('native memory keys keep acknowledged selections separate from failed sends and late replies',()=>fixture(async({a,b})=>{
  const host=new Host({command,script,memory:()=>a},[memoryBundle]);
  const threadId='fixture';
  const send=async()=>{
    const p=await host.context({threadId,input:[]});
    return {attempt:host.begin(p,'turn/start'),wire:host.nativeTurn(p).additionalContext};
  };
  try{
    const one={scope:'global',text:'Keep units'},two={scope:'global',text:'Check dates'};
    await a.change({action:'import',items:[{...one,pinned:true}]});
    const old=await send(),failed=await send();
    host.resolve(failed.attempt);
    await b.change({action:'import',items:[{...two,pinned:true}]});
    const next=await send();
    check.deepEqual(failed.wire,old.wire);
    const [key]=Object.keys(old.wire);
    check.deepEqual(next.wire[key],old.wire[key]);
    host.resolve(next.attempt,'new');
    host.resolve(failed.attempt,'failed');
    host.resolve(old.attempt,'old');
    host.resolve(next.attempt,'duplicate');
    const read=turn=>b.injections('builtin',{root:threadId,turns:[turn],detail:true});
    check.deepEqual(read('failed'),[]);
    check.deepEqual(read('duplicate'),[]);
    check.deepEqual(read('new')[0].items,[two,one]);
    check.deepEqual(read('old')[0].items,[one]);
  }finally{host.close()}
}));

rules('native context budgets include each split value and reject failed providers atomically',async()=>{
  const provider=(key,value,contextValues)=>({manifest:{id:key,contributes:{}},contextKey:key,contextValues,
    create:()=>({context:()=>({additionalContext:{[key]:{kind:'untrusted',value}}})})});
  for(const [delta,broken] of matrix([-1,0,1],[false,true])){
    const split=provider('batch','aggregate',()=>{
      if(broken)throw Error('unavailable');
      return ['a'.repeat(16384),'b'.repeat(16384+delta)];
    });
    const host=new Host({},[split,provider('second','c'.repeat(32768)),provider('last','d')]);
    try{
      const p=await host.context({threadId:'demo',input:[]}),native=host.nativeTurn(p).additionalContext;
      const included=!broken&&delta<=0;
      check.equal(Object.hasOwn(p.additionalContext,'batch'),included);
      check.equal(Object.keys(native).filter(k=>k.startsWith('batch.')).length,included?2:0);
      check.equal(native.second.value.length,32768);
      check.equal(!!native.last,!included||delta<0);
      check(Object.values(native).reduce((n,b)=>n+Buffer.byteLength(b.value),0)<=65536);
    }finally{host.close()}
  }
});
