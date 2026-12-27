// One instance per worker or browser connection. Execution and pending approvals
// still belong to each individual thread, including children.
function remember(set,key){
  set.delete(key);
  set.add(key);
  if(set.size>1024)set.delete(set.values().next().value);
}

export function threadSpawn(thread){
  return thread?.source?.subAgent?.thread_spawn||thread?.source?.subagent?.thread_spawn;
}

export class TurnNotices {
  children=new Set();
  ended=new Set();
  live=new Map();

  child(id,parent){
    if(typeof id!=='string'||!id||id===parent)return;
    remember(this.children,id);
    const live=this.live.get(id);
    if(live)live.child=true;
  }
  thread(thread){
    const parent=thread?.parentThreadId||threadSpawn(thread)?.parent_thread_id;
    if(parent||thread?.sideTask)this.child(thread.id,parent);
    for(const turn of thread?.turns||[]){
      for(const item of turn.items||[])this.activity(thread.id,item);
    }
  }
  activity(parent,item){
    if(!parent||item?.sharedHistory)return;
    if(item?.type==='subAgentActivity'&&item.kind!=='interacted')this.child(item.agentThreadId,parent);
    // A child may send a message back to its parent. Only spawn establishes ownership.
    if(item?.type==='collabAgentToolCall'&&item.tool==='spawnAgent'&&Array.isArray(item.receiverThreadIds)){
      for(const id of item.receiverThreadIds)this.child(id,parent);
    }
  }
  observe(method,p){
    if(method==='thread/started')this.thread(p?.thread);
    const thread=p?.threadId;
    if(!thread)return false;
    if(method==='item/started'||method==='item/completed')this.activity(thread,p.item);
    const turn=p.turn;
    if(!turn?.id)return false;
    const key=JSON.stringify([thread,turn.id]);
    if(this.ended.has(key))return false;
    const delegated=turn.rootTurnId&&turn.rootTurnId!==turn.id;
    if(method==='turn/started'){
      this.live.set(thread,{id:turn.id,child:delegated||this.children.has(thread)});
      return false;
    }
    if(method!=='turn/completed'||!['completed','failed','interrupted'].includes(turn.status))return false;
    const active=this.live.get(thread);
    if(active&&active.id!==turn.id)return false;
    this.live.delete(thread);
    remember(this.ended,key);
    return !p.cageSilentCompletion&&!delegated&&!active?.child&&!this.children.has(thread);
  }
}
