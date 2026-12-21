import {roomModels,supportsMember} from '../../plugins/rooms/models.js';
import {Database} from 'bun:sqlite';
import {RoomRoutes} from '../../plugins/rooms/routing.js';
import {test} from 'bun:test';
import {randomUUID} from 'node:crypto';
import {check,fc,fault,generated,rules,temporary} from './support.js';
import {traverse} from '../state-graph.js';
import {Conversations} from '../../shared-conversations.js';
import {RoomsHost} from '../../plugins/rooms/host.js';
import {claim,createRoom,change,finish} from '../../plugins/rooms/workflow.js';

const phases=['plan','develop','test','verify'];
const data={title:'Fixture',goal:'A new feature',project:'/workspace/project'};
const report=(decision='pass')=>({decision,text:'Report',base:'a'.repeat(40),commands:[{command:'check',exit:0}]});
const wait=()=>new Promise(resolve=>setImmediate(resolve));
const host=(home,options={})=>new RoomsHost({home,codexHome:home,browseRoots:[home],manual:true,runner:()=>report(),...options});
const base={id:'cage.rooms',apiVersion:1};
function request(h,operation,input={},owner='local',requestId=randomUUID()){
  const read=['list','room'].includes(operation);
  return h.rpc({...base,operation,input,expectedRevision:'1',expectedGeneration:h.snapshot(owner).entry.generation,
    ...read?{action:'read'}:{action:'run',requestId,confirmed:true}},owner).output;
}
const read=(h,id,owner)=>request(h,'room',{id},owner);
function edit(h,id,op,input={}){
  return request(h,op,{id,version:read(h,id).version,...input});
}
function fresh(extra={}){
  return createRoom({...data,...extra},['local'],'local');
}

rules('only archived records can be removed, only exhausted budgets can grow',()=>temporary(async dir=>{
  const h=host(dir),room=request(h,'create',data),other=request(h,'create',data);
  check.throws(()=>edit(h,room.id,'remove'));
  check.throws(()=>edit(h,room.id,'extend'));
  edit(h,room.id,'archive');
  const row=read(h,room.id),requestId=randomUUID();
  const remove=()=>request(h,'remove',{id:row.id,version:row.version},'local',requestId);
  check.deepEqual(remove(),remove());
  check.throws(()=>read(h,room.id));
  check.deepEqual(request(h,'list').rooms.map(r=>r.id),[other.id]);
  for(const budget of [4,39,40]){
    const exhausted=fresh({budget});exhausted.attempts=budget;
    const extend=()=>change(exhausted,'extend',{id:exhausted.id,version:0});
    if(budget===40)check.throws(extend);else extend();
    check.equal(exhausted.budget,Math.min(budget+4,40));
    check.equal(exhausted.attempts,budget);check.equal(exhausted.status,'paused');
  }
  h.close();
}));

rules('input validation, role grants, budget boundaries and modes',()=>{
  for(const invalid of [{title:' '},{goal:'\0'},{project:''},{mode:'unchecked'},{budget:3},{budget:41},{budget:4.5},
    {owner:'foreign'},{members:{agent:{}}},{members:{plan:{account:'foreign'}}},{members:{test:{model:'--config'}}},
    {members:{develop:{sandbox:'full'}}},...['--bad','a b','x'.repeat(65),{},42].map(effort=>({members:{verify:{effort}}}))])check.throws(()=>fresh(invalid));
  for(const mode of ['auto','approval','discussion'])for(const budget of [4,40]){
    const r=fresh({mode,budget});change(r,'start',{id:r.id,version:0});claim(r,0);
    finish(r,r.run.token,report());check.equal(r.status,mode==='auto'?'queued':'paused');
  }
});

fault('two writers, lost acknowledgment, failed commit, delayed dispatch, lease expiry and two restarts',()=>temporary(async dir=>{
  let now=0;
  const seen=[],options={clock:()=>now,runner:job=>{seen.push(job.run.token);return report()}};
  const a=host(dir,options),b=host(dir,options),key=randomUUID();
  a.db.exec("CREATE TRIGGER abort_write BEFORE INSERT ON receipts BEGIN SELECT RAISE(ABORT,'fixture'); END");
  check.throws(()=>request(a,'create',data,'local',key));
  check.deepEqual(request(b,'list').rooms,[]);
  a.db.exec('DROP TRIGGER abort_write');
  const row=request(a,'create',data,'local',key);
  check.deepEqual(request(b,'create',data,'local',key),row);
  check.equal(b.rpc({...base,action:'receipt',requestId:key}).receipt.roomId,row.id);
  check.throws(()=>request(b,'create',{...data,title:'Changed'},'local',key));
  request(a,'start',row);
  check.throws(()=>request(b,'start',row),{code:'plugin_stale'});
  let pending;
  const launch=a.launch.bind(a);
  a.launch=task=>{pending=task};
  a.tick();b.tick();
  now+=46000;
  edit(b,row.id,'message',{text:'late note'});
  b.tick();
  check.equal(read(b,row.id).status,'unknown');
  edit(b,row.id,'retry');b.tick();await wait();
  await launch(pending);a.close();b.close();
  check.equal(seen.length,1);
  for(let i=0;i<2;i++){
    const c=host(dir,options),room=read(c,row.id);
    check.equal(room.stage,'develop');check.equal(room.history[0].text,'late note');
    check.equal(room.results.plan,seen[0]);c.close();
  }
}));

