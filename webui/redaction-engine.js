import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {fields,requireSafe,stopped} from './redaction-fields.js';

// Each worker holds Magpie's in-memory mappings for one physical conversation.
// Never inherit auth, application configuration or a writable data directory.
class Detector{
  constructor(binary,closed,models){
    this.child=spawn(binary,[],{cwd:'/',env:{CAGE_REDACTION_MODELS:models,GOMEMLIMIT:'192MiB',GOMAXPROCS:'8'},stdio:['pipe','pipe','ignore']});
    this.closed=closed;
    const fail=()=>this.stop();
    this.child.on('error',fail).on('exit',fail);
    this.child.stdin.on('error',fail);
    this.child.stdout.on('error',fail).setEncoding('utf8');
    this.child.stdout.on('data',s=>{
      try{
        requireSafe(this.active);
        this.data+=s;
        requireSafe(this.data.length<=32*1024*1024);
        if(!this.data.includes('\n'))return;
        requireSafe(this.data.indexOf('\n')===this.data.length-1);
        const result=JSON.parse(this.data);
        this.data='';
        this.active.resolve(result);
        this.active=null;
      }catch{fail()}
    });
    this.tail=Promise.resolve();
    this.pending=0;
  }
  stop(){
    if(this.dead)return;
    this.dead=true;
    this.closed();
    this.child.kill('SIGKILL');
    this.active?.reject(stopped());
    this.data='';
    clearTimeout(this.idle);
  }
  run(frame,timeout){
    requireSafe(!this.dead&&this.pending<8);
    this.pending++;
    clearTimeout(this.idle);
    const next=this.tail.then(async()=>{
      requireSafe(!this.dead);
      const timer=setTimeout(()=>this.stop(),timeout);
      try{
        this.data='';
        const task=this.active=Promise.withResolvers();
        this.child.stdin.write(frame);
        return await task.promise;
      }finally{
        clearTimeout(timer);
        if(!--this.pending)this.idle=setTimeout(()=>this.stop(),300000).unref();
      }
    });
    this.tail=next.catch(()=>this.stop());
    return next;
  }
}
// Browser RPCs have a shorter budget than the asynchronous model request.
export function budget(policy,stage){
  if(!policy.model&&!policy.ocr)return 5000;
  return stage==='outbound'?90000:22000;
}
export class Detectors{
  constructor(binary,models=process.env.CAGE_REDACTION_MODELS||'/opt/cage-redact/models'){
    this.models=models;
    this.binary=binary??(existsSync('/usr/local/bin/cage-redact')?'/usr/local/bin/cage-redact':join(import.meta.dir,'dist','cage-redact'));
    this.workers=new Map();
  }
  close(){for(const w of this.workers.values())w.stop()}
  forget(key){this.workers.get(key)?.stop()}
  async term(thread,token){
    const worker=this.workers.get(thread);
    requireSafe(worker&&!worker.pending);
    const result=await worker.run(JSON.stringify({term:token})+'\n',2000);
    requireSafe(typeof result.term==='string'&&result.term&&this.workers.get(thread)===worker);
    return result.term;
  }
  async inspect(key,value,policy,stage){
    const batch=fields(value,policy.ocr===true,stage==='outbound');
    const {texts,fixed,groups,images,issued}=batch;
    const frame=JSON.stringify({policy,texts,fixed,groups,images,issued})+'\n';
    requireSafe(Buffer.byteLength(frame)<=22*1024*1024);
    const id=key||Symbol();
    let worker=this.workers.get(id);
    if(!worker){
      if(this.workers.size>=(policy.model||policy.ocr?4:12)){
        const available=[...this.workers.values()].find(w=>!w.pending);
        requireSafe(available);
        available.stop();
      }
      worker=new Detector(this.binary,()=>this.workers.delete(id),this.models);
    }
    this.workers.delete(id);
    this.workers.set(id,worker);
    try{
      const {ok,blocked,hits,distinct,terms=[],positions={},texts:values,images:output=[]}=await worker.run(frame,budget(policy,stage));
      requireSafe(ok===true&&typeof blocked==='boolean'&&Number.isSafeInteger(distinct)&&distinct>=0);
      let count=0;
      for(const [kind,n] of Object.entries(hits)){
        requireSafe(/^[A-Z][A-Z_0-9]{0,48}$/.test(kind)&&Number.isSafeInteger(n)&&n>0);
        count+=n;
      }
      requireSafe(distinct<=count&&(distinct>0)===(count>0));
      if(!blocked){
        requireSafe(Array.isArray(values)&&Array.isArray(output)&&output.length===images.length);
        if(!images.length)requireSafe((count>0)===values.some((v,i)=>v!==texts[i]));
      }
      const sources={};
      for(const [i,n] of Object.entries(positions)){
        const source=i==='-1'?'image':batch.sources[i];
        requireSafe(typeof source==='string'&&Number.isSafeInteger(n)&&n>0);
        sources[source]=(sources[source]||0)+n;
      }
      requireSafe(Array.isArray(terms)&&terms.length<=16&&terms.every(t=>/^\{\{TERM_[a-z2-7]{8}\}\}$/.test(t)));
      const bytes=blocked?null:batch.encode(values,output);
      return {bytes,stats:{images:images.length,count,distinct,hits,blocked:bytes===null,terms:bytes===null?[]:terms,sources}};
    }finally{if(!key)worker.stop()}
  }
}
