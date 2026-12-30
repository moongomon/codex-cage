// API adapter. The caller's RPC is already bound to the authenticated worker.
export function catalogTransport(rpc){
  return async signal=>{
    const result=await rpc('host/cagePlugins',{apiVersion:1,action:'catalog'},signal);
    if(result?.apiVersion!==1||result.action!=='catalog'||!Array.isArray(result.entries))
      throw Error('Incompatible plugin catalog');
    return result.entries;
  };
}

// Renderers are static. A remote catalog can withdraw a known entry, never
// install code or supply labels or HTML.
export function pluginEntry(entries,manifest){
  const matches=entries.filter(e=>e?.id===manifest.id);
  if(matches.length!==1)return null;
  const [entry]=matches;
  if(entry.version!==manifest.version||entry.scope!==manifest.scope||!['active','degraded','off'].includes(entry.phase)||
    ![entry.revision,entry.generation].every(v=>typeof v==='string'&&/^[a-zA-Z0-9._-]{1,128}$/.test(v))||
    ![entry.views,entry.commands,entry.operations].every(items=>Array.isArray(items)&&items.length<=64&&
      new Set(items).size===items.length&&items.every(item=>typeof item==='string'&&/^[a-zA-Z0-9._-]{1,128}$/.test(item))))return null;
  if(entry.phase==='off'&&(entry.views.length||entry.commands.length||entry.operations.length))return null;
  if(entry.phase==='degraded'&&entry.views.length)return {...entry,views:[]};
  return entry;
}

export class PluginCatalog{
  constructor(load,manifest){
    this.manifest=manifest;
    this.load=load;
    this.listeners=new Set();
    this.entry=null;
  }
  guard(source){
    const entry=this.entry;
    if(!entry)return null;
    const c=this.manifest.contributes;
    const allowed=entry.views.includes(source)&&c.views?.some(v=>v.id===source)||
      entry.commands.includes(source)&&c.commands?.some(cmd=>cmd.name===source);
    return allowed?{source,generation:entry.generation,revision:entry.revision}:null;
  }
  subscribe(listener){
    this.listeners.add(listener);
    listener();
    return ()=>this.listeners.delete(listener);
  }
  publish(entry,unavailable=false){
    // The first successful empty catalog is an explicit withdrawal. A failed
    // fetch also revokes access, but a view may still offer a status retry.
    const availabilityChanged=this.unavailable!==unavailable;
    this.unavailable=unavailable;
    const previous=this.entry;
    this.entry=entry;
    this.writable=entry?.configurable===true||!!entry?.operations?.length;
    if(availabilityChanged||entry?.configurable!==previous?.configurable||entry?.operations.join()!==previous?.operations.join()||entry?.generation!==previous?.generation||entry?.revision!==previous?.revision||
      entry?.views.join()!==previous?.views.join()||entry?.commands.join()!==previous?.commands.join())
      for(const listener of this.listeners)listener();
  }
  disconnect(){
    this.online=false;
    this.pending?.abort();
    this.pending=null;
    this.publish(null,true);
  }
  connect(){
    this.online=true;
    return this.refresh();
  }
  async refresh(force=false){
    if(!this.online||this.pending&&!force)return;
    this.pending?.abort();
    const controller=this.pending=new AbortController();
    const timer=setTimeout(()=>controller.abort(),4000);
    let entry=null,failed=false;
    try{
      const entries=await this.load(controller.signal);
      entry=pluginEntry(entries,this.manifest);
    }
    catch{failed=true}
    finally{clearTimeout(timer)}
    if(this.pending!==controller)return;
    this.pending=null;
    this.publish(controller.signal.aborted?null:entry,failed||controller.signal.aborted);
  }
}
