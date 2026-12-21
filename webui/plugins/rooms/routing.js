import {supportsMember} from './models.js';
import {continuationScore,orderedAccounts} from '../../public/account-quota.js';
import {runs} from './graph.js';

// account-hub loads the plugin registry for message validation.
const workerRpc=async(...args)=>(await import('../../account-hub.js')).workerRpc(...args);

// A burst shares one probe per worker. Never reuse a completed reading for
// the next wave or resolve a probe against a replacement identity.
export class RoomRoutes{
  pending=new Map();
  constructor(db,call=workerRpc){
    this.db=db;
    this.call=call;
    db.exec('CREATE TABLE IF NOT EXISTS room_routes(worker TEXT PRIMARY KEY,started INTEGER,limited INTEGER)');
  }
  probe(profile,method){
    if(!this.pending.has(profile))this.pending.set(profile,new Map());
    const pending=this.pending.get(profile);
    if(!pending.has(method)){
      const params=method==='model/list'?{limit:200}:{};
      pending.set(method,Promise.resolve().then(()=>this.call(profile,method,params,AbortSignal.timeout(12000)))
        .catch(()=>null).finally(()=>{
          pending.delete(method);
          if(!pending.size)this.pending.delete(profile);
        }));
    }
    return pending.get(method);
  }
  async candidates(pool,member,valid){
    return Promise.all(pool.map(async candidate=>{
      const {profile}=candidate;
      const score=continuationScore(await this.probe(profile,'host/continuation'));
      if(score&&(member.model||member.effort)&&valid(candidate)){
        const list=await this.probe(profile,'model/list');
        if(!supportsMember(list?.data,member))return {...candidate,score:0,unsupported:true};
      }
      return {...candidate,score};
    }));
  }
  touch(worker,now,limited=false){
    this.db.query('DELETE FROM room_routes WHERE started<=?').run(now-60000);
    this.db.query('INSERT OR REPLACE INTO room_routes VALUES(?,?,?)').run(worker,now,Number(limited));
  }
  // Called under the same immediate transaction as the room reservation.
  // Count fixed assignments as well, including other coordinators' leases.
  choose(candidates,now){
    const active=new Map();
    for(const row of this.db.query("SELECT data FROM rooms WHERE state IN ('running','pausing','stopping') AND expires>?").all(now)){
      try{
        const room=JSON.parse(row.data);
        for(const run of runs(room)){
          const id=run.account||room.members[run.role].account;
          if(id&&!run.integrate)active.set(id,(active.get(id)||0)+1);
        }
      }catch{/* Corrupt rooms cannot reserve new work. */}
    }
    const recent=new Map(this.db.query('SELECT rowid,* FROM room_routes WHERE started>?').all(now-60000).map(r=>[r.worker,r]));
    const ranked=orderedAccounts(candidates.filter(c=>c.score>0&&!recent.get(c.worker)?.limited),'available');
    const load=c=>active.get(c.profile.id)||0;
    const order=c=>{
      const last=recent.get(c.worker);
      return last?.started>now-15000?last.rowid:0;
    };
    return ranked.sort((a,b)=>load(a)-load(b)||order(a)-order(b))[0];
  }
}
