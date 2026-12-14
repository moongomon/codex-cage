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

test('one-shot catch-up, duplicate prevention, manual run and inbox',async()=>{
  const cwd=mkdtempSync(join(tmpdir(),'once-')),calls=[];
  const request=async(method,params)=>{
    calls.push({method,params});
    return {thread:{id:'t'+calls.length},turn:{id:'turn'}};
  };
  try{
    const file=join(cwd,'jobs.json'),s=new Schedules(file,[cwd],request);
    const {jobs:[{id}]}=s.change({action:'add',frequency:'once',date:'2026-03-10',time:'10:00',text:'fixture',cwd,model:'model',effort:'high'});
    await s.tick(new Date(2026,2,9,10,0));expect(calls.length).toBe(0);
    await Promise.all([s.tick(new Date(2026,2,10,10,1)),s.tick(new Date(2026,2,10,10,1))]);
    expect(calls).toHaveLength(2);
    expect(calls[1].params).toMatchObject({model:'model',effort:'high'});
    await expect(s.change({action:'run',id})).rejects.toThrow('正在运行');
    expect(()=>s.change({action:'remove',id})).toThrow('运行中');
    s.completed({threadId:'t1',turn:{id:'wrong',status:'completed'}});
    expect(s.jobs[0].runs[0].status).toBe('已启动');
    s.completed({threadId:'t1',turn:{id:'turn',status:'failed',error:{message:'test'}}});
    const restored=new Schedules(file,[cwd],request);
    expect(restored.jobs[0].runs[0]).toMatchObject({status:'failed',unread:true,error:'test'});
    restored.change({action:'read',id});expect(restored.jobs[0].runs[0].unread).toBeFalse();
    await restored.tick(new Date(2026,2,11,10,1));expect(calls.length).toBe(2);
    await restored.change({action:'run',id});expect(calls.length).toBe(4);
    const after=new Schedules(file,[cwd],request);
    expect(after.jobs[0].enabled).toBeFalse();
    expect(after.jobs[0].runs[0].status).toContain('重启');
    after.change({action:'remove',id});expect(after.jobs).toHaveLength(0);
  }finally{rmSync(cwd,{recursive:true,force:true})}
});
test('weekly fixture runs in a dedicated worktree and uses it again',async()=>{
  const root=mkdtempSync(join(tmpdir(),'weekly-'));
  try{
    const cwd=join(root,'repo'),calls=[];
    const git=(...args)=>{
      const result=Bun.spawnSync(['git',...args],{cwd:root,env:{...process.env,GIT_CONFIG_GLOBAL:'/dev/null'}});
      if(result.exitCode)throw Error(result.stderr.toString());
    };
    git('init','-q','-b','main',cwd);git('-C',cwd,'-c','user.name=Fixture','-c','user.email=test@example.invalid','commit','--allow-empty','-m','base');
    const s=new Schedules(join(root,'jobs.json'),[root],async(method,params)=>{calls.push(params);return {thread:{id:'t'}}});
    s.change({action:'add',frequency:'weekly',weekday:1,worktree:true,cwd,time:'10:00',text:'fixture'});
    await s.tick(new Date(2026,2,10,10,0));expect(calls.length).toBe(0);
    await s.tick(new Date(2026,2,16,10,0));expect(calls[0].cwd).not.toBe(cwd);
    s.completed({threadId:'t',turn:{status:'completed'}});
    await s.tick(new Date(2026,2,23,10,0));expect(calls[2].cwd).toBe(calls[0].cwd);
  }finally{rmSync(root,{recursive:true,force:true})}
});
