import {test,expect} from 'bun:test';
import {TurnQueue} from '../turn-queue.js';
test('queue is scoped to the observed turn and advances once',async()=>{
  const calls=[];
  const q=new TurnQueue(async p=>{calls.push(p);return {turn:{id:'b'}}},()=>{});
  const threadId='one';
  q.started({threadId,turn:{id:'a'}});
  for(const text of ['first','second'])q.change({action:'add',threadId,turnId:'a',input:[{type:'text',text}]});
  const done={threadId,turn:{id:'a',status:'completed'}};
  await q.completed({...done,threadId:'two'});
  expect(calls).toHaveLength(0);
  await Promise.all([q.completed(done),q.completed(done)]);
  expect(calls.map(c=>c.input[0].text)).toEqual(['first']);
  await q.completed({threadId,turn:{id:'b',status:'interrupted'}});
  expect(q.list(threadId).error).toBeTruthy();
  expect(q.list(threadId).items[0].text).toBe('second');
});

test('remove the pending row before the start RPC returns and ignore a timeout after acceptance',async()=>{
  const updates=[],calls=[];
  let reject;
  const q=new TurnQueue(p=>{calls.push(p);return new Promise((_,fail)=>{reject=fail})},s=>updates.push(s));
  const threadId='one';
  q.started({threadId,turn:{id:'a'}});
  const add=()=>q.change({action:'add',threadId,turnId:'a',input:[{type:'text',text:'same'}]});
  const first=add().items[0], both=add();
  const starting=q.completed({threadId,turn:{id:'a',status:'completed'}});
  expect(updates.at(-1).revision).toBeGreaterThan(both.revision);
  expect(updates.at(-1).items).toEqual([both.items[1]]);
  expect(calls[0].clientUserMessageId).toBe(first.id);
  q.started({threadId,turn:{id:'b'}});
  q.accepted({threadId,turnId:'b',item:{type:'userMessage',clientId:first.id}});
  reject(Error('timeout'));
  await starting;
  expect(q.list(threadId).error).toBeFalsy();
  expect(q.list(threadId).items).toEqual([both.items[1]]);
});

test('restore an unconfirmed start failure, reconcile late receipt only by exact ID',async()=>{
  const q=new TurnQueue(async()=>{throw Error('timeout')},()=>{});
  const threadId='one';
  q.started({threadId,turn:{id:'a'}});
  const {items}=q.change({threadId,turnId:'a',action:'add',input:[{type:'text',text:'hello'}]});
  await q.completed({threadId,turn:{id:'a',status:'completed'}});
  const failed=q.list(threadId);
  expect(failed.items).toEqual(items);
  expect(failed.error).toBe('timeout');
  const ack=clientId=>q.accepted({threadId,turnId:'b',item:{type:'userMessage',clientId}});
  ack('other');
  expect(q.list(threadId)).toEqual(failed);
  ack(items[0].id);
  expect(q.list(threadId).items).toEqual([]);
  expect(q.list(threadId).revision).toBeGreaterThan(failed.revision);
});

test('a failed retry retains the last queued message for another attempt',async()=>{
  const q=new TurnQueue(async()=>{throw Error('not started')},()=>{});
  const threadId='one';
  q.started({threadId,turn:{id:'a'}});
  const {items}=q.change({threadId,turnId:'a',action:'add',input:[{type:'text',text:'hello'}]});
  await q.completed({threadId,turn:{id:'a',status:'interrupted'}});
  const sending=q.change({threadId,action:'retry',id:items[0].id});
  expect(sending.items).toEqual([]);
  await Promise.resolve();
  expect(q.list(threadId).items).toEqual(items);
  expect(q.list(threadId).error).toBe('not started');
});

test('background status is scoped and contains no message text',async()=>{
  const a=new TurnQueue(()=>{},()=>{}), b=new TurnQueue(()=>{},()=>{});
  a.started({threadId:'private',turn:{id:'first'}});
  expect(a.activity().running).toBe(1);
  expect(b.activity().running).toBe(0);
  await a.completed({threadId:'private',turn:{id:'first',status:'completed'}});
  expect(a.activity()).toEqual({running:0,lastFinished:{id:'first',status:'completed'}});
  a.started({threadId:'private',turn:{id:'second'}});
  a.disconnected();
  expect(a.hasWork()).toBe(false);
});
