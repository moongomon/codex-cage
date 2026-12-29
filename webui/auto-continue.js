import {orderedAccounts,continuationScore} from './public/account-quota.js';
import {forwardModelFields} from './public/model-params.js';

const instruction='请在这个会话继续用户尚未完成的请求。先核对交接历史、工作区和已有结果，避免重复执行已完成的操作。仍需用户确认的事项请继续等待确认；任务已完成时只汇报结果。';
const stale='会话已变化，请刷新后重试。';

function resumeGoal(goal,turn){
  if(goal?.status!=='usageLimited'||!turn?.id||!['failed','completed'].includes(turn.status)||
     !(turn.goalLimited||turn.status==='failed'&&turn.limited)||!goal.objective?.trim())return;
  const tokenBudget=goal.tokenBudget==null?null:goal.tokenBudget-goal.tokensUsed;
  if(tokenBudget!==null&&(!Number.isSafeInteger(tokenBudget)||tokenBudget<=0||!Number.isSafeInteger(goal.tokensUsed)||goal.tokensUsed<0))return;
  const c=goal.cageLimits;
  if(!c)return {objective:goal.objective,tokenBudget};
  if(c.uncertain||c.exhausted||!Number.isSafeInteger(c.usedMs)||c.usedMs<0||
    !Number.isSafeInteger(c.usedTurns)||c.usedTurns<0||
    c.minutes!==null&&(!Number.isInteger(c.minutes)||c.minutes>10080||c.usedMs>=c.minutes*60000)||
    c.turns!==null&&(!Number.isInteger(c.turns)||c.turns>256||c.usedTurns>=c.turns))return;
  return {objective:goal.objective,tokenBudget,cageLimits:{minutes:c.minutes,turns:c.turns},
    cageCarry:{usedMs:c.usedMs,usedTurns:c.usedTurns+Number(c.turns!==null)}};
}

function settings(turn){
  const {model,effort,collaborationMode,approvalPolicy,approvalsReviewer,sandboxPolicy,permissions,cwd}=turn;
  return {model,effort,approvalPolicy,approvalsReviewer,sandboxPolicy,permissions,cwd,
    ...(collaborationMode?{collaborationMode:{mode:collaborationMode.mode,settings:{model,reasoning_effort:effort,developer_instructions:null}}}:{}),
    ...forwardModelFields(turn)};
}

