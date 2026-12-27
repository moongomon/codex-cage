import {RedactionHistory,identifier} from './redaction-history.js';
import {resolveLocalImage} from './image-service.js';
import {closeSync,readFileSync,mkdirSync,lstatSync,renameSync,writeFileSync,openSync,fsyncSync,unlinkSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {Detectors,budget} from './redaction-engine.js';
import {gateway} from './redaction-gateway.js';
import {requireSafe,stopped,nativeShape} from './redaction-fields.js';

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
  constructor({codexHome,route='',binary,forward,models,uploadRoot}){
    this.detectors=new Detectors(binary,models);
    this.uploadRoot=uploadRoot;
    this.home=codexHome;
    this.dir=join(codexHome,'codex-cage','redaction');
    this.file=join(this.dir,'policy.json');
    this.anchor=join(codexHome,'codex-cage','redaction.lock');
    this.marker=join(this.dir,'required');
    this.policy=structuredClone(defaults);
    this.revision=randomUUID();
    this.route=route;
    try{
      const exists=present(this.dir);
      requireSafe(exists||!present(this.anchor));
      if(exists){
        const marker=readFileSync(this.marker,'utf8');
        requireSafe(['preview','api','chatgpt'].includes(marker));
        const pinned=marker==='preview'?'':marker;
        if(pinned){requireSafe(!route||pinned===route);this.route=pinned}
        this.raw=readFileSync(this.file,'utf8');
        const data=JSON.parse(this.raw);
        this.policy=validate(data.policy);
        requireSafe(typeof data.revision==='string'&&data.revision.length===36);
        this.revision=data.revision;
        if(pinned)requireSafe(this.valid());
        else{
          requireSafe(!present(this.anchor));
          if(route){
            atomic(this.anchor,stamp(route,this.raw));
            atomic(this.marker,route);
          }
        }
      }else if(route)this.persist(this.policy,this.revision);
    }catch{this.invalid=true;this.route||='invalid'}
    if(this.route){
      this.gate=gateway(this,forward);
      this.identity=this.principal();
      this.paused=true;
    }
  }
  principal(){
    if(!this.route)return null;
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
    if(!this.raw){
      mkdirSync(join(this.home,'codex-cage'),{recursive:true,mode:0o700});
      requireSafe(!present(this.anchor));
      mkdirSync(this.dir,{mode:0o700});
      atomic(this.marker,this.route||'preview');
    }else requireSafe(this.valid());
    const raw=JSON.stringify({policy,revision});
    // A torn pair must stop the next startup, never silently reinstall defaults.
    atomic(this.file,raw);
    if(this.route)atomic(this.anchor,stamp(this.route,raw));
    this.raw=raw;this.policy=policy;this.revision=revision;
  }
  valid(){
    try{
      return !this.invalid&&(!this.route||['api','chatgpt'].includes(this.route))&&
        (this.route?readFileSync(this.anchor,'utf8')===stamp(this.route,this.raw):!present(this.anchor))&&
        (!this.raw?!present(this.dir):readFileSync(this.marker,'utf8')===(this.route||'preview')&&readFileSync(this.file,'utf8')===this.raw);
    }catch{return false}
  }
  publicConfig(){
    const {words,rules,...policy}=this.policy;
    return {policy,wordCount:words.length,rules:rules.map(({kind,prefix})=>({kind,type:prefix?'prefix':'regex'})),
      route:this.route||null,state:!this.valid()?'paused':!this.route?'preview':this.paused?'paused':'active'};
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
  }
  async preview(change,text){
    requireSafe(typeof text==='string'&&text.length<=32000);
    const result=await this.detectors.inspect(null,text,this.draft(change));
    return {...result.stats,text:result.bytes===null?null:JSON.parse(result.bytes)};
  }
  current(r){
    return this.valid()&&this.identity===this.principal()&&r.epoch===this.epoch&&performance.now()<r.deadline&&r.bytes!=null;
  }
  archive(){
    requireSafe(!this.closed&&this.identity&&this.identity===this.principal());
    return this.log??=new RedactionHistory(join(this.dir,'checks.sqlite'),this.route,this.identity);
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
      requireSafe(this.valid()&&this.gate&&!this.closed);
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
    if(method&&!nativeShape(method,params))return {control:true,generation:this.generation,bytes:JSON.stringify(message)};
    if(['thread/start','thread/resume','thread/fork'].includes(method))
      message={...message,params:{...params,modelProvider:this.gate.provider}};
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
    if(thread?.ephemeral){this.temporary.add(thread.id);this.active.delete(thread.id)}
    else if(thread?.id&&thread.ephemeral===false)this.active.set(thread.id,this.active.get(thread.id)??null);
  }
  forget(id){
    this.temporary.delete(id);this.active.delete(id);this.detectors.forget(id);
    for(const [key,row] of this.liveTerms)if(row.thread===id)this.liveTerms.delete(key);
  }
  reset(){
    this.session.abort();this.session=new AbortController();
    this.epoch++;this.active.clear();this.temporary.clear();this.detectors.close();
    this.log?.close();this.log=null;this.liveTerms.clear();this.generation=randomUUID();this.paused=true;
  }
  close(){this.closed=true;this.reset();this.gate?.close()}
}
