import {supervisorId} from '../../public/message-source.js';
// Workstation-local, Cage plugin host. Only statically
// imported modules are eligible. No filesystem discovery or user-supplied code.
import {randomUUID} from 'node:crypto';
import memoryManifest from './ui/cage-memory.manifest.json' with {type:'json'};

import {join} from 'node:path';
import {activatePlugin} from '../../plugin-runtime.js';
import {memoryGrant as grant} from '../../bundled-grants.js';
import {memoryModule,memoryPorts} from './memory-plugin.js';
import {MemoryService} from './memory-mcp.js';
import {MemoryOperations} from './memory-operations.js';

function failure(code){
  return Object.assign(Error('工作站插件请求未完成。'),{code});
}

export function managedMemoryReady(config,inventory,command,script){
  const server=config?.mcp_servers?.cage_memory;
  if(!server||server.enabled===false||server.command!==command||server.url||
     !Array.isArray(server.args)||server.args.length!==1||server.args[0]!==script||
     (server.environment_id??'local')!=='local')return false;
  const required=memoryManifest.contributes.mcp.tools;
  if(server.enabled_tools!=null&&(!Array.isArray(server.enabled_tools)||required.some(n=>!server.enabled_tools.includes(n)))||
     server.disabled_tools!=null&&(!Array.isArray(server.disabled_tools)||required.some(n=>server.disabled_tools.includes(n))))return false;
  if(!Array.isArray(inventory?.data)||inventory.nextCursor)return false;
  const rows=inventory.data.filter(row=>row?.name==='cage_memory');
  if(rows.length!==1)return false;
  const [row]=rows;
  if(row.enabled===false||row.environmentId!=null&&row.environmentId!=='local'||
     ![null,'connected','ready'].includes(row.runtimeStatus)||row.toolsError!=null)return false;
  return required.every(name=>row.tools?.[name]?.inputSchema?.type==='object');
}

function permitted(manifest){
  return manifest.id===grant.id&&manifest.apiVersion===1&&manifest.version===grant.version&&
    manifest.scope===grant.scope&&manifest.settingsVersion===1&&manifest.schemaVersion===1&&
    manifest.contributes.mcp.name==='cage_memory'&&
    manifest.permissions.every(permission=>grant.permissions.has(permission));
}

function available(items,mode,ready){
  return items.filter(({when})=>when.modes.includes(mode)&&(!when.requireMcp||ready));
}