fault('expired callback and damaged queue rows cannot certify or starve other work',()=>temporary(async dir=>{
  let time=0,complete;
  const h=host(dir,{clock:()=>time,runner:()=>new Promise(resolve=>complete=resolve)});
  const a=request(h,'create',data);
  request(h,'start',a);h.tick();time=50000;complete(report());await wait();
  check.equal(read(h,a.id).status,'unknown');
  for(const corrupt of ['{','{}','{"status":"running"}']){
    const bad=request(h,'create',data);
    h.db.query("UPDATE rooms SET state='queued',data=? WHERE id=?").run(corrupt,bad.id);
  }
  const other=request(h,'create',data);request(h,'start',other);
  h.tick();complete(report());await wait();
  check.equal(read(h,other.id).stage,'develop');
  check(request(h,'list').rooms.some(r=>r.id===other.id));
  h.close();
}));

fault('a withdrawn account route cannot use the replacement room and a private account cannot be assigned',()=>temporary(async dir=>{
  const a={id:'one',name:'One',secret:'a',shared:true},b={...a,id:'two'},profiles=new Map([[a.id,a],[b.id,b]]);
  const h=host(dir,{hub:profiles});
  const conv=new Conversations(profiles,()=>{throw Error('unexpected forwarding')},dir+'/conversations.sqlite');
  conv.gatewayPlugins={live:new Map([[base.id,{instance:h}]])};
  const row=request(h,'create',data,a.id);
  check.throws(()=>read(h,row.id,b.id));
  const current={...a,secret:'new'};
  profiles.set(a.id,current);
  const replacement=request(h,'create',data,a.id);
  check.throws(()=>read(h,row.id,a.id));
  for(const profile of [a,current]){
    const result=await conv.dispatch(profile,{id:1,method:'host/cagePlugins',params:{...base,action:'get'}});
    check.equal(result.type,profile===a?'rpc/error':'rpc/result');
  }
  b.shared=false;
  check.throws(()=>request(h,'create',{...data,members:{develop:{account:b.id}}},a.id));
  check.deepEqual(read(h,replacement.id,a.id).history,[]);
  conv.db.close();h.close();
}));

generated('discussion retries stay within budget, never approve work or leave an exhausted queue',
  fc.tuple(fc.integer({min:4,max:40}),fc.array(fc.boolean(),{minLength:4,maxLength:55})),([budget,choices])=>{
    const r=fresh({budget});
    for(const success of choices){
      const args={id:r.id,version:r.version};
      if(r.attempts>=budget)break;
      if(r.status==='paused')change(r,'message',{...args,target:r.attempts+4<=budget?'all':'plan',text:'Question'});
      else if(r.status==='blocked')change(r,'retry',args);
      claim(r,1);finish(r,r.run.token,success?report():{error:'execution'});
      check.deepEqual(r.results,{});check.equal(r.stage,'plan');check(r.attempts<=budget);
      check(r.status!=='queued'||r.attempts<budget);
    }
  });

// Independent lifecycle graph. Discussion queues and exhausted budgets have
// their own properties above. This graph models automatic project handoff.
const ruleset={
  paused:{start:'queued',archive:'archived',revise:'reset',note:'paused'},
  queued:{pause:'paused',stop:'paused',note:'queued',claim:'running'},
  running:{stop:'stopping',pause:'pausing',note:'running',pass:'next',blocked:'blocked',rework:'fix',lost:'unknown'},
  pausing:{stop:'stopping',pass:'next',blocked:'blocked',rework:'fix',lost:'unknown'},
  stopping:{pass:'unknown',blocked:'unknown',rework:'unknown',lost:'unknown'},
  blocked:{retry:'queued',archive:'archived',revise:'reset',note:'blocked'},
  unknown:{retry:'queued',archive:'archived',revise:'reset'},
  review:{accept:'accepted',archive:'archived',revise:'reset',note:'review'},
  accepted:{archive:'archived',revise:'reset'},archived:{restore:'restore',remove:'removed'},removed:{}
};
test('graph: 49 room states, 882 edges and 15876 adjacent pairs',async()=>{
  const states=[];
  for(let i=0;i<=4;i++){
    states.push('removed'+i);
    for(const s of i===4?['review','accepted']:['paused','queued','running','pausing','stopping','blocked','unknown']){
      states.push(s+i);
      if(ruleset[s].archive)states.push('archived'+s+i);
    }
  }
  const ops=['start','stop','pause','revise','accept','retry','archive','restore','note','claim','pass','blocked','rework','lost','late','invalid','remove','extend'];
  check.equal(states.length,49);check.equal(ops.length,18);
  await traverse('paused0',states,ops,(trace,step)=>{
    let r=fresh({budget:40});
    for(const action of trace){
      const index=Object.keys(r.results).length,s=r.status;
      const from=s+(r.beforeArchive??'')+index,transition=ruleset[s][action];
      let to=transition?transition+index:from;
      if(transition==='reset')to='paused0';
      if(transition==='archived')to='archived'+from;
      if(transition==='restore')to=r.beforeArchive+index;
      if(transition==='next')to=index===3?'review4':(s==='pausing'?'paused':'queued')+(index+1);
      if(transition==='fix')to=(s==='pausing'?'paused':'queued')+(index>=2?1:0);
      const copy=structuredClone(r);
      const run=()=>{
        if(action==='claim')claim(copy,0);
        else if(['pass','blocked','rework','lost','late'].includes(action))
          finish(copy,action==='late'?'stale':copy.run?.token,action==='lost'?{error:'unknown'}:report(action));
        else change(copy,action==='note'?'message':action,{id:r.id,version:0,...(['note','revise'].includes(action)?{text:'note'}:{})});
      };
      if(transition){run();r=copy}else check.throws(run,e=>['plugin_stale','plugin_busy','plugin_invalid'].includes(e.code));
      check.equal(r.status+(r.beforeArchive??'')+Object.keys(r.results).length,to);
      check.deepEqual(Object.keys(r.results),phases.slice(0,Number(to.at(-1))));
      step({action,from,to});
    }
  },{pairs:true});
},30000);

