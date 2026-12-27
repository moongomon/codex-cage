import {fc,check,generated,rules,fault,matrix,temporary,blockCommit} from './support.js';
import {TurnQueue} from '../../turn-queue.js';
function setup(start){
  const q=new TurnQueue(start,()=>{});
  q.started({threadId:'x',turn:{id:'a'}});
  return q;
}
const add=(q,text)=>q.change({action:'add',threadId:'x',turnId:'a',input:[{type:'text',text}]});
const done=(q,id='a',status='completed')=>q.completed({threadId:'x',turn:{id,status}});
generated('add, edit, promote and remove against an array model',fc.array(fc.constantFrom('add','edit','remove','up'),{maxLength:20,minLength:1}),ops=>{
  const q=setup(check.fail),expected=[];
  for(const [i,op] of ops.entries()){
    const text='message-'+i;
    if(op==='add'||!expected.length||op==='up'&&expected.length<2){
      add(q,text);expected.push(text);
    }else{
      const id=q.list('x').items.at(-1).id;
      q.change({threadId:'x',action:op,id,text});
      if(op==='remove')expected.pop();
      if(op==='edit')expected[expected.length-1]=text;
      if(op==='up'){const last=expected.pop();expected.splice(expected.length-1,0,last)}
    }
    check.deepEqual(q.list('x').items.map(row=>row.text),expected);
  }
});
rules('delivery is gated by observed turn and success',async()=>{
  for(const [id,status] of matrix(['a','other'],['completed','failed','interrupted'])){
    let count=0;
    const q=setup(async()=>{count++;return {turn:{id:'b'}}});
    add(q,'next');
    await Promise.all([done(q,id,status),done(q,id,status)]);
    check.equal(count,Number(id==='a'&&status==='completed'));
  }
});
fault('transport fails during send, late acceptance reconciles exactly once',async()=>{
  const q=setup(async()=>{throw Error('link down')});
  const first=add(q,'first').items[0];
  add(q,'second');
  await done(q);
  check.equal(q.list('x').items[0].id,first.id);
  for(let i=0;i<2;i++)q.accepted({threadId:'x',turnId:'b',item:{type:'userMessage',clientId:first.id}});
  check.deepEqual(q.list('x').items.map(x=>x.text),['second']);
});

fault('completion beats RPC reply, with duplicate notifications and optional late receipt',async()=>{
  for(const [receipt,status] of matrix([false,true],['completed','interrupted'])){
    const gate=Promise.withResolvers(),calls=[];
    const q=setup(p=>{
      calls.push(p.input[0].text);
      return calls.length===1?gate.promise:{turn:{id:'c'}};
    });
    const first=add(q,'first').items[0];
    add(q,'second');
    const pending=done(q);
    q.started({threadId:'x',turn:{id:'b'}});
    await done(q,'b',status);
    await done(q,'b',status);
    if(receipt)q.accepted({threadId:'x',turnId:'b',item:{type:'userMessage',clientId:first.id}});
    gate.resolve({turn:{id:'b'}});
    await pending;
    check.deepEqual(calls,status==='completed'?['first','second']:['first']);
    check.equal(q.activity().running,Number(status==='completed'));
    check.equal(!!q.list('x').error,status!=='completed');
  }
});

fault('failed queue commit followed by retry and restart cannot duplicate a message',()=>temporary(root=>{
  const file=root+'/queue.json',load=()=>new TurnQueue(check.fail,()=>{},file);
  const q=load();
  q.started({threadId:'x',turn:{id:'a'}});
  add(q,'first');
  blockCommit(file,()=>check.throws(()=>add(q,'retry'),/EISDIR|ENOTDIR/));
  add(q,'retry');
  check.deepEqual(load().list('x').items.map(m=>m.text),['first','retry']);
}));

fault('disconnect, retry same message and settle the old RPC during the new attempt',async()=>{
  for(const late of ['success','failure']){
    const gates=[Promise.withResolvers(),Promise.withResolvers()];
    let attempts=0;
    const q=setup(()=>gates[attempts++].promise);
    const {id}=add(q,'once').items[0];
    const pending=done(q);
    q.disconnected();
    q.change({action:'retry',threadId:'x',id});
    if(late==='success')gates[0].resolve({turn:{id:'old'}});
    else gates[0].reject(Error('old timeout'));
    await pending;
    check.equal(q.list('x').busy,true);
    gates[1].resolve({turn:{id:'fresh'}});
    await Promise.resolve();
    await done(q,'fresh');
    check.equal(q.hasWork(),false);
    check.equal(attempts,2);
  }
});

