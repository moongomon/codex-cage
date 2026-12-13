// Serialize edits on a worker as well as at the multi-account gateway.
export function createMessageEditor(request,queue){
  const editing=new Set();
  return async ({threadId,beforeTurnId,text,settings={}})=>{
    if(!threadId || typeof threadId!=='string' || !beforeTurnId || typeof beforeTurnId!=='string' ||
       typeof text!=='string' || !text.trim() || !settings.model)throw Error('请检查消息和模型选择。');
    if(editing.has(threadId))throw Error('消息正在重发。');
    editing.add(threadId);
    try{
      const {thread}=await request('thread/read',{threadId,includeTurns:true});
      const queueState=queue.list(threadId);
      if(!['idle','notLoaded'].includes(thread.status?.type)||queueState.busy||queueState.items.length)
        throw Error('请等当前任务和消息队列完成后再编辑。');
      const turn=thread.turns.find(t=>t.id===beforeTurnId);
      const message=turn?.items.find(i=>i.type==='userMessage');
      if(!message)throw Error('消息已变化，请刷新后重试。');
      const {model,effort,collaborationMode,permissions,approvalPolicy,approvalsReviewer,sandboxPolicy}=settings;
      const input=[{type:'text',text:text.trim()},...message.content.filter(i=>i.type==='image'||i.type==='localImage')];
      const forked=thread.historyMode==='legacy';
      let target=threadId;
      if(forked){
        const fork=await request('thread/fork',{threadId,beforeTurnId});
        target=fork.thread.id;
      }else{
        if(thread.status.type==='notLoaded')await request('thread/resume',{threadId,excludeTurns:true});
        await request('thread/revert',{threadId,beforeTurnId});
      }
      const {turn:started}=await request('turn/start',{threadId:target,cwd:thread.cwd,input,model,effort,
        collaborationMode,permissions,approvalPolicy,approvalsReviewer,sandboxPolicy});
      return {threadId:target,turn:started,forked};
    }finally{editing.delete(threadId);}
  };
}