function featureRoom(account='local',owner='local'){
  return {...data,budget:4,parallelism:2,
    members:{backend:{name:'Server',account:owner},frontend:{name:'Client',account},audit:{name:'Review'}},
    tasks:[
      {id:'api',title:'API',member:'backend',access:'write'},
      {id:'ui',title:'UI',member:'frontend',access:'write'},
      {id:'check',title:'Joint review',member:'audit',dependsOn:['api','ui'],evidence:true}
    ]};
}
function controlledWorkers(){
  const calls=[];
  const runner=(job,signal)=>new Promise(resolve=>{
    const {run,parts}=job;
    const artifact=run.integrate||job.spec?.access==='write'
      ?{token:run.token,base:report().base,sha:'a'.repeat(64),inputs:parts.map(p=>p.token)}:undefined;
    calls.push({job,signal,token:run.token,reply:async()=>{
      resolve({...report(),text:run.task??'Integration',artifact});
      await wait();
    }});
  });
  return {calls,runner};
}

fault('a damaged active room cannot prevent another owner from dispatching after lease expiry',()=>temporary(async dir=>{
  const {calls,runner}=controlledWorkers();
  let time=0;
  const hub=new Map(['one','two'].map(id=>[id,{id,name:id,shared:true,secret:id}]));
  const h=host(dir,{hub,clock:()=>time,runner});
  try{
    const damaged=request(h,'create',featureRoom('one','one'),'one');
    request(h,'start',damaged,'one');h.tick();
    check.equal(calls.length,2);
    h.db.query("UPDATE rooms SET data=json_remove(data,'$.results') WHERE id=?").run(damaged.id);
    time+=46000;
    const other=request(h,'create',featureRoom('two','two'),'two');
    request(h,'start',other,'two');h.tick();
    check.equal(calls.length,4);
    check.deepEqual(calls.slice(2).map(c=>c.job.member.account),['two','two']);
    await calls[3].reply();await calls[2].reply();
    const room=read(h,other.id,'two');
    check.deepEqual(room.results,{api:calls[2].token,ui:calls[3].token});
    check.equal(room.stage,'check');
    check.throws(()=>read(h,room.id,'one'),{code:'plugin_forbidden'});
  }finally{h.close()}
}));

