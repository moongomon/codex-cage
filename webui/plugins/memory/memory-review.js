import {isSupervisorMessage} from '../../public/message-source.js';
import {discover} from './memory-discovery.js';

// Explicit local review only. Skip inherited turns, unknown timestamps and
// multi-part messages. Never infer a message date from a thread's update time.
export async function reviewHistory(service,request,exclude,check=()=>{}){
  const learn=service.learn,epoch=learn.active(),now=Date.now(),since=now-30*86400000;
  if(epoch===undefined)throw Error('请先启用内置记忆和自动学习。');
  const seen=new Set(),generation=learn.generation();
  const batch=[];
  const flush=()=>learn.collect(batch.splice(0),()=>{
    check();
    if(learn.active()!==epoch||learn.generation()!==generation)throw Error('设置已变化，回顾已停止。');
  });
  let cursor;
  do{
    const page=await request('thread/list',{cursor,limit:50,archived:false,sortKey:'updated_at',
      sortDirection:'desc',sourceKinds:['cli','vscode','appServer']});
    for(const row of page.data){
      if(learn.active()!==epoch||learn.generation()!==generation)throw Error('设置已变化，回顾已停止。');
      if(row.updatedAt*1000<since)return flush();
      if(row.forkedFromId||row.parentThreadId||exclude(row.id))continue;
      const {thread}=await request('thread/read',{threadId:row.id,includeTurns:true});
      if(thread.id!==row.id||thread.forkedFromId||thread.parentThreadId||thread.ephemeral)continue;
      const root=service.store.root(row.id);
      for(const turn of thread.turns||[]){
        const stamp=turn.startedAtMs??turn.startedAt*1000;
        if(!(stamp>=since&&stamp<=now)||!turn.id||turn.status!=='completed')continue;
        for(const item of turn.items||[]){
          if(item.type!=='userMessage'||isSupervisorMessage(item)||item.content?.length!==1||item.content[0].type!=='text')continue;
          const rule=discover(item.content[0].text,thread.cwd);
          if(rule)learn.enqueue({rule,epoch,stamp,root,id:turn.id});
          else{
            const sample=learn.sample(item.content[0].text,thread.cwd);
            if(sample)batch.push({sample,epoch,stamp,root,id:turn.id});
            if(batch.length>=16)await flush();
          }
        }
      }
    }
    cursor=page.nextCursor;
    if(seen.has(cursor))throw Error('会话分页异常。');
    seen.add(cursor);
  }while(cursor);
  await flush();
}
