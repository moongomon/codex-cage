import {expect,test} from 'bun:test';
import {goalParams,goalSummary} from '../public/goals.js';
import {isAllowedBrowserRpcMethod} from '../server-security.js';

test('goal requests require an objective and a positive integer budget or no limit',()=>{
  expect(goalParams('thread','  验证目标  ','500')).toEqual({threadId:'thread',origin:'user',objective:'验证目标',tokenBudget:500});
  expect(goalParams('thread','example','').tokenBudget).toBeNull();
  expect(()=>goalParams('thread','  ','')).toThrow(/填写目标/);
  for(const value of ['0','-1','1.5','NaN','9007199254740992'])expect(()=>goalParams('thread','x',value)).toThrow(/预算须为正整数/);
  for(const action of ['get','set','clear'])expect(isAllowedBrowserRpcMethod('thread/goal/'+action)).toBe(true);
  expect(isAllowedBrowserRpcMethod('thread/goal/unknown')).toBe(false);
});
test('summary uses the service counters, including suspended and capped goals',()=>{
  expect(goalSummary({status:'paused',timeUsedSeconds:127,tokensUsed:15,tokenBudget:100})).toBe('已暂停 2 分 7 秒 15 / 100 tokens');
  expect(goalSummary({status:'budgetLimited'})).toBe('预算已用完 耗时未知 — tokens');
  expect(goalSummary({status:'budgetLimited',tokensUsed:0,timeUsedSeconds:0})).toBe('预算已用完 0 秒 0 tokens');
});
