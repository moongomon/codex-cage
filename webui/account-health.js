import {Database} from 'bun:sqlite';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {saveState} from './account-state.js';

const minute=60000,windowMs=30*minute;
const progress=new Set(['item/agentMessage/delta','item/reasoning/textDelta',
  'item/reasoning/summaryTextDelta','item/commandExecution/outputDelta']);
const modelItems=new Set(['agentMessage','reasoning','commandExecution','fileChange','mcpToolCall','webSearch']);

// Read only the structured retry suffix. Never return log bodies or thread IDs.
export function longRetries(path,since,until=Infinity){
  let db;
  try{
    db=new Database(path,{readonly:true});
    db.exec('PRAGMA busy_timeout=20');
    const rows=db.query(`SELECT ts,ts_nanos,substr(feedback_log_body,-512) AS tail
      FROM logs WHERE ts>=? AND target='codex_core::responses_retry'
      ORDER BY ts DESC,ts_nanos DESC LIMIT 100`).all(Math.floor(since/1000));
    const times=[];
    for(const {ts,ts_nanos,tail} of rows){
      const match=tail?.match(/\bdelay=(\d+(?:\.\d+)?)(ms|s)\s+error_kind="?server_(?:is_)?overloaded\b/i);
      const at=ts*1000+Math.floor(ts_nanos/1e6);
      if(match&&at>since&&at<=until&&Number(match[1])*(match[2]==='s'?1000:1)>=240000)times.push(at);
    }
    return times;
  }catch{return []}finally{db?.close()}
}

// This is a workstation symptom indicator. It cannot establish an enforcement action.
export class AccountHealth {
  turns=new Map();
  samples=[];
  lastScan=-Infinity;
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
    const times=longRetries(this.logs,Math.max(now-windowMs,this.state.after),now);
    if(times.length>=2||(times.length&&this.state.reason))this.flag('backoff',times[0],times.length);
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
