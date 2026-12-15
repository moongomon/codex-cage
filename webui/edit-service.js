import {forwardModelFields} from './public/model-params.js';
import {projectContext} from './thread-projects.js';

// Serialize edits on a worker as well as at the multi-account gateway.
export function createMessageEditor(request,queue,{preserveSource=false}={}){
  const editing=new Set();
  return async ({threadId,beforeTurnId,messageId,messageIndex=0,originalText,text,settings={}})=>{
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
      const turn=thread.turns.find(t=>t.id===beforeTurnId);
      const messages=turn?.items.filter(i=>i.type==='userMessage')||[];
      const index=messageId?messages.findIndex(m=>m.id===messageId):-1;
      const targetIndex=index>=0?index:messageIndex;
      const message=messages[targetIndex];
      const asText=m=>m.content.filter(c=>c.type==='text').map(c=>c.text).join('\n');
      if(!Number.isSafeInteger(targetIndex)||!message||
        (messageId&&index<0&&originalText===undefined)||
        (originalText!==undefined&&asText(message)!==originalText))throw Error('消息已变化，请刷新后重试。');
      const {model,effort,collaborationMode,permissions,approvalPolicy,approvalsReviewer,sandboxPolicy}=settings;
      const input=[{type:'text',text:text.trim()},...message.content.filter(i=>i.type==='image'||i.type==='localImage')];
      // Revert can only remove a whole turn. Keep its original transcript intact
      // when replacing an instruction that arrived in the middle of the turn.
      const forked=preserveSource||targetIndex>0||thread.historyMode==='legacy';
      const context={};
      if(targetIndex>0)context.priorRequests={kind:'untrusted',name:'earlier_messages_in_edited_turn',
        value:JSON.stringify(messages.slice(0,targetIndex).map(asText))};
      if(forked&&thread.cagePreviousCwd)context.projectChange=projectContext(thread.cagePreviousCwd,thread.cwd);
      const {additionalContext:preferences,...fields}=forwardModelFields(settings);
      const additionalContext=Object.keys(context).length||preferences?{...context,...preferences}:undefined;
      let target=threadId;
      if(forked){
        const fork=await request('thread/fork',{threadId,beforeTurnId,cwd:thread.cwd,deferGoalContinuation:true});
        if(!fork.thread?.id||fork.thread.id===threadId||
           (fork.thread.forkedFromId&&fork.thread.forkedFromId!==threadId))
          throw Error('无法确认分叉来源，未重发消息。');
        target=fork.thread.id;
      }else{
        if(thread.status.type==='notLoaded')await request('thread/resume',{threadId,excludeTurns:true});
        await request('thread/revert',{threadId,beforeTurnId});
      }
      const {turn:started}=await request('turn/start',{threadId:target,cwd:thread.cwd,input,model,effort,additionalContext,...fields,
        collaborationMode,permissions,approvalPolicy,approvalsReviewer,sandboxPolicy});
      return {threadId:target,turn:started,forked};
    }finally{editing.delete(threadId);}
  };
}
