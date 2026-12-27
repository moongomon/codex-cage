import {createHash,randomUUID} from 'node:crypto';
import fs from 'node:fs';
import {join} from 'node:path';
import {MemoryInputError,priorityConditions,validate} from './local-memory.js';
import manifest from './ui/cage-memory.manifest.json' with {type:'json'};
import {recallKeys,validRecallLimits} from './ui/memory-limits.js';

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const hash=value=>createHash('sha256').update(JSON.stringify(value,(_,v)=>
  object(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v)).digest('base64url');
const positive=n=>Number.isSafeInteger(n)&&n>0;
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const opaque=x=>typeof x==='string'&&/^[a-zA-Z0-9._-]{1,128}$/.test(x);
function requireRule(ok,code='plugin_invalid'){
  if(!ok)throw Object.assign(Error(code==='plugin_stale'?'记忆设置已变化，请刷新后重试。':'工作站插件请求未完成。'),{code});
}
function fields(obj,required,optional=[]){
  requireRule(object(obj)&&required.every(k=>Object.hasOwn(obj,k))&&Object.keys(obj).every(k=>required.includes(k)||optional.includes(k)));
}
function stationId(directory){
  fs.mkdirSync(directory,{recursive:true,mode:0o700});
  const path=join(directory,'plugin-instance');
  let id;
  try{id=fs.readFileSync(path,'utf8')}
  catch(error){
    if(error.code!=='ENOENT')throw error;
    // Publish only a complete ID. Concurrent starters must adopt the winner,
    // since replacing it would orphan that station's committed receipts.
    const temp=join(directory,'.plugin-instance-'+randomUUID());
    const fd=fs.openSync(temp,'wx',0o600);
    try{
      try{
        fs.writeFileSync(fd,randomUUID());
        fs.fsyncSync(fd);
      }finally{fs.closeSync(fd)}
      try{fs.linkSync(temp,path)}
      catch(e){if(e.code!=='EEXIST')throw e}
    }finally{fs.unlinkSync(temp)}
    const dir=fs.openSync(directory,'r');
    try{fs.fsyncSync(dir)}finally{fs.closeSync(dir)}
    id=fs.readFileSync(path,'utf8');
  }
  requireRule(uuid.test(id),'plugin_unavailable');
  return id;
}
const names={'organization-switch':'organizationSwitch','organization-undo':'organizationUndo','candidate-save':'candidateSave','candidate-reject':'candidateReject','candidate-clear':'candidateClear',
  'auto-undo':'autoUndo','history-review':'historyReview','provider-switch':'switch'};
const operations=manifest.contributes.operations;
const action=id=>names[id]??id;
const approval=['keepBothId','keepBothVersion','alsoKeep'];
function note(input,extra=[]){
  fields(input,['scope','text'],['pinned','priorityWhen','enabled','threadId','target',...extra]);
  priorityConditions(input);
  validate(input.text);
  for(const key of ['enabled','pinned'])if(key in input)requireRule(typeof input[key]==='boolean');
  if(input.scope==='global')requireRule(!('threadId' in input||'target' in input));
  else requireRule(['session','project'].includes(input.scope)&&opaque(input.threadId)&&typeof input.target==='string'&&input.target);
}
function inputFor(op,p){
  requireRule(object(p));
  switch(op){
    case 'add':note(p,approval);break;
    case 'edit':
      fields(p,['id','version','text','enabled'],['pinned','priorityWhen',...approval]);
      priorityConditions(p);
      requireRule(typeof p.enabled==='boolean'&&(!('pinned' in p)||typeof p.pinned==='boolean'));
      validate(p.text);break;
    case 'delete':case 'auto-undo':fields(p,['id','version']);break;
    case 'candidate-save':
      if('scope' in p)note(p,['id','dataRevision',...approval]);
      else{
        fields(p,['id','text','dataRevision'],approval);
        validate(p.text);
      }
      requireRule(positive(p.id)&&opaque(p.dataRevision)&&!('pinned' in p||'priorityWhen' in p||'enabled' in p));break;
    case 'candidate-reject':fields(p,['id','dataRevision']);break;
    case 'organization-switch':fields(p,['enabled','dataRevision']);requireRule(typeof p.enabled==='boolean');break;
    case 'organization-undo':fields(p,['id','dataRevision']);break;
    case 'candidate-clear':fields(p,['dataRevision']);break;
    case 'provider-switch':fields(p,['enabled']);requireRule(typeof p.enabled==='boolean');break;
    case 'history-review':fields(p,['days']);requireRule(p.days===30);break;
    case 'import':fields(p,['items']);requireRule(Array.isArray(p.items)&&p.items.length<=1000);p.items.forEach(i=>note(i));break;
    case 'injections':
      fields(p,['root','turns'],['detail']);
      requireRule(opaque(p.root)&&Array.isArray(p.turns)&&p.turns.length>0&&p.turns.length<=64&&
        p.turns.every(opaque)&&new Set(p.turns).size===p.turns.length&&
        (!('detail' in p)||p.detail===true&&p.turns.length===1));
      break;
    case 'list':
      fields(p,[],['cursor','limit']);
      if('limit' in p)requireRule(positive(p.limit)&&p.limit<=100);
      if('cursor' in p)requireRule(opaque(p.cursor));
      break;
    default:requireRule(false);
  }
  for(const k of ['id','version'])if(k in p)requireRule(positive(p[k]));
  if('dataRevision' in p)requireRule(opaque(p.dataRevision));
  if(approval.some(k=>k in p)){
    requireRule(positive(p.keepBothId)&&positive(p.keepBothVersion));
    if('alsoKeep' in p){
      requireRule(Array.isArray(p.alsoKeep)&&p.alsoKeep.length>0&&p.alsoKeep.length<=1000);
      for(const pair of p.alsoKeep){fields(pair,['id','version']);requireRule(positive(pair.id)&&positive(pair.version))}
    }
  }
}
function validateConfig(c){
  fields(c,['id','format','mode','schemaVersion','settingsVersion','settings']);
  requireRule(c.id===manifest.id&&c.format==='cage.plugin.config'&&c.schemaVersion===1&&c.settingsVersion===1&&
    ['off',...manifest.modes].includes(c.mode));
  const s=c.settings;
  fields(s,['capture','recall','learning','thresholds'],['recallLimits']);
  if('recallLimits' in s)requireRule(validRecallLimits(s.recallLimits));
  requireRule([s.capture,s.recall,s.learning].every(x=>typeof x==='boolean'));
  const t=s.thresholds;
  fields(t,['recallPermille','similarPermille','relatedPermille','conversations']);
  requireRule(positive(t.conversations)&&t.conversations>=2&&t.conversations<=10&&
    [t.recallPermille,t.similarPermille,t.relatedPermille].every(x=>positive(x)&&x>=700&&x<=1000));
}
function configure(service,from,to){
  const db=service.store.db,old=from.settings,next=to.settings,t=next.thresholds;
  const limits=next.recallLimits;
  if(Object.keys(t).some(k=>t[k]!==old.thresholds[k])||
    limits&&recallKeys.some(k=>limits[k]!==old.recallLimits[k])){
    const {version}=service.store.thresholds();
    service.updateThresholds({version,recall:t.recallPermille/10,similar:t.similarPermille/10,
      related:t.relatedPermille/10,conversations:t.conversations,recallLimits:limits},true);
  }
  if(old.recall!==next.recall)db.query('UPDATE settings SET enabled=? WHERE id=1').run(+next.recall);
  if(old.learning!==next.learning)db.query('UPDATE learning_config SET enabled=? WHERE id=1').run(+next.learning);
  if(from.mode!==to.mode||old.capture!==next.capture)
    db.query('UPDATE preferences SET provider=?,capture=? WHERE id=1').run(to.mode,+next.capture);
}
function snapshot(service){
  return {...service.store.change({action:'list'}),...service.prefs(),
    learning:service.learn.snapshot(),thresholds:service.store.thresholds(),recallLimits:service.store.recallLimits()};
}
function dataRevision({items,learning,enabled}){
  return hash([items,enabled,learning?.candidates,learning?.autoIds,learning?.pending,learning?.organization]);
}
function page(data,{cursor,limit=50},revision){
  const dataRev=dataRevision(data);
  let offset=0;
  if(cursor){
    const [index,digest]=cursor.split('.');
    offset=Number(index);
    requireRule(positive(offset)&&offset<data.items.length&&cursor===offset+'.'+hash([offset,dataRev,revision]),'plugin_stale');
  }
  const end=offset+limit;
  return {...data,items:data.items.slice(offset,end),dataRevision:dataRev,
    nextCursor:end<data.items.length?end+'.'+hash([end,dataRev,revision]):null};
}

// Only digests and status are durable here. The existing home database remains
// the sole storage and transaction boundary for notes and settings.
export class MemoryOperations{
  constructor(host,options){
    this.host=host;
    this.options=options;
    this.running=false;
  }
  get db(){
    const db=this.host.memory().store.db;
    if(this.initialized!==db){
      this.owner=this.options.stationId??(this.options.codexHome?stationId(join(this.options.codexHome,'codex-cage')):randomUUID());
      db.exec(`CREATE TABLE IF NOT EXISTS plugin_memory_receipts(
        id TEXT PRIMARY KEY, owner TEXT NOT NULL, digest TEXT NOT NULL, outcome TEXT NOT NULL,
        revision TEXT, stamp INTEGER NOT NULL, job TEXT UNIQUE, state TEXT, lease TEXT, expires INTEGER, epoch INTEGER);
        CREATE INDEX IF NOT EXISTS plugin_memory_status ON plugin_memory_receipts(owner,state);`);
      this.initialized=db;
    }
    return db;
  }
  receipt(row){
    requireRule(row?.owner===this.owner,'plugin_unknown');
    // A worker may exit between dispatch and recording the provider reply.
    // Keep the deduplication row even after the response window has passed.
    const outcome=row.outcome==='pending'&&Date.now()-row.stamp>=60000?'unknown':row.outcome;
    return {requestId:row.id,outcome,...(row.revision?{revision:row.revision}:{}),...(row.job?{jobId:row.job}:{})};
  }
  lookup(id,digest){
    const row=this.db.query('SELECT * FROM plugin_memory_receipts WHERE id=?').get(id);
    if(!row)return;
    const receipt=this.receipt(row);
    if(digest)requireRule(digest===row.digest);
    return receipt;
  }
  check(p){
    const current=this.host.memory().pluginSettings();
    requireRule(this.host.generation===p.expectedGeneration&&current.revision===p.expectedRevision,'plugin_stale');
    return current;
  }
  async rpc(p){
    try{return await this.dispatch(p)}
    catch(e){
      if(e instanceof MemoryInputError)
        throw Object.assign(e,{code:e.kind==='changed'?'plugin_stale':'plugin_invalid'});
      if(e.code?.startsWith('plugin_'))throw e;
      if(e.code==='SQLITE_BUSY')requireRule(false,'plugin_busy');
      requireRule(false,/变化|刷新/.test(e.message)?'plugin_stale':e.code?'plugin_unavailable':'plugin_invalid');
    }
  }
  async dispatch(p){
    const {action:kind,operation:op,input,requestId}=p;
    const result={apiVersion:1,action:kind},base=['apiVersion','id','action'];
    if(kind==='receipt'){
      fields(p,[...base,'requestId']);
      requireRule(typeof requestId==='string'&&uuid.test(requestId));
      const receipt=this.lookup(requestId);
      requireRule(receipt,'plugin_unknown');
      return {...result,receipt};
    }
    if(kind==='job'){
      fields(p,[...base,'jobId']);requireRule(opaque(p.jobId));
      const row=this.db.query('SELECT owner,state FROM plugin_memory_receipts WHERE job=?').get(p.jobId);
      requireRule(row?.owner===this.owner,'plugin_unknown');
      return {...result,job:{jobId:p.jobId,state:row.state}};
    }
    requireRule(['read','configure','run'].includes(kind));
    const write=kind!=='read',config=kind==='configure';
    fields(p,[...base,'expectedGeneration','expectedRevision',...(write?['requestId','confirmed']:[]),
      ...(config?['config']:['operation','input'])],['source']);
    if('source' in p)requireRule(p.source==='center'||p.source==='remember'&&op==='add');
    requireRule(opaque(p.expectedGeneration)&&opaque(p.expectedRevision));
    const def=operations.find(o=>o.id===op);
    if(config)validateConfig(p.config);
    else{
      requireRule(def&&write===(def.effect!=='read'));
      inputFor(op,input);
    }
    const digest=write&&hash(p);
    if(write){
      requireRule(typeof requestId==='string'&&uuid.test(requestId)&&typeof p.confirmed==='boolean');
      const prior=this.lookup(requestId,digest);
      if(prior)return {...result,receipt:prior};
      if(config||['organization-switch','organization-undo','history-review','delete','auto-undo','import','candidate-clear','candidate-reject','provider-switch'].includes(op)||input?.keepBothId)
        requireRule(p.confirmed,'plugin_confirmation');
    }
    if(p.source)await this.host.authorize({source:p.source,generation:p.expectedGeneration,revision:p.expectedRevision},op);
    const {config:from,epoch}=this.check(p);
    if(!config){
      requireRule(def.when.modes.includes(from.mode),'plugin_disabled');
      if(def.effect!=='job')return this.host.module.invoke('operation',op,{p,result,digest,epoch});
      requireRule(this.host.memory().learn.active()===epoch,'plugin_disabled');
    }else if(p.config.mode==='socket'&&from.mode!=='socket'){
      try{await this.host.memory().remote()}catch{requireRule(false,'plugin_unavailable')}
    }
    const response=this.commit(p,digest,result,()=>{
      if(config)configure(this.host.memory(),from,p.config);
      return config?{}:{job:randomUUID(),epoch};
    });
    if(config)this.host.changed();
    else this.resume();
    return response;
  }
  commit(p,digest,result,change){
    const db=this.db;
    return db.transaction(()=>{
      const prior=this.lookup(p.requestId,digest);
      if(prior)return {...result,receipt:prior};
      this.check(p);
      const now=Date.now();
      db.query(`DELETE FROM plugin_memory_receipts WHERE stamp<? AND outcome IN ('committed','rejected')
        AND (state IS NULL OR state IN ('completed','failed','cancelled'))`).run(now-86400000);
      requireRule(p.config?.mode==='off'&&this.host.memory().prefs().provider!=='off'||db.query('SELECT count(*) n FROM plugin_memory_receipts').get().n<4096,'plugin_busy');
      const {output,job,epoch,outcome='committed'}=change();
      const {revision}=this.host.memory().pluginSettings();
      db.query(`INSERT INTO plugin_memory_receipts(id,owner,digest,outcome,revision,stamp,job,state,epoch)
        VALUES(?,?,?,?,?,?,?,?,?)`).run(p.requestId,this.owner,digest,outcome,revision,now,job??null,job?'queued':null,epoch??null);
      return {...result,receipt:this.lookup(p.requestId),...(output?{output}:{})};
    }).immediate();
  }
  async scoped(input){
    if(input.items){
      const items=[],bindings=new Map();
      for(const item of input.items){
        const key=JSON.stringify([item.threadId,item.scope,item.target]);
        if(!bindings.has(key))bindings.set(key,await this.scoped(item));
        const {threadId,...note}=item;
        items.push(note);
      }
      return {items};
    }
    const {threadId,dataRevision,...params}=input;
    if(threadId&&['project','session'].includes(input.scope)){
      const {thread}=await this.host.request('thread/read',{threadId,includeTurns:false});
      requireRule(thread?.id===threadId&&thread.ephemeral===false,'plugin_forbidden');
      const actual=input.scope==='session'?this.host.memory().store.root(threadId):thread.projectless||this.options.projectless&&thread.cwd===this.options.home?null:thread.cwd;
      requireRule(actual&&actual===input.target,'plugin_stale');
    }
    return params;
  }
  async apply(op,{p,result,digest,epoch}){
    const service=this.host.memory();
    if(op==='injections'){
      const {config}=this.check(p);
      requireRule(config.mode==='socket'||config.mode==='builtin'&&config.settings.recall,'plugin_disabled');
      return {...result,output:service.injections(config.mode,p.input)};
    }
    const input=await this.scoped(p.input);
    const params={action:action(op),...input};
    if(op==='list'){
      this.check(p);
      const data=await service.change({action:'list',expectedEpoch:epoch});
      this.check(p);
      requireRule(!data.error,'plugin_unavailable');
      return {...result,output:page(data,p.input,p.expectedRevision)};
    }
    if(this.check(p).config.mode==='socket'){
      requireRule(!('priorityWhen' in input||input.items?.some(item=>'priorityWhen' in item)),'plugin_disabled');
      let sent=false;
      const initial=this.commit(p,digest,result,()=>{sent=true;return {outcome:'pending'}});
      if(!sent)return initial;
      let output,outcome='unknown';
      try{
        output=await service.change({...params,expectedEpoch:epoch});
        outcome=output.similarId?'rejected':'committed';
      }catch{/* Never replay an uncertain provider write. */}
      this.db.query('UPDATE plugin_memory_receipts SET outcome=? WHERE id=?').run(outcome,p.requestId);
      if(this.host.generation!==p.expectedGeneration||service.pluginSettings().revision!==p.expectedRevision)output=undefined;
      return {...result,receipt:this.lookup(p.requestId),output};
    }
    const similar=['add','edit','candidateSave'].includes(params.action)?await service.compare(params):null;
    if(p.input.threadId||p.input.items)await this.scoped(p.input);
    const reply=this.commit(p,digest,result,()=>{
      if(p.input.dataRevision)requireRule(p.input.dataRevision===dataRevision(snapshot(service)),'plugin_stale');
      const output=service.learn.manage(params,similar);
      const state=snapshot(service);
      return {output:{...output,dataRevision:dataRevision(state),...service.prefs(),learning:state.learning,
        thresholds:state.thresholds,recallLimits:state.recallLimits},
        outcome:output.similarId?'rejected':'committed'};
    });
    if(op==='candidate-clear')this.host.changed();
    return reply;
  }
  // Old clients keep their response shape. No separate service or duplicate
  // hooks are installed for these calls.
  async legacy({pluginGuard,expectedGeneration,expectedRevision,...p}){
    requireRule(this.host.module,'plugin_unavailable');
    const generation=this.host.generation;
    const service=this.host.memory();
    const op=operations.find(o=>action(o.id)===p.action);
    requireRule(!('topic' in p||'observed' in p||'cageThreadRoot' in p)&&
      (op&&op.id!=='injections'||['provider','switch','capture','thresholds','learningSwitch'].includes(p.action)));
    if(p.action!=='list')requireRule((pluginGuard?.generation??expectedGeneration)===generation&&
      (pluginGuard?.revision??expectedRevision)===service.pluginSettings().revision,'plugin_stale');
    if(pluginGuard!==undefined){
      const epoch=await this.host.authorize(pluginGuard,p.action);
      requireRule(p.expectedEpoch===undefined||p.expectedEpoch===epoch,'plugin_stale');
      p.expectedEpoch=epoch;
    }
    requireRule(p.action==='list'||Number.isSafeInteger(p.expectedEpoch),'plugin_stale');
    const current=service.pluginSettings();
    requireRule(p.expectedEpoch===undefined||p.expectedEpoch===current.epoch,'plugin_stale');
    if(['add','candidateSave','import'].includes(p.action)){
      for(const row of p.action==='import'?p.items:[p]){
        if(row.scope==='project'||row.scope==='session')requireRule(opaque(row.threadId),'plugin_stale');
      }
      p={...await this.scoped(p),expectedEpoch:current.epoch};
      requireRule(generation===this.host.generation,'plugin_stale');
    }
    if(p.action==='historyReview'){
      requireRule(p.days===30);
      await this.host.module.invoke('job','history-review',{epoch:current.epoch});
      p={action:'list'};
    }
    const result=await service.change(p,()=>requireRule(this.host.generation===generation&&
      service.pluginSettings().revision===current.revision,'plugin_stale'));
    if(['switch','capture','provider','thresholds','learningSwitch','candidateClear'].includes(p.action))this.host.changed();
    return {...result,expectedGeneration:generation,expectedRevision:service.pluginSettings().revision};
  }
  resume(){
    if(this.running||!this.host.module||!this.initialized&&!this.options.codexHome)return;
    if(!this.initialized&&!this.host.options.home)return;
    const db=this.db,now=Date.now();
    const row=db.query(`SELECT job,epoch FROM plugin_memory_receipts WHERE owner=? AND
      (state='queued' OR (state='running' AND expires<?)) LIMIT 1`).get(this.owner,now);
    if(!row)return;
    const lease=randomUUID();
    if(!db.query(`UPDATE plugin_memory_receipts SET state='running',lease=?,expires=? WHERE job=?
      AND (state='queued' OR (state='running' AND expires<?))`).run(lease,now+60000,row.job,now).changes)return;
    this.running=true;
    const valid=()=>db.query('SELECT lease FROM plugin_memory_receipts WHERE job=?').get(row.job)?.lease===lease;
    const timer=setInterval(()=>{try{
      db.query('UPDATE plugin_memory_receipts SET expires=? WHERE lease=?').run(Date.now()+60000,lease);
    }catch{/* Another worker can recover an expired lease. */}},20000).unref();
    const end=state=>{
      clearInterval(timer);
      this.running=false;
      db.query('UPDATE plugin_memory_receipts SET state=?,lease=NULL,expires=NULL WHERE lease=?').run(state,lease);
    };
    this.host.module.invoke('job','history-review',{epoch:row.epoch,valid}).then(()=>end('completed'),
      ()=>end(this.host.memory().learn.active()===row.epoch?'failed':'cancelled')).catch(()=>{});
  }
}
