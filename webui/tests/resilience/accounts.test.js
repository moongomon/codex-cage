import {fc,check,generated,rules,fault,matrix} from './support.js';
import {accountPath,preferenceKey} from '../../public/account-routing.js';
import {profileRoute,workerRpc,readProfiles,publicProfiles} from '../../account-hub.js';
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
    await check.rejects(read(),SyntaxError);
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

import {StationAccount,projectUsage} from '../../station-account.js';
import {resetSummary} from '../../public/credit-summary.js';
generated('unknown station fields never reach the quota projection',fc.record({secret:fc.string(),used:fc.integer({min:-1000,max:1000})}),({secret,used})=>{
  const data={accountId:secret,rateLimits:{primary:{windowDurationMins:300,usedPercent:used,secret}}};
  const clean=projectUsage(data,42);
  if(used<0||used>100)check.equal(clean,null);
  else check.deepEqual(clean,{observedAt:42,windows:[{minutes:300,remainingPercent:100-used,resetsAt:null}],estimate:null,credits:null,resets:null});
});
rules('missing, zero and capped voucher counts take priority over details',()=>{
  for(const [availableCount,status,expiresAt] of matrix([null,-1,0,1,8],['available','redeeming','redeemed','unknown'],[null,0,10])){
    const value=resetSummary({availableCount,credits:[{status,expiresAt,resetType:'codexRateLimits'}]});
    if(availableCount==null||availableCount<0)check.equal(value,null);
    else check.deepEqual(value,{count:availableCount,earliestReportedExpiry:availableCount&&status==='available'&&expiresAt?expiresAt:null});
  }
});
fault('slow snapshots cannot replace a refresh or survive logout',async()=>{
  const station=new StationAccount();
  const data=usedPercent=>({rateLimits:{primary:{windowDurationMins:300,usedPercent}}});
  const old=Promise.withResolvers(),first=station.capture(()=>old.promise);
  await station.capture(async()=>data(30));
  old.resolve(data(80));await first;
  check.equal(station.usage().windows[0].remainingPercent,70);
  check.equal(station.usage(station.latest.observedAt+300000).status,'stale');
  const race=station.capture(async()=>data(50));
  station.reset();
  await check.rejects(race,/身份/);
  check.deepEqual(station.usage(),{status:'unknown'});
});
fault('cancel disconnect permits retry, overlapping starts are refused',async()=>{
  const station=new StationAccount(),hold=Promise.withResolvers();
  const first=station.start(m=>m==='account/read'?{}:hold.promise);
  await check.rejects(station.start(()=>{}),/登录操作进行中/);
  hold.resolve({type:'chatgpt',loginId:'one',authUrl:'https://example.org'});
  const {token}=await first;
  await check.rejects(station.cancel(async()=>{throw Error('disconnect')},token),/disconnect/);
  check.deepEqual(await station.cancel(async()=>({status:'notFound'}),token),{status:'notFound'});
  check.equal(station.login,null);
});
fault('history scan finishes after background refresh and cannot replace current counters',async()=>{
  const station=new StationAccount(),hold=Promise.withResolvers();
  const read=usedPercent=>async()=>({accountId:'test',rateLimits:{planType:'plus',primary:{windowDurationMins:300,usedPercent}}});
  const scan=station.capture(read(10),{summary:()=>hold.promise});
  await station.capture(read(45));
  hold.resolve({percent:9,usd:3,since:42});
  await scan;
  check.equal(station.usage().windows[0].remainingPercent,55);
  check.equal(station.usage().estimate.percent,9);
});

