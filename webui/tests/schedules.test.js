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
