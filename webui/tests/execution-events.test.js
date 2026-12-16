import {test,expect} from 'bun:test';
import {executionEvent,preparePlan} from '../public/execution-events.js';
test('review details, strict notice and bounded hook text',()=>{
  const review=executionEvent('item/autoApprovalReview/completed',{reviewId:'r',review:{status:'denied',rationale:'reason'}});
  expect(review.status).toBe('failed');
  expect(review.output).toBe('reason');
  expect(executionEvent('autoApprovalReview/strictReviewRequired',{startedAtMs:0}).label).toContain('严格');
  expect(executionEvent('hook/completed',{run:{id:'h',status:'blocked',entries:[{kind:'error',text:'<'.repeat(9000)}]}}).output.length).toBe(8192);
});
test('approved plan prepares another thread without sending',async()=>{
  const calls=[];
  const rpc=async(m,p)=>{calls.push([m,p]);return {thread:{id:'new'},prompt:'ready'}};
  expect((await preparePlan(rpc,{},'plan')).prompt).toBe('ready');
  expect(calls).toEqual([['thread/start',{}],['thread/prepareApprovedPlan',{threadId:'new',markdown:'plan'}]]);
  await expect(preparePlan(rpc,{},' ')).rejects.toThrow(/计划为空/);
});
