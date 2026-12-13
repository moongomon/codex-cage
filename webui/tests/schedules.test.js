import {test,expect} from 'bun:test';
import {Schedules} from '../schedules.js';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('runs at most once each day across restarts and preserves pause',async()=>{
  const cwd=mkdtempSync(join(tmpdir(),'daily-'));
  const calls=[];
  const load=()=>new Schedules(join(cwd,'tasks.json'),[cwd],async(method,params)=>{
    calls.push({method,params});return {thread:{id:'result'}};
  });
  try{
    const s=load(),day=new Date(2026,1,1,8,30);
    const {jobs:[{id}]}=s.change({action:'add',cwd,text:'检查项目',time:'08:30'});
    await s.tick(day);
    expect(calls[0].params.sandbox).toBe('read-only');
    s.completed({threadId:'result',turn:{status:'completed'}});
    const fresh=load();await fresh.tick(day);
    expect(fresh.jobs[0].runs[0].status).toBe('completed');
    fresh.change({action:'toggle',id});
    await load().tick(new Date(2026,1,2,8,30));
    expect(calls.length).toBe(2);
  }finally{rmSync(cwd,{recursive:true,force:true});}
});

test('schedules pause after account authorization is lost',async()=>{
  const cwd=mkdtempSync(join(tmpdir(),'daily-'));
  try{
    const s=new Schedules(join(cwd,'jobs.json'),[cwd],async()=>{
      throw Object.assign(Error('Sign in required'),{code:'login_required'});
    });
    s.change({action:'add',cwd,text:'check',time:'09:10'});
    await s.tick(new Date(2026,1,1,9,10));
    expect(s.jobs[0].enabled).toBe(false);
    expect(s.jobs[0].runs[0].status).toContain('Sign in required');
  }finally{rmSync(cwd,{recursive:true,force:true});}
});

import {accountState} from '../account-state.js';
test('shared HOME has private worker schedules and legacy jobs require an explicit owner',async()=>{
  const home=mkdtempSync(join(tmpdir(),'shared-daily-'));
  try{
    const sent=[];
    const schedules=(name,worker=true)=>{
      const {daily}=accountState(home,join(home,name),worker);
      return new Schedules(daily,[home],async method=>{
        if(method==='turn/start')sent.push(name);
        return {thread:{id:name}};
      });
    };
    const add={action:'add',cwd:home,time:'12:34',text:'check'};
    const day=new Date(2026,1,1,12,34);
    schedules('single',false).change(add);
    const a=schedules('a'),b=schedules('b');
    expect(a.jobs[0].needsOwner).toBe(true);
    expect(b.jobs[0].enabled).toBe(false);
    a.change({action:'toggle',id:a.jobs[0].id});
    await Promise.all([a.tick(day),b.tick(day)]);
    expect(sent).toEqual(['a']);
    expect(schedules('single',false).jobs[0].runs).toEqual([]);
    b.change({...add,text:'second'});
    await Promise.all([schedules('a').tick(day),schedules('b').tick(day)]);
    expect(sent).toEqual(['a','b']);
    expect(schedules('a').jobs).toHaveLength(1);
    expect(schedules('b').jobs).toHaveLength(2);
  }finally{rmSync(home,{recursive:true,force:true});}
});