fault('partial parallel commit survives failed recovery and restart, retry dispatches only the missing feature',()=>temporary(async dir=>{
  const {calls,runner}=controlledWorkers();
  let time=0;
  const open=()=>host(dir,{clock:()=>time,runner});
  let h=open();
  const failWrites=()=>h.db.exec("CREATE TRIGGER reject_room BEFORE INSERT ON rooms BEGIN SELECT RAISE(ABORT,'fixture'); END");
  const allowWrites=()=>h.db.exec('DROP TRIGGER reject_room');
  try{
    const row=request(h,'create',featureRoom()),room=()=>read(h,row.id);
    request(h,'start',row);
    const queued=room();
    failWrites();h.tick();
    check.equal(calls.length,0);check.deepEqual(room(),queued);
    allowWrites();h.tick();
    check.deepEqual(calls.map(c=>c.job.run.task),['api','ui']);
    await calls[1].reply();
    const partial=room();
    check.deepEqual(partial.results,{ui:calls[1].token});
    check.equal(partial.status,'running');
    failWrites();await calls[0].reply();
    check.deepEqual(room(),partial);
    h.close();h=open();
    time+=46000;h.tick();
    check.deepEqual(room(),partial);
    allowWrites();h.close();h=open();h.tick();h.tick();
    const lost=room();
    check.equal(lost.status,'unknown');check.equal(lost.attempts,2);
    check.deepEqual(lost.results,partial.results);
    check.deepEqual(lost.history.map(e=>[e.token,e.error]),[[calls[1].token,undefined],[calls[0].token,'unknown']]);
    check.equal(calls.length,2);
    const key=randomUUID(),retry={id:row.id,version:lost.version};
    const ack=request(h,'retry',retry,'local',key);
    h.close();h=open();
    check.deepEqual(request(h,'retry',retry,'local',key),ack);
    h.tick();h.tick();
    check.equal(calls.length,3);check.equal(calls[2].job.run.task,'api');
    check.notEqual(calls[2].token,calls[0].token);
    await calls[2].reply();h.tick();
    const inputs=[calls[2].token,calls[1].token];
    check.equal(calls[3].job.run.task,'check');
    check.deepEqual(calls[3].job.parts.map(p=>p.token),inputs);
    await calls[3].reply();h.tick();
    check.equal(calls[4].job.run.integrate,true);
    check.deepEqual(calls[4].job.parts.map(p=>p.token),inputs);
    await calls[4].reply();h.close();h=open();h.tick();
    const done=room();
    check.equal(done.status,'review');check.equal(done.attempts,4);
    check.equal(done.combined,calls[4].token);
    check.deepEqual(done.results,{api:calls[2].token,ui:calls[1].token,check:calls[3].token});
    check.deepEqual(done.tasks,queued.tasks);check.deepEqual(done.members,queued.members);
    check.equal(calls.length,5);
  }finally{h.close()}
}));

fault('worker replacement invalidates an outstanding reply and cannot inherit room receipts or old context',()=>temporary(async dir=>{
  const {calls,runner}=controlledWorkers();
  const hub=new Map(['owner','peer'].map(id=>[id,{id,name:id,shared:true,secret:randomUUID()}]));
  const open=()=>host(dir,{hub,runner});
  let h=open();
  const key=randomUUID(),receipt=(owner,requestId)=>h.rpc({...base,action:'receipt',requestId},owner).receipt;
  try{
    const row=request(h,'create',featureRoom('peer','owner'),'owner',key);
    const room=()=>read(h,row.id,'owner');
    check.deepEqual(receipt('peer',key),{requestId:key,outcome:'unknown'});
    const other=request(h,'create',data,'peer',key),untouched=read(h,other.id,'peer');
    check.notEqual(row.id,other.id);
    check.equal(receipt('owner',key).roomId,row.id);
    check.equal(receipt('peer',key).roomId,other.id);
    request(h,'start',row,'owner');h.tick();
    check.deepEqual(calls.map(c=>c.job.member.account),['owner','peer']);
    const original=hub.get('peer');
    hub.set('peer',{...original,secret:randomUUID()});
    await calls[1].reply();await calls[0].reply();
    h.close();h=open();h.tick();
    const lost=room();
    check.equal(lost.status,'unknown');
    check.deepEqual(lost.results,{api:calls[0].token});
    check.equal(lost.history.find(e=>e.token===calls[1].token).error,'unknown');
    check.equal(calls.length,2);
    check.deepEqual(request(h,'list',{},'peer').rooms,[]);
    check.deepEqual(receipt('peer',key),{requestId:key,outcome:'unknown'});
    const update={id:row.id,version:lost.version,executionAccess:'sandbox',budget:4,members:{frontend:{name:'Successor',account:'peer'}},
      tasks:[{id:'ui',member:'frontend',title:'Review only'}]};
    check.throws(()=>request(h,'configure',update,'peer'),{code:'plugin_forbidden'});
    const editKey=randomUUID(),configure=()=>request(h,'configure',update,'owner',editKey);
    h.db.exec("CREATE TRIGGER no_receipt BEFORE INSERT ON receipts BEGIN SELECT RAISE(ABORT,'fixture'); END");
    check.throws(configure);check.deepEqual(room(),lost);
    check.equal(receipt('owner',editKey).outcome,'unknown');
    h.db.exec('DROP TRIGGER no_receipt');
    const changed=configure();
    h.close();h=open();
    check.deepEqual(configure(),changed);
    check.equal(room().cycle,lost.cycle+1);check.equal(room().attempts,lost.attempts);
    check.equal(room().history.find(e=>e.token===calls[1].token).author,'Client');
    check.equal(room().history.filter(e=>e.configured).length,1);
    request(h,'start',changed,'owner');h.tick();
    check.equal(calls.length,3);
    const {job}=calls[2];
    check.equal(job.member.name,'Successor');
    check.equal(job.executionAccess,'sandbox');
    check.equal(room().executionAccess,'sandbox');
    check.deepEqual(job.recent,[]);check.deepEqual(job.delivered,{});check.deepEqual(job.parts,[]);
    await calls[2].reply();
    check.equal(room().status,'review');check.deepEqual(room().results,{ui:calls[2].token});
    hub.set('peer',original);
    check.deepEqual(read(h,other.id,'peer'),untouched);
    check.throws(()=>read(h,row.id,'peer'),{code:'plugin_forbidden'});
  }finally{h.close()}
}));

