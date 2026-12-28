import {Database} from 'bun:sqlite';
import {RedactionHistory,identifier} from './redaction-history.js';
import {resolveLocalImage} from './image-service.js';
import {closeSync,readFileSync,mkdirSync,lstatSync,renameSync,writeFileSync,openSync,fsyncSync,unlinkSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {Detectors,budget} from './redaction-engine.js';
import {gateway} from './redaction-gateway.js';
import {MaskingBusy,requireSafe,stopped,nativeShape} from './redaction-fields.js';

const defaults={model:false,ocr:false,score:0.8,personal:true,anyCase:false,whole:false,shape:false,
  kinds:{ssn:true,passport:true,iban:true,birthday:true,mac:true,serial:true,uscc:false,home:false,userhost:false,ip:false,bucket:false},
  words:[],rules:[],block:['PRIVATE_KEY','SEED_PHRASE']};
const keys=(obj,list)=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).every(k=>list.includes(k));
function validate(p){
  requireSafe(keys(p,Object.keys(defaults))&&keys(p.kinds,Object.keys(defaults.kinds)));
  requireSafe(typeof p.score==='number'&&p.score>=0.5&&p.score<=1);
  for(const k of ['model','ocr','personal','anyCase','whole','shape'])requireSafe(typeof p[k]==='boolean');
  for(const k in defaults.kinds)requireSafe(typeof p.kinds[k]==='boolean');
  for(const k of ['words','rules','block'])requireSafe(Array.isArray(p[k])&&p[k].length<=256);
  requireSafe(p.words.every(s=>typeof s==='string'&&s.trim()===s&&Buffer.byteLength(s)>=3&&Buffer.byteLength(s)<=512));
  requireSafe(p.rules.length<=32&&p.rules.every(r=>keys(r,['prefix','regex','kind'])&&
    /^[A-Z][A-Z_0-9]{0,23}$/.test(r.kind)&&Object.keys(r).length===2&&typeof (r.prefix??r.regex)==='string'));
  requireSafe(p.block.every(k=>typeof k==='string'&&/^[A-Z][A-Z_0-9]{0,23}$/.test(k)));
  requireSafe(Buffer.byteLength(JSON.stringify(p))<=64000);
  return p;
}
function stronger(p,q){
  requireSafe(!p.personal||q.personal);
  requireSafe((!p.model||q.model&&q.score<=p.score)&&(!p.ocr||q.ocr));
  requireSafe(Object.keys(p.kinds).every(k=>!p.kinds[k]||q.kinds[k]));
  for(const k of ['words','rules','block'])requireSafe(p[k].every(x=>q[k].some(y=>JSON.stringify(x)===JSON.stringify(y))));
  requireSafe((!p.anyCase||q.anyCase)&&(p.whole||!q.whole)&&p.shape===q.shape);
}
function atomic(path,text){
  const tmp=path+'.'+randomUUID();
  writeFileSync(tmp,text,{flag:'wx',mode:0o600,flush:true});
  try{renameSync(tmp,path)}catch(error){unlinkSync(tmp);throw error}
  const fd=openSync(dirname(path),'r');
  try{fsyncSync(fd)}finally{closeSync(fd)}

}

const stamp=(route,raw)=>route+' '+createHash('sha256').update(raw).digest('hex');
const present=path=>!!lstatSync(path,{throwIfNoEntry:false});

