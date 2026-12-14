import {test,expect} from 'bun:test';
import {Database} from 'bun:sqlite';
import {join} from 'node:path';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {AccountHealth,longRetries} from '../account-health.js';

function fixture(run){
  const home=mkdtempSync(join(tmpdir(),'response-health-'));
  const path=join(home,'logs_2.sqlite');
  const db=new Database(path);
  db.exec('PRAGMA synchronous=OFF'); // Disposable fixtures, including high-volume retry noise.
  db.exec('CREATE TABLE logs(ts INTEGER,ts_nanos INTEGER,target TEXT,feedback_log_body TEXT)');
  let now=1700000000000;
  const clock=()=>now;
  const tick=seconds=>{now+=seconds*1000};
  function retry(delay,kind='server_overloaded',target='codex_core::responses_retry'){
    db.query('INSERT INTO logs VALUES(?,?,?,?)').run(now/1000,0,target,
      'private thread metadata retries=1 max_retries=5 delay='+delay+' error_kind="'+kind+'"');
  }
  try{run({home,path,retry,tick,clock})}
  finally{db.close();rmSync(home,{recursive:true,force:true})}
}
function flow(health,tick){
  const emit=(method,id,extra={})=>health.observe({method,params:{threadId:'thread',turnId:id,...extra}});
  const start=id=>emit('turn/started',id,{turn:{id}});
  const finish=(id,status='completed')=>emit('turn/completed',id,{turn:{id,status}});
  const good=id=>{
    tick(2);start(id);tick(4);
    emit('item/agentMessage/delta',id,{delta:'private reply'});
    finish(id);
  };
  return {emit,start,finish,good};
}
test('structured logs distinguish long overload delays, survive restart and never leak text',()=>fixture(({home,path,retry,tick,clock})=>{
  const health=new AccountHealth(home,clock);
  retry('330s');tick(1801);
  retry('212ms','stream');retry('339s','stream');retry('340s','server_overloaded','other');
  retry('239.99s');retry('329.994299522s');
  expect(health.snapshot()).toBeNull();
  tick(300);retry('341.995841861s');
  expect(longRetries(path,clock()-1800000)).toHaveLength(2);
  expect(health.snapshot()).toEqual({reason:'backoff',count:2,last:clock(),good:0,stale:false});
  flow(health,tick).good('first');
  const restored=new AccountHealth(home,clock);
  expect(restored.snapshot().good).toBe(1);
  flow(restored,tick).good('second');
  expect(new AccountHealth(home,clock).snapshot()).toBeNull();
}));
test('slow turns, tool work and actual recovery with an interrupted attempt',()=>fixture(({clock,tick})=>{
  const h=new AccountHealth(null,clock),{start,emit,finish,good}=flow(h,tick);
  start('tool');emit('item/started','tool',{item:{type:'commandExecution'}});
  start('a');tick(181);
  expect(h.snapshot()).toBeNull();
  finish('a','interrupted');finish('tool');
  start('b');tick(180);
  expect(h.snapshot().reason).toBe('slow');
  finish('b','interrupted');tick(1801);
  expect(h.snapshot().stale).toBeTrue();
  good('c');start('failed');finish('failed','failed');
  expect(h.snapshot().good).toBe(0);
  good('d');finish('d');expect(h.snapshot().good).toBe(1);
  good('e');expect(h.snapshot()).toBeNull();
}));
test('duplicate notifications, quota, disconnect and login changes',()=>fixture(({clock,tick})=>{
  const h=new AccountHealth(null,clock),{start,emit}=flow(h,tick);
  for(const id of ['a','b','c','d']){
    start(id);
    for(let i=0;i<3;i++)emit('error',id,{error:{codexErrorInfo:id<'c'?'usageLimitExceeded':'serverOverloaded'}});
    if(id!=='d')expect(h.snapshot()).toBeNull();
    tick(1);
  }
  expect(h.snapshot().count).toBe(2);
  h.turns.clear();expect(h.snapshot().reason).toBe('capacity');
  h.observe({method:'account/login/completed',params:{success:true}});
  expect(h.snapshot()).toBeNull();
}));