// One opt-in per logical root. Only confirmed turns can trigger an automatic
// handoff. No copy of the prompt, tool output or account credentials here.
export class AutoContinue {
  recent=new Map();
  running=new Set();
  enabling=new Set();
  delayed=new Map();
  constructor(hub,shareable){
    this.hub=hub;
    this.shareable=shareable;
    this.db=hub.db;
    this.db.exec(`CREATE TABLE IF NOT EXISTS auto_continue(
      root TEXT PRIMARY KEY, tid TEXT NOT NULL, owner TEXT NOT NULL, version TEXT NOT NULL,
      status TEXT NOT NULL, turn TEXT, options TEXT NOT NULL, tried TEXT NOT NULL
    );CREATE INDEX IF NOT EXISTS auto_pending ON auto_continue(status);
    CREATE TABLE IF NOT EXISTS supervisor_bindings(target TEXT PRIMARY KEY REFERENCES links(target) ON DELETE CASCADE, turn TEXT);`);
    this.db.transaction(()=>{
      if(!this.db.query('PRAGMA table_info(auto_continue)').all().some(c=>c.name==='interrupt_at'))
        this.db.exec('ALTER TABLE auto_continue ADD COLUMN interrupt_at INTEGER');
      if(!this.db.query('PRAGMA table_info(auto_continue)').all().some(c=>c.name==='guard'))
        this.db.exec('ALTER TABLE auto_continue ADD COLUMN guard TEXT');
    }).immediate();
  }
  row(root){return this.db.query('SELECT * FROM auto_continue WHERE root=?').get(root)}
  forget(root){
    this.db.query('DELETE FROM auto_continue WHERE root=?').run(root);
    this.enabling.delete(root);
    this.delayed.delete(root);
  }
  async enable(root,action){
    this.enabling.add(root);
    try{return await action(()=>this.enabling.has(root))}
    finally{this.enabling.delete(root)}
  }
  put(root,tid,owner,status,turn,options={},tried=[]){
    this.db.query('INSERT OR REPLACE INTO auto_continue(root,tid,owner,version,status,turn,options,tried) VALUES(?,?,?,?,?,?,?,?)')
      .run(root,tid,owner,crypto.randomUUID(),status,turn??null,JSON.stringify(options),JSON.stringify(tried));
  }
  move(row,status){
    if(!this.db.query('UPDATE auto_continue SET status=? WHERE root=? AND version=? AND status=?')
      .run(status,row.root,row.version,row.status).changes)return false;
    row.status=status;
    return true;
  }
  watchGoal(profile,tid,active){
    // Setting a goal can launch a turn without a gateway turn/start. Fence
    // any in-flight selection and watch this thread across native turn IDs.
    const status=active?'watching':'idle';
    this.db.query(`UPDATE auto_continue SET status=?,version=?,turn=NULL,interrupt_at=NULL
      WHERE owner=? AND tid=? AND status!='uncertain'`).run(status,crypto.randomUUID(),profile.id,tid);
  }
  async goal(profile,threadId){
    const {goal}=await this.hub.call(profile,'thread/goal/get',{threadId},AbortSignal.timeout(12000));
    if(goal!==null&&goal?.threadId!==threadId)throw Error(stale);
    return goal;
  }
  manualStop(profile,{threadId,turnId}){
    // Human cancellation takes precedence over any pending health handoff.
    this.db.query(`UPDATE auto_continue SET status='idle',version=?
      WHERE tid=? AND owner=? AND turn=? AND status IN ('watching','rechecking','stopping','switching','checking')`)
      .run(crypto.randomUUID(),threadId,profile.id,turnId);
  }
  async stop(row,source){
    // Only an observed terminal can authorize delivery. A lost interrupt
    // response is reconciled by reading this same turn before any retry.
    const now=Date.now();
    if(!this.db.query(`UPDATE auto_continue SET status='stopping',interrupt_at=?
      WHERE root=? AND version=? AND status=? AND (interrupt_at IS NULL OR interrupt_at<=? OR interrupt_at>?)`)
      .run(now,row.root,row.version,row.status,now-15000,now).changes)return;
    await this.hub.call(source,'turn/interrupt',{threadId:row.tid,turnId:row.turn,cageAutoStop:true},AbortSignal.timeout(12000));
  }
  describe(root,tid,owner){
    const row=this.row(root);
    return {enabled:!!row,status:row?.status||'off',threadId:tid,owner};
  }
  async configure(profile,{threadId,owner,enabled}){
    const h=this.hub;
    if(!threadId||typeof threadId!=='string'||enabled!==undefined&&typeof enabled!=='boolean')throw Error(stale);
    let tid=threadId,source=h.source(profile,owner||profile.id);
    const seen=new Set();
    for(let next;(next=h.successor(tid));){
      if(seen.has(tid)||enabled===true)throw Error(stale);
      seen.add(tid);
      if(next.pending)break;
      tid=next.target;
      source=h.source(profile,next.next);
    }
    const link=h.previous(tid,true),root=link?.root||tid;
    if(link&&link.next!==source.id)throw Error(stale);
    h.checkContributors(profile,link);
    const row=this.row(root);
    if(row&&row.owner!==source.id&&!(link?.pending&&row.tid===link.source))throw Error(stale);
    if(enabled===false){
      this.forget(root);
    }else if(enabled===true&&!row){
      await h.exclusive(tid,()=>this.enable(root,async currentRequest=>{
        const {thread}=await h.call(source,'thread/read',{threadId:tid,includeTurns:false});
        if(thread.id!==tid||!this.shareable(thread)||link?.pending)throw Error(stale);
        const current=this.recent.get(tid);
        const {turn,supervisor}=await this.latest(source,tid);
        const goal=await this.goal(source,tid);
        if(!currentRequest()||h.successor(tid)||h.source(profile,source.id)!==source||this.row(root))throw Error(stale);
        h.checkContributors(profile,link);
        const active=supervisor?.active||turn?.status==='inProgress'||turn?.limited||goal?.status==='active'||goal?.status==='usageLimited';
        const options=current?.owner===source.id&&current.turn===turn?.id?current.options:
          {cwd:thread.cwd,model:thread.model,approvalPolicy:'on-request',sandboxPolicy:{type:'workspaceWrite',writableRoots:[thread.cwd],networkAccess:false}};
        this.put(root,tid,source.id,active?'watching':'idle',active?turn?.id:null,options);
      }));
    }
    return this.describe(root,tid,source.id);
  }
  // Called in the same transactions as the link transitions. Keep the old
  // writer until the new thread has a confirmed user turn. No retry on timeout.
  prepare(root,params,auto,guard=null){
    const prior=this.row(root);
    if(auto&&prior?.version!==auto.version)throw Error(stale);
    if(!prior)return;
    this.put(root,prior.tid,prior.owner,'uncertain',null,settings(params),
      auto?[...JSON.parse(auto.tried),auto.owner]:[]);
    if(guard)this.db.query('UPDATE auto_continue SET guard=? WHERE root=?').run(guard,root);
    return prior;
  }
  reject(prior){
    if(!prior)return;
    this.db.query(`UPDATE auto_continue SET version=?,status=?,turn=?,options=?,tried=?,guard=?
      WHERE root=? AND tid=? AND status='uncertain'`)
      .run(prior.version,prior.status,prior.turn,prior.options,prior.tried,prior.guard,prior.root,prior.tid);
  }
  confirm(source,target,owner,turn){
    if(!turn?.id)return;
    if(!this.db.query('UPDATE links SET pending=0 WHERE source=? AND target=? AND pending=1')
      .run(source,target).changes)return;
    this.db.query('DELETE FROM supervisor_bindings WHERE target=?').run(source);
    this.db.query('UPDATE supervisor_bindings SET turn=? WHERE target=?').run(turn.id,target);
    this.db.query(`UPDATE auto_continue SET tid=?,owner=?,turn=?,version=?,status='watching'
      WHERE tid=? AND status='uncertain'`).run(target,owner,turn.id,crypto.randomUUID(),source);
  }
  sent(root,tid,profile,params,turn){
    if(!profile.shared||!turn?.id)return;
    const options=settings(params);
    this.recent.set(tid,{owner:profile.id,turn:turn.id,options});
    if(this.recent.size>256)this.recent.delete(this.recent.keys().next().value);
    const row=this.row(root);
    if(!row&&params.cageAutoContinue!==true)return;
    this.put(root,tid,profile.id,'watching',turn.id,options);
  }
  supervise(root,tid,owner,guarded=false){
    this.db.query(`UPDATE auto_continue SET status='watching',version=?,guard=? WHERE root=? AND tid=? AND owner=?
      AND status IN ('idle','rechecking','watching')`).run(crypto.randomUUID(),guarded?'supervisor':null,root,tid,owner);
  }
  latest(profile,threadId,confirmSupervisor){
    return this.hub.call(profile,'host/continuation',{threadId,...(confirmSupervisor?{confirmSupervisor}:{})},AbortSignal.timeout(12000));
  }
  async candidate(profile){
    const data=await this.hub.call(profile,'host/continuation',{},AbortSignal.timeout(12000));
    return continuationScore(data);
  }
  // Confirmation follows the committed link, even if account switching
  // was disabled meanwhile. No text, authorization or job is stored here.
  pendingBinding(tid){return this.db.query('SELECT turn FROM supervisor_bindings WHERE target=?').get(tid)}
  async bind(profile,tid,root){
    const binding=this.pendingBinding(tid);
    if(!binding?.turn||this.hub.profiles.get(profile.id)!==profile||!profile.shared||this.hub.successor(tid))return;
    try{
      const status=await this.latest(profile,tid,{root,turn:binding.turn});
      if(!status.supervisor?.binding)
        this.db.query('DELETE FROM supervisor_bindings WHERE target=? AND turn=?').run(tid,binding.turn);
    }catch{/* Recheck the same receipt. Never resend the turn. */}
  }
  async tick(){
    const bindings=this.db.query(`SELECT l.target,l.root,l.next FROM supervisor_bindings b JOIN links l ON l.target=b.target
      WHERE l.pending=0 AND b.turn IS NOT NULL`).all();
    for(const {target,root,next} of bindings){
      const profile=this.hub.profiles.get(next);
      if(profile&&!this.hub.locks.has(target)&&!this.running.has(root)){
        this.running.add(root);
        try{await this.bind(profile,target,root)}finally{this.running.delete(root)}
      }
    }
    const jobs=this.db.query("SELECT * FROM auto_continue WHERE status IN ('watching','checking','uncertain','rechecking','stopping','switching')").all();
    const live=new Set(jobs.map(row=>row.root));
    for(const root of this.delayed.keys())if(!live.has(root))this.delayed.delete(root);
    await Promise.all(jobs.map(async row=>{
      if(this.running.has(row.root)||this.hub.locks.has(row.tid))return;
      const delay=this.delayed.get(row.root);
      if(delay?.version!==row.version)this.delayed.delete(row.root);
      else if(delay.until>Date.now())return;
      this.running.add(row.root);
      try{await this.advance(row)}
      catch{this.backoff(row)}
      finally{this.running.delete(row.root)}
    }));
  }
  backoff(row){
    const previous=this.delayed.get(row.root);
    const ms=Math.min(60000,(previous?.ms||1500)*2);
    this.delayed.set(row.root,{version:row.version,ms,until:Date.now()+ms});
  }
  async advance(row){
    const h=this.hub,source=h.profiles.get(row.owner);
    if(row.status==='uncertain'){
      const link=h.successor(row.tid);
      if(link?.pending===1&&source?.shared&&!h.locks.has(link.target)){
        // The target is a fresh thread. Only its own user message proves acceptance.
        await h.read(source,{threadId:row.tid});
      }
      this.backoff(row);
      return;
    }
    if(!source?.shared)return this.move(row,'blocked');
    const valid=()=>{
      const current=this.row(row.root);
      return current?.version===row.version&&current.status===row.status&&
        h.profiles.get(row.owner)===source&&source.shared&&!h.successor(row.tid);
    };
    if(!valid())return;
    const {turn,health,supervisor}=await this.latest(source,row.tid);
    if(!valid()||h.locks.has(row.tid))return;
    // A worker can start a new turn directly after review. Follow only
    // acknowledged IDs from the current writer, never an unrelated latest turn.
    const monitored=supervisor?.root===row.root&&supervisor.turn&&supervisor.turn===turn?.id;
    if(supervisor?.active&&supervisor.root===row.root&&(!monitored||turn.status!=='inProgress'))return;
    if(monitored&&row.turn!==turn.id&&(supervisor.active||supervisor.transfer||supervisor.accepted)){
      const version=crypto.randomUUID();
      if(!this.db.query("UPDATE auto_continue SET turn=?,version=?,status='watching',interrupt_at=NULL WHERE root=? AND version=? AND status=?")
        .run(turn.id,version,row.root,row.version,row.status).changes)return;
      row.version=version;
      row.turn=turn.id;
      row.status='watching';
    }
    const stopping=row.status==='stopping'||row.status==='switching';
    const goal=!row.guard&&turn?.status==='inProgress'&&turn.id===row.turn?null:await this.goal(source,row.tid);
    if(!valid()||h.locks.has(row.tid))return;
    // An accepted turn does not prove its goal or supervisor was attached.
    // Never downgrade a restricted delivery to an ordinary retry after a restart.
    if(row.guard==='goal'&&!goal||row.guard==='limits'&&!goal?.cageLimits||
       row.guard==='supervisor'&&(!monitored||!supervisor.active&&!supervisor.transfer)||
       monitored&&supervisor.exhausted)return this.move(row,'blocked');
    const resume=resumeGoal(goal,turn);
    if(row.guard&&goal&&!resume&&goal.status!=='active'&&goal.status!=='usageLimited')return this.move(row,'idle');
    if(!stopping&&(goal?.status==='active'||goal?.status==='usageLimited'&&turn?.status==='inProgress')){
      // Native goal turns can be separated by idle gaps. Never interrupt
      // an unconfirmed replacement on the strength of an account warning.
      if(row.status!=='watching')this.move(row,'watching');
      return;
    }
    if(!stopping&&!resume&&goal&&!monitored){
      // A goal notification can beat the first page containing the new turn.
      if(goal.status==='usageLimited'&&row.status!=='rechecking')return this.move(row,'rechecking');
      return this.move(row,'idle');
    }
    if(!resume&&(!turn||turn.id!==row.turn)){
      // A paged snapshot may lag the start or interrupt receipt. Never
      // direct an interrupt at a replacement turn.
      if(stopping)return this.backoff(row);
      if(row.status==='rechecking')return this.move(row,'idle');
      return this.move(row,'rechecking');
    }
    // Only automatic handoffs carry a trail of previous writers. A user
    // submission (including a manual handoff) starts with an empty trail.
    const tried=JSON.parse(row.tried);
    const flagged=tried.length>0&&!!health?.reason;
    if(turn.status==='inProgress'){
      if(row.status==='switching')return;
      if(stopping||flagged)return this.stop(row,source);
      if(row.status==='rechecking')this.move(row,'watching');
      return;
    }
    const healthSwitch=!resume&&(stopping||flagged&&turn.status==='failed');
    const eligible=t=>t?.id===row.turn&&(healthSwitch?
      t.status==='failed'||t.status==='interrupted':t.status==='failed'&&t.limited);
    if(!resume&&!eligible(turn))return this.move(row,'idle');
    if(resume){
      const {thread}=await h.call(source,'thread/read',{threadId:row.tid,includeTurns:false});
      if(!valid()||h.locks.has(row.tid))return;
      if(thread.id!==row.tid||!['idle','notLoaded','systemError'].includes(thread.status?.type))return this.backoff(row);
    }
    if(!this.move(row,healthSwitch?'switching':'checking'))return;
    const reason=healthSwitch?'上一个账号出现响应异常。':'上一个账号的额度已耗尽。';
    const excluded=new Set([row.owner,...tried]);
    const profiles=[...h.profiles.values()].filter(p=>p.shared===true&&!excluded.has(p.id));
    let unknown=false;
    const ranked=orderedAccounts(await Promise.all(profiles.map(async profile=>{
      try{return {profile,score:await this.candidate(profile)}}
      catch{unknown=true;return {profile,score:0}}
    })),'available');
    if(!valid())return;
    const options=JSON.parse(row.options);
    if(!options.model)return this.move(row,'blocked');
    let blocked=false;
    for(const {profile,score} of ranked){
      if(!score)continue;
      if(!valid())return;
      let unavailable=false,changed;
      const guard=()=>{
        if(!valid()||h.profiles.get(profile.id)!==profile||!profile.shared)throw Error(stale);
      };
      try{
        await h.exclusive(row.tid,async()=>{
          guard();
          const {thread}=await h.read(profile,{threadId:row.tid,owner:source.id},true);
          guard();
          await h.startSharedTurn(profile,{
            threadId:row.tid,root:row.root,owner:source.id,digest:thread.cageDigest,
            turn:{...options,input:[{type:'text',text:reason+instruction+(resume?'\n继续原会话目标：'+resume.objective:'')}]},
            resumeGoal:resume,
            automatic:row,guard,
            supervision:monitored?supervisor.transfer:undefined,
            verify:async()=>{
              let latest,remaining,currentGoal,checkedSupervisor;
              try{
                [{turn:latest,supervisor:checkedSupervisor},remaining,currentGoal]=await Promise.all([this.latest(source,row.tid),this.candidate(profile),this.goal(source,row.tid)]);
              }catch(error){
                unavailable=true;
                unknown=true;
                throw error;
              }
              if(!remaining)unavailable=true;
              const next=resumeGoal(currentGoal,latest);
              if(monitored&&supervisor.transfer&&(checkedSupervisor?.turn!==turn.id||checkedSupervisor.root!==row.root||
                JSON.stringify(checkedSupervisor.transfer)!==JSON.stringify(supervisor.transfer)))throw Error(stale);
              const same=resume?latest?.id===turn.id&&next?.objective===resume.objective&&
                JSON.stringify(next)===JSON.stringify(resume)&&currentGoal.updatedAt===goal.updatedAt:
                eligible(latest)&&currentGoal?.status===goal?.status;
              if(!same){
                // A removed goal must not become an ordinary quota retry on
                // the next poll. A stale turn page alone is safe to reread.
                changed=resume&&currentGoal?.status!=='usageLimited'?'idle':'watching';
                throw Error(stale);
              }
              if(!remaining)throw Error(stale);
              guard();
            }
          });
        });
        return;
      }catch{
        if(!valid())return;
        if(changed)return this.move(row,changed);
        if(!unavailable)blocked=true;
      }
    }
    if(!valid())return;
    if(unknown&&!blocked)return this.backoff(row);
    this.move(row,blocked?'blocked':'exhausted');
  }
}
