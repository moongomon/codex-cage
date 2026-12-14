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
