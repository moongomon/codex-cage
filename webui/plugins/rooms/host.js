import {Database} from 'bun:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {request} from 'node:http';
import {roomsGrant} from '../../bundled-grants.js';
import {manifest,actions} from './manifest.js';
import {change,claim,configure,createRoom,fields,finish,requireRoom,runs,upgrade} from './workflow.js';
import {joining,limits,ordered} from './graph.js';
import {assignment,execute} from './executor.js';

const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const valid=id=>typeof id==='string'&&/^[a-zA-Z0-9_-]{8,80}$/.test(id);
const active=['running','pausing','stopping'];
const ttl=45000,deadline=30*60*1000;
const local='local';
const identity=p=>hash([p.id,p.secret,p.shared]);
const unknown={error:'unknown'};

// Treat a damaged record as unavailable. It must neither produce a new
// dispatch nor roll back lease recovery for unrelated rooms.
function scheduledRoom(row){
  const r=upgrade(JSON.parse(row.data));
  const dictionary=v=>v&&typeof v==='object'&&!Array.isArray(v);
  requireRoom(r.id===row.id&&r.status===row.state&&Number.isInteger(r.attempts)&&r.attempts>=0&&
    Number.isInteger(r.budget)&&r.budget>=Math.max(1,r.attempts)&&r.budget<=limits.budget&&
    dictionary(r.bindings)&&dictionary(r.members)&&dictionary(r.results)&&Array.isArray(r.history)&&
    Number.isInteger(r.parallelism)&&r.parallelism>=1&&r.parallelism<=limits.parallelism);
  const member=id=>Object.hasOwn(r.members,id)&&r.members[id]?.account&&r.bindings[id];
  requireRoom(Array.isArray(r.pending)&&r.pending.every(member)&&Array.isArray(r.tasks)&&
    r.tasks.length<=limits.tasks&&r.tasks.every(t=>member(t.member)&&Array.isArray(t.dependsOn))&&
    ordered(r.tasks)?.every((task,i)=>task===r.tasks[i]));
  if(row.state==='queued'){
    requireRoom(!r.run&&(joining(r)&&r.tasks.length||r.pending.length||r.tasks.some(t=>t.id===r.stage)));
  }else{
    const batch=runs(r);
    requireRoom(batch.length&&batch.every(t=>valid(t.token)&&member(t.role))&&
      new Set(batch.map(t=>t.token)).size===batch.length);
  }
  return r;
}

function remote(profile,job,signal){
  return new Promise((resolve,reject)=>{
    const req=request({hostname:profile.host,port:profile.port,path:'/internal/cage-job',method:'POST',signal,
      headers:{authorization:'Bearer '+profile.secret,'content-type':'application/json'}},res=>{
      if(res.statusCode!==200){res.resume();return resolve(unknown)}
      let body='';
      res.setEncoding('utf8');
      res.on('data',s=>{body+=s;if(body.length>150000)res.destroy()});
      res.on('error',reject);
      res.on('end',()=>{try{resolve(JSON.parse(body))}catch{resolve(unknown)}});
    });
    req.on('error',reject);
    req.end(JSON.stringify({id:manifest.id,job}));
  });
}

