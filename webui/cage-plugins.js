import {bundles} from './bundled-plugins.js';

const rejected=code=>Object.assign(Error('工作站插件请求未完成。'),{code});
export const legacyMethods=bundles.flatMap(b=>b.legacy?[b.legacy]:[]);
export function pluginTargets(method,p){
  const bundle=bundles.find(b=>method===b.legacy||
    method==='host/cagePlugins'&&p.action==='run'&&p.id===b.manifest.id);
  return bundle?.targets?.(method,p)??[];
}

// Each trusted bundle owns its storage, configuration and activation. The
// workstation only routes declared identities and combines contributions.
export class WorkstationPlugins{
  constructor(options,definitions=bundles){
    this.live=new Map();
    const ids=new Set(),keys=new Set(),names=new Set(),legacy=new Set();
    for(const {manifest:m,contextKey,legacy:alias} of definitions){
      const service=m.contributes.mcp?.name;
      for(const [value,set] of [[m.id,ids],[contextKey,keys],[service,names],[alias,legacy]]){
        if(value===undefined)continue;
        if(!value||set.has(value))throw rejected('plugin_invalid');
        set.add(value);
      }
    }
    for(const def of definitions){
      try{this.live.set(def.manifest.id,{def,instance:def.create(options)})}
      catch{console.warn('Bundled plugin activation failed',def.manifest.id)}
    }
  }
  each(fn){
    for(const {instance,def} of this.live.values()){
      try{fn(instance,def)}catch{console.warn('Plugin hook failed',def.manifest.id)}
    }
  }
  close(){this.each(p=>p.close?.());this.live.clear()}
  reset(){this.each(p=>p.reset?.())}
  changed(){this.each(p=>p.changed?.())}
  warm(){this.each(p=>p.warm?.())}
  nativeFlags(){
    const flags=[];
    this.each(p=>flags.push(...p.nativeFlags?.()??[]));
    return flags;
  }
  inventory(rows){
    this.each(p=>{if(p.inventory)rows=p.inventory(rows)});
    return rows;
  }
  async context(params){
    const {cageThreadRoot,cageReplacedTurns,...clean}=params;
    const pieces=await Promise.all([...this.live.values()].map(async({instance,def})=>{
      if(!def.contextKey||!instance.context)return;
      const generation=instance.generation;
      let timer;
      try{
        const timeout=new Promise(resolve=>{timer=setTimeout(resolve,250)});
        const reply=await Promise.race([instance.context(structuredClone(params)),timeout]);
        const block=reply?.additionalContext?.[def.contextKey];
        if(block?.kind==='untrusted'&&typeof block.value==='string'&&Buffer.byteLength(block.value)<=32768)
          return {generation,instance,def,block};
      }catch{/* An optional provider must not reject a user turn. */}
      finally{clearTimeout(timer)}
    }));
    let remaining=65536;
    for(const part of pieces){
      if(!part)continue;
      const {generation,instance,def,block}=part;
      if(this.live.get(def.manifest.id)?.instance!==instance||generation!==instance.generation||
        Object.hasOwn(clean.additionalContext??{},def.contextKey))continue;
      const bytes=Buffer.byteLength(block.value);
      if(bytes>remaining)continue;
      remaining-=bytes;
      clean.additionalContext={...clean.additionalContext,[def.contextKey]:block};
    }
    return clean;
  }
  begin(params,method){
    const attempts=[];
    this.each(p=>{
      const attempt=p.begin?.(params,method);
      if(attempt)attempts.push([p,attempt]);
    });
    if(attempts.length)return attempts;
  }
  resolve(attempts,id){
    for(const [p,attempt] of attempts??[]){
      try{p.resolve(attempt,id)}catch{/* An acknowledgement is final. */}
    }
  }
  complete(event){
    const jobs=[];
    this.each(p=>jobs.push(p.complete?.(event)));
    return Promise.allSettled(jobs);
  }
  deleted(thread){this.each(p=>p.deleted?.(thread))}
  invalidate(thread,ids){this.each(p=>p.invalidate?.(thread,ids))}
  legacy(method,params){
    for(const {def,instance} of this.live.values())if(def.legacy===method)return instance.legacy(params);
    throw rejected('plugin_unavailable');
  }
  async rpc(p){
    if(p?.apiVersion!==1)throw rejected('plugin_incompatible');
    if(p.action==='catalog'){
      if(Object.keys(p).length!==2)throw rejected('plugin_invalid');
      const entries=await Promise.all([...this.live.values()].map(async({def,instance})=>{
        try{
          const {entry}=await instance.snapshot(def.manifest);
          if(entry?.id===def.manifest.id)return entry;
        }catch{/* An unavailable plugin cannot suppress other entries. */}
      }));
      return {apiVersion:1,action:'catalog',entries:entries.filter(Boolean)};
    }
    const item=this.live.get(p.id);
    if(!item)throw rejected('plugin_invalid');
    return item.instance.rpc(p);
  }
}
