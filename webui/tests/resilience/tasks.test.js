import {fc,check,generated,rules,fault,matrix} from './support.js';
import {TaskCenter} from '../../task-center.js';
const event=(c,method,id,extras={})=>c.observe({method,params:{threadId:'a',turn:{id,...extras}}});
const start=c=>event(c,'turn/started','new',{startedAt:10});
const finish=(c,id,status)=>event(c,'turn/completed',id,{status,completedAt:20});
generated('progress counts follow the latest matching plan',fc.array(fc.boolean()),steps=>{
  const c=new TaskCenter();start(c);
  c.observe({method:'turn/plan/updated',params:{threadId:'a',turnId:'new',plan:steps.map(x=>({status:x?'completed':'pending'}))}});
  check.equal(c.live.get('a').done,steps.filter(Boolean).length);
  check.equal(c.live.get('a').steps,steps.length);
});
rules('only current terminal events end tasks',()=>{
  for(const [id,status] of matrix(['new','old'],['completed','failed','interrupted','inProgress'])){
    const c=new TaskCenter();start(c);finish(c,id,status);
    const ended=id==='new'&&status!=='inProgress';
    check.equal(c.live.has('a'),!ended);
    check.equal(c.ended.has('a'),ended);
  }
});
fault('delayed old completion after a newer result cannot replace it',()=>{
  const c=new TaskCenter();start(c);
  finish(c,'new','completed');finish(c,'old','failed');
  check.equal(c.ended.get('a').status,'completed');
});

import {executionEvent,preparePlan} from '../../public/execution-events.js';
generated('plan stream preserves ordered delta text',fc.array(fc.string(),{maxLength:100}),parts=>{
  const items=new Map();
  for(const delta of parts)items.set('p',executionEvent('item/plan/delta',{itemId:'p',delta},items));
  check.equal(items.get('p')?.text??'',parts.join(''));
});
rules('progress only matches an active call, plans may precede start',()=>{
  for(const [type,status,plan] of matrix(['plan','mcpToolCall',null],['inProgress','completed','failed'],[true,false])){
    const items=new Map(type?[['a',{type,status}]]:[]);
    const update=executionEvent(plan?'item/plan/delta':'item/mcpToolCall/progress',{itemId:'a',delta:'a',message:'b'},items);
    check.equal(Boolean(update),type?type===(plan?'plan':'mcpToolCall')&&status==='inProgress':plan);
  }
});
fault('late hook start cannot replace completion and preparation disconnect never sends',async()=>{
  const run={id:'a',eventName:'stop',status:'completed'};
  const final=executionEvent('hook/completed',{run});
  for(const method of ['hook/started','hook/completed'])check.equal(executionEvent(method,{run},new Map([[final.id,final]])),undefined);
  const calls=[];
  await check.rejects(preparePlan(async method=>{
    calls.push(method);
    if(method==='thread/start')return {thread:{id:'new'}};
    throw Error('disconnected');
  },{},'plan'),/disconnected/);
  check.deepEqual(calls,['thread/start','thread/prepareApprovedPlan']);
});

import {taskActivity} from '../../public/task-center.js';
import {timelineLabel,recordPage} from '../../public/thread-records.js';
generated('activity previews bound long messages and exclude unrelated payloads',fc.string({maxLength:500}),text=>{
  const entry={position:0,type:'item',item:{type:'agentMessage',text}};
  const label=timelineLabel(entry);
  check.ok(label.length<=140);
  check.equal(label,timelineLabel({...entry,internal:'not shown'}));
  check.ok(!/[\r\n]/.test(label));
});
rules('activity reads require a child with an id in this exact account',()=>{
  for(const [owner,current,parent,id] of matrix(['','a','b'],['','a','b'],[null,'p'],['','child'])){
    const result=taskActivity({profile:{id:owner},parent,id,title:'x'},current);
    check.equal(!!result,owner===current&&!!parent&&!!id);
    if(result)check.equal(result.id,id);
  }
});
fault('retry after failed child timeline pagination requests the same child and cursor',async()=>{
  const seen=[];
  const read=()=>recordPage(async(method,params)=>{
    seen.push([method,params]);
    if(seen.length===1)throw Error('lost page');
    return {data:[]};
  },'child','timeline','cursor');
  await check.rejects(read(),/lost page/);
  await read();
  check.deepEqual(seen[0],['thread/timeline/list',{threadId:'child',limit:20,cursor:'cursor'}]);
  check.deepEqual(seen[0],seen[1]);
});

import {traverse} from '../state-graph.js';
import {JSDOM} from 'jsdom';
import {showRecords} from '../../public/thread-records.js';
rules('child activity dialog graph: retry each page, duplicate cursor and late result after close',async()=>{
  const old=globalThis.document,dom=new JSDOM();
  globalThis.document=dom.window.document;
  const proto=dom.window.HTMLDialogElement.prototype;
  proto.showModal=function(){this.open=true};
  proto.close=function(){this.open=false;this.dispatchEvent(new dom.window.Event('close'))};
  try{
    await traverse('first',['first','second','error1','error2','closed'],['navigate','loss','retry','close'],async(trace,edge)=>{
      let action,state='first',calls=0;
      const late=Promise.withResolvers();
      const call=async(method,p)=>{
        check.equal(method,'thread/timeline/list');check.equal(p.threadId,'child');calls++;
        if(action==='loss')throw Error('offline');
        if(action==='close')return late.promise;
        return {data:[{type:'item',position:p.cursor?2:1,item:{type:'plan',text:'page'}}],nextCursor:'repeat'};
      };
      showRecords({id:'child',activityTitle:'task'},call,'timeline');
      const dialog=document.querySelector('dialog');
      const settle=()=>new Promise(resolve=>queueMicrotask(resolve));
      await settle();
      try{
        for(action of trace){
          const from=state,before=calls;
          if(state==='closed'){check.equal(dialog.isConnected,false)}
          else{
            const second=['second','error2'].includes(state),error=state.startsWith('error');
            const navigate=action==='navigate'&&!error;
            const label=navigate?(second?'上一页':'下一页'):error?'重试':'刷新';
            const button=[...dialog.querySelectorAll('button')].find(b=>b.textContent===label);
            check.ok(button,label);button.click();
            if(action==='close'){
              dialog.close();late.resolve({data:[]});state='closed';
            }else if(action==='loss')state=second?'error2':'error1';
            else state=(navigate?!second:second)?'second':'first';
          }
          await settle();await settle();
          check.equal(calls-before,Number(from!=='closed'));
          if(state==='closed'){check.equal(dialog.isConnected,false);check.equal(dialog.querySelector('summary'),null)}
          else if(state.startsWith('error'))check.match(dialog.textContent,/offline/);
          else{
            check.match(dialog.textContent,state==='first'?/第 1 页/:/第 2 页/);
            check.equal(dialog.textContent.includes('分页游标重复'),state==='second');
          }
          edge({from,action,to:state});
        }
      }finally{if(dialog.open)dialog.close()}
    });
  }finally{dom.window.close();globalThis.document=old}
});