// One coordinator per gateway. A database transaction reserves an attempt
// before process creation. Expired leases never imply safe redelivery.
export class RoomsHost{
  constructor(options){
    this.options=options;
    this.hub=options.hub;
    this.gateway=!!this.hub;
    this.generation=randomUUID();
    this.inflight=new Map();
    this.clock=options.clock??Date.now;
    if(!options.codexHome||!options.browseRoots||options.roomsDisabled)return;
    const path=join(this.hub?options.home:options.codexHome,'codex-cage','rooms');
    mkdirSync(path,{recursive:true,mode:0o700});
    this.db=new Database(join(path,'v1.sqlite'),{create:true});
    this.db.exec(`PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS rooms(id TEXT PRIMARY KEY,owner TEXT,principal TEXT,state TEXT,updated INTEGER,expires INTEGER,data TEXT);
      CREATE INDEX IF NOT EXISTS rooms_owner ON rooms(owner,principal,updated);
      CREATE INDEX IF NOT EXISTS rooms_ready ON rooms(state,expires);
      CREATE TABLE IF NOT EXISTS receipts(principal TEXT,id TEXT,digest TEXT,reply TEXT,PRIMARY KEY(principal,id));`);
    if(!options.manual)this.timer=setInterval(()=>this.tick(),1500).unref();
  }
  snapshot(owner=local){
    if(owner===manifest)owner=local;
    if(!this.db)return {};
    return {entry:{id:manifest.id,scope:manifest.scope,version:manifest.version,
      generation:hash([this.generation,this.principal(owner)]),revision:'1',phase:'active',
      views:['rooms'],commands:[],operations:['list','room',...actions]},
      config:{id:manifest.id,format:'cage.plugin.config',schemaVersion:1,settingsVersion:1,mode:'builtin',settings:{}}};
  }
  principal(owner){
    if(!this.hub)return local;
    const p=this.hub.get(owner);
    requireRoom(p?.shared,'plugin_forbidden');
    return identity(p);
  }
  accounts(owner){
    return this.hub?[...this.hub.values()].filter(p=>p.shared).map(({id,name})=>({id,name})):[{id:owner,name:''}];
  }
  save(r,owner,principal,reserving=false){
    r.version++;
    const now=this.clock();
    const expires=!r.run?0:reserving?now+ttl:this.db.query('SELECT expires FROM rooms WHERE id=?').get(r.id).expires;
    this.db.query('INSERT OR REPLACE INTO rooms VALUES(?,?,?,?,?,?,?)')
      .run(r.id,owner,principal,r.status,now,expires,JSON.stringify(r));
  }
  read(id,owner,principal){
    requireRoom(valid(id));
    const row=this.db.query('SELECT data FROM rooms WHERE id=? AND owner=? AND principal=?').get(id,owner,principal);
    requireRoom(row,'plugin_forbidden');
    return upgrade(JSON.parse(row.data));
  }
  rpc(p,owner=local){
    requireRoom(this.db&&p?.apiVersion===1&&p.id===manifest.id,'plugin_unavailable');
    const {action,operation,input,requestId}=p,principal=this.principal(owner);
    const response={apiVersion:1,action},common=['apiVersion','action','id'];
    const snapshot=this.snapshot(owner);
    if(action==='get'){fields(p,common);return {...response,snapshot}}
    if(action==='receipt'){
      fields(p,[...common,'requestId']);requireRoom(valid(requestId));
      const row=this.db.query('SELECT reply FROM receipts WHERE principal=? AND id=?').get(principal,requestId);
      return {...response,receipt:row?JSON.parse(row.reply).receipt:{requestId,outcome:'unknown'}};
    }
    requireRoom(p.expectedGeneration===snapshot.entry.generation&&p.expectedRevision==='1','plugin_stale');
    const keys=[...common,'expectedGeneration','expectedRevision','input','operation'];
    if(action==='read'){
      fields(p,keys);
      if(operation==='list'){
        fields(input,[]);
        const rooms=this.db.query(`SELECT id,state AS status,updated,json_extract(data,'$.title') AS title,
          json_extract(data,'$.version') AS version FROM rooms WHERE owner=? AND principal=? AND json_valid(data) ORDER BY updated DESC`).all(owner,principal);
        return {...response,output:{owner,accounts:this.accounts(owner),rooms}};
      }
      requireRoom(operation==='room');fields(input,['id']);
      const {bindings,...room}=this.read(input.id,owner,principal);
      return {...response,output:room};
    }
    fields(p,[...keys,'requestId','confirmed']);
    requireRoom(action==='run'&&actions.includes(operation)&&p.confirmed===true&&valid(requestId));
    const digest=hash([operation,input]);
    const reply=this.db.transaction(()=>{
      const old=this.db.query('SELECT digest,reply FROM receipts WHERE principal=? AND id=?').get(principal,requestId);
      if(old){requireRoom(old.digest===digest,'plugin_stale');return JSON.parse(old.reply)}
      let room;
      if(operation==='create'){
        requireRoom(this.db.query('SELECT count(*) n FROM rooms WHERE principal=?').get(principal).n<200,'plugin_busy');
        room=createRoom(input,this.accounts(owner).map(a=>a.id),owner);

      }else{
        room=this.read(input?.id,owner,principal);
        if(operation==='configure')configure(room,input,this.accounts(owner).map(a=>a.id),owner);
        else change(room,operation,input);
      }
      if(operation==='create'||operation==='configure'){
        room.bindings=Object.fromEntries(Object.entries(room.members).map(([id,m])=>[id,this.principal(m.account)]));
      }
      if(operation==='remove'){
        // Only the archived record. A room folder may contain the user's
        // only copy of unfinished work, so it is never deleted here.
        this.db.query('DELETE FROM rooms WHERE id=? AND principal=?').run(room.id,principal);
        room.version++;
      }else this.save(room,owner,principal);
      const result={...response,receipt:{requestId,outcome:'committed',roomId:room.id},output:{id:room.id,version:room.version}};
      this.db.query('INSERT INTO receipts VALUES(?,?,?,?)').run(principal,requestId,digest,JSON.stringify(result));
      return result;
    }).immediate();
    if(!this.options.manual)queueMicrotask(()=>this.tick());
    return reply;
  }
  tick(){
    if(!this.db)return;
    try{
      const now=this.clock();
      const launches=this.db.transaction(()=>{
        const starts=[],held=new Set(),queue=[];
        const rows=this.db.query("SELECT * FROM rooms WHERE state IN ('running','stopping','pausing','queued') ORDER BY updated").all();
        for(const row of rows){
          const {owner,principal}=row;
          let r;
          try{r=scheduledRoom(row)}catch{continue}
          if(active.includes(row.state)){
            const batch=runs(r);
            if(row.expires<=now){
              try{
                for(const run of batch)finish(r,run.token,unknown);
              }catch{continue}
              for(const run of batch)this.inflight.get(run.token)?.abort();
              this.save(r,owner,principal);
            }else{
              for(const run of batch){
                held.add(run.token);
                if(r.status==='stopping')this.inflight.get(run.token)?.abort();
              }
              // Only the coordinator that still owns every outstanding
              // attempt can renew a wave. Never keep a lost reply alive.
              if(row.expires-now<ttl/2&&batch.every(run=>this.inflight.get(run.token)?.signal.aborted===false))
                this.db.query('UPDATE rooms SET expires=? WHERE id=?').run(now+ttl,r.id);
            }
          }else queue.push({r,owner,principal});
        }
        // Another coordinator may have closed a lease while we were away.
        // A worker that never acknowledges cancellation must not keep a slot.
        for(const [token,controller] of this.inflight){
          if(held.has(token))continue;
          controller.abort();
          this.inflight.delete(token);
        }
        for(const {r,owner,principal} of queue){
          const capacity=limits.parallelism-this.inflight.size-starts.length;
          if(capacity<=0)break;
          if(r.attempts>=r.budget&&!joining(r)){r.status='paused';this.save(r,owner,principal);continue}
          const selected=[];
          try{
            claim(r,now,capacity);
            for(const run of runs(r)){
              try{
                const account=r.members[run.role].account;
                requireRoom(this.principal(owner)===principal&&this.principal(account)===r.bindings[run.role]);
                selected.push({r,run,owner,principal});
              }catch{finish(r,run.token,{error:'account'})}
            }
          }catch{continue}
          this.save(r,owner,principal,true);
          starts.push(...selected);
        }
        return starts;
      }).immediate();
      for(const job of launches)void this.launch(job);
    }catch{console.warn('Room scheduler storage unavailable')}
  }
  async launch({r,run,owner,principal}){
    const {token,role}=run,controller=new AbortController();
    // A process suspended between committing a claim and dispatching it
    // may have lost the lease. Never start work for a superseded attempt.
    try{
      const row=this.db.query('SELECT expires,data FROM rooms WHERE id=? AND principal=?').get(r.id,principal);
      if(!row||row.expires<=this.clock()||this.inflight.has(token))return;
      const current=JSON.parse(row.data);
      if(!runs(current).some(t=>t.token===token))return;
      if(current.status==='stopping'||this.principal(owner)!==principal||
          this.principal(r.members[role].account)!==r.bindings[role])return;
    }catch{return}
    this.inflight.set(token,controller);
    const timeout=setTimeout(()=>controller.abort(),deadline).unref();
    let outcome=unknown;
    try{
      const job=assignment(r,run);
      outcome=await (this.options.runner?this.options.runner(job,controller.signal):
        this.hub?remote(this.hub.get(job.member.account),job,controller.signal):this.execute(job,controller.signal));
    }catch{/* Delivery may have happened even if there is no reply. */}
    finally{clearTimeout(timeout)}
    this.inflight.delete(token);
    if(!this.db)return;
    try{
      this.db.transaction(()=>{
        const room=this.read(r.id,owner,principal);
        if(!runs(room).some(t=>t.token===token))return;
        if(controller.signal.aborted)outcome={error:'timeout'};
        if(this.db.query('SELECT expires FROM rooms WHERE id=?').get(room.id).expires<=this.clock())outcome=unknown;
        try{
          if(this.principal(owner)!==principal||this.principal(room.members[role].account)!==room.bindings[role])outcome=unknown;
        }catch{outcome=unknown}
        finish(room,token,outcome);
        this.save(room,owner,principal);
      }).immediate();
    }catch{console.warn('Room result unconfirmed')}
    if(!this.options.manual)this.tick();
  }
  async execute(job,signal){
    const timeout=AbortSignal.timeout(deadline);
    try{return await execute(job,this.options,AbortSignal.any([signal,timeout]))}
    catch(e){return {error:timeout.aborted?'timeout':signal.aborted?'interrupted':e.reason||'execution',conflict:e.conflict}}
  }
  close(){
    clearInterval(this.timer);
    for(const controller of this.inflight.values())controller.abort();
    this.db?.close();this.db=null;
  }
}
export const roomsBundle={manifest,create:options=>{
  requireRoom(roomsGrant.id===manifest.id&&roomsGrant.scope===manifest.scope&&roomsGrant.version===manifest.version&&
    manifest.permissions.every(p=>roomsGrant.permissions.has(p)),'plugin_forbidden');
  return new RoomsHost(options);
}};
