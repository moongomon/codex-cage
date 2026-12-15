import {test,expect} from 'bun:test';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Attention} from '../attention.js';
import {TaskCenter} from '../task-center.js';
import {taskTree,taskTime} from '../public/task-center.js';

const thread=(id,type='active')=>({id,cwd:'/workspace',updatedAt:20,status:{type},preview:'a'.repeat(180),model:'m'});
const list=(threads,loaded=[])=>async method=>({data:method==='thread/list'?threads:loaded});
const event=(method,params)=>({method,params:{threadId:'a',turnId:'t',...params}});
const start=event('turn/started',{turn:{id:'t',startedAt:10}});
const finish=event('turn/completed',{turn:{id:'t',completedAt:20,status:'completed'}});
const one=async(center,type='active',attention=new Attention())=>(await center.snapshot(list([thread('a',type)]),attention)).rows[0];

test('only matching turn events contribute counts, live state resets on disconnect',async()=>{
  const c=new TaskCenter();
  c.observe(start);
  c.observe(event('turn/plan/updated',{plan:[{status:'completed',step:'private'},{status:'pending'}]}));
  c.observe(event('thread/tokenUsage/updated',{tokenUsage:{total:{totalTokens:78}}}));
  c.observe(event('turn/completed',{turn:{id:'older',status:'interrupted'}}));
  expect(await one(c)).toMatchObject({status:'running',start:10,steps:2,done:1,tokens:78});
  c.reset();
  expect(await one(c,'notLoaded')).toMatchObject({status:'idle',start:undefined});
});
test('only final statistics survive restart and a new turn does not inherit them',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'task-center-')),file=join(dir,'tasks.json');
  try{
    const c=new TaskCenter(file);
    c.observe(start);
    c.observe(event('turn/plan/updated',{plan:[{status:'completed',step:'private'}]}));
    c.observe(finish);
    expect(readFileSync(file,'utf8')).not.toContain('private');
    const restored=new TaskCenter(file);
    expect(await one(restored,'notLoaded')).toMatchObject({status:'completed',duration:10000,done:1});
    expect((await one(restored)).duration).toBeUndefined();
    restored.observe(start);
    expect((await one(restored)).done).toBeUndefined();
    expect((await one(new TaskCenter(file),"notLoaded")).status).toBe("idle");
  }finally{rmSync(dir,{recursive:true})}
});
test('pending requests and active flags distinguish questions from approval',async()=>{
  const attention=new Attention(),c=new TaskCenter();
  attention.observe({...event('item/tool/requestUserInput',{}),id:7});
  expect((await one(c,'active',attention)).status).toBe('question');
  const a=thread('a');
  a.status.activeFlags=['waitingOnApproval'];
  expect((await c.snapshot(list([a]),new Attention())).rows[0].status).toBe('approval');
});
test('older live child outside first page is read without turns, failed read is partial',async()=>{
  const c=new TaskCenter();
  const request=async(method,p)=>{
    if(method==='thread/list')return {data:[thread('parent')]};
    if(method==='thread/loaded/list')return {data:['child','bad']};
    if(p.threadId==='bad')throw Error();
    expect(p.includeTurns).toBe(false);
    return {thread:{...thread('child'),source:{subagent:{thread_spawn:{parent_thread_id:'parent'}}}}};
  };
  const result=await c.snapshot(request,new Attention());
  expect(result.partial).toBeTrue();
  expect(result.rows[1].parent).toBe('parent');
  expect(result.rows[1].title.length).toBe(120);
});
test('waiting descendants raise the branch, account boundaries and filters retain orphaned children',()=>{
  const row=(id,parent,status,account='a')=>({id,parent,status,profile:{id:account},cwd:'/a'});
  const items=[row('busy',null,'running'),row('child','root','running'),row('root',null,'idle'),row('leaf','child','question'),row('child','root','completed','b')];
  expect(taskTree(items).map(t=>[t.row.id,t.depth])).toEqual([['root',0],['child',1],['leaf',2],['busy',0],['child',0]]);
  expect(taskTree(items,{status:'waiting',project:'/a'})[0].depth).toBe(0);
  expect(taskTree(items,{account:'b',status:'ended'})).toHaveLength(1);
  expect(taskTree([row('a','b','idle'),row('b','a','idle')])).toHaveLength(2);
  expect(taskTime(3602000)).toBe('1时0分2秒');
});
test('older parents and later loaded pages are included without full transcript reads',async()=>{
  const c=new TaskCenter();
  const request=async(method,p)=>{
    if(method==='thread/loaded/list')return p.cursor?{data:['child']}:{data:[],nextCursor:'next'};
    if(method==='thread/read')return {thread:{...thread('child'),parentThreadId:'parent'}};
    if(!p.includedThreadIds||p.includedThreadIds[0]==='child')return {data:[]};
    expect(p.includedThreadIds).toEqual(['parent']);
    return {data:[thread('parent','idle')]};
  };
  const {rows,partial}=await c.snapshot(request,new Attention());
  expect(rows.map(r=>r.id)).toEqual(['child','parent']);
  expect(partial).toBeFalse();
});
test('multiple viewers share one snapshot and idle loaded threads use batched metadata',async()=>{
  const c=new TaskCenter(),attention=new Attention();
  const ids=Array.from({length:105},(_,i)=>String(i));
  let pages=0,reads=0;
  const request=async(method,p)=>{
    if(method==='thread/loaded/list')return {data:ids};
    if(method==='thread/read'){reads++;throw Error()}
    if(!p.includedThreadIds)return {data:[]};
    pages++;
    return {data:p.includedThreadIds.map(id=>thread(id,id==='101'?'active':'idle'))};
  };
  const a=c.snapshot(request,attention),b=c.snapshot(request,attention);
  expect(a).toBe(b);
  const result=await b;
  expect(result.rows.map(t=>t.id)).toEqual(['101']);
  expect(pages).toBe(3);
  expect(reads).toBe(0);
});

import {taskActivity} from '../public/task-center.js';
import {timelineLabel} from '../public/thread-records.js';

test('activity details are bound to the local child, independent of the active conversation',()=>{
  const child={id:'child',parent:'parent',profile:{id:'local'},role:'检查员',title:'验证',model:'model'};
  expect(taskActivity(child,'local')).toEqual({id:'child',activityTitle:'检查员 · 验证 · model'});
  expect(taskActivity(child,'remote')).toBeNull();
  expect(taskActivity({...child,parent:null},'local')).toBeNull();
  expect(timelineLabel({type:'turnCompleted',position:0,status:'completed',durationMs:0})).toBe('0 · 回合结束 · completed · 0 ms');
  expect(timelineLabel({type:'item',position:1,item:{type:'mcpToolCall',server:'local',tool:'list',arguments:{hidden:'value'}}})).toBe('1 · MCP 调用 · local / list');
  expect(timelineLabel({type:'unknown',position:2})).toBe('2 · unknown');
});
