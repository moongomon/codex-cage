import {accountPath,sharedDirectory} from './account-routing.js';

export function sharedGroup(profiles){
  return JSON.stringify(profiles.filter(p=>p.shared===true).map(p=>p.id).sort());
}

// A directory refresh can remove a member, or replace a worker under the
// same name. In either case bootstrap must establish a new cache scope.
export function switchTarget(directory,id,profiles,revision,auth){
  if(!auth.multiAccount||auth.authenticated!==true||!revision||
     auth.cacheScope!==directory.authScope||revision==='unavailable'||revision!==directory.revision||
     sharedGroup(profiles)!==directory.group||id===directory.current.id)return;
  const member=key=>profiles.find(p=>p.id===key&&p.shared===true);
  if(directory.current.shared===true&&member(directory.current.id))return member(id);
}

// Local list results can include native turns, approvals and other private
// fields. Carry over only the shared sidebar fields, never the native row.
export function sharedRows(rows,profiles){
  const owners=new Set(profiles.filter(p=>p.shared===true).map(p=>p.id));
  return rows.filter(t=>t.cageShared===true&&owners.has(t.cageOwner)&&sharedDirectory(t.cwd)&&
      !t.ephemeral&&!t.parentThreadId&&!t.attachedToThreadId)
    .map(({id,cwd,name,preview,updatedAt,recencyAt,status,model,gitInfo,cageLastReply,cageOwner,cageLastWriter,cageRoot})=>({
      id,cwd,name,preview,updatedAt,recencyAt,status,model,gitInfo:{branch:gitInfo?.branch},
      cageLastReply,cageOwner,cageLastWriter,cageRoot,cageShared:true
    }));
}

// Writer turns have native IDs at home and shared-prefixed IDs elsewhere.
// Keep the last confirmed position across a second switch during a slow read.
export function readingPosition(view,thread,from,to,pending){
  const {top,bottom,windowStart=0}=pending||view;
  if(bottom)return {bottom};
  const prior=thread.cagePriorTurns||0;
  const first=pending?.firstTurn??thread.turns?.[windowStart]?.id;
  const writer=pending?.writerTurn??thread.turns?.[Math.max(windowStart,prior)]?.id;
  const native=from===view.owner,local=to===view.owner;
  const convert=id=>!id||native===local?id:local?id.replace(/^shared-/,''):'shared-'+id;
  const writerTurn=convert(writer);
  return {top,bottom,windowStart,writerTurn,writerFrom:local?undefined:writerTurn,
    firstTurn:first===writer?writerTurn:first,
    visibleTurns:pending?.visibleTurns??Math.max(0,(thread.turns?.length||0)-windowStart)};
}

// Wait for a live worker before retiring the old connection. Do not dispatch
// events or send RPCs on this transport until the switch has committed.
export function prepareBridge(id,signal,timeout,platform=globalThis){
  const {location,WebSocket,EventSource}=platform;
  return new Promise((resolve,reject)=>{
    let channel,timer;
    function detach(){
      clearTimeout(timer);
      if(channel)channel.onmessage=channel.onerror=channel.onclose=null;
    }
    function close(){
      detach();
      channel?.close();
    }
    function fail(){
      signal.removeEventListener('abort',fail);
      close();
      reject(Error('Account connection unavailable'));
    }
    function listen(transport){
      const source=channel;
      source.onmessage=event=>{
        if(source!==channel)return;
        let message;
        try{message=JSON.parse(event.data)}catch{return}
        if(message.type!=='bridge/status'||message.status!=='connected')return;
        // A rejected history/storage update may close this ready socket.
        // Retire the fallback handler before handing ownership to the app.
        detach();
        signal.removeEventListener('abort',fail);
        resolve({transport,source});
      };
      source.onerror=source.onclose=()=>{if(source===channel)(transport==='ws'?fallback:fail)()};
    }
    function fallback(){
      close();
      try{
        channel=new EventSource(accountPath('/api/events',id));
        listen('sse');
      }catch{fail()}
    }
    if(signal.aborted)return fail();
    signal.addEventListener('abort',fail,{once:true});
    try{
      const protocol=location.protocol==='https:'?'wss:':'ws:';
      channel=new WebSocket(protocol+'//'+location.host+accountPath('/ws',id));
      listen('ws');
      timer=setTimeout(fallback,timeout);
    }catch{fallback()}
  });
}

// Save the deliberate choice before changing the live RPC destination.
// Navigation is last so a failed write leaves the current URL untouched.
export function rememberSwitch(id,href,tab=sessionStorage,local=localStorage,route=history){
  const before=tab.getItem('cage:tab'),last=local.getItem('cage:last');
  const restore=(store,key,value)=>{
    if(store.getItem(key)!==id)return;
    if(value===null)store.removeItem(key);
    else store.setItem(key,value);
  };
  try{
    tab.setItem('cage:tab',id);
    local.setItem('cage:last',id);
    route.pushState({},'',href);
  }catch(error){
    try{restore(tab,'cage:tab',before)}catch{}
    try{restore(local,'cage:last',last)}catch{}
    throw error;
  }
}