fault('failed edits, removal and reordering match the durable queue after restart',()=>temporary(root=>{
  const file=root+'/queue.json',load=()=>new TurnQueue(check.fail,()=>{},file);
  const q=load();
  q.started({threadId:'x',turn:{id:'a'}});
  add(q,'first');
  const {items}=add(q,'last');
  for(const action of ['edit','up','remove']){
    blockCommit(file,()=>check.throws(()=>q.change({action,id:items[1].id,threadId:'x',text:'changed'}),/EISDIR|ENOTDIR/));
    check.deepEqual(q.list('x').items,items);
    check.deepEqual(load().list('x').items,items);
  }
}));

generated('burst of unrelated events during delivery cannot skip or replay accepted items',
  fc.record({
    noise:fc.array(fc.constantFrom('stale','foreign','duplicate','otherReceipt'),{maxLength:16}),
    acceptedFirst:fc.boolean(),rpcFails:fc.boolean(),status:fc.constantFrom('completed','failed','interrupted')
  }),async({noise,acceptedFirst,rpcFails,status})=>{
    const gate=Promise.withResolvers(),calls=[];
    const q=setup(p=>{
      calls.push(p.clientUserMessageId);
      return calls.length===1?gate.promise:{turn:{id:'c'}};
    });
    const first=add(q,'same').items[0],second=add(q,'same').items[1];
    const pending=done(q);
    q.started({threadId:'x',turn:{id:'b'}});
    const ack=clientId=>q.accepted({threadId:'x',turnId:'b',item:{type:'userMessage',clientId}});
    if(acceptedFirst)ack(first.id);
    for(const action of noise){
      if(action==='stale')await done(q,'a');
      if(action==='foreign')await q.completed({threadId:'y',turn:{id:'b',status:'completed'}});
      if(action==='duplicate')q.started({threadId:'x',turn:{id:'b'}});
      if(action==='otherReceipt')ack('unrelated');
    }
    await done(q,'b',status);
    await ack(first.id);
    if(rpcFails)gate.reject(Error('late response'));else gate.resolve({turn:{id:'b'}});
    await pending;
    check.deepEqual(calls,status==='completed'?[first.id,second.id]:[first.id]);
    check.deepEqual(q.list('x').items,status==='completed'?[]:[second]);
  });

fault('disk outage during acceptance plus late timeout pauses the tail without replaying the head',()=>temporary(async root=>{
  const file=root+'/queue.json',gate=Promise.withResolvers(),calls=[];
  const q=new TurnQueue(p=>{calls.push(p.clientUserMessageId);return gate.promise},()=>{},file);
  q.started({threadId:'x',turn:{id:'a'}});
  const first=add(q,'first').items[0],tail=add(q,'tail').items[1];
  const pending=done(q);
  q.started({threadId:'x',turn:{id:'b'}});
  blockCommit(file,()=>q.accepted({threadId:'x',turnId:'b',item:{type:'userMessage',clientId:first.id}}));
  gate.reject(Error('timeout'));
  await pending;
  await done(q,'b');
  check.deepEqual(calls,[first.id]);
  check.ok(q.list('x').error);
  check.deepEqual(new TurnQueue(check.fail,()=>{},file).list('x').items,[tail]);
}));

import {QueueGuard,metadataPatch} from '../../native-records.js';
generated('unknown metadata keys cannot override settings',fc.string(),key=>{
  if(!['projectId','threadId','gitInfo'].includes(key))check.throws(()=>metadataPatch({threadId:'x',projectId:'',[key]:null}),/无效的元数据/);
});
rules('native queuing requires consent, an empty WebUI queue and a matching thread',async()=>{
  for(const [action,active,local,confirmed,matching] of matrix(['add','start','invalid'],[true,false],['busy','waiting','empty'],[true,false],[true,false])){
    let writes=0;
    const api=new QueueGuard(async m=>{
      if(m==='thread/read')return {thread:{id:matching?'t':'other',status:{type:active?'active':'idle'}}};
      writes++;return {queuedSubmission:{id:'x'},turn:{id:'y'}};
    },{list:()=>({items:local==='waiting'?[{}]:[],busy:local==='busy'})});
    const result=api.change('host/nativeQueue',{threadId:'t',action,confirmed,text:'msg',queuedSubmissionId:'i',clientId:crypto.randomUUID()});
    const allowed=confirmed&&matching&&local==='empty'&&(action==='add'||action==='start'&&!active);
    if(allowed)await result;else await check.rejects(result,!confirmed||action==='invalid'?/请确认队列操作/:
      local!=='empty'?/处理 WebUI 待发消息/:!matching?/核对会话/:/当前回合尚未结束/);
    check.equal(writes,Number(allowed));
  }
});
fault('simultaneous native and WebUI submits, then a lost receipt and an explicit retry',async()=>{
  const wait=Promise.withResolvers();let writes=0;
  const api=new QueueGuard(async m=>{
    if(m==='thread/read')return {thread:{id:'t'}};
    if(m==='thread/queue/list')return {data:[{}]};
    writes++;return wait.promise;
  },{list:()=>({items:[]}),change:check.fail});
  const p={action:'add',threadId:'t',text:'test',clientId:crypto.randomUUID(),confirmed:true};
  const first=api.change('host/nativeQueue',p);
  await check.rejects(api.change('host/queue',p),/正在更新/);
  wait.reject(Error('timeout'));await check.rejects(first,/timeout/);
  await check.rejects(api.change('host/nativeQueue',p),/尝试提交/);
  await check.rejects(api.change('host/queue',p),/原生队列/);
  check.equal(writes,1);
});

