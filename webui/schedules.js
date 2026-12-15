import {readFileSync,existsSync,realpathSync} from 'node:fs';
import {saveState} from './account-state.js';
import {projectDirectory,resolveBrowsePath} from './folder-service.js';
import {projectAction} from './project-service.js';

const stamp=date=>[date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-');
const active=run=>['启动中','已启动'].includes(run?.status);
const unknown=run=>['工作站已重启，结果待核对','执行结果待核对'].includes(run?.status);
export class Schedules {
  constructor(file,roots,request){
    this.file=file;this.roots=roots;this.request=request;
    this.jobs=file&&existsSync(file)?JSON.parse(readFileSync(file,'utf8')):[];
    this.lastTick=new WeakMap();
    this.misses=new WeakMap();
    this.disconnected();
  }
  disconnected(){
    let changed=false;
    for(const job of this.jobs){
      for(const run of job.runs){
        if(active(run)){
          run.status='工作站已重启，结果待核对';
          run.unread=true;job.enabled=false;changed=true;
        }
      }
    }
    if(changed)this.save();
  }
  async reconcile(){
    if(this.checking)return;
    this.checking=true;
    try{
      for(const job of this.jobs){
        const run=job.runs[0];
        if(!run?.threadId||!(active(run)||unknown(run)))continue;
        let thread;
        try{
          ({thread}=await this.request('thread/read',{threadId:run.threadId,includeTurns:true}));
        }catch{ /* count transient read failures below */ }
        if(job.runs[0]!==run||!this.jobs.includes(job))continue;
        const turn=run.turnId&&thread?.id===run.threadId&&Array.isArray(thread.turns)
          &&thread.turns.find(t=>t.id===run.turnId);
        if(['completed','failed','interrupted'].includes(turn?.status)){
          this.completed({threadId:thread.id,turn});
        }else if(turn?.status==='inProgress'){
          this.misses.delete(run);
        }else if(active(run)){
          const misses=(this.misses.get(run)||0)+1;
          this.misses.set(run,misses);
          if(misses>=5){
            job.enabled=false;run.unread=true;run.status='执行结果待核对';
            this.save();
          }
        }
      }
    }finally{this.checking=false}
  }
  save(){saveState(this.file,this.jobs)}
  directory(path){return resolveBrowsePath(realpathSync(projectDirectory(path,this.roots[0])),this.roots)}
  snapshot(){return {jobs:this.jobs,zone:Intl.DateTimeFormat().resolvedOptions().timeZone}}
  change(params){
    const {action,id,cwd,text,time,frequency='daily',date,weekday,model,effort,worktree}=params;
    // Keep live job/run references intact if a concurrent run is awaiting RPC.
    const previous=this.jobs.slice();
    let undo=()=>{this.jobs=previous};
    if(action==='add'){
      if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)||!text?.trim()||text.length>8000||this.jobs.length>=30)
        throw Error('请检查任务内容、时间和数量。');
      if(!['once','daily','weekly'].includes(frequency))throw Error('请选择执行频率。');
      if(frequency==='once'&&(!/^\d{4}-\d{2}-\d{2}$/.test(date)||stamp(new Date(date+'T12:00'))!==date))throw Error('请检查日期。');
      if(frequency==='weekly'&&(!Number.isInteger(weekday)||weekday<0||weekday>6))throw Error('请选择星期。');
      if(model&&!/^[\w./:-]{1,160}$/.test(model)||effort&&!/^[a-z0-9_-]{1,40}$/.test(effort))throw Error('模型或思考强度无效。');
      this.jobs.push({id:crypto.randomUUID(),cwd:this.directory(cwd),time,text,frequency,date,weekday,
        model,effort,worktree:Boolean(worktree),enabled:true,runs:[]});
    }else if(action!=='list'){
      const job=this.jobs.find(j=>j.id===id);
      if(!job)throw Error('找不到任务');
      if(action==='run'){
        if(job.needsOwner)throw Error('请先确认执行账号。');
        return this.start(job,new Date(),true).then(()=>this.snapshot());
      }
      if(action==='remove'){
        if(job.runs.some(active))throw Error('任务运行中，暂时不能删除。');
        this.jobs.splice(this.jobs.indexOf(job),1);
      }else if(action==='toggle'){
        if(job.frequency==='once'&&job.runs.some(r=>!r.manual))throw Error('该一次性任务已执行，可手动再次运行。');
        const old={...job};
        undo=()=>Object.assign(job,old);
        this.lastTick.delete(job);
        job.enabled=!job.enabled;delete job.needsOwner;
      }else if(action==='read'){
        const flags=job.runs.map(r=>r.unread);
        undo=()=>job.runs.forEach((run,i)=>{run.unread=flags[i]});
        for(const run of job.runs)if(!params.runId||run.id===params.runId)run.unread=false;
      }else throw Error('未知操作');
    }
    if(action!=='list')try{this.save()}catch(error){undo();throw error}
    return this.snapshot();
  }
  async tick(now=new Date()){
    const day=now.toDateString(),time=now.toTimeString().slice(0,5);
    for(const job of this.jobs){
      const last=this.lastTick.get(job);
      this.lastTick.delete(job);
      if(!job.enabled||job.needsOwner||job.runs.some(active))continue;
      if(job.frequency==='once'){
        if(job.date+'T'+job.time>stamp(now)+'T'+time||job.runs.some(r=>!r.manual))continue;
      }else{
        // Only bridge a short, observed polling gap. Never backfill a newly
        // added, resumed or previously running job from before it was eligible.
        const due=new Date(now);
        const [hour,minute]=job.time.split(':').map(Number);
        due.setHours(hour,minute,0,0);
        const missed=last<due.getTime()&&now>due&&now-due<300000&&due.toTimeString().slice(0,5)===job.time;
        this.lastTick.set(job,now.getTime());
        if((job.time!==time&&!missed)||job.runs.some(r=>!r.manual&&r.day===day))continue;
        if(job.frequency==='weekly'&&job.weekday!==now.getDay())continue;
      }
      await this.start(job,now,false);
    }
  }
  async start(job,now,manual){
    if(job.runs.some(active))throw Error('此任务正在运行。');
    this.lastTick.delete(job);
    const run={id:crypto.randomUUID(),day:now.toDateString(),startedAt:now.getTime(),manual,status:'启动中'};
    const previousRuns=job.runs.slice(),wasEnabled=job.enabled;
    job.runs.unshift(run);job.runs.length=Math.min(job.runs.length,30);
    if(job.frequency==='once'&&!manual)job.enabled=false;
    try{this.save()}catch(error){
      job.runs=previousRuns;
      job.enabled=wasEnabled;
      throw error;
    }
    try{
      let cwd=this.directory(job.cwd);
      if(job.worktree){
        if(!job.target){
          const branch='cage/job-'+job.id;
          job.target=(await projectAction({cwd,action:'worktree',branch},this.roots)).target;
          this.save();
        }
        cwd=this.directory(job.target);
        const info=await projectAction({cwd,action:'status'},this.roots);
        if(info.branch!=='cage/job-'+job.id)throw Error('任务工作树分支已变化。');
      }
      run.cwd=cwd;
      const model=job.model?{model:job.model}:{};
      if(!active(run))return;
      const {thread}=await this.request('thread/start',{cwd,...model,sandbox:'read-only',approvalPolicy:'never'});
      if(!active(run))return;
      run.threadId=thread.id;run.status='已启动';this.save();
      const response=await this.request('turn/start',{threadId:thread.id,input:[{type:'text',text:job.text}],...model,...(job.effort?{effort:job.effort}:{})});
      if(!active(run))return;
      run.turnId=response?.turn?.id;
    }catch(e){
      // A completed notification can arrive before the start RPC times out.
      if(active(run)){
        if(e.code==='login_required'||job.worktree)job.enabled=false;
        if(run.threadId&&/timed out|disconnect|exited/i.test(e.message)){
          job.enabled=false;run.status='执行结果待核对';
        }else{
          run.status='启动失败 '+e.message;run.endedAt=Date.now();
        }
        run.unread=true;
      }
    }
    this.save();
  }
  completed({threadId,turn}){
    const run=this.jobs.flatMap(j=>j.runs).find(r=>r.threadId===threadId&&(r.status==='已启动'||(unknown(r)&&r.turnId))&&(!r.turnId||turn.id===r.turnId));
    if(!run)return;
    run.status=turn.status;run.error=turn.error?.message;run.unread=true;run.endedAt=Date.now();
    this.save();
  }
}
