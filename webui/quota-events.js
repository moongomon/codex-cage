import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {saveState} from './account-state.js';

// Only a provider's usage-limit terminal is eligible. Capacity, HTTP 429
// without a quota code, retry notifications and command output are not.
export function usageLimit(error){
  const code=error?.codexErrorInfo??error?.code;
  if(code==='usageLimitExceeded'||code==='usage_limit_reached')return true;
  if(code&&code!=='other'&&code!=='codex_error')return false;
  return /^(?:usageLimitExceeded|usage_limit_reached|you(?:['’]ve| have) (?:hit|reached) your usage limit\b)/i.test(error?.message?.trim()||'');
}

export class QuotaEvents {
  active=new Map();
  ended=new Set();
  // A start response can precede turn/started, or arrive after completion.
  accepted(thread,turn){
    if(!thread||!turn?.id||turn.status!=='inProgress')return;
    const key=JSON.stringify([thread,turn.id]);
    if(this.ended.has(key)||this.stops.has(key))return;
    this.active.set(thread,turn.id);
    if(this.active.size>1024)this.active.delete(this.active.keys().next().value);
  }
  reset(){
    this.active.clear();
    this.ended.clear();
    this.pending.clear();
  }
  constructor(home){
    this.pending=new Set();
    this.file=join(home,'codex-cage','quota-stops.json');
    this.stops=new Map();
    try{
      const rows=JSON.parse(readFileSync(this.file,'utf8'));
      for(const pair of rows.slice(-1024)){
        if(Array.isArray(pair)&&pair.length===2&&pair.every(id=>typeof id==='string'&&id))
          this.stops.set(JSON.stringify(pair),pair);
      }
    }catch{}
  }
  observe({method,params:p}){
    const thread=p?.threadId,id=p?.turnId||p?.turn?.id;
    if(!thread||!id||!['turn/started','error','turn/completed'].includes(method))return;
    const key=JSON.stringify([thread,id]);
    if(this.stops.has(key))return;
    if(method==='turn/started'){
      this.accepted(thread,{id,status:'inProgress'});
      return;
    }
    if(method==='error'&&p.willRetry!==true&&usageLimit(p.error)){
      this.pending.add(key);
      if(this.pending.size>1024)this.pending.delete(this.pending.values().next().value);
    }
    if(method!=='turn/completed')return;
    this.ended.add(key);
    if(this.ended.size>1024)this.ended.delete(this.ended.values().next().value);
    if(this.active.get(thread)===id)this.active.delete(thread);
    const limited=this.pending.delete(key)||usageLimit(p.turn?.error);
    if(p.turn?.status!=='failed'||!limited)return;
    this.stops.set(key,[thread,id]);
    if(this.stops.size>1024)this.stops.delete(this.stops.keys().next().value);
    try{saveState(this.file,[...this.stops.values()])}catch{/* retain live signal */}
  }
  latest(thread,turn){
    // A turn page can transiently reconstruct an active turn as interrupted.
    // Prefer native lifecycle notifications over that provisional snapshot.
    const id=this.active.get(thread);
    if(id)return {id,status:'inProgress',limited:false};
    if(!turn)return null;
    if(this.stops.has(JSON.stringify([thread,turn.id])))return {id:turn.id,status:'failed',limited:true};
    return {id:turn.id,status:turn.status,limited:turn.status==='failed'&&usageLimit(turn.error)};
  }
}
