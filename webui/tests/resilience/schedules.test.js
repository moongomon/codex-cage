import {fc,check,generated,rules,fault,matrix,temporary,blockCommit} from './support.js';
import {Schedules} from '../../schedules.js';
const base={action:'add',text:'fixture',time:'08:30'};
generated('daily schedule accepts only valid times',fc.tuple(fc.integer({min:0,max:30}),fc.integer({min:0,max:70})),([hh,mm])=>temporary(root=>{
  const s=new Schedules(root+'/jobs.json',[root],check.fail);
  const create=()=>s.change({...base,cwd:root,time:[hh,mm].map(v=>String(v).padStart(2,'0')).join(':')});
  if(hh<24&&mm<60)check.equal(create().jobs.length,1);
  else check.throws(create);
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
  blockCommit(file,()=>check.throws(()=>s.change({...base,cwd:root})));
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
  await check.rejects(failed);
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