import {NativeRemote} from '../../native-remote.js';
generated('remote status projection excludes installation identifiers and arbitrary extra fields',fc.string(),secret=>{
  const api=new NativeRemote(()=>{});
  const msg={method:'remoteControl/status/changed',params:{status:'connected',environmentId:'fixture',installationId:secret,other:secret}};
  api.observe(msg);
  check.deepEqual(msg.params,{status:'connected',environmentId:'fixture'});
});
rules('remote control needs consent and policy; turning off remains possible under restrictions',async()=>{
  for(const [action,allowed,confirmed,status] of matrix(['enable','disable','pair'],[true,false,null],[true,false],['connected','disabled','connecting','errored'])){
    const api=new NativeRemote(async(m,p)=>{
      if(m.endsWith('status/read'))return {status,environmentId:'a'};
      if(m==='configRequirements/read')return {requirements:{allowRemoteControl:allowed}};
      if(m.endsWith('pairing/start'))return {pairingCode:'x',environmentId:'a',expiresAt:Date.now()+10000};
      check.deepEqual(p,{ephemeral:true});
      return {status:'disabled'};
    });
    const op=api.change({readyState:1},{action,confirmed,environmentId:'a'});
    if(confirmed&&(action==='disable'||allowed!==false&&(action==='enable'?['disabled','errored'].includes(status):status==='connected')))await op;
    else await check.rejects(op,confirmed?/远程操作未完成/:/请核对目标/);
  }
});
fault('reset during pairing drops the late code; duplicate mutation is refused',async()=>{
  const wait=Promise.withResolvers(),client={readyState:1};
  const api=new NativeRemote(async m=>m.endsWith('status/read')?{status:'connected',environmentId:'a'}:m.endsWith('pairing/start')?wait.promise:{});
  const pair=()=>api.change(client,{action:'pair',environmentId:'a',confirmed:true});
  const request=pair();await check.rejects(pair(),/请核对目标/);
  api.reset();
  wait.resolve({manualPairingCode:'late',environmentId:'a',expiresAt:Date.now()+10000});
  await check.rejects(request,/远程操作未完成/);check.equal(api.pairing.get(client),undefined);
});

import {enrollmentStatus} from '../../public/account-switcher.js';
generated('queued account status never includes account fields or a login link',fc.string(),text=>{
  const current={phase:'creating',operationPending:true};
  check.equal(enrollmentStatus({...current,name:text,url:text,id:text}),enrollmentStatus(current));
});
rules('queue indicator applies only to blocked operations and preserves usable links',()=>{
  for(const [phase,pending,reserved,url] of matrix(['creating','waiting','publishing','cancelling','failed'],[true,false,undefined],[true,false],[null,'https://example.invalid'])){
    const status=enrollmentStatus({phase,operationPending:pending,reserved,url});
    check.equal(status.includes('排队'),pending===true&&phase!=='failed');
    check.equal(status.includes('可继续使用'),phase==='waiting'&&pending===true&&!!url);
    if(phase==='creating'&&!pending)check.equal(status.includes('正在获取授权链接'),reserved);
  }
});
fault('reconnecting to an older controller clears a stale queue indicator',()=>{
  const job={phase:'creating',reserved:true};
  check.match(enrollmentStatus({...job,operationPending:true}),/排队/);
  check.equal(enrollmentStatus(job),'正在获取授权链接…');
  check.equal(enrollmentStatus({...job,phase:'failed',error:'failed'}),'failed');
});

