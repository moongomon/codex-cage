export function threadEvents({state,foreign,refresh,remove,leave,archiveChanged}){
  const hidden=new Set();
  const local=t=>t&&!foreign(t);
  function notify(method,p){
    const id=p?.threadId;
    if(!id)return false;
    if(method==='thread/readState/changed')return true;
    if(!['thread/archived','thread/deleted','thread/unarchived'].includes(method))return false;
    if(method==='thread/unarchived')hidden.delete(id);
    else{
      hidden.add(id);
      const thread=state.threads.find(t=>local(t)&&t.id===id);
      if(local(state.active)&&state.active.id===id)leave();
      remove(thread||{id});
    }
    archiveChanged();
    refresh();
    return true;
  }
  return {notify,visible:t=>!local(t)||!hidden.has(t.id)};
}
