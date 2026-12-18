// Only the workstation bootstrap can register bundled modules. A manifest
// describes requested capabilities; the grant belongs to the host.
export function activatePlugin(manifest,grant,module,generation,config){
  const {contributes:c}=manifest;
  const controller=new AbortController(),handlers=new Map();
  const invalid=()=>{throw Object.assign(Error('Plugin registration rejected'),{code:'plugin_forbidden'})};
  if(manifest.apiVersion!==1||manifest.id!==grant.id||manifest.scope!==grant.scope||
    manifest.version!==grant.version||!manifest.permissions.every(p=>grant.permissions.has(p)))invalid();
  if(config&&(config.id!==manifest.id||config.settingsVersion!==manifest.settingsVersion||
    !manifest.modes.includes(config.mode)))invalid();
  const register=(kind,id,fn)=>{
    const key=kind+'/'+id;
    const permission={job:'jobs.run',mcp:'mcp.serve',context:'context.provide',
      event:id==='history.invalidated'?'history.invalidate':'turn.metadata'}[kind];
    const declared={event:c.hooks?.filter(h=>h!=='context.provide'),context:c.hooks,job:c.jobs,mcp:[c.mcp?.name],
      operation:c.operations?.filter(o=>o.effect!=='job').map(o=>o.id)}[kind];
    if(!declared?.includes(id)||permission&&!manifest.permissions.includes(permission)||
      typeof fn!=='function'||handlers.has(key)||controller.signal.aborted||sealed)invalid();
    handlers.set(key,fn);
  };
  let sealed=false,cleanup;
  const host=Object.freeze({generation,signal:controller.signal,config:config&&structuredClone(config),
    provideContext:fn=>register('context','context.provide',fn),
    on:(name,fn)=>register('event',name,fn),
    operation:(name,fn)=>register('operation',name,fn),
    job:(name,fn)=>register('job',name,fn),
    mcp:(name,fn)=>register('mcp',name,fn)});
  function close(){
    if(controller.signal.aborted)return;
    controller.abort();
    handlers.clear();
    return cleanup?.();
  }
  // Bundled adapters register synchronously so a native receipt cannot overtake
  // activation. Any asynchronous work is done inside a registered handler.
  try{
    cleanup=module.activate(host);
    sealed=true;
    if(typeof cleanup!=='function')invalid();
  }catch(error){controller.abort();handlers.clear();throw error}
  return {close,invoke(kind,id,...args){
    const handler=handlers.get(kind+'/'+id);
    if(!handler||controller.signal.aborted)invalid();
    return handler(...args,Object.freeze({generation,signal:controller.signal,deadlineMs:Date.now()+35000}));
  }};
}

// A read-only bundled module needs no domain storage adapter. Mutations and
// durable jobs require a bundle with its own transactional implementation.
export function readOnlyBundle(manifest,grant,module,config){
  const deny=code=>{throw Object.assign(Error('Plugin request rejected'),{code})};
  if(manifest.contributes.operations.some(op=>op.effect!=='read')||manifest.permissions.length||
     manifest.contributes.mcp||manifest.contributes.jobs?.length||manifest.contributes.hooks?.length)
    deny('plugin_forbidden');
  const settings=structuredClone(config);
  const enabled=items=>(items??[]).filter(v=>v.when.modes.includes(settings.mode)&&!v.when.requireMcp);
  return {manifest,create(){
    const {id,version,scope}=manifest;
    let activation;
    const reset=()=>{
      activation?.close();
      const generation=crypto.randomUUID();
      const instance=activatePlugin(manifest,grant,module,generation,settings);
      const entry={id,version,scope,generation,revision:generation,phase:'active',configurable:false,
        commands:enabled(manifest.contributes.commands).map(c=>c.name),
        views:enabled(manifest.contributes.views).map(v=>v.id),
        operations:enabled(manifest.contributes.operations).map(o=>o.id)};
      activation={...instance,entry};
    };
    reset();
    const snapshot=()=>structuredClone({entry:activation.entry,config:settings});
    return {
      reset,snapshot,close(){activation?.close();activation=null},
      async rpc(p){
        const current=activation;
        const {apiVersion,action}=p;
        if(!current||p.id!==id||apiVersion!==1)deny('plugin_unavailable');
        if(action==='get'&&Object.keys(p).length===3)return {apiVersion,action,snapshot:snapshot()};
        if(action!=='read'||Object.keys(p).length!==7||!current.entry.operations.includes(p.operation)||
          !p.input||Array.isArray(p.input)||typeof p.input!=='object')deny('plugin_invalid');
        const valid=()=>current===activation&&p.expectedGeneration===current.entry.generation&&
          p.expectedRevision===current.entry.revision;
        if(!valid())deny('plugin_stale');
        const output=await current.invoke('operation',p.operation,{id:p.operation,input:structuredClone(p.input)});
        if(!valid())deny('plugin_stale');
        return {apiVersion,action,output};
      }
    };
  }};
}
