import {TurnNotices} from './public/turn-notices.js';

// Requests belong to this app-server process. Drop them when the process exits.
const types=new Map([
  ['item/tool/requestUserInput','question'],
  ['mcpServer/elicitation/request','question'],
  ['item/commandExecution/requestApproval','approval'],
  ['item/fileChange/requestApproval','approval'],
  ['item/permissions/requestApproval','approval'],
]);

export class Attention {
  notices=new TurnNotices();
  pending=new Map();
  finished=new Map();
  observe({id,method,params}){
    const announce=this.notices.observe(method,params);
    if(method==='serverRequest/resolved')return this.pending.delete(params?.requestId);
    const threadId=params?.threadId;
    if(method&&id!==undefined){
      const safe=types.has(method)?params||{}:{threadId,turnId:params?.turnId};
      this.pending.set(id,{id,method,params:safe});
    }
    if(!threadId)return;
    if(method==='turn/started')this.finished.delete(threadId);
    if(method!=='turn/completed'||!params.turn?.id)return;
    for(const [key,req] of this.pending){
      if(req.params.threadId===threadId&&(!req.params.turnId||req.params.turnId===params.turn.id))this.pending.delete(key);
    }
    if(!announce)return false;
    this.finished.delete(threadId);
    this.finished.set(threadId,{threadId,turnId:params.turn.id,status:params.turn.status});
    if(this.finished.size>100)this.finished.delete(this.finished.keys().next().value);
    return true;
  }
  accepts(id){
    return (Number.isSafeInteger(id)||typeof id==='string')&&this.pending.has(id);
  }
  snapshot(active){
    const waiting=[],requests=[];
    for(const req of this.pending.values()){
      const {threadId}=req.params;
      if(!threadId||threadId===active)requests.push(req);
      else waiting.push({threadId,kind:types.get(req.method)||'question'});
    }
    return {waiting,requests,finished:[...this.finished.values()].reverse()};
  }
}
