import {fc,check,generated,rules,fault,matrix,temporary,blockCommit} from './support.js';
import {Schedules} from '../../schedules.js';
const base={action:'add',text:'fixture',time:'08:30'};
generated('daily schedule accepts only valid times',fc.tuple(fc.integer({min:0,max:30}),fc.integer({min:0,max:70})),([hh,mm])=>temporary(root=>{
  const s=new Schedules(root+'/jobs.json',[root],check.fail);
  const create=()=>s.change({...base,cwd:root,time:[hh,mm].map(v=>String(v).padStart(2,'0')).join(':')});
  if(hh<24&&mm<60)check.equal(create().jobs.length,1);
  else check.throws(create,/时间/);
}));
rules('frequency, weekday and duplicate ticks',()=>temporary(async root=>{
  for(const [frequency,minute,weekday] of matrix(['daily','weekly','once'],[29,30,31],[0,1])){
    let starts=0;
    const s=new Schedules(root+'/'+[frequency,minute,weekday].join('-')+'.json',[root],async method=>{
      if(method==='thread/start')starts++;
      return {thread:{id:'t'},turn:{id:'one'}};
    });
    s.change({...base,frequency,date:'2026-02-01',weekday,cwd:root});
    const now=new Date(2026,1,1,8,minute);
    await s.tick(now);
    s.completed({threadId:'t',turn:{id:'one',status:'completed'}});
    await s.tick(now);
    check.equal(starts,Number(frequency==='once'?minute>=30:minute===30&&(frequency==='daily'||weekday===0)));
  }
}));
fault('restart during unresolved run pauses future executions',()=>temporary(async root=>{
  const load=()=>new Schedules(root+'/state.json',[root],async()=>({thread:{id:'a'},turn:{id:'b'}}));
  const s=load();
  s.change({...base,cwd:root});
  await s.tick(new Date(2026,1,1,8,30));
  const restored=load();
  await restored.tick(new Date(2026,1,2,8,30));
  check.equal(restored.jobs[0].enabled,false);
  check.equal(restored.jobs[0].runs.length,1);
}));

fault('a rejected add cannot become a runnable job when storage comes back',()=>temporary(async root=>{
  const file=root+'/daily.json',calls=[];
  const s=new Schedules(file,[root],async method=>{calls.push(method);return {thread:{id:'t'}}});
  blockCommit(file,()=>check.throws(()=>s.change({...base,cwd:root}),/EISDIR|ENOTDIR/));
  await s.tick(new Date(2026,1,1,8,30));
  check.deepEqual(calls,[]);
  s.change({...base,cwd:root});
  check.equal(new Schedules(file,[root],check.fail).jobs.length,1);
}));

fault('a failed dispatch checkpoint leaves one-shot work retryable',()=>temporary(async root=>{
  const file=root+'/once.json',calls=[];
  const s=new Schedules(file,[root],async method=>{calls.push(method);return {thread:{id:'t'}}});
  s.change({...base,cwd:root,frequency:'once',date:'2026-02-01'});
  const now=new Date(2026,1,1,8,30);
  let failed;
  blockCommit(file,()=>{failed=s.tick(now)});
  await check.rejects(failed,/EISDIR|ENOTDIR/);
  check.deepEqual(calls,[]);
  await s.tick(now);
  check.deepEqual(calls,['thread/start','turn/start']);
}));

fault('terminal event followed by late RPC timeout, duplicate tick and restart',()=>temporary(async root=>{
  for(const status of ['completed','failed','interrupted']){
    const file=root+'/'+status+'.json',gate=Promise.withResolvers(),sent=Promise.withResolvers();
    const calls=[];
    const load=()=>new Schedules(file,[root],async method=>{
      calls.push(method);
      if(method==='thread/start')return {thread:{id:'current'}};
      sent.resolve();
      return gate.promise;
    });
    const s=load(),now=new Date(2026,1,1,8,30);
    s.change({...base,cwd:root});
    const pending=s.tick(now);
    await sent.promise;
    s.completed({threadId:'current',turn:{id:'t',status}});
    gate.reject(Error('late timeout'));
    await pending;
    const restored=load();
    await restored.tick(now);
    check.equal(restored.jobs[0].runs[0].status,status);
    check.deepEqual(calls,['thread/start','turn/start']);
  }
}));

