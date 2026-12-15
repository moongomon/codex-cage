// Program events are scoped to the visible thread and turn. Final snapshots win.
export function executionEvent(method,p,items){
  const finished=method.endsWith('/completed');
  const previous=items?.get(p.itemId);
  if(method==='item/plan/delta'){
    if(!p.itemId||typeof p.delta!=='string'||previous&&(previous.type!=='plan'||previous.status!=='inProgress'))return;
    return {id:p.itemId,type:'plan',status:'inProgress',text:(previous?.text||'')+p.delta};
  }
  if(method==='item/mcpToolCall/progress'){
    if(previous?.type!=='mcpToolCall'||previous.status!=='inProgress'||!p.message)return;
    return {...previous,progress:String(p.message).slice(0,2048)};
  }
  function notice(id,label,detail,lines,failed=false){
    const prior=items?.get(id);
    if(prior&&prior.status!=='inProgress')return;
    const output=lines.filter(Boolean).join('\n').slice(0,8192);
    return {type:'executionNotice',id,label,detail,output:output||prior?.output||'',
      status:finished?(failed?'failed':'completed'):'inProgress'};
  }
  if(['hook/started','hook/completed'].includes(method)&&p.run?.id){
    const run=p.run;
    return notice('hook:'+run.id,'Hook · '+run.eventName,run.status,
      [run.statusMessage,...(run.entries||[]).slice(0,50).map(e=>e.kind+' · '+e.text)],
      ['failed','blocked','stopped'].includes(run.status));
  }
  if(['item/autoApprovalReview/started','item/autoApprovalReview/completed'].includes(method)&&p.reviewId){
    const review=p.review||{};
    return notice('review:'+p.reviewId,'自动审批审查',review.status,
      [p.targetItemId,review.riskLevel,review.rationale],review.status!=='approved');
  }
  if(method==='autoApprovalReview/strictReviewRequired'){
    return {type:'executionNotice',id:'strict:'+p.startedAtMs,label:'需要严格审查',detail:'等待审批结果',status:'completed'};
  }
}

export async function preparePlan(rpc,settings,markdown){
  if(!markdown?.trim())throw Error('计划为空');
  const {thread}=await rpc('thread/start',settings);
  if(!thread?.id)throw Error('未获得新会话');
  const {prompt}=await rpc('thread/prepareApprovedPlan',{threadId:thread.id,markdown});
  if(!prompt?.trim())throw Error('未获得执行提示');
  return {thread,prompt};
}
