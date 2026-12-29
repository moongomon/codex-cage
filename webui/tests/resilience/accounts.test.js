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

import {prepareBridge,readingPosition,rememberSwitch,sharedGroup,sharedRows,switchTarget} from '../../public/shared-switch.js';
import {storage} from './support.js';

const sharedPair=[{id:'east',shared:true},{id:'west',shared:true}];
rules('only a live, unchanged workspace and two distinct shared members may reuse a page',()=>{
  const current=sharedPair[0],group=sharedGroup(sharedPair);
  const directory={current,group,revision:'v1',authScope:'session'};
  for(const [source,target,revision,authenticated,cacheScope,multiAccount,id] of matrix(
    [true,false,undefined],[true,false,undefined],['v1','v2','unavailable',null],[true,false],
    ['session','replacement'],[true,false],['west','east','missing'])){
    const profiles=[{id:'west',shared:target},{id:'east',shared:source}];
    const allowed=source===true&&target===true&&revision==='v1'&&authenticated&&
      cacheScope==='session'&&multiAccount&&id==='west';
    const auth={authenticated,cacheScope,multiAccount,passwordRequired:true};
    check.equal(switchTarget(directory,id,profiles,revision,auth),allowed?profiles[0]:undefined);
  }
  const auth={multiAccount:true,authenticated:true,cacheScope:'session'};
  check.equal(switchTarget(directory,'west',[...sharedPair,{id:'other',shared:true}],'v1',auth),undefined);
  for(const revision of ['unavailable',null,'']){
    check.equal(switchTarget({...directory,revision},'west',sharedPair,revision,auth),undefined);
  }
  check.equal(switchTarget(directory,'west',sharedPair,'v1',{...auth,authenticated:false}),undefined);
});

generated('shared sidebar preserves order without carrying private rows, tools or native receipts',
  fc.array(fc.record({cageShared:fc.boolean(),cageOwner:fc.constantFrom('east','west','unknown'),
    cwd:fc.constantFrom('/workspace','/home/dev/test','/workspace/../private','/workspace2','/tmp'),
    ephemeral:fc.boolean(),name:fc.string()}),{maxLength:200}),rows=>{
    const input=rows.map((row,i)=>({...row,id:String(i),turns:[{secret:i}],readState:{firstUnread:i},
      gitInfo:{branch:'main',private:true},canAcceptDirectInput:true}));
    const expected=input.filter(row=>row.cageShared&&!row.ephemeral&&row.cageOwner!=='unknown'&&
      ['/workspace','/home/dev/test'].includes(row.cwd)).map(row=>[row.id,row.name]);
    const projected=sharedRows(input,sharedPair);
    check.deepEqual(projected.map(row=>[row.id,row.name]),expected);
    check.deepEqual(sharedRows(projected,sharedPair),projected);
    for(const row of projected){
      check.deepEqual(row.gitInfo,{branch:'main'});
      for(const field of ['turns','readState','canAcceptDirectInput'])check.ok(!Object.hasOwn(row,field));
    }
  });

rules('shared switch graph: write failures roll back, retries and reloads preserve the committed account',()=>traverse(
  'east',['east','west'],['switch','tab','last','history','reload'],(trace,edge)=>{
    const tab=storage(),local=storage();
    let state='east',url='east';
    tab.setItem('cage:tab',state);local.setItem('cage:last',state);
    for(const action of trace){
      const from=state,next=from==='east'?'west':'east';
      const fail=()=>{throw Error('out of storage')};
      const write=(store,stage)=>action===stage?{...store,setItem:fail}:store;
      const save=()=>rememberSwitch(next,next,write(tab,'tab'),write(local,'last'),
        {pushState:action==='history'?fail:(_,__,href)=>{url=href}});
      if(action==='switch'){save();state=next}
      else if(action!=='reload')check.throws(save,/out of storage/);
      check.equal(tab.getItem('cage:tab'),state);
      check.equal(local.getItem('cage:last'),state);
      check.equal(url,state);
      edge({from,action,to:state});
    }
  },{pairs:true}
));

fault('shared switch cancellation never opens a transport or leaves partially initialized preferences',async()=>{
  await check.rejects(prepareBridge('east',AbortSignal.abort(),1),/unavailable/);
  const tab=storage(),local=storage();
  check.throws(()=>rememberSwitch('west','destination',tab,local,{pushState(){throw Error('denied')}}),/denied/);
  check.equal(tab.getItem('cage:tab'),null);
  check.equal(local.getItem('cage:last'),null);
});

generated('a switch chain keeps the visible writer turn through native and shared views',
  fc.array(fc.constantFrom('east','west','north'),{minLength:1,maxLength:40}),path=>{
    const view={owner:'east',windowStart:1,top:148,bottom:false};
    let from='east',pending;
    for(const to of path){
      if(to===from)continue;
      const thread=pending?{}:{turns:[{id:'a'},{id:'b'},{id:'c'}]};
      pending=readingPosition(view,thread,from,to,pending);
      check.equal(pending.firstTurn,to==='east'?'b':'shared-b');
      check.equal(pending.writerFrom,to==='east'?undefined:'shared-b');
      check.equal(pending.visibleTurns,2);
      check.equal(pending.top,148);
      from=to;
    }
  });

fault('discarding a ready switch opens no fallback, a failed socket can retry via events or cancel',async()=>{
  for(const action of ['discard','fallback','cancel','offline']){
    const opened=[],controller=new AbortController();
    class Channel{
      constructor(path){this.path=path;opened.push(this)}
      close(){this.closed=true;this.onclose?.()}
      ready(){this.onmessage?.({data:JSON.stringify({type:'bridge/status',status:'connected'})})}
    }
    const pending=prepareBridge('west',controller.signal,5000,{
      location:{protocol:'https:',host:'example.test'},WebSocket:Channel,EventSource:Channel
    });
    const [socket]=opened;
    check.equal(socket.path,'wss://example.test/_profiles/west/ws');
    if(action==='discard'){
      socket.ready();
      const {source}=await pending;
      source.close();
      check.equal(opened.length,1);
    }else{
      socket.onerror();
      const events=opened[1];
      check.equal(events.path,'/_profiles/west/api/events');
      if(action==='fallback'){
        events.ready();
        const {transport,source}=await pending;
        check.equal(transport,'sse');
        check.equal(source,events);
        source.close();
      }else{
        if(action==='cancel')controller.abort();
        else events.onerror();
        await check.rejects(pending,/unavailable/);
      }
      check.equal(opened.length,2);
    }
    check.ok(opened.every(channel=>channel.closed));
  }
});
