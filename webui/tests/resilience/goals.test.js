import {fc,check,generated,rules,fault,matrix} from './support.js';
import {goalParams,goalSummary} from '../../public/goals.js';
generated('integer token budgets round trip',fc.integer({min:1,max:2147483647}),n=>{
  check.deepEqual(goalParams('a','  ship  ',' '+n),{threadId:'a',origin:'user',objective:'ship',tokenBudget:n});
});
rules('goal states and time boundaries',()=>{
  const states={active:'进行中',paused:'已暂停',blocked:'受阻',complete:'已完成',budgetLimited:'预算已用完',usageLimited:'额度受限'};
  for(const [status,timeUsedSeconds] of matrix(Object.keys(states),[0,59,60,61])){
    const s=goalSummary({status,timeUsedSeconds,tokensUsed:0});
    check.ok(s.startsWith(states[status]+' '+(timeUsedSeconds<60?timeUsedSeconds+' 秒':'1 分 '+(timeUsedSeconds-60)+' 秒')));
  }
});
fault('partial counters and damaged budget input',()=>{
  for(const value of ['NaN','-2','0','2.5','1e400'])check.throws(()=>goalParams('t','go',value),/预算须为正整数/);
  check.equal(goalSummary({status:'paused',timeUsedSeconds:NaN,tokensUsed:Infinity}),'已暂停 耗时未知 — tokens');
  check.equal(goalParams('t','go','').tokenBudget,null);
});