import {traverse} from '../state-graph.js';
rules('station authorization graph: repeated start, lost cancellation, stale handle and restart',()=>traverse(
  false,[false,true],['start','cancel','loss','stale','reset'],async(trace,edge)=>{
    let state=false,action,starts=0,token;
    const api=new StationAccount('fixture');
    const request=async m=>{
      if(m==='account/read')return {};
      if(m.endsWith('/start')){starts++;return {type:'chatgpt',loginId:'fixture',authUrl:'https://example.invalid'}}
      if(action==='loss')throw Error('offline');
      return {status:'canceled'};
    };
    for(action of trace){
      const from=state,before=starts;
      if(action==='reset'){api.reset();state=false}
      else if(action==='start'){
        const reply=await api.start(request);
        if(state)check.equal(reply.token,token);
        token=reply.token;state=true;
      }else{
        const op=api.cancel(request,action==='stale'?'old':token);
        if(action==='loss'&&state)await check.rejects(op,/offline/);
        else if(state&&action==='cancel'){check.equal((await op).status,'canceled');state=false}
        else check.equal((await op).status,'notFound');
      }
      check.equal(!!api.login,state);check.equal(starts-before,Number(action==='start'&&!from));
      edge({action,from,to:state});
    }
  }
));
rules('remote pairing graph: failure, claim, other window, revocation and restart',()=>traverse(
  false,[false,true],['pair','claim','other','lost','close','reset'],async(trace,edge)=>{
    let state=false,key,action;
    const client={readyState:1},api=new NativeRemote(async m=>{
      if(m.endsWith('status/read'))return {status:'connected',environmentId:'env'};
      if(m.endsWith('pairing/start'))return {environmentId:'env',manualPairingCode:'fixture',expiresAt:Date.now()+60000};
      if(action==='lost')throw Error('offline');
      return {claimed:true};
    });
    for(action of trace){
      const from=state;
      if(action==='reset'||action==='close'){api[action](client);state=false}
      else{
        const op=api.change(action==='other'?{...client}:client,{action:action==='pair'?'pair':'check',environmentId:'env',confirmed:true,key});
        if(action==='pair'){key=(await op).key;state=true}
        else if(action==='claim'&&state){check.ok((await op).claimed);state=false}
        else await check.rejects(op,/远程操作未完成/);
      }
      check.equal(api.pairing.has(client),state);
      edge({from,action,to:state});
    }
  }
));

import {stationActivity} from '../../public/account-switcher.js';
generated('station time is independent of list ordering',fc.array(fc.integer({min:1,max:2000000000})),times=>{
  const rows=times.map(updatedAt=>({updatedAt}));
  check.equal(stationActivity(rows,2000000001).last,2000000001);
  check.equal(stationActivity(rows.reverse()).last,Math.max(0,...times));
});
rules('station activity handles missing dates, shared roots and status',()=>{
  for(const [type,cageRoot,updatedAt] of matrix(['active','idle',undefined],['root',null],[undefined,0,NaN,Infinity,100,200])){
    const result=stationActivity([{id:'a',cageRoot,status:{type},name:'title',updatedAt,recencyAt:150}]);
    check.equal(result.last,updatedAt===200?200:150);
    check.deepEqual(result.running,type==='active'?[{id:cageRoot||'a',title:'title'}]:[]);
  }
});

const account=(id,shared,defaultPermission)=>({id,name:id,shared,defaultPermission,host:'worker-'+id,secret:'a'.repeat(64)});
const directory=rows=>publicProfiles(readProfiles(JSON.stringify(rows)));

rules('only the exact full access default from the registry reaches shared or isolated profiles',()=>{
  for(const [shared,value] of matrix([true,false],[undefined,null,false,true,{},'default','full-access','FULL-ACCESS'])){
    const [legacy,fresh]=directory([account('legacy',shared),account('fresh',shared,value)]);
    check.deepEqual(legacy,{id:'legacy',name:'legacy',shared});
    check.deepEqual(fresh,{id:'fresh',name:'fresh',shared,...(value==='full-access'?{defaultPermission:value}:{})});
  }
});

generated('reordering mixed legacy and new accounts leaves permission defaults bound to their own IDs',
  fc.array(fc.tuple(fc.boolean(),fc.boolean()),{minLength:1,maxLength:50}),flags=>{
    const rows=flags.map(([shared,fresh],i)=>account('user-'+i,shared,fresh?'full-access':undefined));
    const actual=new Map(directory(rows.reverse()).map(p=>[p.id,p.defaultPermission]));
    flags.forEach(([,fresh],i)=>check.equal(actual.get('user-'+i),fresh?'full-access':undefined));
  });