fault('pause drains both features, stop fences the unfinished reply even after another writer retries',()=>temporary(async dir=>{
  let time=0;
  const {calls,runner}=controlledWorkers(),options={clock:()=>time,runner};
  const first=host(dir,options),second=host(dir,options);
  try{
    const pause=request(first,'create',featureRoom()),stop=request(second,'create',featureRoom());
    request(first,'start',pause);first.tick();
    request(second,'start',stop);second.tick();
    check.equal(calls.length,4);
    edit(second,pause.id,'pause');
    await calls[3].reply();
    edit(first,stop.id,'stop');
    first.tick();second.tick();
    check.deepEqual(calls.map(c=>c.signal.aborted),[false,false,true,false]);
    await calls[1].reply();await calls[0].reply();
    const drained=read(second,pause.id);
    check.equal(drained.status,'paused');check.equal(drained.stage,'check');
    check.deepEqual(drained.results,{api:calls[0].token,ui:calls[1].token});
    time+=46000;first.tick();second.tick();
    const interrupted=read(first,stop.id);
    check.equal(interrupted.status,'unknown');
    check.deepEqual(interrupted.results,{ui:calls[3].token});
    check.equal(calls.length,4);
    edit(first,stop.id,'retry');first.tick();
    const retrying=read(second,stop.id);
    check.equal(calls.length,5);check.equal(calls[4].job.run.task,'api');
    await calls[2].reply();
    check.deepEqual(read(first,stop.id),retrying);
    await calls[4].reply();
    check.deepEqual(read(second,stop.id).results,{api:calls[4].token,ui:calls[3].token});
    check.deepEqual(read(second,pause.id),drained);
    check.equal(read(first,stop.id).attempts,3);
  }finally{first.close();second.close()}
}));

fault('a pre-graph lease upgrades on recovery without replaying work or dropping the prior development patch',()=>temporary(async dir=>{
  const {calls,runner}=controlledWorkers();
  let time=0;
  const open=()=>host(dir,{clock:()=>time,runner});
  let h=open();
  try{
    const key=randomUUID(),row=request(h,'create',data,'local',key),room=()=>read(h,row.id);
    const plan=randomUUID(),previous=randomUUID(),lost=randomUUID();
    // A four-role record from before task IDs and parallel runs. The tester
    // requested changes, then the coordinator disappeared during development.
    const old={...data,id:row.id,version:9,mode:'auto',status:'running',stage:'develop',
      members:Object.fromEntries(phases.map(role=>[role,{account:'local',name:role,model:'',effort:'',instructions:''}])),
      bindings:Object.fromEntries(phases.map(role=>[role,'local'])),
      base:report().base,budget:8,attempts:4,cycle:2,results:{plan},previous,pending:[],
      history:[
        {...report(),token:plan,role:'plan',text:'Approved plan'},
        {...report(),token:previous,role:'develop',artifact:{token:previous,base:report().base,sha:'b'.repeat(64)}},
        {...report('rework'),token:randomUUID(),role:'test'}
      ],run:{role:'develop',token:lost,started:0,discussion:false}};
    h.db.query("UPDATE rooms SET state='running',expires=45000,data=? WHERE id=?").run(JSON.stringify(old),row.id);
    for(const now of [100,44999]){
      time=now;h.close();h=open();h.tick();
      check.deepEqual(request(h,'create',data,'local',key),row);
      const active=room();
      check.equal(active.status,'running');check.equal(active.run.token,lost);
      check.equal(active.run.task,'develop');check.equal(active.parallelism,1);
      check.deepEqual(active.tasks.map(t=>t.id),phases);
      check.deepEqual(active.history.map(e=>e.task),['plan','develop','test']);
      check.equal(h.db.query('SELECT data FROM rooms WHERE id=?').get(row.id).data,JSON.stringify(old));
      check.equal(calls.length,0);
    }
    time=45000;h.tick();h.close();h=open();h.tick();
    const expired=room();
    check.equal(expired.status,'unknown');check.equal(expired.attempts,4);
    check.equal(expired.history.length,4);check.equal(expired.history.at(-1).token,lost);
    check.equal(expired.history.at(-1).error,'unknown');
    check.deepEqual(expired.results,{plan});check.equal(calls.length,0);
    edit(h,row.id,'retry');h.tick();
    check.equal(calls.length,1);
    const {job}=calls[0];
    check.equal(job.run.task,'develop');check.notEqual(job.run.token,lost);
    check.equal(job.previous.token,previous);check.equal(job.delivered.plan.text,'Approved plan');
    await calls[0].reply();h.close();h=open();
    const next=room();
    check.equal(next.stage,'test');check.equal(next.attempts,5);check.equal(next.base,old.base);
    check.deepEqual(next.results,{plan,develop:calls[0].token});
    check.equal(next.history.length,5);
    h.tick();check.equal(calls.length,2);
    check.equal(calls[1].job.run.task,'test');
    check.deepEqual(calls[1].job.parts.map(p=>p.token),[calls[0].token]);
  }finally{h.close()}
}));

