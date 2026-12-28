import {forwardModelFields} from './public/model-params.js';
import {existsSync,readFileSync} from 'node:fs';
import {saveState} from './account-state.js';

// The app-server owns execution. Only advance after a successful completion of
// the exact turn that the user saw when queuing a follow-up.
export class TurnQueue {
  #threads=new Map();
  #lastFinished=null;
  async includeRunning(rows,request){
    const known=new Set(rows.filter(t=>t.status?.type==='active').map(t=>t.id));
    const extra=await Promise.all([...this.#threads].map(async ([id,q])=>{
      const turn=q.turn;
      if(!turn||known.has(id))return;
      let t=rows.find(row=>row.id===id);
      if(!t){
        try{t=(await request('thread/read',{threadId:id,includeTurns:false})).thread}catch{}
      }
      if(this.#threads.get(id)?.turn!==turn)return;
      return {id,name:t?.name,preview:t?.preview,updatedAt:t?.updatedAt,recencyAt:t?.recencyAt,status:{type:'active'}};
    }));
    for(const entry of extra.filter(Boolean)){
      const row=rows.find(t=>t.id===entry.id);
      if(row)row.status=entry.status;
      else rows.push(entry);
    }
  }
  activity(){
    return {running:[...this.#threads.values()].filter(q=>q.turn).length, lastFinished:this.#lastFinished};
  }
  disconnected(){
    for(const [id,queue] of this.#threads){
      queue.turn=null;queue.earlyEnd=null;
      if(queue.sending)queue.items.unshift(queue.sending);
      queue.sending=null;
      queue.busy=null;
      if(queue.items.length){
        queue.error='连接已断开，请检查待发消息。';
        this.#publish(id);
      }else this.#threads.delete(id);
    }
  }
  // Keep the ordering even when the last item and its thread entry disappear.
  #revision=0;
  #file;
  #persist(){
    if(!this.#file)return;
    const entries=[];
    for(const [id,q] of this.#threads){
      if(q.items.length||q.sending)entries.push([id,{items:q.items,sending:q.sending}]);
    }
    saveState(this.#file,{revision:this.#revision,entries});
  }
  #publish(id,rollback){
    this.#revision++;
    try{this.#persist()}catch(error){
      if(rollback){
        this.#revision--;
        rollback();
        throw error;
      }
      // Server events cannot be undone. Pause delivery until storage recovers.
      const q=this.#threads.get(id);
      if(q){
        if(q.sending){q.items.unshift(q.sending);q.sending=q.busy=null}
        q.error='队列保存失败，请核对历史消息后重试。';
      }
    }
    const snapshot=this.list(id);
    this.notify(snapshot);
    return snapshot;
  }
  constructor(start,notify,file){
    this.start=start;this.notify=notify;this.#file=file;
    if(!file||!existsSync(file))return;
    const {entries,revision}=JSON.parse(readFileSync(file,'utf8'));
    this.#revision=revision+1;
    for(const [id,{items,sending}] of entries){
      if(sending)items.unshift(sending);
      // A restart is not proof of completion or a failed delivery.
      this.#threads.set(id,{items,error:'队列已恢复，请核对历史消息后再继续。'});
    }
  }
  hasWork(ignorePaused=false){
    return [...this.#threads.values()].some(q=>q.turn||q.busy||q.items.length&&!(ignorePaused&&q.error));
  }
  list(id){
    const entry=this.#threads.get(id);
    return {threadId:id,busy:Boolean(entry?.busy),revision:this.#revision,error:entry?.error,items:(entry?.items||[]).map(({id,input})=>({id,text:input[0].text}))};
  }
  change({threadId,turnId,action,id,text,input,settings}){
    if(!threadId||typeof threadId!=='string')throw Error('缺少会话');
    const queue=this.#threads.get(threadId);
    if(action==='list')return this.list(threadId);
    if(!queue)throw Error('任务已结束，请直接发送。');
    const previous=queue.items.slice();
    if(action==='add'){
      if(!turnId||queue.turn!==turnId||queue.error)throw Error('任务状态已变化，请刷新会话。');
      if(queue.items.length>=20||!input?.[0]?.text?.trim())throw Error('请检查队列长度和消息内容。');
      queue.items.push({id:crypto.randomUUID(),input,settings});
    }else{
      const i=queue.items.findIndex(item=>item.id===id);
      if(i<0||queue.busy)throw Error('队列已变化。');
      if(action==='remove')queue.items.splice(i,1);
      else if(action==='edit'&&text?.trim()){
        const item=queue.items[i];
        queue.items[i]={...item,input:[{...item.input[0],text:text.trim()},...item.input.slice(1)]};
      }
      else if(action==='up'&&i>0)queue.items.splice(i-1,0,queue.items.splice(i,1)[0]);
      else if(action==='retry'&&i===0&&queue.error&&!queue.turn){
        void this.advance(threadId,queue);
        return this.list(threadId);
      }
      else throw Error('无法更新队列。');
      if(!queue.items.length&&!queue.turn)this.#threads.delete(threadId);
    }
    return this.#publish(threadId,()=>{
      queue.items=previous;
      this.#threads.set(threadId,queue);
    });
  }
  started({threadId,turn}){
    if(!threadId||!turn?.id)return;
    const queue=this.#threads.get(threadId)||{items:[]};
    queue.turn=turn.id;
    this.#threads.set(threadId,queue);
  }
  accepted({threadId,turnId,item}){
    if(item?.type!=='userMessage'||!item.clientId)return;
    const queue=this.#threads.get(threadId);
    if(!queue)return;
    // An accepted message must not be restored by a late RPC timeout.
    if(queue.busy===item.clientId){
      queue.busy=null;
      queue.sending=null;
      if(!queue.turn)queue.turn=turnId;
      this.#publish(threadId);
      if(queue.earlyEnd?.turn.id===turnId)return this.completed(queue.earlyEnd);
    }else if(queue.error&&queue.items[0]?.id===item.clientId){
      queue.items.shift();
      queue.error=null;
      this.#publish(threadId);
    }
  }
  async completed({threadId,turn,cageSilentCompletion}){
    const queue=this.#threads.get(threadId);
    if(!queue||!turn?.id||queue.turn!==turn.id)return;
    // Wait for the exact client receipt or start response before advancing.
    if(queue.busy){
      queue.earlyEnd??={threadId,turn:{id:turn.id,status:turn.status},cageSilentCompletion};
      return;
    }
    queue.earlyEnd=null;
    if(!cageSilentCompletion)this.#lastFinished={id:turn.id,status:turn.status};
    queue.turn=null;
    if(!queue.items.length){this.#threads.delete(threadId);return;}
    if(turn.status==='completed'&&!queue.error)return this.advance(threadId,queue);
    queue.error??='上一轮没有正常完成，队列已暂停';
    this.#publish(threadId);
  }
  async advance(threadId,queue){
    if(queue.busy||!queue.items.length)return;
    // Retries reuse the client ID. Object identity distinguishes RPC attempts.
    const item={...queue.items.shift()};
    queue.busy=item.id;queue.sending=item;queue.error=null;
    // Publish before awaiting the app-server. A turn can start before its RPC returns.
    this.#publish(threadId);
    if(queue.sending!==item)return;
    try{
      const {model,effort,collaborationMode}=item.settings||{};
      const result=await this.start({threadId,clientUserMessageId:item.id,input:item.input,model,effort,collaborationMode,...forwardModelFields(item.settings)});
      if(queue.sending===item&&queue.earlyEnd&&result?.turn?.id===queue.earlyEnd.turn.id){
        queue.busy=queue.sending=null;
        this.#publish(threadId);
        return this.completed(queue.earlyEnd);
      }
      if(queue.sending===item&&!queue.turn){
        if(!result?.turn?.id)throw Error('未能确认任务是否已启动，请先检查对话。');
        queue.turn=result.turn.id;
      }
    }catch(e){
      if(queue.sending===item){
        if(queue.earlyEnd?.turn.id===queue.turn){queue.turn=null;queue.earlyEnd=null}
        queue.items.unshift(item);
        queue.error=e.message;
      }
    }finally{
      if(queue.sending===item){
        queue.busy=null;
        queue.sending=null;
        this.#publish(threadId);
      }
    }
  }
}
