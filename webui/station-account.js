import {resetSummary} from './public/credit-summary.js';
import {openSync,readSync,closeSync,constants} from 'node:fs';
import {join} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';

// Display-only snapshot. Never use unsigned local claims for authorization.
export function subscriptionEnd(home,identity,authPath){
  if(identity?.type!=='chatgpt'||!identity.email||!identity.planType||identity.planType==='free')return null;
  let fd;
  try{
    fd=openSync(authPath||join(home,'auth.json'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const bytes=Buffer.alloc(65537);
    const size=readSync(fd,bytes,0,bytes.length,0);
    if(size===bytes.length)return null;
    const {tokens}=JSON.parse(bytes.toString('utf8',0,size));
    const parts=tokens.id_token.split('.');
    if(parts.length!==3||!/^[\w-]+$/.test(parts[1]))return null;
    const payload=JSON.parse(Buffer.from(parts[1],'base64url').toString('utf8'));
    const auth=payload['https://api.openai.com/auth'];
    if(typeof tokens.account_id!=='string'||!tokens.account_id||tokens.account_id!==auth.chatgpt_account_id||
      payload.email?.toLowerCase()!==identity.email.toLowerCase()||auth.chatgpt_plan_type!==identity.planType)return null;
    const end=auth.chatgpt_subscription_active_until;
    if(typeof end!=='string'||!/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(end))return null;
    const day=end.slice(0,10);
    if(new Date(day).toISOString().slice(0,10)!==day)return null;
    return new Date(end).toISOString();
  }catch{return null}
  finally{if(fd!==undefined)closeSync(fd)}
}

export function readBulletins(home,now=Date.now()){
  let fd;
  try{
    fd=openSync(join(home,'codex-cage','announcements.json'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const bytes=Buffer.alloc(32769);
    const size=readSync(fd,bytes,0,bytes.length,0);
    if(size===bytes.length)throw Error();
    const rows=JSON.parse(bytes.toString('utf8',0,size));
    if(!Array.isArray(rows))throw Error();
    const items=[];
    for(const row of rows){
      const end=Date.parse(row?.expiresAt);
      if(!Number.isFinite(end)||end<=now||typeof row.text!=='string'||!row.text.trim())continue;
      items.push({text:row.text.trim().slice(0,1000),expiresAt:end});
      if(items.length===10)break;
    }
    return {items};
  }catch(e){return {items:[],unavailable:e.code!=='ENOENT'}}
  finally{if(fd!==undefined)closeSync(fd)}
}

// Only project counters already returned to this workstation. Never cache identity or credentials.
export function projectUsage(data,at){
  const limits=data?.rateLimitsByLimitId?.codex??data?.rateLimits;
  const resets=resetSummary(data?.rateLimitResetCredits);
  if(!limits&&!resets||limits?.limitId&&limits.limitId!=='codex')return null;
  const windows=[];
  for(const w of [limits?.primary,limits?.secondary]){
    if(![300,10080].includes(w?.windowDurationMins)||!Number.isFinite(w.usedPercent)||w.usedPercent<0||w.usedPercent>100)continue;
    windows.push({minutes:w.windowDurationMins,remainingPercent:100-w.usedPercent,
      resetsAt:Number.isSafeInteger(w.resetsAt)&&w.resetsAt>0?w.resetsAt:null});
  }
  const c=limits?.credits,e=data.cageUsageEstimate;
  const credits=typeof c?.hasCredits==='boolean'&&typeof c.unlimited==='boolean'
    ?{hasCredits:c.hasCredits,unlimited:c.unlimited,balance:typeof c.balance==='string'&&/^\d{1,15}(\.\d{1,10})?$/.test(c.balance)?c.balance:null}:null;
  const estimate=e&&[e.percent,e.usd,e.since].every(n=>Number.isFinite(n)&&n>=0)
    ?{percent:e.percent,usd:e.usd,since:e.since,partial:!!e.partial}:null;
  if(!windows.length&&!credits&&!estimate&&!resets)return null;
  return {observedAt:at,windows,credits,estimate,resets};
}

export class StationAccount{
  constructor(home){this.home=home}
  version=0;
  sequence=0;
  lastDetail=0;
  reset(){this.version++;this.latest=null;this.login=null;this.ownerKey=null}
  notices(){return readBulletins(this.home)}
  usage(now=Date.now()){
    const s=this.latest;
    if(!s)return {status:'unknown'};
    return {...s,status:now-s.observedAt>=300000||s.windows.some(w=>w.resetsAt&&w.resetsAt*1000<=now)?'stale':'observed'};
  }
  async capture(request,history,detailed=!!history){
    const version=this.version,ticket=++this.sequence;
    const data=await request('account/rateLimits/read',detailed?{}:{excludeResetCreditDetails:true});
    if(version!==this.version)throw Error('工作站身份已变化，请刷新');
    const at=Date.now();
    const limits=data?.rateLimitsByLimitId?.codex??data?.rateLimits;
    const owner=typeof data?.accountId==='string'&&data.accountId&&limits?.planType==='plus'
      ?createHash('sha256').update(data.accountId).digest('hex'):null;
    const estimate=history?await history.summary(data).catch(()=>null):null;
    if(version!==this.version)throw Error('工作站身份已变化，请刷新');
    const result=history?{...data,cageUsageEstimate:estimate}:data;
    const next=projectUsage(result,at);
    if(next?.estimate)next.estimate.observedAt=at;
    if(ticket===this.sequence){
      if(next&&!detailed&&owner&&owner===this.ownerKey&&this.latest?.estimate)
        next.estimate=this.latest.estimate;
      this.latest=next;
      this.ownerKey=owner;
    }else if(next?.estimate&&owner&&owner===this.ownerKey&&this.latest&&ticket>this.lastDetail){
      this.latest.estimate=next.estimate;
    }
    if(detailed)this.lastDetail=Math.max(this.lastDetail,ticket);
    return result;
  }
  async start(request){
    if(this.busy)throw Error('登录操作进行中');
    this.busy=true;
    const version=this.version;
    try{
      const {account}=await request('account/read');
      if(version!==this.version)throw Error('工作站身份已变化，请刷新');
      if(account)throw Error('工作站已登录，请刷新');
      if(this.login)return {token:this.login.token,url:this.login.url};
      const r=await request('account/login/start',{type:'chatgpt'});
      if(version!==this.version||r.type!=='chatgpt'||!r.loginId||new URL(r.authUrl).protocol!=='https:')throw Error();
      this.login={id:r.loginId,token:randomUUID(),url:r.authUrl};
      return {token:this.login.token,url:this.login.url};
    }finally{this.busy=false}
  }
  async cancel(request,token){
    if(!this.login||this.login.token!==token)return {status:'notFound'};
    if(this.busy)throw Error('登录操作进行中');
    this.busy=true;
    const login=this.login;
    try{
      const {status}=await request('account/login/cancel',{loginId:login.id});
      if(!['notFound','canceled'].includes(status))throw Error();
      if(login===this.login)this.login=null;
      return {status};
    }finally{this.busy=false}
  }
}