fault('graph: child exit at each RPC boundary fences stale replies and duplicate ticks',()=>temporary(async root=>{
  for(const [phase,late] of matrix(['thread/start','turn/start','accepted'],['resolve','reject'])){
    const gate=Promise.withResolvers(),entered=Promise.withResolvers(),calls=[];
    const file=root+'/'+phase.replace('/','-')+late;
    const s=new Schedules(file,[root],async method=>{
      calls.push(method);
      if(method===phase){entered.resolve();return gate.promise}
      return {thread:{id:'t'},turn:{id:'u'}};
    });
    const job=s.change({...base,cwd:root}).jobs[0];
    const pending=s.tick(new Date(2026,1,1,8,30));
    await (phase==='accepted'?pending:entered.promise);
    s.disconnected();s.disconnected();
    if(late==='resolve')gate.resolve({thread:{id:'t'},turn:{id:'u'}});
    else if(phase!=='accepted')gate.reject(Error('exit'));
    await pending;
    for(let day=2;day<=8;day++)await s.tick(new Date(2026,1,day,8,30));
    check.equal(job.enabled,false);
    check.equal(calls.length,phase==='thread/start'?1:2);
    check.match(job.runs[0].status,/待核对/);
    s.change({action:'remove',id:job.id});
    check.equal(new Schedules(file,[root],check.fail).jobs.length,0);
  }
}));

generated('lost completion reconciles only matching terminal turns',fc.array(fc.constantFrom('offline','wrong','inProgress','completed','failed','interrupted'),{minLength:1,maxLength:10}),events=>temporary(async root=>{
  let status,terminal,misses=0,paused=false;
  const s=new Schedules(root+'/jobs',[root],async method=>{
    if(method!=='thread/read')return {thread:{id:'t'},turn:{id:'u'}};
    if(status==='offline')throw Error('offline');
    return {thread:{id:'t',turns:[{id:status==='wrong'?'x':'u',status:status==='wrong'?'completed':status}]}};
  });
  const job=s.change({...base,cwd:root}).jobs[0];
  await s.tick(new Date(2026,1,1,8,30));
  for(status of events){
    await s.reconcile();
    if(['completed','failed','interrupted'].includes(status))terminal??=status;
    if(!terminal){
      misses=status==='inProgress'?0:misses+1;
      paused ||= misses>=5;
    }
    check.equal(job.enabled,!paused);
    check.equal(job.runs[0].status,terminal||(paused?'执行结果待核对':'已启动'));
  }
}));

import {traverse} from '../state-graph.js';
rules('scheduler graph: live bridge, restart, delayed result and repeated reconciliation',()=>traverse(
  'live',['live','unknown','done','pausedDone'],['exit','read','notify','stale'],(trace,edge)=>temporary(async root=>{
    const s=new Schedules(root+'/state',[root],async()=>({thread:{id:'t',turns:[{id:'u',status:'completed'}]},turn:{id:'u'}}));
    const job=s.change({...base,cwd:root}).jobs[0];
    await s.tick(new Date(2026,1,1,8,30));
    let state='live';
    for(const action of trace){
      const from=state;
      if(action==='exit')s.disconnected();
      else if(action==='read')await s.reconcile();
      else s.completed({threadId:'t',turn:{id:action==='notify'?'u':'other',status:'completed'}});
      if(action==='exit'&&from==='live')state='unknown';
      if(['read','notify'].includes(action))state=['live','done'].includes(from)?'done':'pausedDone';
      check.equal(job.enabled,['live','done'].includes(state));
      check.equal(job.runs[0].status,({live:'已启动',unknown:'工作站已重启，结果待核对'})[state]||'completed');
      edge({action,from,to:state});
    }
  }),{pairs:true}
));

rules('catch-up requires observed eligibility, correct weekday and bounded lag',()=>temporary(async root=>{
  for(const [lag,mode,weekday] of matrix([1,4,5,60],['live','paused','new'],[0,1])){
    const s=new Schedules(root+'/'+[lag,mode,weekday].join('-'),[root],async()=>({thread:{id:'t'},turn:{id:'u'}}));
    const job=s.change({...base,cwd:root,frequency:'weekly',weekday}).jobs[0];
    if(mode!=='new')await s.tick(new Date(2026,1,1,8,29));
    if(mode==='paused')for(let i=0;i<2;i++)s.change({action:'toggle',id:job.id});
    const now=new Date(2026,1,1,8,30+lag);
    await Promise.all([s.tick(now),s.tick(now)]);
    check.equal(job.runs.length,Number(lag<5&&mode==='live'&&!weekday));
  }
}));

fault('five missing reads pause only the affected job and a late result never re-enables it',()=>temporary(async root=>{
  const s=new Schedules(root+'/state',[root],async method=>{
    if(method==='thread/read')throw Error('disconnect');
    return {thread:{id:'t'},turn:{id:'u'}};
  });
  const job=s.change({...base,cwd:root}).jobs[0];
  await s.tick(new Date(2026,1,1,8,30));
  for(let i=1;i<=5;i++){
    await s.reconcile();
    check.equal(job.enabled,i<5);
  }
  check.equal(job.runs[0].status,'执行结果待核对');
  s.completed({threadId:'t',turn:{id:'u',status:'completed'}});
  check.equal(job.runs[0].status,'completed');
  check.equal(job.enabled,false);
}));
