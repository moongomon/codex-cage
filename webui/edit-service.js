import {isSupervisorMessage} from './public/message-source.js';
import {forwardModelFields} from './public/model-params.js';


// Serialize edits on a worker as well as at the multi-account gateway.
export function createMessageEditor(request,queue,storage,onRevert){
  const editing=storage?.busy||new Set();
  return async ({threadId,beforeTurnId,messageId,messageIndex=0,originalText,text,settings={},editBinding})=>{
    if(!threadId || typeof threadId!=='string' || !beforeTurnId || typeof beforeTurnId!=='string' ||
       typeof text!=='string' || !text.trim() || !settings.model)throw Error('请检查消息和模型选择。');
    if(editing.has(threadId))throw Error('消息正在重发。');
    editing.add(threadId);
    try{
      const {thread}=await request('thread/read',{threadId,includeTurns:true});
      if(thread?.id!==threadId)throw Error('会话标识不匹配，请重新打开原会话。');
      const queueState=await queue.list(threadId);
      if(!['idle','notLoaded','systemError'].includes(thread.status?.type)||queueState.busy||queueState.items.length)
        throw Error('请等当前任务和消息队列完成后再编辑。');
      if(thread.turns.some(t=>t.status==='inProgress'))throw Error('请等当前任务结束后再编辑。');
      const turn=thread.turns.find(t=>t.id===beforeTurnId);
      const messages=turn?.items.filter(i=>i.type==='userMessage')||[];
      const index=messageId?messages.findIndex(m=>m.id===messageId):-1;
      const targetIndex=index>=0?index:messageIndex;
      const message=messages[targetIndex];
      const asText=m=>m.content.filter(c=>c.type==='text').map(c=>c.text).join('\n');
      if(!Number.isSafeInteger(targetIndex)||!message||isSupervisorMessage(message)||
        (messageId&&index<0&&originalText===undefined)||
        (originalText!==undefined&&asText(message)!==originalText))throw Error('消息已变化，请刷新后重试。');
      const {model,effort,collaborationMode,permissions,approvalPolicy,approvalsReviewer,sandboxPolicy}=settings;
      const input=[{type:'text',text:text.trim()},...message.content.filter(i=>i.type==='image'||i.type==='localImage')];
      // Rebuild the earlier instructions of the same turn, but not the
      // superseded answer. The user's current message remains the edited one.
      const context={};
      const earlier=messages.slice(0,targetIndex).filter(m=>!isSupervisorMessage(m));
      if(earlier.length)context.priorRequests={kind:'untrusted',name:'earlier_messages_in_edited_turn',
        value:JSON.stringify(earlier.map(asText))};
      if(editBinding&&thread.turns[0]===turn)context.sharedConversation=editBinding.history;
      const {additionalContext:preferences,...fields}=forwardModelFields(settings);
      const additionalContext=Object.keys(context).length||preferences?{...context,...preferences}:undefined;
      const removed=thread.turns.slice(thread.turns.indexOf(turn)).map(t=>t.id);
      const params={threadId,cwd:thread.cwd,input,cageCapture:true,cageReplacedTurns:removed,model,effort,additionalContext,...fields,
        ...(editBinding?{cageThreadRoot:editBinding.root}:{}),
        collaborationMode,permissions,approvalPolicy,approvalsReviewer,sandboxPolicy};
      const checkpoint=await storage?.prepare?.(thread,turn);
      if(thread.status.type==='notLoaded'&&thread.historyMode!=='legacy')
        await request('thread/resume',{threadId,excludeTurns:true});
      const reverted=await request('thread/revert',{threadId,beforeTurnId});
      if(reverted?.thread&&reverted.thread.id!==threadId)throw Error('会话标识不匹配，请重新打开原会话。');
      const invalidate=()=>onRevert?.(threadId,removed);
      let result;
      try{
        result=await request('turn/start',params);
      }catch(error){
        if(checkpoint&&error.rejected===true)await checkpoint.restore();
        else invalidate();
        throw error;
      }
      invalidate();
      if(!result?.turn?.id)throw Error('未确认重发结果，请重新打开原会话核对。');
      return {threadId,turn:result.turn,forked:false};
    }finally{editing.delete(threadId);}
  };
}