// One versioned settings row for the whole deployment. SQLite serializes
// first use and compares the complete previous value on each write. Keeping
// an open file alone is insufficient if the volume is removed or replaced.
class GlobalPolicy{
  constructor(home){
    mkdirSync(home,{recursive:true,mode:0o700});
    this.marker=join(home,'initialized');
    this.path=join(home,'settings.sqlite');
    requireSafe(!present(this.marker)||present(this.path));
    this.db=new Database(this.path,{create:true,strict:true});
    this.file=lstatSync(this.path);
    requireSafe(this.file.isFile());
    this.db.exec('PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL;');
    // Use a rollback-journal lock for dispatch and protected work.
    // A process exit releases it, without a lease timeout or stale PID.
    requireSafe(this.db.query('PRAGMA journal_mode').get().journal_mode==='delete');
  }
  value(){
    const file=lstatSync(this.path);
    requireSafe(file.dev===this.file.dev&&file.ino===this.file.ino);
    return this.db.query('SELECT raw FROM settings WHERE id=1').get()?.raw;
  }
  hold(raw){
    if(!this.reader){
      const reader=new Database(this.path,{readonly:true});
      try{
        reader.exec('BEGIN');
        requireSafe(reader.query('SELECT raw FROM settings WHERE id=1').get()?.raw===raw&&this.matches(raw));
        this.reader=reader;
      }catch(error){reader.close();throw error}
    }
  }
  release(){
    if(this.reader){this.reader.exec('ROLLBACK');this.reader.close()}
    this.reader=null;
  }
  matches(raw){return !!raw&&this.value()===raw}
  read(){
    const raw=this.value();
    const {mode,revision,policy}=JSON.parse(raw);
    requireSafe(['preview','auto','api','chatgpt'].includes(mode)&&typeof revision==='string'&&revision.length===36);
    return {raw,mode,revision,policy:validate(policy)};
  }
  initialize(policy,route){
    // An IMMEDIATE transaction can require an exclusive lock at commit
    // even without changes. Joining a live deployment only needs a read.
    if(present(this.marker)){
      const row=this.read();
      if(!route||route===row.mode){
        this.db.exec('PRAGMA busy_timeout=50');
        return row;
      }
    }
    const result=this.db.transaction(()=>{
      if(!this.db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='settings'").get()){
        requireSafe(!present(this.marker));
        this.db.exec('CREATE TABLE settings(id INTEGER PRIMARY KEY CHECK(id=1), raw TEXT NOT NULL)');
        const raw=JSON.stringify({policy,mode:'preview',revision:randomUUID()});
        this.db.query('INSERT INTO settings VALUES(1,?)').run(raw);
      }
      const row=this.read();
      if(!present(this.marker))atomic(this.marker,'1');
      if(!route||route===row.mode)return row;
      requireSafe(['api','chatgpt'].includes(route)&&['preview','auto'].includes(row.mode));
      return this.update(row.raw,row.policy,route);
    }).immediate();
    this.db.exec('PRAGMA busy_timeout=50');
    return result;
  }
  update(previous,policy,mode=JSON.parse(previous).mode){
    const revision=randomUUID();
    const raw=JSON.stringify({policy,revision,mode});
    requireSafe(this.matches(previous));
    try{
      requireSafe(this.db.query('UPDATE settings SET raw=? WHERE id=1 AND raw=?').run(raw,previous).changes===1);
    }catch(error){
      if(error.code==='SQLITE_BUSY')throw new MaskingBusy();
      throw error;
    }
    return {policy,revision,mode,raw};
  }
  close(){this.release();this.db.close()}
}

// This guard lives in the host, not in the optional plugin lifecycle.
// The deployment route is sticky. Neither a missing UI nor an empty
// environment after a restart can disable an existing requirement.
export class Redaction{
  generation=randomUUID();
  liveTerms=new Map();
  epoch=0;
  session=new AbortController();
  active=new Map();

