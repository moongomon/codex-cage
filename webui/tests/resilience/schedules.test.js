import {fc,check,generated,rules,fault,matrix,temporary} from './support.js';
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
