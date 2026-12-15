// Revisions are opaque. Never repeat a rejected write against a newer receipt.
export function threadEvents({state,rpc,threadAction,foreign,refresh,render,remove,leave,archiveChanged,toast}){
  const hidden=new Set(),pending=new Set();
  const local=t=>t&&!foreign(t);
  function receipt(threadId,readState,expected,owner){
    if(!readState?.revision)return;
    for(const t of [state.active,...state.threads]){
      if(!t||t.id!==threadId||(owner?t.cageOwner!==owner:foreign(t)))continue;
      if(expected&&t.readState?.revision!==expected)continue;
      t.readState=readState;
    }
    render();
  }
  async function mark(thread){
    if(!thread||pending.has(thread.id))return;
    const owner=foreign(thread)?thread.cageOwner:null;
    if(foreign(thread)&&(!owner||!threadAction))return;
    const {id:threadId,readState}=thread;
    if(!readState?.revision)return;
    pending.add(threadId);
    try{
      const params={expectedRevision:readState.revision,
        operation:{type:readState.firstUnread==null?'unread':'read'}};
      const result=await (owner?threadAction(thread,'thread/readState/update',params)
        :rpc('thread/readState/update',{threadId,...params}));
      receipt(threadId,result.readState,readState.revision,owner);
    }catch(error){
      toast('更新已读状态失败，请刷新后重试。'+error.message);
      refresh();
    }finally{pending.delete(threadId)}
  }
  function notify(method,p){
    const id=p?.threadId;
    if(!id)return false;
    if(method==='thread/readState/changed'){
      receipt(id,p.readState);
      return true;
    }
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
  return {mark,notify,visible:t=>!local(t)||!hidden.has(t.id)};
}