import {traverse} from '../state-graph.js';
rules('queue ownership graph: lost receipt, repeated client id and competing WebUI add',()=>traverse(
  'empty',['empty','local','native','spent','localSpent'],['native','lost','web','drain','readLoss'],async(trace,edge)=>{
    let state='empty',native=false,local=false,action,writes=0;
    const api=new QueueGuard(async method=>{
      if(action==='readLoss')throw Error('offline');
      if(method==='thread/read')return {thread:{id:'t'}};
      if(method==='thread/queue/list')return {data:native?[{}]:[]};
      writes++;native=true;
      if(action==='lost')throw Error('lost');
      return {queuedSubmission:{id:'n'}};
    },{list:()=>({items:local?[{}]:[]}),change(){local=true}});
    const p={action:'add',threadId:'t',confirmed:true,text:'ok',clientId:crypto.randomUUID()};
    for(action of trace){
      const from=state;
      if(action==='drain'){
        native=local=false;
        state=['empty','local'].includes(from)?'empty':'spent';
      }else if(action==='web'){
        const op=api.change('host/queue',p);
        if(state==='native')await check.rejects(op,/原生队列/);
        else{await op;state=['empty','local'].includes(from)?'local':'localSpent'}
      }else{
        const op=api.change('host/nativeQueue',p);
        if(action==='native'&&state==='empty')await op;else await check.rejects(op,local?/WebUI 待发消息/:action==='readLoss'?/offline/:state==='empty'?/lost/:/已尝试提交/);
        if(state==='empty'&&action!=='readLoss')state='native';
      }
      check.equal(writes,Number(!['empty','local'].includes(state)));
      check.equal(local&&native,false);check.equal(api.locks.size,0);
      edge({action,from,to:state});
    }
  }
));

import {TurnNotices} from '../../public/turn-notices.js';
const childActivity={threadId:'main',item:{type:'subAgentActivity',kind:'started',agentThreadId:'child'}};
const turnEvent=(threadId,id,status,extra)=>({threadId,turn:{id,status,...extra}});
generated('child activity, replies and duplicate completions cannot advance a queued parent',fc.array(
  fc.constantFrom('spawn','old','child','childFailed','childStopped','parent'),{minLength:1,maxLength:50}
),async ops=>{
  const notices=new TurnNotices(),sent=[];
  const q=new TurnQueue(async p=>{sent.push(p.threadId);return {turn:{id:'next'}}},()=>{});
  const main=turnEvent('main','root','inProgress');
  notices.observe('turn/started',main);
  q.started(main);
  q.change({threadId:'main',turnId:'root',action:'add',input:[{type:'text',text:'follow up'}]});
  let announced=0,finished=false;
  for(const op of [...ops,'parent']){
    if(op==='spawn')notices.observe('item/completed',childActivity);
    else{
      const status={childFailed:'failed',childStopped:'interrupted'}[op]||'completed';
      const event=op.startsWith('child')?turnEvent('child','leaf',status,{rootTurnId:'root'}):
        turnEvent('main',op==='old'?'previous':'root',status);
      const announce=notices.observe('turn/completed',event);
      if(announce)announced++;
      await q.completed({...event,cageSilentCompletion:!announce});
      if(op==='parent'&&!finished){
        finished=true;
        notices.observe('turn/started',turnEvent('main','next','inProgress'));
      }
    }
    check.equal(announced,Number(finished));
    check.deepEqual(sent,finished?['main']:[]);
    check.equal(q.list('main').items.length,Number(!finished));
  }
});
rules('side task graph: spawn, child results and root delivery in either order',()=>traverse(
  'open',['open','spawned','returned','ended','ended-spawned','ended-returned'],
  ['spawn','child','finish','reconnect'],async(trace,edge)=>{
    const notices=new TurnNotices();
    const start=()=>notices.observe('turn/started',turnEvent('main','root','inProgress'));
    start();
    let state='open',count=0;
    for(const action of trace){
      const from=state;
      const ended=state.startsWith('ended');
      if(action==='spawn'){
        notices.observe('item/started',childActivity);
        if(state==='open'||state==='ended')state=ended?'ended-spawned':'spawned';
      }else if(action==='child'){
        // The spawn notification can be lost. Native child turns retain the root id.
        check.equal(notices.observe('turn/completed',turnEvent('child','leaf','completed',{rootTurnId:'root'})),false);
        state=ended?'ended-returned':'returned';
      }else if(action==='finish'){
        count+=Number(notices.observe('turn/completed',turnEvent('main','root','completed')));
        if(!ended)state=state==='open'?'ended':'ended-'+state;
      }else{
        notices.live.clear();
        if(!ended)start();
      }
      check.equal(count,Number(state.startsWith('ended')));
      check.equal(notices.live.has('main'),!state.startsWith('ended'));
      edge({action,from,to:state});
    }
  },{pairs:true}
));
fault('child evidence is local to a worker, survives duplicate reconnects and has a bounded history',()=>{
  const a=new TurnNotices(),b=new TurnNotices();
  a.observe('item/completed',childActivity);
  b.observe('item/completed',{...childActivity,item:{...childActivity.item,sharedHistory:true}});
  const leaf=turnEvent('child','leaf','completed');
  for(let i=0;i<2;i++)a.live.clear();
  a.observe('turn/started',turnEvent('child','leaf','inProgress'));
  for(const n of [16,512,2048]){
    for(let i=0;i<n;i++){
      a.activity('main',{type:'subAgentActivity',kind:'started',agentThreadId:'agent-'+i});
      a.observe('turn/completed',turnEvent('agent-'+i,'task-'+i,'completed'));
    }
    check.ok(a.children.size<=1024&&a.ended.size<=1024);
  }
  check.equal(a.observe('turn/completed',leaf),false);
  check.equal(b.observe('turn/completed',leaf),true);
  const reloaded=new TurnNotices();
  check.equal(reloaded.observe('turn/completed',{...leaf,cageSilentCompletion:true}),false);
  check.equal(reloaded.observe('turn/completed',turnEvent('main','real','completed')),true);
});