test('reasoning is progress but cannot stand in for a prompt reply',()=>fixture(({clock,tick})=>{
  const h=new AccountHealth(null,clock),{start,emit,finish,good}=flow(h,tick);
  for(const id of ['a','b']){
    start(id);emit('error',id,{error:{additionalDetails:'Selected model is at capacity.'}});finish(id,'failed');
    tick(1);
  }
  good('quick');
  start('reasoning');emit('item/reasoning/textDelta','reasoning');tick(200);
  emit('item/agentMessage/delta','reasoning');finish('reasoning');
  expect(h.snapshot().good).toBe(0);
  good('one');good('two');
  expect(h.snapshot()).toBeNull();
}));

test('long tools, reasoning and interrupted ordinary tasks do not accumulate slow starts',()=>fixture(({clock,tick})=>{
  const h=new AccountHealth(null,clock),{start,emit,finish}=flow(h,tick);
  for(const type of ['reasoning','commandExecution','fileChange','mcpToolCall','webSearch']){
    start(type);
    emit('item/started',type,{item:{type}});
    tick(300);
    expect(h.snapshot()).toBeNull();
    finish(type);
  }
}));

test('logging out prevents old log entries being attributed to the next account',()=>fixture(({home,clock,tick,retry})=>{
  const h=new AccountHealth(home,clock);
  retry('300s');tick(301);retry('359s');
  expect(h.snapshot()?.reason).toBe('backoff');
  tick(1);
  h.observe({method:'account/updated',params:{authMode:null}});
  expect(new AccountHealth(home,clock).snapshot()).toBeNull();
}));

test('cold start finds the latest historical cluster behind unrelated retries and persists recovery',()=>fixture(({home,retry,tick,clock})=>{
  for(let i=0;i<17;i++){retry('301s');tick(60)}
  tick(3600);
  for(let i=0;i<8;i++){tick(210);retry('329.994s')}
  const last=clock();
  tick(3*3600);
  for(let i=0;i<110;i++){tick(1);retry('100ms')}
  const h=new AccountHealth(home,clock);
  expect(h.snapshot()).toEqual({reason:'backoff',last,count:8,good:0,stale:true});
  flow(h,tick).good('first');
  const restored=new AccountHealth(home,clock);
  expect(restored.snapshot()?.good).toBe(1);
  flow(restored,tick).good('second');
  expect(new AccountHealth(home,clock).snapshot()).toBeNull();
}));

test('cold start uses rolling windows, ignores isolated and expired samples and honors login boundaries',()=>fixture(({home,retry,tick,clock})=>{
  retry('301s');tick(10);retry('302s');tick(86401);
  retry('301s');tick(1801);retry('302s');tick(3600);
  expect(new AccountHealth(home,clock).snapshot()).toBeNull();
  retry('240000ms');tick(1799);retry('300s');
  const last=clock();
  tick(4000);retry('301s');tick(1900);
  const h=new AccountHealth(home,clock);
  expect(h.snapshot()).toEqual({reason:'backoff',count:2,last,good:0,stale:true});
  h.observe({method:'account/login/completed',params:{success:true}});
  tick(600);retry('305s');
  expect(new AccountHealth(home,clock).snapshot()).toBeNull();
}));

test('unavailable database does not consume the initial history scan',()=>fixture(({home,path,retry,tick,clock})=>{
  retry('310s');tick(200);retry('320s');tick(7200);
  const db=new Database(path),h=new AccountHealth(home,clock);
  try{
    db.exec('BEGIN EXCLUSIVE');
    expect(h.snapshot()).toBeNull();
    db.exec('ROLLBACK');
    tick(6);
    expect(h.snapshot()?.count).toBe(2);
  }finally{db.close()}
}));
