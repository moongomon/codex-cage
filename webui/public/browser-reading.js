// The logical conversation survives a change of writer. Account read receipts
// and metadata changes (rename, pin, project moves) are not message arrivals.
export const readingPrefix='cage:reading:v1:';
export function browserReading(storage,warn=()=>{}){
  const fallback=new Map();
  let warned=false;
  function unavailable(){
    if(!warned)warn();
    warned=true;
  }
  const key=t=>readingPrefix+(t.cageRoot||t.id);
  function load(t){
    const k=key(t);
    if(fallback.has(k))return fallback.get(k);
    try{
      const row=JSON.parse(storage.getItem(k)??null);
      if(typeof row?.latest==='string'&&typeof row.seen==='string')return row;
    }catch{unavailable()}
    return null;
  }
  function save(t,row){
    const k=key(t);
    try{storage.setItem(k,JSON.stringify(row));fallback.delete(k)}
    catch{fallback.set(k,row);unavailable()}
  }
  function unread(t){
    const row=load(t);
    return !!row&&(row.manual||row.latest!==row.seen);
  }
  function observe(t,reply,{live=false,viewing=false}={}){
    const row=load(t);
    if(!row&&!live){
      const latest=reply?.id||'';
      save(t,{latest,seen:latest,at:reply?.at||0,manual:false});
      return false;
    }
    if(!reply?.id||row?.latest===reply.id)return false;
    const at=reply.at||0;
    if(row&&(at&&at<row.at||row.previous===reply.id))return false;
    const before=unread(t);
    save(t,{latest:reply.id,at,previous:row?.latest||'',seen:viewing?reply.id:row?.seen||'',manual:false});
    return before!==unread(t);
  }
  function read(t,opened=false,displayed){
    const row=load(t);
    if(!row||(displayed!==undefined&&row.latest&&row.latest!==displayed)||(!opened&&row.manual)||!unread(t))return false;
    save(t,{...row,seen:row.latest,manual:false});
    return true;
  }
  function toggle(t){
    if(unread(t))return read(t,true);
    save(t,{latest:'',seen:'',at:0,...load(t),manual:true});
  }
  function readAll(){
    // Include records outside the current page, even during search.
    const keys=new Set(fallback.keys());
    try{
      for(let i=0;i<storage.length;i++){
        const k=storage.key(i);
        if(k?.startsWith(readingPrefix))keys.add(k);
      }
    }catch{unavailable()}
    const pending=[];
    for(const k of keys){
      const thread={id:k.slice(readingPrefix.length)};
      const row=load(thread);
      if(row&&(row.manual||row.latest!==row.seen))pending.push([thread,row.latest]);
    }
    let changed=0;
    for(const [thread,latest] of pending){
      if(read(thread,true,latest))changed++;
    }
    return changed;
  }
  return {observe,read,unread,toggle,readAll};
}
