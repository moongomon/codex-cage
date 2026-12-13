import {mkdirSync, readFileSync, writeFileSync, renameSync, existsSync, realpathSync} from 'node:fs';
import {dirname} from 'node:path';
import {resolveBrowsePath} from './folder-service.js';

export class Schedules {
  constructor(file,roots,request){
    this.file=file;this.roots=roots;this.request=request;
    this.jobs=existsSync(file)?JSON.parse(readFileSync(file,'utf8')):[];
  }
  save(){
    mkdirSync(dirname(this.file),{recursive:true,mode:0o700});
    const tmp=this.file+'.'+crypto.randomUUID();
    writeFileSync(tmp,JSON.stringify(this.jobs),{flag:'wx',mode:0o600});
    renameSync(tmp,this.file);
  }
  change({action,id,cwd,text,time}){
    if(action==='add'){
      if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)||!text?.trim()||text.length>8000||this.jobs.length>=30)
        throw Error('请检查任务内容、时间和数量。');
      this.jobs.push({id:crypto.randomUUID(),cwd:resolveBrowsePath(realpathSync(cwd),this.roots),time,text,enabled:true,runs:[]});
    }else if(action!=='list'){
      const job=this.jobs.find(j=>j.id===id);
      if(!job)throw Error('找不到任务');
      if(action==='remove')this.jobs.splice(this.jobs.indexOf(job),1);
      else if(action==='toggle')job.enabled=!job.enabled;
      else throw Error('未知操作');
    }
    if(action!=='list')this.save();
    return {jobs:this.jobs,zone:Intl.DateTimeFormat().resolvedOptions().timeZone};
  }
  async tick(now=new Date()){
    const day=now.toDateString(),time=now.toTimeString().slice(0,5);
    for(const job of this.jobs){
      if(!job.enabled||time!==job.time||job.runs[0]?.day===day)continue;
      const run={day,status:'启动中'};
      job.runs.unshift(run);job.runs.length=Math.min(job.runs.length,10);
      this.save();
      try{
        const cwd=resolveBrowsePath(realpathSync(job.cwd),this.roots);
        const {thread}=await this.request('thread/start',{cwd,sandbox:'read-only',approvalPolicy:'never'});
        run.threadId=thread.id;run.status='已启动';
        await this.request('turn/start',{threadId:thread.id,input:[{type:'text',text:job.text}]});
      }catch(e){
        if(e.code==='login_required')job.enabled=false;
        run.status='启动失败 · '+e.message;
      }
      this.save();
    }
  }
  completed({threadId,turn}){
    const run=this.jobs.flatMap(j=>j.runs).find(r=>r.threadId===threadId&&r.status==='已启动');
    if(run){run.status=turn.status;this.save();}
  }
}