fault('regular scheduler ticks cannot renew cancelled workers forever when stop replies are lost',()=>temporary(async dir=>{
  const {calls,runner}=controlledWorkers();
  let time=0;
  const h=host(dir,{clock:()=>time,runner});
  try{
    const stopped=[request(h,'create',featureRoom()),request(h,'create',featureRoom())];
    for(const row of stopped)request(h,'start',row);
    h.tick();
    check.equal(calls.length,4);
    for(const row of stopped)edit(h,row.id,'stop');
    h.tick();
    check(calls.every(c=>c.signal.aborted));
    // Poll through the renewal threshold. A single jump past expiry would
    // hide a coordinator that keeps extending leases after cancellation.
    for(let i=0;i<31;i++){time+=1500;h.tick()}
    const expired=stopped.map(row=>read(h,row.id));
    for(const room of expired){
      check.equal(room.status,'unknown');check.deepEqual(room.results,{});
      check.equal(room.attempts,2);check.equal(room.history.length,2);
    }
    check.equal(calls.length,4);
    const fresh=request(h,'create',featureRoom());
    request(h,'start',fresh);h.tick();
    check.equal(calls.length,6);
    for(const call of calls.slice(0,4))await call.reply();
    check.deepEqual(stopped.map(row=>read(h,row.id)),expired);
    await calls[4].reply();await calls[5].reply();
    check.deepEqual(read(h,fresh.id).results,{api:calls[4].token,ui:calls[5].token});
  }finally{h.close()}
}));

fault('a returning coordinator releases old workers when its peer recovered the expired lease',()=>temporary(async dir=>{
  const {calls,runner}=controlledWorkers();
  let time=0;
  const options={clock:()=>time,runner},h=host(dir,options);
  try{
    const stale=request(h,'create',featureRoom());
    request(h,'start',stale);h.tick();
    time+=46000;
    const peer=host(dir,options);
    try{peer.tick()}finally{peer.close()}
    const expired=read(h,stale.id);
    check.equal(expired.status,'unknown');check.equal(calls.length,2);
    const next=[request(h,'create',featureRoom()),request(h,'create',featureRoom())];
    for(const row of next)request(h,'start',row);
    h.tick();
    check.equal(calls.length,6);
    check.deepEqual(calls.map(c=>c.signal.aborted),[true,true,false,false,false,false]);
    await calls[1].reply();await calls[0].reply();
    check.deepEqual(read(h,stale.id),expired);
    for(const call of calls.slice(2))await call.reply();
    for(const row of next)check.equal(read(h,row.id).stage,'check');
  }finally{h.close()}
}));

const quota=(remaining,weekly=100)=>({signedIn:true,usage:{rateLimits:{
  primary:{windowDurationMins:300,usedPercent:100-remaining},
  secondary:{windowDurationMins:10080,usedPercent:100-weekly}}}});
const directory=(...ids)=>new Map(ids.map(id=>[id,{id,name:id,secret:randomUUID(),shared:id!=='private'}]));
function enqueue(h,count=1,member={}){
  const row=request(h,'create',{...data,parallelism:4,members:{author:{name:'Writer',...member}},
    tasks:Array.from({length:count},(_,i)=>({id:'job'+i,title:'Write',member:'author'}))});
  request(h,'start',row);
  return row.id;
}
fault('parallel rooms share probes, spread repeated roles and retain their own results after restart',()=>temporary(async dir=>{
  const hub=directory('local','best','next','private','offline','sick','logout','wrong'),probes=[],jobs=[];
  const call=async(p,method)=>{
    probes.push([p.id,method]);
    if(method==='model/list')return {data:[{model:p.id==='wrong'?'other':'chosen'}]};
    if(p.id==='offline')throw Error('connection lost');
    if(p.id==='sick')return {...quota(100),health:{reason:'unhealthy'}};
    if(p.id==='logout')return {...quota(100),signedIn:false};
    return p.id==='local'?quota(100,1):quota({best:95,next:90}[p.id]??100);
  };
  let now=0;
  const open=()=>host(dir,{hub,call,clock:()=>now,runner:job=>new Promise(reply=>jobs.push({job,reply}))});
  let h=open();
  try{
    const ids=[enqueue(h,2,{model:'chosen'}),enqueue(h,2,{model:'chosen'})];
    h.tick();h.tick();await wait();
    check.deepEqual(jobs.map(j=>j.job.member.account),['best','next','local','best']);
    check.equal(probes.length,11);
    check.equal(probes.some(([id])=>id==='private'),false);
    for(const {reply} of jobs.slice().reverse())reply(report());
    await wait();h.close();h=open();
    for(const [i,id] of ids.entries()){
      const room=read(h,id);
      check.equal(room.members.author.account,'');
      check.equal(room.status,'review');
      check.deepEqual(new Set(Object.values(room.results)),new Set(jobs.slice(i*2,i*2+2).map(j=>j.job.run.token)));
      check.throws(()=>read(h,id,'best'),{code:'plugin_forbidden'});
    }
    enqueue(h,1,{model:'chosen'});h.tick();await wait();
    check.equal(jobs[4].job.member.account,'next');
    jobs[4].reply(report());await wait();
    now+=15000;
    enqueue(h,1,{model:'chosen'});h.tick();await wait();
    check.equal(jobs[5].job.member.account,'best');
    jobs[5].reply(report());await wait();
  }finally{h.close()}
}));

