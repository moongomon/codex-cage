import {Database} from 'bun:sqlite';
import {mkdirSync} from 'node:fs';
import {dirname} from 'node:path';

const active=g=>g?.status==='active';
const valid=(n,max)=>n===null||Number.isSafeInteger(n)&&n>=1&&n<=max;
export function parseLimits(value){
  if(!value||!valid(value.minutes,10080)||!valid(value.turns,256))throw Error('Invalid goal limits');
  return {minutes:value.minutes,turns:value.turns};
}
export function remaining(row,now){
  const used=row.usedMs+(row.since==null?0:Math.max(0,now-row.since));
  return {minutes:row.minutes,turns:row.turns,usedMs:used,usedTurns:row.ids.length,
    exhausted:row.minutes!==null&&used>=row.minutes*60000||row.turns!==null&&row.ids.length>=row.turns};
}

// Native goals can start turns without a browser or a gateway turn/start.
// Only store counters and IDs on the owning worker. Recovery can pause, never start.
export class GoalLimits{
  rows=new Map();
  busy=new Set();
  queued=new Set();
  constructor(path,call,clock=Date.now){
    this.clock=clock;
    this.call=call;
    mkdirSync(dirname(path),{recursive:true,mode:0o700});
    this.db=new Database(path,{create:true});
    // Avoid blocking the notification loop on a filesystem sync per start.
    this.db.run('PRAGMA journal_mode=WAL');
    this.db.run('PRAGMA synchronous=NORMAL');
    this.db.run('CREATE TABLE IF NOT EXISTS limits(id TEXT PRIMARY KEY, data TEXT NOT NULL)');
    for(const {id,data} of this.db.query('SELECT * FROM limits').all())this.rows.set(id,JSON.parse(data));
  }
  save(id,row){
    if(row){
      this.db.query('INSERT OR REPLACE INTO limits VALUES(?,?)').run(id,JSON.stringify(row));
      this.rows.set(id,row);
    }else if(this.rows.has(id)){
      this.db.query('DELETE FROM limits WHERE id=?').run(id);
      this.rows.delete(id);
    }
  }
  decorate(goal){
    const row=this.rows.get(goal?.threadId);
    if(!row)return goal;
    return {...goal,cageLimits:{...remaining(row,this.clock()),uncertain:!!row.pending}};
  }
  sync(id,goal){
    const row=this.rows.get(id);
    if(!row)return;
    if(!goal||goal.status==='complete'||row.created!=null&&goal.createdAt!==row.created)return this.save(id,null);
    if(active(goal)===(row.since!=null)&&!row.pending)return;
    const now=this.clock();
    this.save(id,{...row,usedMs:remaining(row,now).usedMs,since:active(goal)?now:null,
      created:goal.createdAt,pending:active(goal)&&row.pending});
  }
  observe(method,p){
    const id=p?.threadId,row=this.rows.get(id);
    if(!row)return;
    if(method==='turn/started'&&row.turns!==null&&row.since!=null&&p.turn?.id&&!row.ids.includes(p.turn.id)){
      if(row.ids.length<row.turns)this.save(id,{...row,ids:[...row.ids,p.turn.id]});
      void this.check(id);
    }else if(method==='thread/goal/updated'||method==='thread/goal/cleared'){
      // Notifications can arrive out of order. Reconcile against the native record.
      void this.check(id,true);
    }else if(method==='thread/deleted')this.save(id,null);
  }
  tick(force=false){
    for(const id of this.rows.keys())void this.check(id,force);
  }
  async check(id,force=false){
    const row=this.rows.get(id);
    if(this.busy.has(id)){this.queued.add(id);return}
    if(!row||!force&&!row.pending&&(row.since==null||!remaining(row,this.clock()).exhausted))return;
    this.busy.add(id);
    try{
      const {goal}=await this.call('thread/goal/get',{threadId:id});
      if(this.rows.get(id)!==row||goal!==null&&goal?.threadId!==id)return;
      this.sync(id,goal);
      const current=this.rows.get(id);
      if(!current||!active(goal)||!current.pending&&!remaining(current,this.clock()).exhausted)return;
      const result=await this.call('thread/goal/set',{threadId:id,status:'paused',origin:'automatic'});
      if(result.goal?.threadId===id&&result.goal.status==='paused')this.sync(id,result.goal);
    }catch{/* Retry only after another native read. Never replay a user mutation. */}
    finally{
      this.busy.delete(id);
      // A start during the read invalidates its snapshot. Never drop the last start.
      if(this.queued.delete(id))void this.check(id,true);
    }
  }
  async rpc(method,params){
    const {threadId:id,cageLimits,cageCarry,...fields}=params;
    const send=()=>this.call(method,{threadId:id,...fields});
    if(method==='thread/goal/get'){
      const before=this.rows.get(id);
      const out=await send();
      if(before===this.rows.get(id)&&!this.busy.has(id)&&(out.goal===null||out.goal?.threadId===id))this.sync(id,out.goal);
      return {...out,goal:this.decorate(out.goal),cageLimitsSupported:true};
    }
    if(!id||this.busy.has(id))throw Error('Goal update pending');
    const old=this.rows.get(id);
    const limits=cageLimits===undefined?old:parseLimits(cageLimits);
    if(!old&&(!limits||limits.minutes===null&&limits.turns===null))return send();
    this.busy.add(id);
    try{
      if(method==='thread/goal/set'&&limits&&(limits.minutes!==null||limits.turns!==null)){
        const now=this.clock();
        let usedMs=old?remaining(old,now).usedMs:0,ids=old?.ids||[];
        if(cageCarry!==undefined){
          if(old||fields.origin!=='automatic'||!Number.isSafeInteger(cageCarry.usedMs)||cageCarry.usedMs<0||
             !Number.isSafeInteger(cageCarry.usedTurns)||cageCarry.usedTurns<0||cageCarry.usedTurns>256)
            throw Error('Invalid goal counters');
          if(limits.turns!==null&&(!cageCarry.turnId||typeof cageCarry.turnId!=='string'||cageCarry.usedTurns<1||cageCarry.usedTurns>limits.turns))
            throw Error('Invalid goal handoff');
          usedMs=cageCarry.usedMs;
          ids=Array.from({length:cageCarry.usedTurns},(_,i)=>'prior:'+i);
          if(ids.length)ids[ids.length-1]=cageCarry.turnId;
        }
        const row={minutes:limits.minutes,turns:limits.turns,usedMs,ids,
          since:old?.since==null&&fields.status!=='active'&&old?null:now,
          created:old?.created,pending:true};
        if(row.since!=null&&fields.status!=='paused'&&!cageCarry&&remaining(row,now).exhausted)throw Error('Increase the goal limit before resuming.');
        // Journal before sending. An interrupted update is reconciled conservatively.
        this.save(id,row);
      }
      const result=await send();
      if(method==='thread/goal/clear'){
        if(result.cleared)this.save(id,null);
        return result;
      }
      if(result.goal?.threadId!==id)throw Error('Missing goal receipt');
      if(limits?.minutes===null&&limits.turns===null)this.save(id,null);
      else{
        const row=this.rows.get(id);
        if(row)this.save(id,{...row,created:result.goal.createdAt,pending:false});
        this.sync(id,result.goal);
      }
      return {...result,goal:this.decorate(result.goal)};
    }catch(error){
      if(error.rejected){
        const latest=this.rows.get(id);
        this.save(id,old&&latest?{...old,ids:latest.ids}:old);
      }
      throw error;
    }finally{
      this.busy.delete(id);
      // If the write has no receipt, wait for reconciliation on the next tick.
      // In particular, do not send another pause while the transport is down.
      const queued=this.queued.delete(id);
      if(!this.rows.get(id)?.pending)void this.check(id,queued);
    }
  }
}
