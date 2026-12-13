import {expect,test} from 'bun:test';
import {turnClock,turnStartMs,elapsedSeconds} from '../public/turn-clock.js';

test('use server seconds or milliseconds, and never show negative elapsed time',()=>{
  expect(turnStartMs({startedAt:1800000000})).toBe(1800000000000);
  expect(turnStartMs({startedAtMs:1800000000123})).toBe(1800000000123);
  for(const startedAt of [undefined,null,0,NaN,Infinity,-1])expect(turnStartMs({startedAt})).toBeNull();
  expect(elapsedSeconds(8000,7999)).toBe(0);
  expect(elapsedSeconds(8000,10799)).toBe(2);
});

test('reload keeps the first observation until authoritative time arrives, scoped to one turn',()=>{
  const db=new Map();
  const store={getItem:k=>db.get(k),setItem:(k,v)=>db.set(k,v),removeItem:k=>db.delete(k)};
  const a={id:'turn-a'};
  expect(turnClock(store).start('one',a,45000)).toBe(45000);
  const clock=turnClock(store);
  expect(clock.start('one',a,70000)).toBe(45000);
  expect(clock.start('two',a,70000)).toBe(70000);
  expect(clock.start('one',{...a,startedAt:12},90000)).toBe(12000);
  expect(clock.start('one',a,91000)).toBe(12000);
  expect(clock.start('one',{id:'turn-b'},92000)).toBe(92000);
  clock.finish('one',a.id);
  expect(db.size).toBe(2);
  clock.finish('one','turn-b');
  expect(db.size).toBe(1);
});
