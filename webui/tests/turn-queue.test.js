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