  temporary=new Set();
  legacyThreads=new Set();
  constructor({codexHome,route='',binary,forward,models,uploadRoot,settingsHome=process.env.CAGE_REDACTION_HOME}){
    this.forward=forward;
    this.detectors=new Detectors(binary,models);
    this.uploadRoot=uploadRoot;
    this.home=codexHome;
    this.historyDir=join(codexHome,'codex-cage','redaction');
    this.dir=this.historyDir;
    this.file=join(this.dir,'policy.json');
    this.anchor=join(codexHome,'codex-cage','redaction.lock');
    this.marker=join(this.dir,'required');
    this.policy=structuredClone(defaults);
    this.revision=randomUUID();
    this.route=route;
    try{
      if(settingsHome){
        // Only settings live on the shared volume. Authentication, receipts
        // and replacement maps always belong to the current login.
        this.shared=new GlobalPolicy(settingsHome);
        const row=this.shared.initialize(this.policy,route);
        this.retryLegacy=true;
        this.loadGlobal(row);
      }else{
        const exists=present(this.dir);
        requireSafe(exists||!present(this.anchor));
        if(exists){
          const marker=readFileSync(this.marker,'utf8');
          // A WebUI choice can be changed explicitly. A deployment pin (including
          // an older installation without a UI switch) can never be removed here.
          this.manual=marker==='web';
          const mode=this.manual?readFileSync(this.anchor,'utf8').split(' ')[0].slice(4):marker;
          this.auto=this.manual&&mode==='auto';
          requireSafe(this.auto||['preview','api','chatgpt'].includes(mode));
          const pinned=this.auto?this.login().route||'pending':mode==='preview'?'':mode;
          if(pinned){requireSafe(this.auto||!route||pinned===route);this.route=pinned}
          this.raw=readFileSync(this.file,'utf8');
          const data=JSON.parse(this.raw);
          this.policy=validate(data.policy);
          requireSafe(typeof data.revision==='string'&&data.revision.length===36);
          this.revision=data.revision;
          if(this.manual){
            this.route=pinned;
            requireSafe(this.valid());
            if(route){
              this.manual=false;this.auto=false;
              this.route=route;
              atomic(this.anchor,stamp(route,this.raw));
              atomic(this.marker,route);
            }
          }else if(pinned)requireSafe(this.valid());
          else{
            requireSafe(!present(this.anchor));
            if(route){
              atomic(this.anchor,stamp(route,this.raw));
              atomic(this.marker,route);
            }
          }
        }else if(route)this.persist(this.policy,this.revision);
      }
    }catch{this.invalid=true;this.route||='invalid'}
    if(this.route){
      this.gate=gateway(this,forward);
      this.identity=this.principal();
      this.paused=true;
    }
  }
  loadGlobal(row){
    this.checkLegacy(row);
    this.raw=row.raw;
    this.policy=row.policy;
    this.revision=row.revision;
    this.manual=row.mode==='auto'||row.mode==='preview';
    this.route=row.mode==='preview'?'':row.mode==='auto'?this.login().route||'pending':row.mode;
    this.retryLegacy=false;
    this.invalid=false;
  }
  checkLegacy(row){
    // Moving to the shared store must never discard a deployment pin.
    const anchor=join(this.home,'codex-cage','redaction.lock');
    const marker=join(this.historyDir,'required');
    if(!present(anchor)&&!present(marker))return;
    const pinned=readFileSync(marker,'utf8');
    if(pinned==='preview'&&!present(anchor))return;
    const raw=readFileSync(join(this.historyDir,'policy.json'),'utf8');
    requireSafe(['api','chatgpt'].includes(pinned)&&pinned===row.mode&&
      readFileSync(anchor,'utf8')===stamp(pinned,raw));
    stronger(validate(JSON.parse(raw).policy),row.policy);
  }
  hold(){
    requireSafe(this.valid());
    this.shared?.hold(this.raw);
  }
  release(){this.shared?.release()}
  // Serialize the preview write with a concurrent enable, then let go even
  // on a broken pipe. A longer lease (handoff or room) belongs to its caller.
  dispatchPreview(method,write){
    requireSafe(!this.route);
    if(!this.valid()){
      requireSafe(this.enabling()&&['turn/interrupt','thread/unsubscribe','thread/read',
        'thread/list','thread/turns/list','thread/items/list','thread/queue/list','thread/queue/delete',
        'thread/goal/clear','thread/realtime/stop'].includes(method));
      return write();
    }
    if(!this.shared||this.shared.reader)return write();
    this.hold();
    try{return write()}finally{this.release()}
  }
  enabling(){
    try{return !!this.shared&&!this.route&&!this.invalid&&this.shared.read().mode==='auto'}
    catch{return false}
  }
  refresh(transition=commit=>commit()){
    if(this.closed||this.invalid&&!this.retryLegacy)return false;
    if(!this.shared){
      if(!this.auto)return false;
      const route=this.login().route||'pending';
      if(route===this.route)return false;
      transition(()=>{
        requireSafe(this.valid());
        const next=gateway(this,this.forward);
        this.reset();
        this.gate?.close();
        this.route=route;
        this.gate=next;
        this.identity=this.principal();
      });
      return true;
    }
    if(this.shared.matches(this.raw)&&(!this.manual||!this.route||this.route===(this.login().route||'pending')))return false;
    const row=this.shared.read();
    const mode=row.mode==='auto'?this.login().route||'pending':row.mode==='preview'?'':row.mode;
    if(this.raw===row.raw&&mode===this.route)return false;
    this.checkLegacy(row);
    if(!this.invalid&&mode===this.route){
      this.loadGlobal(row);
      this.epoch++;
      this.paused=true;
      this.detectors.close();
      this.liveTerms.clear();
    }else transition(()=>{
      requireSafe(this.shared.matches(row.raw));
      const next=mode?gateway(this,this.forward):null;
      try{this.loadGlobal(row)}catch(e){next?.close();throw e}
      this.reset();
      this.gate?.close();
      this.gate=next;
      this.identity=this.principal();
    });
    return true;
  }
  principal(){
    if(!this.route||this.route==='pending')return null;
    if(this.route==='chatgpt')return this.accountId;
    try{
      const key=JSON.parse(readFileSync(join(this.home,'auth.json'),'utf8')).OPENAI_API_KEY;
      return key?createHash('sha256').update(key).digest('hex'):null;
    }catch{return null}
  }
  authorized(header,account){
    try{
      const auth=JSON.parse(readFileSync(join(this.home,'auth.json'),'utf8'));
      const token=this.route==='api'?auth.OPENAI_API_KEY:auth.tokens.access_token;
      return typeof token==='string'&&token.length>0&&header==='Bearer '+token&&
        (this.route==='api'?!account:this.route==='chatgpt'&&account&&account===auth.tokens.account_id);
    }catch{return false}
  }
  accountChanged(){
    const next=this.principal();
    if(next===this.identity)return;
    this.identity=next;
    this.reset();
  }
  get accountId(){
    try{return JSON.parse(readFileSync(join(this.home,'auth.json'),'utf8')).tokens.account_id}
    catch{return null}
  }
  persist(policy,revision){
    if(this.shared){
      requireSafe(this.valid());
      const saved=this.shared.update(this.raw,policy);
      this.raw=saved.raw;
      this.revision=saved.revision;
      this.policy=policy;
      return;
    }
    if(!this.raw){
      mkdirSync(join(this.home,'codex-cage'),{recursive:true,mode:0o700});
      requireSafe(!present(this.anchor));
      mkdirSync(this.dir,{mode:0o700});
      atomic(this.marker,this.route||'preview');
    }else requireSafe(this.valid());
    const raw=JSON.stringify({policy,revision});
    // A torn pair must stop the next startup, never silently reinstall defaults.
    atomic(this.file,raw);
    if(this.route||this.manual)atomic(this.anchor,this.seal(raw));
    this.raw=raw;this.policy=policy;this.revision=revision;
  }
  seal(raw){
    return stamp(this.manual?'web:'+(this.auto?'auto':this.route||'preview'):this.route,raw);
  }
  valid(){
    try{
      if(this.shared)return !this.invalid&&this.shared.matches(this.raw);
      return !this.invalid&&(!this.route||this.auto&&this.route==='pending'||['api','chatgpt'].includes(this.route))&&
        (this.route||this.manual?readFileSync(this.anchor,'utf8')===this.seal(this.raw):!present(this.anchor))&&
        (!this.raw?!present(this.dir):readFileSync(this.marker,'utf8')===(this.manual?'web':this.route||'preview')&&readFileSync(this.file,'utf8')===this.raw);
    }catch{return false}
  }
  login(){
    // Resolve the upstream for protected sends. Older clients also send an opaque login guard.
    let route='',identity;
    try{
      const auth=JSON.parse(readFileSync(join(this.home,'auth.json'),'utf8'));
      const key=auth.OPENAI_API_KEY,t=auth.tokens;
      const usable=v=>typeof v==='string'&&v.length>0&&!/\s/.test(v);
      const api=usable(key),chat=usable(t?.access_token)&&usable(t?.account_id);
      if(chat&&!api){route='chatgpt';identity=t.account_id}
      if(api&&!chat){route='api';identity=createHash('sha256').update(key).digest('hex')}
    }catch{}
    if(!this.loginState||this.loginState.route!==route||this.loginState.identity!==identity)
      this.loginState={route,identity,id:randomUUID()};
    return this.loginState;
  }
  async setProtection(config,current,transition=commit=>commit()){
    const {protection:on,login,confirmOff}=config;
    const account=login===undefined?null:this.login();
    const allowed=()=>{
      current();
      requireSafe(!this.closed&&this.valid()&&(!account||this.login()===account&&login===account.id)&&
        (on===true?!this.route&&confirmOff===undefined:
          on===false&&confirmOff===true&&this.manual&&!!this.route));
    };
    requireSafe(keys(config,['protection','login','confirmOff']));
    allowed();
    if(on)await this.detectors.inspect(null,'',this.policy);
    allowed();
    return transition(()=>{
      allowed();
      // Publishing the choice is synchronous. The native bridge must remain
      // fenced until the previous provider has exited, including on disable.
      const route=on?this.login().route||'pending':'';
      const next=on?gateway(this,this.forward):null;
      try{
        // Rotate the bound revision on *every* transition. An older
        // disabled seal must not match after re-enabling the same rules.
        if(this.shared)this.loadGlobal(this.shared.update(this.raw,this.policy,on?'auto':'preview'));
        else{
          this.persist(this.policy,randomUUID());
          atomic(this.anchor,stamp(on?'web:auto':'web:preview',this.raw));
          if(!this.manual)atomic(this.marker,'web');
          this.auto=on;
        }
      }catch(e){next?.close();throw e}
      this.reset();
      this.gate?.close();
      this.gate=next;
      this.manual=true;
      this.route=route;
      this.identity=this.principal();
    },on&&this.shared?()=>{
      // Publish only. The current child still has a direct connection.
      // Its old revision now rejects new sends until refresh reconnects.
      allowed();
      this.shared.update(this.raw,this.policy,'auto');
    }:undefined);
  }
  publicConfig(){
    const {words,rules,...policy}=this.policy;
    const login=this.login();
    const valid=this.valid();
    return {valid,enabling:!valid&&this.enabling(),login:login.id,availableRoute:login.route||null,canSwitch:valid&&(!this.route||!!this.manual),
      policy,wordCount:words.length,rules:rules.map(({kind,prefix})=>({kind,type:prefix?'prefix':'regex'})),
      route:this.route||null,state:!valid?'paused':!this.route?'preview':this.paused?'paused':'active'};
  }
  draft(change){
    const {addWords=[],addRules=[],removeWords=[],removeRules=[],...patch}=change;
    requireSafe(keys(patch,['model','ocr','score','personal','anyCase','whole','shape','kinds','block']));
    for(const list of [addWords,addRules,removeWords,removeRules])requireSafe(Array.isArray(list));
    const p=validate({...this.policy,...patch,
      words:[...new Set([...this.policy.words.filter((_,i)=>!removeWords.includes(i)),...addWords])],
      rules:[...this.policy.rules.filter((_,i)=>!removeRules.includes(i)),...addRules]});
    if(this.route)stronger(this.policy,p);
    return p;
  }
  async save(change,revision){
    const generation=this.generation,policy=this.draft(change);
    await this.detectors.inspect(null,'',policy);
    requireSafe(generation===this.generation&&(!this.route||this.principal()===this.identity)&&this.revision===revision&&this.valid()&&!this.closed);
    this.persist(policy,randomUUID());
    this.epoch++;
    this.paused=true;
    this.detectors.close();
    this.liveTerms.clear();
  }
  async preview(change,text){
    requireSafe(typeof text==='string'&&text.length<=32000);
    const result=await this.detectors.inspect(null,text,this.draft(change));
    return {...result.stats,text:result.bytes===null?null:JSON.parse(result.bytes)};
  }
  current(r){
    return !this.closed&&this.valid()&&this.identity===this.principal()&&r.epoch===this.epoch&&performance.now()<r.deadline&&r.bytes!=null;
  }
  archive(){
    requireSafe(!this.closed&&this.identity&&this.identity===this.principal());
    if(this.shared&&!this.log)mkdirSync(this.historyDir,{recursive:true,mode:0o700});
    return this.log??=new RedactionHistory(join(this.historyDir,'checks.sqlite'),this.route,this.identity);
  }
  records(input={}){
    if(!this.route||!this.identity)return {rows:[],next:null};
    const page=this.archive().page(input);
    for(const row of page.rows){
      const live=this.liveTerms.get(row.id);
      if(live&&live.thread===input.thread&&this.detectors.workers.has(live.thread)&&this.detectors.workers.get(live.thread)===live.worker.deref())
        row.terms=live.tokens;
    }
    return page;
  }
  get history(){return this.records().rows}
  accepted(checked,turn){
    if(!checked?.id||checked.generation!==this.generation||!identifier(turn))return;
    this.archive().bind(checked.id,checked.thread,turn);
    checked.row.turn??=turn;
  }
  // Native confirmation is final. A bookkeeping failure must never cause a
  // second submission. Recover via the same client ID on a later native read.
  confirmed(method,params,checked,result){
    if(checked?.generation&&checked.generation!==this.generation)return;
    const thread=params.threadId,turn=result?.turn?.id??result?.turnId;
    if(method==='turn/start')this.accepted(checked,turn);
    if(method==='thread/queue/add'&&checked?.id)
      this.archive().queued(checked.id,thread,result?.queuedSubmission?.id);
    if(method==='thread/queue/update'&&checked?.id)
      this.archive().queued(checked.id,thread,params.queuedSubmissionId);
    if(method==='thread/queue/start'&&this.active.has(thread)&&!this.temporary.has(thread))
      this.archive().recover(thread,turn,null,params.queuedSubmissionId);
  }
  recover(thread,turn,item){
    if(item?.type==='userMessage'&&item.clientId&&this.active.has(thread)&&!this.temporary.has(thread))
      this.archive().recover(thread,turn,item.clientId);
  }
  async check(thread,value,stage,options={}){
    const active=this.active.has(thread)&&!this.temporary.has(thread);
    const turn=options.turn??(stage==='outbound'?this.active.get(thread):null);
    const start=performance.now(),epoch=this.epoch,deadline=start+budget(this.policy,stage)+1000;
    try{
      requireSafe(this.valid()&&this.gate&&this.route!=='pending'&&!this.closed);
      let result;
      try{result=await this.detectors.inspect(thread,value,this.policy,stage)}
      catch{result={bytes:null,stats:{blocked:true,failed:true}}}
      const row={stage,at:Date.now(),ms:Math.ceil(performance.now()-start),...result.stats};
      const record={bytes:result.bytes,row,epoch,deadline,thread,generation:this.generation};
      requireSafe(epoch===this.epoch);
      if(active){
        requireSafe(!this.temporary.has(thread));
        if(turn)row.turn=turn;
        record.id=this.archive().add(thread,row,options.client);
        const worker=this.detectors.workers.get(thread);
        if(row.terms?.length&&worker&&this.active.has(thread)){
          this.liveTerms.set(record.id,{thread,tokens:row.terms,worker:new WeakRef(worker)});
          if(this.liveTerms.size>2048)this.liveTerms.delete(this.liveTerms.keys().next().value);
        }
      }
      requireSafe(this.current(record));
      if(stage==='outbound')this.paused=false;
      return record;
    }catch{this.paused=true;throw stopped()}
  }
  async term({thread,turn,id,token}){
    const live=this.liveTerms.get(id);
    const valid=()=>live&&live.thread===thread&&live.tokens.includes(token)&&this.active.has(thread)&&
      this.liveTerms.get(id)===live&&this.detectors.workers.get(thread)===live.worker.deref()&&
      this.valid()&&this.identity===this.principal();
    requireSafe(valid()&&this.archive().page({thread,turn,before:id+1}).rows[0]?.id===id);
    const value=await this.detectors.term(thread,token);
    requireSafe(valid()&&this.policy.words.includes(value));
    return value;
  }
  async prepare(message,thread){
    if(this.policy.ocr&&this.uploadRoot&&Array.isArray(message.params?.input)){
      const input=message.params.input.map(part=>{
        if(part?.type!=='localImage')return part;
        requireSafe(Object.keys(part).every(k=>['type','path'].includes(k)));
        try{
          const options={maxBytes:4*1024*1024,allowedRoots:[this.uploadRoot]};
          const file=resolveLocalImage(part.path,options);
          const opened=resolveLocalImage(file.path,{...options,artifact:{protectedPaths:[this.home]}});
          try{
            requireSafe(opened.path===file.path&&['image/jpeg','image/png'].includes(opened.contentType));
            return {type:'image',url:'data:'+opened.contentType+';base64,'+readFileSync(opened.fd).toString('base64')};
          }finally{closeSync(opened.fd)}
        }catch{throw stopped()}
      });
      message={...message,params:{...message.params,input}};
    }
    const {method,params}=message;
    if(method==='thread/list'&&params.modelProviders==null&&!params.parentThreadId)
      message={...message,params:{...params,modelProviders:[this.gate.provider,this.gate.legacy]}};
    if(method&&!nativeShape(method,params))return {control:true,generation:this.generation,bytes:JSON.stringify(message)};
    if(['thread/start','thread/resume','thread/fork'].includes(method)){
      // Never inherit an arbitrary custom endpoint from saved metadata.
      // Codex rejects a mismatched ID before resuming the thread.
      const legacy=method==='thread/resume'&&this.legacyThreads.has(params.threadId);
      message={...message,params:{...params,modelProvider:legacy?this.gate.legacy:this.gate.provider}};
    }
    const id=thread||params?.threadId;
    const turn=method==='turn/steer'?params.expectedTurnId??this.active.get(id):
      !method||method==='turn/settings/update'?params?.turnId??this.active.get(id):null;
    const client=['turn/start','thread/queue/add'].includes(method)?params.clientUserMessageId:null;
    return this.check(id,message,'inbound',{turn,client});
  }
  dispatched(r){
    requireSafe(r.control||this.current(r));
    return r.bytes;
  }
  opened(thread){
    if(thread?.id&&thread.modelProvider){
      if(thread.modelProvider===this.gate?.legacy)this.legacyThreads.add(thread.id);
      else this.legacyThreads.delete(thread.id);
    }
    if(thread?.ephemeral){this.temporary.add(thread.id);this.active.delete(thread.id)}
    else if(thread?.id&&thread.ephemeral===false)this.active.set(thread.id,this.active.get(thread.id)??null);
  }
  forget(id){
    this.legacyThreads.delete(id);this.temporary.delete(id);this.active.delete(id);this.detectors.forget(id);
    for(const [key,row] of this.liveTerms)if(row.thread===id)this.liveTerms.delete(key);
  }
  reset(){
    this.session.abort();this.session=new AbortController();
    this.epoch++;this.active.clear();this.temporary.clear();this.legacyThreads.clear();this.detectors.close();
    this.log?.close();this.log=null;this.liveTerms.clear();this.generation=randomUUID();this.paused=true;
  }
  close(){this.closed=true;this.reset();this.gate?.close();this.shared?.close()}
}

// The start reply can precede turn/started or even arrive after completion.
// Keep the provider pinned from dispatch through the terminal event in both
// orders. Retain early completions only for starts still awaiting a reply.
export class ProviderTurns{
  pending=new Set();
  running=new Set();
  get busy(){return this.running.size>0||this.pending.size>0}
  begin(method){
    if(!['turn/start','thread/queue/start','review/start'].includes(method))return;
    const early=new Set();
    this.pending.add(early);
    return turn=>{
      if(!this.pending.delete(early)||!turn?.id||early.has(turn.id))return;
      if(!['completed','interrupted','failed'].includes(turn.status))this.running.add(turn.id);
    };
  }
  completed(id){
    if(!id)return;
    this.running.delete(id);
    for(const early of this.pending)early.add(id);
  }
  reset(){this.running.clear();this.pending.clear()}
}
