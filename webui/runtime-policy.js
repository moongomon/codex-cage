import {managedServers,reservations} from './public/plugin-reservations.js';
export const localOnlyFlags=[
  'features.memories=false',
  'features.external_agent_memory_import=false',
  'analytics.enabled=false',
  'feedback.enabled=false'
].flatMap(value=>['-c',value]);

export function checkThreadConfig(config){
  if(config==null)return;
  if(typeof config!=='object'||Array.isArray(config))throw Error('无效的会话配置');
  const restricted=/^(?:memories|memory|analytics|feedback|otel|features\.(?:memories|external_agent_memory_import))(?:\.|$)/i;
  for(const [key,value] of Object.entries(config)){
    const managed=name=>managedServers.includes(name.split('.')[0]);
    if(key.startsWith('mcp_servers.')&&managed(key.slice(12))||
       key==='mcp_servers'&&Object.keys(value||{}).some(managed))
      throw Error('默认本地服务由工作站管理');
    if(restricted.test(key)||key==='features'&&Object.keys(value||{}).some(k=>restricted.test('features.'+k)))
      throw Error('会话不能覆盖工作站的记忆和遥测设置');
  }
}

// All ephemeral creators (including browser Git helpers) must opt out before
// Codex loads tools. A missing app-server reply cannot establish persistence.
export function isolatedConfig(config={}){
  return {...config,mcp_servers:{...config?.mcp_servers,
    ...Object.fromEntries(managedServers.map(key=>[key,{enabled:false,command:'false'}]))
  }};
}

export class ThreadPluginPolicy{
  kinds=new Map();
  generation=0;
  reset(){this.generation++;this.kinds.clear()}
  remember(thread,requested=false){
    const id=thread?.id;
    if(!id||!requested&&typeof thread.ephemeral!=='boolean')return;
    const ephemeral=requested||thread.ephemeral||this.kinds.get(id)===true;
    this.kinds.delete(id);
    this.kinds.set(id,ephemeral);
    if(this.kinds.size>2048)this.kinds.delete(this.kinds.keys().next().value);
  }
  // Only native metadata can admit a thread. Cache eviction requires a new read.
  async prepare(method,p,read){
    const generation=this.generation,id=p.threadId;
    const creating=method==='thread/start'||method==='thread/fork';
    if(creating&&p.ephemeral===true)return {...p,config:isolatedConfig(p.config)};
    if(method==='thread/resume'&&p.ephemeral||this.kinds.get(id)===true)
      throw Error('临时会话不能恢复或转为普通会话。');
    if((method==='thread/fork'||method==='thread/resume')&&!this.kinds.has(id)){
      const thread=await read(id);
      if(generation!==this.generation||thread?.id!==id||thread.ephemeral!==false)
        throw Error('无法确认来源会话。');
      this.remember(thread);
      if(this.kinds.get(id)!==false)throw Error('无法确认来源会话。');
    }
    return p;
  }
  async turn(method,p,read,attach){
    const {cageCapture,cageThreadRoot,cageReplacedTurns,...params}=p;
    const id=p.threadId,generation=this.generation;
    // Both the legacy block and per-item keys belong to the workstation.
    // Strip them even on steers, temporary threads and plugin-free builds.
    if(params.additionalContext){
      const keys=Object.keys(params.additionalContext).filter(key=>
        reservations.some(({context})=>key===context||key.startsWith(context+'.')));
      if(keys.length){
        params.additionalContext={...params.additionalContext};
        for(const key of keys)delete params.additionalContext[key];
        if(!Object.keys(params.additionalContext).length)delete params.additionalContext;
      }
    }
    const skip={params,capture:false};
    if(!id||this.kinds.get(id)===true)return skip;
    const start=method==='turn/start';
    if(!this.kinds.has(id)||start&&!params.cwd){
      const thread=await read(id).catch(()=>null);
      if(this.generation!==generation||thread?.id!==id||thread.ephemeral!==false)return skip;
      this.remember(thread);
      if(start&&!params.cwd)params.cwd=thread.cwd;
    }
    if(this.kinds.get(id)!==false)return skip;
    let result;
    try{result=start?await attach({...params,cageThreadRoot,cageReplacedTurns}):params}
    catch{return skip}
    return generation===this.generation&&this.kinds.get(id)===false
      ?{params:result,capture:cageCapture===true}:skip;
  }
}