fault('a late quota rejection cannot cool down an account or replay an expired assignment',()=>temporary(async dir=>{
  let now=0;
  const hub=directory('local','best'),calls=[];
  const open=()=>host(dir,{hub,clock:()=>now,call:p=>quota(p.id==='best'?95:10),
    runner:job=>new Promise(reply=>calls.push({job,reply}))});
  const a=open(),b=open();
  try{
    const id=enqueue(a);a.tick();await wait();
    now=50000;b.tick();
    check.equal(read(b,id).status,'unknown');
    now+=65000;calls[0].reply({error:'limited'});await wait();
    check.equal(calls.length,1);
    const second=enqueue(b);b.tick();await wait();
    check.equal(calls[1].job.member.account,'best');
    calls[1].reply(report());await wait();
    check.equal(read(b,second).status,'review');
    check.equal(read(a,id).status,'unknown');
  }finally{a.close();b.close()}
}));

fault('only a confirmed quota rejection can switch, with fresh eligibility and bounded attempts',()=>temporary(async dir=>{
  let now=0;
  const hub=directory('local','first','second'),sent=[];
  let outcome='limited',withdraw=false;
  const h=host(dir,{hub,clock:()=>now,call:p=>quota(({local:10,first:90,second:withdraw?0:60})[p.id]),
    runner:job=>{
      sent.push(job.member.account);
      if(outcome==='disconnect')throw Error('lost response');
      if(outcome==='pass')return report();
      withdraw=true;
      return {error:outcome};
    }});
  try{
    const id=enqueue(h);h.tick();await wait();
    check.deepEqual(sent,['first','local']);
    check.equal(read(h,id).error,'quota');
    check.equal(read(h,id).attempts,1);
    outcome='disconnect';now+=60000;edit(h,id,'retry');h.tick();await wait();
    check.deepEqual(sent,['first','local','first']);
    check.equal(read(h,id).status,'unknown');
    outcome='pass';edit(h,id,'retry');h.tick();await wait();
    check.equal(read(h,id).status,'review');
    check.equal(sent.length,4);
    outcome='limited';
    const fixed=enqueue(h,1,{account:'first'});h.tick();await wait();
    check.equal(read(h,fixed).error,'limited');
    check.equal(sent.length,5);
  }finally{h.close()}
}));

function withRoutes(run){
  const db=new Database(':memory:');
  db.exec('CREATE TABLE rooms(state TEXT,expires INTEGER,data TEXT)');
  try{return run(new RoomRoutes(db),db)}finally{db.close()}
}
const ranked=scores=>scores.map((score,i)=>({score,profile:{id:String(i)},worker:String(i)}));
generated('bursts across arbitrary quota rankings distribute at most one extra request per eligible account',
  fc.array(fc.integer({min:0,max:100}),{minLength:1,maxLength:16}),scores=>withRoutes((routes,db)=>{
    const options=ranked(scores),counts=scores.map(()=>0);
    for(let i=0;i<64;i++){
      const selected=routes.choose(options,i);
      if(!scores.some(Boolean)){check.equal(selected,undefined);break}
      if(!i)check.equal(+selected.worker,scores.indexOf(Math.max(...scores)));
      check(scores[selected.worker]>0);
      counts[selected.worker]++;
      routes.touch(selected.worker,i);
      const eligible=counts.filter((_,j)=>scores[j]);
      check(Math.max(...eligible)-Math.min(...eligible)<=1);
    }
    check(db.query('SELECT count(*) n FROM room_routes').get().n<=scores.length);
  }));

test('graph: quota routing through recent use, cooldown and recovery, 12 edges and 48 pairs',async()=>{
  // Relative to a continuously available second choice, only the top
  // account changes state. Dispatching it while limited is unreachable.
  const states=['ready','recent','limited'],actions=['use','limit','burstEnd','reset'];
  await traverse('ready',states,actions,(trace,step)=>withRoutes(routes=>{
    let state='ready',now=0;
    for(const action of trace){
      const from=state;
      if(action==='use'&&state!=='limited'){routes.touch('0',now);state='recent'}
      if(action==='limit'){routes.touch('0',now,true);state='limited'}
      if(action==='burstEnd'){now+=15000;if(state==='recent')state='ready'}
      if(action==='reset'){now+=60000;state='ready'}
      check.equal(routes.choose(ranked([100,10]),now).worker,state==='ready'?'0':'1');
      check.equal(routes.choose(ranked([100,0]),now)?.worker,state==='limited'?undefined:'0');
      step({action,from,to:state});
    }
  }),{pairs:true});
});

