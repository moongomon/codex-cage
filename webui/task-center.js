import {readFileSync} from 'node:fs';
import {threadSpawn} from './public/turn-notices.js';
import {saveState} from './account-state.js';

const sources=['cli','vscode','exec','appServer','subAgent','subAgentThreadSpawn','subAgentReview','subAgentOther','unknown'];
const terminal=new Set(['completed','failed','interrupted']);
const listing={archived:false,modelProviders:[],sourceKinds:sources,limit:50,sortKey:'updated_at',sortDirection:'desc'};

function parentOf(thread){
  return thread.parentThreadId||threadSpawn(thread)?.parent_thread_id||null;
}

// Persist only task identifiers, status, timings and counts.
export class TaskCenter {
  live=new Map();
  ended=new Map();
  constructor(file){
    this.file=file;
    if(!file)return;
    try{
      for(const [id,row] of JSON.parse(readFileSync(file,'utf8')).slice(-200)){
        if(terminal.has(row.status))this.ended.set(id,row);
      }
    }catch(error){if(error.code!=='ENOENT')console.warn('Task statistics unavailable')}
  }
  reset(){
    this.live.clear();
    this.flight=null;
  }
  save(){
    if(!this.file)return;
    try{saveState(this.file,[...this.ended])}
    catch{console.warn('Could not save task statistics')}
  }
  observe({method,params:p}){
    const id=p?.threadId;
    if(!id)return;
    const turn=p.turn;
    if(method==='turn/started'){
      this.live.set(id,{turnId:turn.id,start:turn.startedAt??Date.now()/1000});
      // Remove a previous result before an interrupted restart can resurrect it.
      if(this.ended.delete(id))this.save();
      return;
    }
    const row=this.live.get(id);
    if(method==='turn/completed'&&terminal.has(turn?.status)){
      if(row&&row.turnId!==turn.id)return;
      const last=this.ended.get(id);
      // A new start clears ended. Ignore duplicate or older deliveries after completion.
      if(!row&&last&&(last.turnId===turn.id||turn.completedAt<=last.end))return;
      const start=turn.startedAt??row?.start;
      const duration=turn.durationMs??(start&&turn.completedAt?(turn.completedAt-start)*1000:null);
      this.live.delete(id);
      this.ended.delete(id);
      this.ended.set(id,{...row,turnId:turn.id,status:turn.status,duration,end:turn.completedAt??Date.now()/1000});
      if(this.ended.size>200)this.ended.delete(this.ended.keys().next().value);
      this.save();
      return;
    }
    if(!row||row.turnId!==p.turnId)return;
    if(method==='turn/plan/updated'&&Array.isArray(p.plan)){
      row.steps=p.plan.length;
      row.done=p.plan.filter(s=>s.status==='completed').length;
    }
    if(method==='thread/tokenUsage/updated')row.tokens=p.tokenUsage?.total?.totalTokens;
  }
  snapshot(request,attention){
    if(this.flight)return this.flight;
    const work=this.collect(request,attention).finally(()=>{if(this.flight===work)this.flight=null});
    this.flight=work;
    return work;
  }
  async collect(request,attention){
    const [recent,loaded]=await Promise.all([
      request('thread/list',listing),request('thread/loaded/list',{})
    ]);
    const threads=new Map(recent.data.map(t=>[t.id,t]));
    const waiting=new Map(attention.snapshot().waiting.map(r=>[r.threadId,r.kind]));
    // Loaded threads can be older than the latest history page, or still ephemeral.
    const ids=new Set([...loaded.data,...this.live.keys(),...waiting.keys()]);
    const cursors=new Set();
    let cursor=loaded.nextCursor;
    while(cursor&&!cursors.has(cursor)){
      cursors.add(cursor);
      const page=await request('thread/loaded/list',{cursor});
      for(const id of page.data)ids.add(id);
      cursor=page.nextCursor;
    }
    let partial=Boolean(cursor);
    // Many long-lived workstations have dozens of loaded but idle conversations.
    // Query their indexed metadata together. Only unindexed sessions need a read.
    const extra=[...ids].filter(id=>!threads.has(id));
    for(let i=0;i<extra.length;i+=50){
      const includedThreadIds=extra.slice(i,i+50);
      try{
        const page=await request('thread/list',{...listing,includedThreadIds});
        for(const thread of page.data){
          if(!includedThreadIds.includes(thread.id))continue;
          if(thread.status?.type==='active'||waiting.has(thread.id))threads.set(thread.id,thread);
          if(!this.live.has(thread.id))ids.delete(thread.id);
        }
      }catch{ /* Fall back to individual reads below. */ }
    }
    const missing=[...ids].filter(id=>!threads.has(id));
    for(let i=0;i<missing.length;i+=4){
      await Promise.all(missing.slice(i,i+4).map(async threadId=>{
        try{
          const {thread}=await request('thread/read',{threadId,includeTurns:false});
          if(thread.status?.type==='active'||this.live.has(threadId)||waiting.has(threadId))threads.set(threadId,thread);
        }catch{partial=true}
      }));
    }
    // Recover older parents in batches, without reading transcripts or archived chats.
    const lookedUp=new Set();
    for(let depth=0;depth<8;depth++){
      const parents=[...new Set([...threads.values()].map(parentOf))]
        .filter(id=>id&&!threads.has(id)&&!lookedUp.has(id));
      if(!parents.length)break;
      for(let i=0;i<parents.length;i+=50){
        const includedThreadIds=parents.slice(i,i+50);
        includedThreadIds.forEach(id=>lookedUp.add(id));
        try{
          const page=await request('thread/list',{...listing,includedThreadIds});
          for(const t of page.data)if(includedThreadIds.includes(t.id))threads.set(t.id,t);
        }catch{partial=true}
      }
    }
    const rows=[];
    for(const t of threads.values()){
      const live=this.live.get(t.id);
      const flags=t.status?.activeFlags||[];
      const pending=waiting.get(t.id)||(flags.includes('waitingOnApproval')?'approval':
        flags.includes('waitingOnUserInput')?'question':null);
      const running=t.status?.type==='active'||Boolean(pending);
      const ended=this.ended.get(t.id);
      const stats=running?live:ended&&ended.end+1>=t.updatedAt?ended:null;
      const status=pending||(running?'running':t.status?.type==='systemError'?'failed':stats?.status||'idle');
      const spawn=threadSpawn(t);
      rows.push({
        id:t.id,parent:parentOf(t),
        title:(t.name||t.agentNickname||t.preview||t.id).slice(0,120),
        role:t.agentRole||spawn?.agent_role,cwd:t.cwd,model:t.model,updated:t.updatedAt,
        status,start:running?stats?.start:undefined,duration:stats?.duration,
        steps:stats?.steps,done:stats?.done,tokens:stats?.tokens
      });
    }
    return {rows,partial};
  }
}