import {composerAction,pauseAfterTurn} from '../../public/composer-action.js';

rules('composer commands and drafts take precedence over transport controls',()=>{
  const command={id:'remember',label:'Remember'};
  for(const [running,ready,draft,local] of matrix([false,true],[false,true],['','0','附件'],[undefined,command])){
    // Also exercise inconsistent snapshots. A live turn always wins over a stale pause.
    const id=local?'remember':running?(draft?'steer':'pause'):ready&&!draft?'continue':'send';
    const action=composerAction(running,draft,ready,local);
    check.equal(action.id,id);
    check.equal(action.icon,({remember:'check',pause:'pause',continue:'play'})[id]||'arrowUp');
  }
});

generated('editing the next draft never consumes a confirmed pause',fc.array(
  fc.oneof(fc.string(),fc.constantFrom('','  \n','0','😀'.repeat(8192))),{minLength:1,maxLength:20}
),drafts=>{
  const interrupted={id:'t',status:'interrupted'};
  let saved=pauseAfterTurn('t',interrupted);
  for(const text of [...drafts,'']){
    saved=pauseAfterTurn(saved,interrupted);
    check.equal(saved,'ready:t');
    check.equal(composerAction(false,text.trim(),saved).id,text.trim()?'send':'continue');
  }
});

// Start after clicking Pause. No event alone can create a new user request.
rules('composer pause graph: terminal events, a delayed start and newer work',()=>traverse(
  'requested',['requested','confirmed','cleared'],
  ['started','interrupted','failed','completed','next','unrelated','missing'],(trace,edge)=>{
    let state='requested',marker='t';
    const events={
      started:{id:'t',status:'inProgress'},next:{id:'other',status:'inProgress'},
      unrelated:{id:'previous',status:'interrupted'},missing:{status:'interrupted'}
    };
    for(const action of trace){
      const from=state;
      if(['next','completed','failed'].includes(action))state='cleared';
      if(state==='requested'&&action==='interrupted')state='confirmed';
      marker=pauseAfterTurn(marker,events[action]||{id:'t',status:action});
      check.equal(marker,{requested:'t',confirmed:'ready:t',cleared:null}[state]);
      edge({action,from,to:state});
    }
  },{pairs:true}
));

fault('stop and unrelated late receipts cannot create a continuation',()=>{
  for(const status of ['interrupted','failed','completed']){
    const event={id:'t',status};
    check.equal(pauseAfterTurn(null,event),null);
    check.equal(pauseAfterTurn('other',event),'other');
    check.equal(pauseAfterTurn('ready:other',event),'ready:other');
    check.equal(pauseAfterTurn('ready:other',event,true),null);
  }
});
