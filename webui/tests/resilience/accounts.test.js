import {fc,check,generated,rules,fault,matrix} from './support.js';
import {accountPath,preferenceKey} from '../../public/account-routing.js';
import {profileRoute,workerRpc} from '../../account-hub.js';
generated('account route round trip preserves query and target',fc.integer({min:1,max:999999}),n=>{
  const id='profile-'+n,path='/api/health?cursor='+n;
  const route=profileRoute(new Map([[id,{id}]]),new URL(accountPath(path,id),'http://localhost'));
  check.equal(route.profile.id,id);check.equal(route.path,path);
});
rules('shared vs per-account preferences',()=>{
  for(const [id,key] of matrix(['home','work'],['draft','sidebar','codex-webui-model','codex-webui-effort:model','codex-webui-review-preferences'])){
    const scoped=['draft','sidebar'].includes(key);
    check.equal(preferenceKey(key,id),scoped?'cage:'+id+':'+key:key);
  }
});
fault('worker outage and truncated response followed by a healthy response',async()=>{
  const replies=[new Response(null,{status:503}),new Response('{'),Response.json({type:'rpc/result',result:{ok:true}})];
  const server=Bun.serve({hostname:'127.0.0.1',port:0,fetch:()=>replies.shift()});
  try{
    const read=()=>workerRpc({host:'127.0.0.1',port:server.port,secret:'fixture'},'thread/list',{});
    await check.rejects(read(),/工作站/);
    await check.rejects(read());
    check.deepEqual(await read(),{ok:true});
  }finally{server.stop(true)}
});

import {AccountHealth} from '../../account-health.js';
import {temporary} from './support.js';
import {Database} from 'bun:sqlite';

function monitor(home){
  let now=1700000000000;
  const clock=()=>now,h=new AccountHealth(home,clock);
  function emit(method,id,extra={}){
    h.observe({method,params:{turnId:id,threadId:'source',turn:{id,status:'completed'},...extra}});
  }
  const start=id=>emit('turn/started',id);
  const fail=(id,kind='serverOverloaded')=>emit('error',id,{error:{codexErrorInfo:kind}});
  return {h,start,fail,emit,clock,tick:ms=>now+=ms};
}
generated('capacity counts distinct recent turns despite duplicates and quota noise',
  fc.array(fc.tuple(fc.integer({min:1,max:6}),fc.boolean(),fc.integer({min:1,max:4})),{minLength:1,maxLength:35}),events=>{
    const {h,start,fail,tick}=monitor(),seen=new Set();
    for(const [n,capacity,repeats] of events){
      const id=String(n);tick(10);start(id);
      for(let i=0;i<repeats;i++)fail(id,capacity?'serverOverloaded':'usageLimitExceeded');
      if(capacity)seen.add(id);
      check.equal(h.snapshot()?.count??0,seen.size<2?0:seen.size);
    }
  });
rules('slow threshold, first progress and account reset',()=>{
  for(const [ms,progress,reset] of matrix([179999,180000,180001],[null,'item/reasoning/textDelta','item/agentMessage/delta'],[false,true])){
    const {h,start,emit,tick}=monitor();
    for(const id of ['a','b']){start(id);if(progress)emit(progress,id)}
    tick(ms);
    if(reset)emit('account/login/completed','x',{success:true});
    check.equal(h.snapshot()?.reason,ms>=180000&&!progress&&!reset?'slow':undefined);
  }
});
fault('a completion delayed by long tool work cannot revive expired slow starts',()=>{
  const {h,start,emit,tick}=monitor();
  for(const id of ['a','b'])start(id);
  tick(181000);
  for(const id of ['a','b'])emit('item/agentMessage/delta',id);
  tick(1800001);
  start('c');tick(181000);h.snapshot();
  emit('turn/completed','a');
  emit('turn/completed','b');
  check.equal(h.snapshot(),null);
});
fault('future log rows after clock rollback cannot pin a warning across restart',()=>temporary(home=>{
  const {clock,h}=monitor(home);
  const db=new Database(home+'/logs_2.sqlite');
  try{
    db.exec('CREATE TABLE logs(ts INTEGER,ts_nanos INTEGER,target TEXT,feedback_log_body TEXT)');
    for(const delta of [3600,3601])db.query('INSERT INTO logs VALUES(?,?,?,?)').run(clock()/1000+delta,0,'codex_core::responses_retry','delay=300s error_kind=server_overloaded');
    check.equal(h.snapshot(),null);
    check.equal(new AccountHealth(home,clock).snapshot(),null);
  }finally{db.close()}
}));