generated('room efforts retain safe advertised identifiers in order and never borrow a different model',
  fc.array(fc.oneof(fc.constantFrom('none','max','minimal','ultra','future_v2','constructor','x'.repeat(64)),
    fc.integer({min:0,max:10000}).map(n=>'level-'+n)),{maxLength:100}),values=>{
    const supportedReasoningEfforts=[null,{},...values.map(reasoningEffort=>({reasoningEffort})),
      ...['','--bad','x'.repeat(65),false,{},'x y'].map(reasoningEffort=>({reasoningEffort}))];
    const data=[{model:'other',supportedReasoningEfforts:[{reasoningEffort:'other'}]},
      {model:'chosen',isDefault:true,supportedReasoningEfforts},{model:'chosen'}];
    const before=structuredClone(data),expected=[...new Set(values)];
    check.deepEqual(roomModels(data)[1].efforts,expected);
    for(const model of ['','chosen']){
      check.equal(supportsMember(data,{model,effort:'other'}),false);
      check.equal(supportsMember(data,{model,effort:expected[0]??''}),true);
    }
    check.deepEqual(data,before);
  });

rules('account selection checks the requested or default model before ranking quota',()=>temporary(async dir=>{
  const hub=directory('local','peer','private'),jobs=[];
  const call=async(p,method)=>method==='model/list'?{data:[
    {model:'first',supportedReasoningEfforts:[{reasoningEffort:'minimal'}]},
    {model:'chosen',isDefault:true,supportedReasoningEfforts:[{reasoningEffort:p.id==='peer'?'low':'ultra'}]}
  ]}:quota(p.id==='local'?20:95);
  let now=0;
  const h=host(dir,{hub,call,clock:()=>now,runner:job=>{jobs.push(job.member);return report()}});
  try{
    // Exercise all 45 routing combinations without timing disk flushes.
    // Separate recovery tests use the production durability settings.
    h.db.exec('PRAGMA synchronous=OFF');
    for(const account of ['','local','peer'])for(const model of ['','chosen','first'])
      for(const effort of ['','ultra','low','minimal','other']){
        now+=61000;
        const before=jobs.length,id=enqueue(h,1,{account,model,effort});
        h.tick();await wait();
        const expected=(account?[account]:['peer','local']).find(id=>
          !effort||effort===(model==='first'?'minimal':id==='peer'?'low':'ultra'));
        const room=read(h,id);
        check.equal(room.status,expected?'review':'blocked');
        check.equal(jobs.length,before+Number(!!expected));
        if(expected)check.deepEqual([jobs.at(-1).account,jobs.at(-1).model,jobs.at(-1).effort],[expected,model,effort]);
        else check.equal(room.error,'model');
        check.equal(room.members.author.account,account);
        check.equal(room.members.author.effort,effort);
      }
  }finally{h.close()}
}));

fault('room effort probe fails twice across restart, then retries exactly once with the same effort',()=>temporary(async dir=>{
  const hub=directory('local','peer','private'),jobs=[];
  let available=false;
  const open=()=>host(dir,{hub,call:async()=>{
    if(!available)throw Error('offline');
    return {data:[{model:'new',supportedReasoningEfforts:[{reasoningEffort:'future_v2'}]}]};
  },runner:job=>{jobs.push(job.member);return report()}});
  let h=open();
  try{
    const id=enqueue(h,1,{account:'peer',effort:'future_v2'});
    for(let i=0;i<2;i++){
      h.tick();await wait();
      const room=read(h,id);
      check.equal(room.status,'blocked');check.equal(room.error,'model');check.equal(jobs.length,0);
      h.close();h=open();
      check.deepEqual(read(h,id),room);
      edit(h,id,'retry');
    }
    available=true;h.tick();h.tick();await wait();
    check.equal(read(h,id).status,'review');
    check.deepEqual(jobs.map(j=>[j.account,j.effort]),[['peer','future_v2']]);
  }finally{h.close()}
}));

fault('a replaced account cannot supply a delayed room catalog or receive the pending assignment',()=>temporary(async dir=>{
  const hub=directory('local','peer','private'),gate=Promise.withResolvers(),jobs=[];
  const h=host(dir,{hub,call:()=>gate.promise,runner:job=>{jobs.push(job);return report()}});
  const models=account=>h.rpc({...base,action:'read',operation:'models',expectedRevision:'1',
    expectedGeneration:h.snapshot('local').entry.generation,input:{account}});
  try{
    check.throws(()=>models('private'),{code:'plugin_forbidden'});
    const pending=models('peer');
    const id=enqueue(h,1,{account:'peer',effort:'max'});
    h.tick();await wait();
    hub.set('peer',{...hub.get('peer'),secret:randomUUID()});
    gate.resolve({data:[{model:'a',supportedReasoningEfforts:[{reasoningEffort:'max'}]}]});
    await check.rejects(pending,{code:'plugin_stale'});await wait();
    check.equal(jobs.length,0);check.equal(read(h,id).status,'unknown');
  }finally{h.close()}
}));
