import {fc,check,generated,rules,fault,matrix,storage} from './support.js';
import {turnClock,elapsedSeconds,turnStartMs} from '../../public/turn-clock.js';
generated('reload and delayed finish never reset active elapsed time',fc.integer({min:1,max:2000000000}),start=>{
  const db=storage();
  turnClock(db).start('a',{id:'turn',startedAt:start});
  turnClock(db).finish('a','older');
  check.equal(turnClock(db).start('a',{id:'turn'},1),start*1000);
});
rules('clock units, precedence and backsteps',()=>{
  for(const [startedAt,startedAtMs] of matrix([2,null],[500,undefined]))
    check.equal(turnStartMs({startedAt,startedAtMs}),startedAtMs??(startedAt?2000:null));
  for(const [now,result] of [[0,0],[1999,0],[2000,1]])check.equal(elapsedSeconds(1000,now),result);
});
fault('unavailable preferences retain the current clock in memory',()=>{
  const fail=()=>{throw Error('unavailable')};
  const clock=turnClock({getItem:fail,setItem:fail,removeItem:fail});
  clock.start('x',{id:'t'},100);
  check.equal(clock.start('x',{id:'t'},200),100);
  clock.finish('x','t');
  check.equal(clock.start('x',{id:'u'},300),300);
});