export class MemoryHost{
  constructor(options){
    const {home,appRoot,request,command=process.execPath,script=join(appRoot,'plugins/memory/memory-stdio.js'),now=Date.now,timeout=2500}=options;
    let service;
    const memory=options.memory??(()=>service??=new MemoryService(home,20));
    this.options=options;
    this.memory=memory;
    this.request=request;
    this.command=command;
    this.script=script;
    this.now=now;
    this.timeout=timeout;
    this.operations=new MemoryOperations(this,options);
    this.reset();
    if(home&&!options.hub){
      this.timer=setInterval(()=>this.tick(),5000).unref();
      if(!options.worker)this.warm();
    }
  }
  close(){
    clearInterval(this.timer);
    for(const job of this.pendingDeletes)this.cleanupHistory(job,0);
    this.generation=randomUUID();
    this.inflight.clear();
    this.module?.close();
    this.module=null;
  }
  reset(){
    this.module?.close();
    this.generation=randomUUID();
    this.probe=null;
    this.finished=new Map();
    this.owners=new Map();
    this.inflight=new Set();
    this.ports=memoryPorts({...this.options,memory:()=>this.memory(),
      manage:(id,args,call)=>this.operations.apply(id,args,call)});
    this.module=activatePlugin(memoryManifest,grant,memoryModule(this.ports),this.generation);
  }
  nativeFlags(){
    return ['-c','mcp_servers.'+memoryManifest.contributes.mcp.name+'={command='+JSON.stringify(this.command)+
      ',args=['+JSON.stringify(this.script)+']}'];
  }
  changed(){
    try{
      const {revision,config}=this.memory().pluginSettings();
      if(config.mode!=='builtin'||!config.settings.recall)this.ports.stop();
      this.options.changed?.({id:memoryManifest.id,apiVersion:1,generation:this.generation,revision});
    }catch{/* Never turn a committed change into a failed response. */}
  }
  warm(){if(!this.options.hub)this.ports.warm()}
  tick(){
    try{
      this.module.invoke('job','learning',{});
      this.operations.resume();
    }catch{/* Optional background work retries on the next tick. */}
  }
  context(params){return this.module.invoke('context','context.provide',{params})}
  // Capture the policy BEFORE native delivery. An in-flight turn may outlive a
  // disable/enable cycle. Only a matching acknowledgement may consume it.
  begin(params,method='turn/start'){
    try{
      const {config,epoch}=this.memory().pluginSettings();
      if(config.mode==='off'||config.mode==='builtin'&&!config.settings.recall)return;
      // Steers share the initial turn ID and have no independent context.
      const start=method==='turn/start'&&!params.expectedTurnId;
      if(!start&&!config.settings.capture)return;
      // Keep recall receipts, but never learn a preference from automation.
      const attempt={params,epoch,capture:config.settings.capture&&!supervisorId(params.clientUserMessageId)};
      if(start){
        try{attempt.injection=this.memory().prepareInjection(params)}
        catch{/* History storage is optional even when capture is enabled. */}
      }
      this.inflight.add(attempt);
      return attempt;
    }catch{return}
  }
  resolve(attempt,id){
    if(!this.inflight.delete(attempt)||!id||attempt.removed?.has(id))return;
    const {params,epoch}=attempt;
    if(params.expectedTurnId&&id!==params.expectedTurnId)return;
    try{
      const owner=this.memory().pending.get(id)?.threadId??this.owners.get(id);
      if(owner&&owner!==params.threadId)return;
      this.owners.set(id,params.threadId);
      if(this.owners.size>512)this.owners.delete(this.owners.keys().next().value);
      const prior=this.finished.get(JSON.stringify([params.threadId,id]));
      if(prior&&prior.threadId!==params.threadId)return;
      if(attempt.injection){
        try{this.memory().recordInjection(params.threadId,id,attempt.injection)}
        catch{/* A missing receipt must never change delivery or learning. */}
      }
      if(!attempt.capture)return;
      this.module.invoke('event','submission.resolved',{id,params,epoch});
      if(prior)this.complete(prior);
    }catch{/* Optional capture cannot invalidate an accepted message. */}
  }
  complete({threadId,turn}){
    if(!this.module||!threadId||!turn?.id||this.owners.has(turn.id)&&this.owners.get(turn.id)!==threadId)return;
    const event={threadId,turn:{id:turn.id,status:turn.status}};
    const key=JSON.stringify([threadId,turn.id]);
    if(!this.finished.has(key)){
      this.finished.set(key,event);
      if(this.finished.size>512)this.finished.delete(this.finished.keys().next().value);
    }
    return this.module.invoke('event','turn.finished',this.finished.get(key)).catch(()=>{});
  }
  pendingDeletes=new Set();
  deleted(threadId){
    for(const attempt of this.inflight)if(attempt.params.threadId===threadId)this.inflight.delete(attempt);
    this.cleanupHistory({threadId});
  }
  // Retry only the local cleanup, never the native deletion. A busy writer
  // can outlive one retry. Each job has its own backoff and a final close pass.
  cleanupHistory(job,delay=250){
    clearTimeout(job.timer);
    try{this.memory().forgetInjections(job.threadId,job.ids)}
    catch{
      if(delay>0&&delay<=4000){
        this.pendingDeletes.add(job);
        job.timer=setTimeout(()=>this.cleanupHistory(job,delay*2),delay).unref();
        return;
      }
      console.warn('Memory history cleanup failed');
    }
    this.pendingDeletes.delete(job);
  }
  invalidate(threadId,ids){
    for(const attempt of this.inflight)if(attempt.params.threadId===threadId)
      attempt.removed=new Set([...(attempt.removed||[]),...ids]);
    try{this.module.invoke('event','history.invalidated',{threadId,ids})}
    catch{console.warn('Plugin history invalidation failed')}
    // The existing learning retraction and optional receipt cleanup must
    // never prevent each other from running.
    this.cleanupHistory({threadId,ids});
  }
  legacy(params){return this.operations.legacy(params)}
  // Codex can retain the tools discovered at thread creation, even after
  // a reload. Intersect that inventory with current workstation permissions.
  inventory(result){
    if(!result.data.some(row=>row.name==='cage_memory'))return result;
    let allowed=[];
    try{
      const {config:{mode,settings}}=this.memory().pluginSettings();
      if(mode==='builtin'&&settings.recall)allowed=memoryManifest.contributes.mcp.tools;
      if(mode==='socket')allowed=['memory_search'];
    }catch{/* Storage unavailable. Keep unrelated servers usable. */}
    return {...result,data:result.data.map(row=>row.name!=='cage_memory'?row:{
      ...row,tools:Object.fromEntries(Object.entries(row.tools||{}).filter(([name])=>allowed.includes(name)))
    })};
  }
  // Verify the actual managed registration as well as Codex's inventory.
  // Probes run only on demand, never on the path to turn/start.
  async check(mode){
    if(mode==='socket'){
      await this.memory().remote();
      return true;
    }
    const {config}=await this.request('config/read',{includeLayers:false});
    const inventory=await this.request('mcpServerStatus/list',{serverName:'cage_memory',detail:'toolsAndAuthOnly'});
    return managedMemoryReady(config,inventory,this.command,this.script);
  }
  health(key,mode,fresh){
    if(this.probe?.key===key&&this.probe.expires>this.now()&&(!fresh||this.probe.expires===Infinity))return this.probe.result;
    const probe=this.probe={key,expires:Infinity};
    let timer;
    const timeout=new Promise(resolve=>{timer=setTimeout(()=>resolve(false),this.timeout)});
    probe.result=Promise.race([this.check(mode).catch(()=>false),timeout]).then(ok=>{
      clearTimeout(timer);
      probe.expires=this.now()+(ok?15000:5000);
      return ok;
    });
    return probe.result;
  }
  async snapshot(manifest,fresh=false){
    const {id,scope,version,contributes}=manifest;
    const generation=this.generation;
    const entry={id,scope,version,generation,revision:'unavailable',phase:'failed',
      views:[],commands:[],operations:[]};
    const failed=reason=>({entry:{...entry,reason}});
    if(!permitted(manifest))return failed('notGranted');
    try{
      const {config,revision,epoch}=this.memory().pluginSettings();
      const {mode,settings}=config;
      if(mode!=='off'&&!manifest.modes.includes(mode))return failed('invalidConfig');
      entry.revision=revision;
      entry.configurable=true;
      if(mode==='off')return {entry:{...entry,phase:'off',reason:'disabled'},config,epoch};
      const builtin=mode==='builtin';
      const needsProbe=!builtin||settings.recall;
      const ready=needsProbe&&await this.health(mode+'-'+epoch,mode,fresh);
      if(generation!==this.generation||revision!==this.memory().pluginSettings().revision)
        return failed('initializing');
      if(needsProbe&&!ready){
        entry.phase='degraded';
        entry.reason=builtin?'mcpUnavailable':'providerUnavailable';
      }else entry.phase='active';

      if(builtin||ready){
        entry.operations=available(contributes.operations,mode,ready)
          .filter(op=>op.id!=='injections'||!builtin||settings.recall).map(op=>op.id);
        entry.views=available(contributes.views,mode,ready).map(view=>view.id);
        entry.commands=available(contributes.commands,mode,ready).map(command=>command.name);
      }
      return {entry,config,epoch};
    }catch{return failed('fault')}
  }
  async rpc(params){
    if(!this.module)throw failure('plugin_unavailable');
    const {apiVersion,action,id}=params??{};
    if(apiVersion!==1)throw failure('plugin_incompatible');
    const keys=Object.keys(params);
    if(action==='catalog'&&keys.length===2){
      return {apiVersion,action,entries:[(await this.snapshot(memoryManifest)).entry]};
    }
    if(action==='get'&&keys.length===3&&id===memoryManifest.id){
      const {entry,config}=await this.snapshot(memoryManifest);
      if(!config)throw failure('plugin_unavailable');
      return {apiVersion,action,snapshot:{entry,config}};
    }
    if(id===memoryManifest.id)return this.operations.rpc(params);
    throw failure('plugin_invalid');
  }
  // Recheck old UI actions at dispatch. Bind the legacy transaction to the
  // same epoch, including a command awaiting a similarity confirmation.
  async authorize(guard,action){
    const {entry,epoch}=await this.snapshot(memoryManifest,guard?.source==='center');
    if(guard?.generation!==entry.generation||guard?.revision!==entry.revision)
      throw failure('plugin_stale');
    const allowed=guard?.source==='center'?entry.views.includes('center'):
      guard?.source==='remember'&&action==='add'&&entry.commands.includes('remember');
    if(!allowed)throw failure('plugin_disabled');
    return epoch;
  }
}

export const memoryBundle={
  manifest:memoryManifest,contextKey:'localMemory',legacy:'host/memory',
  contextValues:value=>JSON.parse(value).map(note=>JSON.stringify([note])),
  create:options=>new MemoryHost(options),
  targets(method,p){
    const input=method===this.legacy?p:p.input;
    return (Array.isArray(input?.items)?input.items:[input])
      .filter(row=>['project','session'].includes(row?.scope))
      .map(row=>({threadId:row.threadId,root:row.scope==='session'?row.target:undefined}));
  }
};
