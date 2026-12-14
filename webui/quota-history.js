import {createHash} from 'node:crypto';
import {createReadStream,readFileSync} from 'node:fs';
import {readdir,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {saveState} from './account-state.js';

const week=10080,short=300,drift=60;
// Plus subscription equivalents, not an API price or an official monthly cap.
const weeklyPerShort=0.1565,weeksPerMonth=4.348,monthlyUSD=20;
const empty=()=>({weeks:[],hours:[]});

// A snapshot is a cumulative gauge within a reset window, not a charge.
// Server reset timestamps can drift by seconds between consecutive samples.
function record(rows,end,used,at){
  const row=rows.findLast(r=>Math.abs(r.end-end)<=drift);
  if(row){
    row.peak=Math.max(row.peak,used);
    row.first=Math.min(row.first,at);
    row.last=Math.max(row.last,at);
    return row;
  }
  const added={end,peak:used,first:at,last:at};
  rows.push(added);
  return added;
}

export function observeQuota(history,limits,at){
  for(const w of [limits.primary,limits.secondary]){
    if(!w)continue;
    const mins=w.window_minutes??w.windowDurationMins,end=w.resets_at??w.resetsAt,used=w.used_percent??w.usedPercent;
    if(![short,week].includes(mins)||!Number.isSafeInteger(end)||end<=at||end>at+mins*60+drift||
       !Number.isFinite(used)||used<0||used>100)continue;
    record(mins===week?history.weeks:history.hours,end,used,at);
  }
}

export function estimateQuota({weeks,hours}){
  if(!weeks.length&&!hours.length)return null;
  let unmatched=0;
  for(const {peak,end} of hours){
    // A 5-hour window overlapping a reported week may include the same work.
    if(!weeks.some(w=>end-short*60<w.end&&end>w.end-week*60))unmatched+=peak;
  }
  const weekly=weeks.reduce((sum,r)=>sum+r.peak,0);
  const extra=unmatched*weeklyPerShort;
  const months=(weekly+extra)/100/weeksPerMonth;
  const since=weeks.concat(hours).reduce((first,r)=>Math.min(first,r.first),Infinity);
  return {percent:months*100,usd:months*monthlyUSD,weekly,short:hours.reduce((sum,r)=>sum+r.peak,0),
    weekCount:weeks.length,shortCount:hours.length,since,extra};
}

async function* rollouts(dir){
  let entries;
  try{entries=await readdir(dir,{withFileTypes:true})}
  catch(error){if(error.code==='ENOENT')return;throw error}
  for(const entry of entries){
    const path=join(dir,entry.name);
    if(entry.isDirectory()&&/^\d{2,4}$/.test(entry.name))yield* rollouts(path);
    else if(entry.isFile()&&entry.name.endsWith('.jsonl'))yield path;
  }
}

async function scan(path,id,plan,history,now){
  const input=createReadStream(path);
  const lines=createInterface({input,crlfDelay:Infinity});
  try{
    let matches=false;
    for await(const line of lines){
      if(!line.includes('"session_meta"')&&!line.includes('"rate_limits"'))continue;
      let row;
      try{row=JSON.parse(line)}catch{continue}
      if(row.type==='session_meta'){
        matches=row.payload?.creator_account_id===id;
        if(!matches)return;
        continue;
      }
      if(!matches||row.type!=='event_msg'||row.payload?.type!=='token_count')continue;
      const limits=row.payload.rate_limits,at=Math.floor(Date.parse(row.timestamp)/1000);
      if(limits?.limit_id==='codex'&&limits.plan_type===plan&&Number.isFinite(at)&&at<=now)
        observeQuota(history,limits,at);
    }
  }finally{lines.close();input.destroy()}
}

export class QuotaHistory{
  constructor(home){
    this.home=home;
    this.accounts=new Map();
  }
  async summary(usage){
    const limits=usage?.rateLimitsByLimitId?.codex??usage?.rateLimits;
    const id=usage?.accountId,plan=limits?.planType;
    if(typeof id!=='string'||!id||plan!=='plus'||limits.limitId&&limits.limitId!=='codex')return null;
    const key=createHash('sha256').update(JSON.stringify([id,plan])).digest('hex');
    const file=join(this.home,'codex-cage','quota-'+key+'.json');
    let state=this.accounts.get(key);
    if(!state){
      let history=empty();
      try{history=JSON.parse(readFileSync(file,'utf8'))}catch(e){if(e.code!=='ENOENT')throw e}
      state={history,seen:new Map()};
      this.accounts.set(key,state);
    }
    const now=Math.floor(Date.now()/1000);
    if(!state.scanning){
      state.scanning=(async()=>{
        for(const dir of ['sessions','archived_sessions']){
          for await(const path of rollouts(join(this.home,dir))){
            const info=await stat(path);
            if(state.seen.get(path)===info.mtimeMs)continue;
            await scan(path,id,plan,state.history,now);
            state.seen.set(path,info.mtimeMs);
          }
        }
      })().finally(()=>{state.scanning=null});
    }
    let partial=false;
    try{await state.scanning}catch{partial=true}
    observeQuota(state.history,limits,now);
    const estimate=estimateQuota(state.history);
    if(!estimate)return null;
    try{saveState(file,state.history)}catch{partial=true}
    return {...estimate,partial};
  }
}
