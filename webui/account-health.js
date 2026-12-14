import {Database} from 'bun:sqlite';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {saveState} from './account-state.js';

const minute=60000,windowMs=30*minute,lookbackMs=24*60*minute;
const progress=new Set(['item/agentMessage/delta','item/reasoning/textDelta',
  'item/reasoning/summaryTextDelta','item/commandExecution/outputDelta']);
const modelItems=new Set(['agentMessage','reasoning','commandExecution','fileChange','mcpToolCall','webSearch']);

// Read only the structured retry suffix. Never return log bodies or thread IDs.
function readRetries(path,since,until){
  let db;
  try{
    db=new Database(path,{readonly:true});
    db.exec('PRAGMA busy_timeout=20');
    const rows=db.query(`SELECT ts,ts_nanos,substr(feedback_log_body,-512) AS tail
      FROM logs WHERE ts>=? AND ts<=? AND target='codex_core::responses_retry'
      ORDER BY ts DESC,ts_nanos DESC`).iterate(Math.floor(since/1000),Math.floor(until/1000));
    const times=[];
    for(const {ts,ts_nanos,tail} of rows){
      const match=tail?.match(/\bdelay=(\d+(?:\.\d+)?)(ms|s)\s+error_kind="?server_(?:is_)?overloaded\b/i);
      const at=ts*1000+Math.floor(ts_nanos/1e6);
      if(match&&at>since&&at<=until&&Number(match[1])*(match[2]==='s'?1000:1)>=240000)times.push(at);
    }
    return times;
  }catch{return null}finally{db?.close()}
}

export function longRetries(path,since,until=Number.MAX_SAFE_INTEGER){
  return readRetries(path,since,until)??[];
}

// This is a workstation symptom indicator. It cannot establish an enforcement action.
export class AccountHealth {
  turns=new Map();
  samples=[];
  lastScan=-Infinity;
  initialScan=true;
  state={after:0};
  constructor(home,clock=Date.now){
    this.clock=clock;
    if(!home)return;
    this.logs=join(home,'logs_2.sqlite');
    this.file=join(home,'codex-cage','response-health.json');
    try{
      const saved=JSON.parse(readFileSync(this.file,'utf8'));
      if(Number.isFinite(saved.after)&&saved.after<=clock()&&(!saved.reason||Number.isFinite(saved.last)&&saved.last<=clock()))this.state=saved;
    }catch{}
  }
  save(){
    if(this.file)try{saveState(this.file,this.state)}catch{/* in-memory fallback */}
  }
  reset(){
    this.samples=[];
    this.state={after:this.clock()};
    this.save();
  }
  observe({method,params:p}){
    if((method==='account/login/completed'&&p?.success)||(method==='account/updated'&&p?.authMode===null)){
      this.turns.clear();this.reset();return;
    }
    const now=this.clock(),id=p?.turnId||p?.turn?.id;
    if(!id)return;
    if(method==='turn/started'){
      if(!this.turns.has(id))this.turns.set(id,{start:now,thread:p.threadId});
      if(this.turns.size>256)this.turns.delete(this.turns.keys().next().value);
      return;
    }
    const row=this.turns.get(id);
    if(!row||row.thread!==p.threadId)return;
    if(method==='error'){
      row.error=true;
      const e=p.error;
      if(e?.codexErrorInfo==='serverOverloaded'||/selected model is at capacity/i.test(e?.additionalDetails||e?.message||'')){
        this.record('capacity',now,id);
      }
      return;
    }
    if(progress.has(method)||(['item/started','item/completed'].includes(method)&&modelItems.has(p.item?.type))){
      row.first??=now;
      if(method==='item/agentMessage/delta'||
        (method==='item/completed'&&p.item?.type==='agentMessage'))row.replyAt??=now;
    }
    if(method!=='turn/completed')return;
    this.turns.delete(id);
    if(p.turn?.status!=='completed'||row.error){
      if(this.state.good){this.state.good=0;this.save()}
      return;
    }
    if(row.first-row.start>=3*minute)this.record('slow',row.first,id);
    if(row.replyAt==null||row.replyAt-row.start>minute){
      if(this.state.good){this.state.good=0;this.save()}
      return;
    }
    this.scan(now);
    const state=this.state;
    if(!state.reason||row.start<=state.last)return;
    if(++state.good>=2)this.reset();
    else this.save();
  }
  record(reason,at,id){
    const now=this.clock();
    if(at<=this.state.after||at<now-windowMs||at>now)return;
    this.samples=this.samples.filter(x=>x.at>=now-windowMs&&x.at<=now);
    if(!this.samples.some(x=>x.id===id))this.samples.push({reason,at,id});
    const hits=this.samples.filter(x=>x.reason===reason);
    if(hits.length>=2||this.state.reason)this.flag(reason,Math.max(...hits.map(x=>x.at)),hits.length);
  }
  flag(reason,last,count){
    if(last<=(this.state.last||this.state.after))return;
    this.state={after:this.state.after,reason,last,count,good:0};
    this.save();
  }
  scan(now){
    if(!this.logs||now-this.lastScan<5000)return;
    this.lastScan=now;
    // After a cold start, look for the newest qualifying 30-minute window.
    // The login/recovery cutoff always wins, even across process restarts.
    const span=this.initialScan?lookbackMs:windowMs;
    const times=readRetries(this.logs,Math.max(now-span,this.state.after),now);
    if(!times)return; // Busy or not yet initialized. Retry the full scan later.
    this.initialScan=false;
    for(let i=0;i<times.length;i++){
      const last=times[i];
      if(last<=this.state.last)break;
      let end=i+1;
      while(end<times.length&&last-times[end]<windowMs)end++;
      if(end-i>=2||this.state.reason){
        this.flag('backoff',last,end-i);
        break;
      }
    }
  }
  snapshot(){
    const now=this.clock();
    this.scan(now);
    for(const [id,row] of this.turns){
      if(!row.first&&!row.error&&now-row.start>=3*minute&&!row.sampled){
        row.sampled=true;
        this.record('slow',now,id);
      }
    }
    const {reason,last,count,good}=this.state;
    if(!reason)return null;
    return {reason,count,last,good,stale:now-last>windowMs};
  }
}
