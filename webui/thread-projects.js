import {existsSync,readFileSync} from 'node:fs';
import {basename} from 'node:path';
import {saveState} from './account-state.js';
import {projectFolder} from './folder-service.js';

export function projectContext(from,to){
  const project=path=>({name:basename(path)||path,path});
  return {kind:'untrusted',name:'project_change',value:JSON.stringify({
    previousProject:project(from),currentProject:project(to)
  })};
}

// Codex may report the previous cwd from a loaded thread until its next turn.
// Persist the transition per worker so reopening the UI never consumes it.
export class ThreadProjects{
  constructor(file,roots,home){
    this.file=file;this.roots=roots;this.home=home;
    this.moves=new Map(existsSync(file)?JSON.parse(readFileSync(file,'utf8')):[]);
    this.busy=new Set();
  }
  save(id,move){
    const next=new Map(this.moves);
    if(move)next.set(id,move);else next.delete(id);
    saveState(this.file,[...next]);
    this.moves=next;
  }
  existing(path){
    const result=projectFolder(path,this.roots,this.home);
    if(result.missing)throw Error('项目目录不存在，请重新选择。');
    return result.path;
  }
  async change({threadId,cwd,previous},request,queue){
    if(!threadId||typeof threadId!=='string'||this.busy.has(threadId))throw Error('请稍后再更换项目。');
    this.busy.add(threadId);
    try{
      cwd=this.existing(cwd);
      const {thread}=await request('thread/read',{threadId,includeTurns:false});
      const q=queue.list(threadId);
      if(thread.id!==threadId||previous!==thread.cwd)throw Error('项目已变化，请刷新后再试。');
      if(!['idle','notLoaded','systemError'].includes(thread.status?.type)||q.busy||q.items.length)
        throw Error('请等任务和待发队列结束后再更换项目。');
      if(cwd===previous)return {cwd};
      const from=this.moves.get(threadId)?.from||previous;
      if(thread.status.type==='notLoaded')await request('thread/resume',{threadId,excludeTurns:true});
      await request('thread/settings/update',{threadId,cwd});
      this.save(threadId,{cwd,from:from===cwd?null:from});
      return {cwd,from:from===cwd?null:from};
    }finally{this.busy.delete(threadId)}
  }
  async call(method,params,send){
    const id=params.threadId,move=this.moves.get(id);
    if(method==='turn/start'){
      if(this.busy.has(id))throw Error('会话正在更新，请稍后再发送。');
      this.busy.add(id);
      try{
        if(move){
          if(params.cwd&&params.cwd!==move.cwd)throw Error('项目已变化，请刷新后再发送。');
          params={...params,cwd:this.existing(move.cwd)};
          if(move.from)params.additionalContext={...params.additionalContext,projectChange:projectContext(move.from,move.cwd)};
        }
        const result=await send(method,params);
        if(move?.from)this.save(id,{cwd:move.cwd,from:null});
        return result;
      }finally{this.busy.delete(id)}
    }
    if(move&&method==='thread/resume')params={...params,cwd:move.cwd};
    const result=await send(method,params);
    if(method==='thread/delete'&&move)this.save(id,null);
    const rows=['thread/list','thread/search'].includes(method)?result?.data:[result?.thread];
    for(const t of rows||[]){
      const saved=this.moves.get(t?.id);
      if(saved)Object.assign(t,{cwd:saved.cwd,projectless:false,cagePreviousCwd:saved.from});
    }
    return result;
  }
}
