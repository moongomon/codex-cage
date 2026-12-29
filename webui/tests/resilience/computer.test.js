import {test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {ComputerHub} from '../../computer.js';
import {traverse} from '../state-graph.js';
import {check,fault,fc,generated,matrix,rules,temporary} from './support.js';

// Only synthetic targets. The Hub gets the same requests as from UI, workers
// and target agents. No browser, model, network or desktop access.
const image='data:image/jpeg;base64,/9j/YWJjZGVm';
const text='sample worksheet entry';
const task=owner=>({owner,threadId:'work-'+owner,turnId:'turn-'+owner});
const a=task('A'),b=task('B'),c=task('C');
const missing='0'.repeat(48);
function fixture(file=':memory:'){
  let now=1700000000000,sequence=0;
  const invalid=new Set();
  const open=()=>new ComputerHub(file,{clock:()=>now,valid:(owner,id)=>!invalid.has(owner+'/'+id)});
  let hub=open();
  const ui=(action,p={})=>hub.ui({action,...p});
  const list=()=>ui('list').devices;
  const row=d=>list().find(entry=>entry.id===d.id);
  const edit=(d,action,p={})=>ui(action,{id:d.id,revision:row(d).revision,...p});
  const agent=(d,action,p={})=>hub.agent(d.credential,{action,connection:d.connection,...p});
  const connect=d=>Object.assign(d,agent(d,'connect'));
  const pair=(name='Office',mode='control')=>{
    const d=connect(hub.agent(ui('pair').code,{action:'pair',name}));
    if(mode!=='view')edit(d,'policy',{mode});
    return d;
  };
  const prepare=(d,actor=a)=>edit(d,'prepare',{owner:actor.owner}).ticket;
  const bind=(d,actor=a,ticket=prepare(d,actor))=>hub.worker(actor.owner,{action:'bind',threadId:actor.threadId,ticket});
  const tool=(actor,kind='observe',args={},callId='call-'+(++sequence))=>hub.worker(actor.owner,{
    action:'tool',threadId:actor.threadId,turnId:actor.turnId,callId,tool:'cage_computer_'+kind,arguments:args
  });
  const poll=d=>agent(d,'poll');
  const claim=(d,p)=>agent(d,'claim',{session:p.session,generation:p.generation,job:p.job.id});
  const result=(d,p,fields={})=>agent(d,'result',{session:p.session,generation:p.generation,job:p.job.id,ok:true,...fields});
  async function observe(d,actor=a){
    const reply=tool(actor),p=poll(d);
    check.equal(p.job?.kind,'observe');
    check.equal(claim(d,p).approved,true);
    result(d,p,{image,window:'Notepad'});
    const r=await reply;
    check.equal(r.success,true);
    check.equal(r.contentItems[1].imageUrl,image);
    const {frame,mode}=JSON.parse(r.contentItems[0].text);
    check.equal(mode,row(d).mode);
    check.equal(ui('preview',{id:d.id,...actor}).image,image);
    return frame;
  }
  function close(){
    for(const {id} of list())ui('stop',{id});
    hub.db.close();
  }
  return {get hub(){return hub},ui,list,row,edit,agent,connect,pair,prepare,bind,tool,poll,claim,result,observe,
    invalidate(actor){invalid.add(actor.owner+'/'+actor.threadId)},
    advance(ms){now+=ms},
    reopen(){hub.db.close();hub=open()},
    close};
}

// A denied request must resolve without the target having to poll or approve it.
async function blocked(request){
  const r=await Promise.race([request,new Promise(resolve=>setImmediate(resolve))]);
  check.ok(r,'unauthorized request did not fail immediately');
  check.equal(r.success,false);
  check.ok(r.contentItems.every(item=>item.type==='inputText'&&!item.text.includes(text)));
}

test('shared directory survives a reopen, with credentials isolated from another instance and audit',()=>temporary(async dir=>{
  const file=dir+'/hub.sqlite',f=fixture(file),other=fixture(dir+'/other.sqlite');
  try{
    const stale=f.ui('pair').code,code=f.ui('pair').code;
    const confirm=code=>f.hub.agent(code,{action:'pair',name:'Office'});
    check.throws(()=>confirm(stale));
    check.throws(()=>other.hub.agent(code,{action:'pair',name:'Office'}));
    const d=f.connect(confirm(code)),e=f.pair('Office','view'),untouched=f.row(e);
    check.throws(()=>confirm(code));
    check.throws(()=>other.agent(d,'connect'));
    check.deepEqual(other.list(),[]);
    const original=f.row(d);
    check.equal(original.mode,'view');
    f.edit(d,'rename',{name:'   Studio 📐   '});
    check.throws(()=>f.edit(d,'policy',{revision:original.revision,mode:'control'}));
    check.equal(f.row(d).name,'Studio 📐');
    check.deepEqual(f.row(e),untouched);
    f.edit(d,'policy',{mode:'control'});
    const ticket=f.prepare(d,b);
    f.bind(d,b,ticket);
    const frame=await f.observe(d,b);
    const reply=f.tool(b,'type',{frame,text}),p=f.poll(d);
    check.deepEqual(p.job.args,{frame,text});
    f.claim(d,p);
    f.result(d,p);
    check.equal((await reply).success,true);
    const audit=JSON.stringify(f.list());
    f.reopen();
    for(const value of [code,d.credential,d.connection,ticket,frame,p.session,image,text]){
      check.ok(!audit.includes(value));
      check.ok(!readFileSync(file).includes(value));
    }
    check.deepEqual(f.list().map(({name,mode,busy,online})=>[name,mode,busy,online]),
      [['Studio 📐','control',false,false],['Office','view',false,false]]);
    check.throws(()=>f.poll(d));
    f.connect(d);
    await blocked(f.tool(b));
    f.bind(d,c);
    await f.observe(d,c);
    check.deepEqual(other.list(),[]);
  }finally{f.close();other.close()}
}));

rules('pair codes and preparation tickets expire exactly at the deadline',()=>{
  for(const delta of [-1,0,1]){
    const f=fixture();
    try{
      const {code}=f.ui('pair');
      f.advance(120000+delta);
      const pair=()=>f.hub.agent(code,{action:'pair',name:'Office'});
      if(delta<0)pair();
      check.throws(pair);
      check.equal(f.list().length,Number(delta<0));
      const d=f.pair(),ticket=f.prepare(d);
      for(let i=0;i<7;i++){f.advance(8000);f.poll(d)}
      f.advance(4000+delta);
      if(delta<0)f.bind(d,a,ticket);
      check.throws(()=>f.bind(d,a,ticket));
      check.equal(f.row(d).busy,delta<0);
    }finally{f.close()}
  }
});

fault('competing preparations cannot seize the current task or survive its release',async()=>{
  for(const [winner,loser] of [[a,b],[b,a]]){
    const f=fixture();
    try{
      const d=f.pair(),tickets=new Map([a,b].map(actor=>[actor,f.prepare(d,actor)]));
      f.bind(d,winner,tickets.get(winner));
      check.throws(()=>f.bind(d,loser,tickets.get(loser)));
      const frame=await f.observe(d,winner);
      for(const actor of [loser,{...winner,owner:loser.owner},{...winner,threadId:'fork'},{...winner,turnId:'late'}]){
        if(actor.owner!==winner.owner||actor.threadId!==winner.threadId)
          check.throws(()=>f.ui('preview',{id:d.id,...actor}));
        await blocked(f.tool(actor));
        await blocked(f.tool(actor,'type',{frame,text}));
        f.hub.worker(actor.owner,{action:'end',threadId:actor.threadId,turnId:actor.turnId});
        check.equal(f.row(d).owner,winner.owner);
        check.equal(f.poll(d).job,undefined);
      }
      f.ui('stop',{id:d.id});
      check.equal(f.poll(d).session,null);
      check.throws(()=>f.bind(d,loser,tickets.get(loser)));
      check.throws(()=>f.bind(d,winner,tickets.get(winner)));
      f.bind(d,loser);
      await f.observe(d,loser);
    }finally{f.close()}
  }
});

fault('stale worker messages after completion cannot take a fresh turn or end it',async()=>{
  const f=fixture();
  try{
    const d=f.pair();
    f.bind(d);
    await f.observe(d);
    const end=()=>f.hub.worker(a.owner,{action:'end',threadId:a.threadId,turnId:a.turnId});
    end();
    check.equal(f.poll(d).session,null);
    const next={...a,turnId:'fresh-turn'};
    f.bind(d,next);
    end();
    await blocked(f.tool(a));
    await f.observe(d,next);
  }finally{f.close()}
});

fault('a handoff cannot merge two devices into one destination task',async()=>{
  const f=fixture();
  try{
    const d=f.pair(),e=f.pair('Studio');
    f.bind(d,a);
    f.bind(e,b);
    const frame=await f.observe(e,b);
    const handle=f.hub.freeze(a.owner,a.threadId);
    f.hub.transfer(handle,b.owner,b.threadId,b.turnId);
    check.deepEqual(f.list().filter(x=>x.busy&&x.owner===b.owner).map(x=>x.id),[e.id]);
    await blocked(f.tool(a));
    const reply=f.tool(b,'type',{frame,text}),p=f.poll(e);
    check.equal(p.job.kind,'type');
    check.equal(f.poll(d).job,undefined);
    f.claim(e,p);
    f.result(e,p);
    check.equal((await reply).success,true);
  }finally{f.close()}
});

// Ticket graph for one paired, online, view-only device. A task the target
// hasn't seen yet needs no release handshake. Polling an idle device must
// never create a task. The last ticket stays in the test client's possession
// so late binds really use the old credential.
const ticketStates=['offline','idle','ready','bound','seen','stopping'];
const ticketActions=['disconnect','prepare','bind','wrongOwner','poll','stop','reconnect','invalid'];
async function tickets(trace,visit=()=>{}){
  const f=fixture();
  try{
    const d=f.pair('Desk','view');
    let state='idle',ticket=missing;
    for(const action of trace){
      const from=state;
      switch(action){
        case 'prepare':
          if(from==='idle'||from==='ready'){ticket=f.prepare(d);state='ready'}
          else check.throws(()=>f.prepare(d));
          break;
        case 'bind':
          if(from==='ready'){f.bind(d,a,ticket);state='bound'}
          else check.throws(()=>f.bind(d,a,ticket));
          break;
        case 'wrongOwner':check.throws(()=>f.bind(d,b,ticket));break;
        case 'disconnect':
          if(from==='offline')check.throws(()=>f.agent(d,'disconnect'));
          else f.agent(d,'disconnect');
          state='offline';
          break;
        case 'poll':{
          if(from==='offline'){check.throws(()=>f.poll(d));break}
          const p=f.poll(d);
          check.equal(p.job,undefined);
          if(from==='bound'||from==='seen'){
            check.ok(p.session);
            check.equal(p.owner,a.owner);
            state='seen';
          }else{
            check.equal(p.session,null);
            if(from==='stopping')state='idle';
          }
          break;
        }
        case 'stop':
          f.ui('stop',{id:d.id});
          if(from!=='offline')state=from==='seen'||from==='stopping'?'stopping':'idle';
          break;
        case 'reconnect':{
          const old={...d};
          f.connect(d);
          check.throws(()=>f.poll(old));
          check.throws(()=>f.agent(old,'disconnect'));
          state='idle';
          break;
        }
        default:check.throws(()=>f.edit(d,'invalid'));
      }
      const row=f.row(d),busy=state==='bound'||state==='seen';
      check.equal(row.online,state!=='offline');
      check.equal(row.busy,busy);
      check.equal(row.state,busy?'active':state==='stopping'?'stopping':'idle');
      check.equal(row.owner,busy?a.owner:undefined);
      check.equal(row.mode,'view');
      visit({from,action,to:state});
    }
  }finally{f.close()}
}
test('graph: computer preparation, cancellation, takeover and connection replacement, 48 edges and 384 pairs',
  ()=>traverse('idle',ticketStates,ticketActions,tickets,{pairs:true}),15000);
generated('computer tickets never grant a second writer after interleaved releases',
  fc.array(fc.constantFrom(...ticketActions),{minLength:1,maxLength:48}),trace=>tickets(trace));

fault('disconnect after claiming an input preserves uncertainty and cannot affect a later connection',async()=>{
  const f=fixture();
  try{
    const d=f.pair(),other=f.pair(),old={...d},untouched=f.row(other);
    f.bind(d);
    const frame=await f.observe(d);
    const pending=f.tool(a,'type',{frame,text}),p=f.poll(d);
    f.claim(d,p);
    f.agent(d,'disconnect');
    await blocked(pending);
    check.equal(f.row(d).online,false);
    check.equal(f.row(d).uncertain,true);
    f.connect(d);
    check.throws(()=>f.prepare(d));
    f.edit(d,'acknowledge');
    f.bind(d,b);
    check.throws(()=>f.agent(old,'disconnect'));
    check.throws(()=>f.result(old,p));
    check.equal(f.poll(d).owner,b.owner);
    check.deepEqual(f.row(other),untouched);
  }finally{f.close()}
});

// One logical task through A, B, C. + means a fresh observation. AB and BC
// are frozen with neither worker able to read or write. No fresh observation
// is possible in either state. Only the gateway can commit the saved handle.
const handoffStates=['A','A+','AB','B','B+','BC','C','C+'];
const handoffActions=['observe','write','freezeA','freezeB','commitAB','commitBC'];
async function handoffs(trace,visit=()=>{}){
  const f=fixture();
  try{
    const d=f.pair(),handles={};
    f.bind(d);
    let state='A',frame=missing;
    const session=f.poll(d).session;
    for(const action of trace){
      const from=state,actor=task(from[0]),frozen=from==='AB'||from==='BC';
      if(action==='observe'){
        if(frozen)await blocked(f.tool(actor));
        else{frame=await f.observe(d,actor);state=actor.owner+'+'}
      }else if(action==='write'){
        const reply=f.tool(actor,'type',{frame,text});
        if(!from.endsWith('+'))await blocked(reply);
        else{
          const p=f.poll(d);
          check.equal(p.job?.kind,'type');
          check.equal(f.claim(d,p).approved,true);
          f.result(d,p);
          check.equal((await reply).success,true);
          state=actor.owner;
        }
      }else if(action.startsWith('freeze')){
        const source=task(action.at(-1));
        const handle=f.hub.freeze(source.owner,source.threadId);
        if(actor.owner===source.owner){
          if(handle)handles[source.owner]=handle;
          state=actor.owner==='A'?'AB':'BC';
        }
      }else{
        const path=action.slice(-2),target=task(path[1]);
        f.hub.transfer(handles[path[0]],target.owner,target.threadId,target.turnId);
        if(from===path)state=target.owner;
      }
      const owner=task(state[0]),paused=state==='AB'||state==='BC';
      const row=f.row(d),target=f.poll(d);
      check.equal(row.owner,owner.owner);
      check.equal(row.thread,owner.threadId);
      check.equal(row.state,paused?'handoff':'active');
      check.equal(target.generation,'ABC'.indexOf(owner.owner)+1);
      check.equal(target.session,session);
      check.equal(target.job,undefined);
      for(const actor of [a,b,c]){
        const preview=()=>f.ui('preview',{id:d.id,...actor});
        if(!paused&&actor.owner===owner.owner)check.equal(preview().image,state.endsWith('+')?image:null);
        else{
          check.throws(preview);
          await blocked(f.tool(actor));
          await blocked(f.tool(actor,'type',{frame,text}));
        }
      }
      visit({from,action,to:state});
    }
  }finally{f.close()}
}
test('graph: computer handoff fences old workers, observations and duplicate commits, 48 edges and 288 pairs',
  ()=>traverse('A',handoffStates,handoffActions,handoffs,{pairs:true}),15000);

fault('a handoff cannot miss its timeout just because the periodic sweep was delayed',async()=>{
  for(const elapsed of [89999,90000,90001]){
    const f=fixture();
    try{
      const d=f.pair();
      f.bind(d);
      await f.observe(d);
      const handle=f.hub.freeze(a.owner,a.threadId);
      for(let i=0;i<10;i++){f.advance(8100);f.poll(d)}
      f.advance(elapsed-81000);
      f.hub.transfer(handle,b.owner,b.threadId,b.turnId);
      await blocked(f.tool(a));
      if(elapsed<90000)await f.observe(d,b);
      else{
        await blocked(f.tool(b));
        check.equal(f.row(d).busy,false);
        check.equal(f.poll(d).session,null);
      }
    }finally{f.close()}
  }
});

fault('a previous owner cannot reuse its old turn after a transfer',async()=>{
  const f=fixture();
  try{
    const d=f.pair();
    f.bind(d);
    await f.observe(d);
    const handle=f.hub.freeze(a.owner,a.threadId);
    f.hub.transfer(handle,b.owner,b.threadId,b.turnId);
    await f.observe(d,b);
    f.ui('stop',{id:d.id});
    check.equal(f.poll(d).session,null);
    const next={...a,turnId:'new-turn'};
    f.bind(d,next);
    await blocked(f.tool(a));
    await f.observe(d,next);
  }finally{f.close()}
});

// One input. The simulated target applies it once per successful claim.
// 'unknown' still awaits a stop receipt. 'blocked' has received that receipt
// and still needs an explicit user review. No subsequent input is reachable
// from a completed request without a new observation.
const jobStates=['queued','offered','claimed','complete','stopping','unknown','stopped','blocked'];
const jobActions=['poll','claim','result','stop','acknowledge','duplicate'];
async function jobs(trace,visit=()=>{}){
  const f=fixture();
  try{
    const d=f.pair();
    f.bind(d);
    const frame=await f.observe(d),write=()=>f.tool(a,'type',{frame,text},'one');
    let p={...f.poll(d),job:{id:missing}},state='queued',applied=0;
    const pending=write();
    for(const action of trace){
      const from=state;
      switch(action){
        case 'poll':{
          const response=f.poll(d);
          if(from==='queued'){
            p=response;
            check.deepEqual(p.job.args,{frame,text});
            state='offered';
          }else check.equal(response.job,undefined);
          if(from==='stopping')state='stopped';
          if(from==='unknown')state='blocked';
          break;
        }
        case 'claim':
          if(from==='offered'){
            check.equal(f.claim(d,p).approved,true);
            check.equal(++applied,1);
            state='claimed';
          }else check.throws(()=>f.claim(d,p));
          break;
        case 'result':
          if(from==='claimed'){
            f.result(d,p);
            check.equal((await pending).success,true);
            check.equal(applied,1);
            state='complete';
          }else check.throws(()=>f.result(d,p));
          break;
        case 'stop':
          f.ui('stop',{id:d.id});
          if(['queued','offered','claimed'].includes(from)){
            const reply=await pending;
            check.equal(reply.success,false);
            check.equal(/unknown/i.test(reply.contentItems[0].text),from==='claimed');
            state=from==='claimed'?'unknown':'stopping';
          }else if(from==='complete')state='stopping';
          break;
        case 'acknowledge':
          if(from==='blocked'){f.edit(d,'acknowledge');state='stopped'}
          else check.throws(()=>f.edit(d,'acknowledge'));
          break;
        case 'duplicate':await blocked(write());break;
      }
      const row=f.row(d),waiting=['queued','offered','claimed'].includes(state);
      check.equal(row.busy,waiting||state==='complete');
      check.equal(row.uncertain,state==='unknown'||state==='blocked');
      check.equal(row.state,waiting?'waiting':state==='complete'?'active':
        state==='unknown'||state==='stopping'?'stopping':'idle');
      if(row.uncertain){
        check.equal(row.log[0].event,'unknown');
        check.throws(()=>f.prepare(d,b));
      }
      visit({from,action,to:state});
    }
  }finally{f.close()}
}
test('graph: computer input delivery, receipt loss, release and review, 48 edges and 288 pairs',
  ()=>traverse('queued',jobStates,jobActions,jobs,{pairs:true}),15000);
generated('computer repeated, delayed and reordered acknowledgements do not repeat input',
  fc.array(fc.constantFrom(...jobActions),{minLength:1,maxLength:60}),trace=>jobs(trace));

rules('the target must match the session, generation and job at both claim and result',async()=>{
  for(const [session,generation,job] of matrix([false,true],[undefined,0,1],[false,true])){
    const f=fixture();
    try{
      const d=f.pair();
      f.bind(d);
      const pending=f.tool(a),p=f.poll(d);
      const wrong={session:session?p.session:missing,generation,job:job?p.job:{id:missing}};
      if(!session||!generation||!job)check.throws(()=>f.claim(d,wrong));
      f.claim(d,p);
      if(!session||!generation||!job)check.throws(()=>f.result(d,wrong,{image}));
      check.equal(f.ui('preview',{id:d.id,...a}).image,null);
      f.result(d,p,{image,window:'Notepad'});
      check.equal((await pending).contentItems[1].imageUrl,image);
      check.throws(()=>f.result(d,p,{image}));
    }finally{f.close()}
  }
});

rules('device policy, current frame, input shape and local decision must all permit a write',async()=>{
  for(const [mode,kind,frameState,valid,approve] of matrix(['off','view','control'],['click','type'],
      ['missing','stale','fresh','expired'],[false,true],[false,true])){
    const f=fixture();
    try{
      const d=f.pair('Desk',mode);
      if(mode==='off'){
        check.throws(()=>f.prepare(d));
        check.equal(f.poll(d).session,null);
        continue;
      }
      f.bind(d);
      const frame=frameState==='missing'?missing:await f.observe(d);
      if(frameState==='stale')await f.observe(d);
      if(frameState==='expired')for(let i=0;i<10;i++){f.advance(6000);f.poll(d)}
      const args=kind==='click'?{frame,x:0,y:valid?4095:4096}:{frame,text:valid?text:text+'\n'};
      const reply=f.tool(a,kind,args),p=f.poll(d);
      if(mode!=='control'||frameState!=='fresh'||!valid){
        check.equal(p.job,undefined);
        await blocked(reply);
        continue;
      }
      check.deepEqual(p.job.args,args);
      check.equal(f.claim(d,p).approved,true);
      if(approve)f.result(d,p);
      else f.result(d,p,{ok:false,executed:false});
      const res=await reply;
      check.equal(res.success,approve);
      check.equal(f.row(d).uncertain,false);
      check.ok(!JSON.stringify(res).includes(text));
      await blocked(f.tool(a,kind,args));
      check.equal(f.poll(d).job,undefined);
    }finally{f.close()}
  }
});

test('malformed, unsafe and unregistered tools never reach the target or consume the current observation',async()=>{
  const f=fixture();
  try{
    const d=f.pair();
    f.bind(d);
    const frame=await f.observe(d);
    for(const [tool,args] of [['clipboard',{}],['file',{}],['shell',{}],['observe',{address:'example.invalid'}],
      ['type',{frame,text,command:'save'}],['type',{frame,text:'a\u200db'}],['type',{frame,text:'x'.repeat(301)}],
      ['click',{frame,x:0.5,y:0}],['click',{frame,x:-1,y:1}],['click',{frame,x:0,y:NaN}]]){
      await blocked(f.tool(a,tool,args));
      check.equal(f.poll(d).job,undefined);
    }
    const reply=f.tool(a,'type',{frame,text:'x'.repeat(300)}),p=f.poll(d);
    f.claim(d,p);
    f.result(d,p);
    check.equal((await reply).success,true);
  }finally{f.close()}
});

fault('in-flight observation and input lose authority before delivery, after delivery and after claim',async()=>{
  const failures=['takeover','local','revoked','downgrade','connection','owner','handoff','timeout'];
  for(const [action,stage,kind] of matrix(failures,['queued','offered','claimed'],['observe','type'])){
    const f=fixture();
    try{
      const d=f.pair(),e=f.pair('Other','view');
      f.bind(d);
      const frame=await f.observe(d),{session}=f.poll(d);
      const pending=f.tool(a,kind,kind==='type'?{frame,text}:{});
      const p=stage==='queued'?null:f.poll(d);
      if(stage==='claimed')f.claim(d,p);
      switch(action){
        case 'takeover':f.ui('stop',{id:d.id});break;
        case 'local':f.agent(d,'stop',{session});break;
        case 'revoked':f.edit(d,'revoke');break;
        case 'downgrade':f.edit(d,'policy',{mode:'view'});break;
        case 'connection':f.connect(d);break;
        case 'owner':f.invalidate(a);f.hub.sweep();break;
        case 'handoff':{
          const handle=f.hub.freeze(a.owner,a.threadId);
          f.hub.transfer(handle,b.owner,b.threadId,b.turnId);
          break;
        }
        case 'timeout':f.advance(stage==='claimed'?8000:10000);f.hub.sweep();break;
      }
      const unknown=stage==='claimed'&&kind==='type';
      const response=await pending;
      check.equal(response.success,false);
      check.equal(/unknown/i.test(response.contentItems[0].text),unknown);
      check.ok(!JSON.stringify(response).includes(image));
      check.throws(()=>f.ui('preview',{id:d.id,...a}));
      if(p){
        check.throws(()=>f.claim(d,p));
        check.throws(()=>f.result(d,p,{image}));
      }
      await blocked(f.tool(a));
      await blocked(f.tool(b));
      check.equal(f.row(e).name,'Other');
      check.equal(f.row(e).busy,false);
      if(action==='revoked'){
        check.throws(()=>f.connect(d));
        check.equal(f.row(d),undefined);
        continue;
      }
      f.connect(d);
      check.equal(f.poll(d).session,null);
      check.equal(f.row(d).uncertain,unknown);
      if(unknown){
        check.throws(()=>f.prepare(d,b));
        f.edit(d,'acknowledge');
      }
      f.bind(d,b);
      await f.observe(d,b);
    }finally{f.close()}
  }
});

function readOnly(f,operation){
  f.hub.db.exec('PRAGMA query_only=ON');
  try{check.throws(operation)}finally{f.hub.db.exec('PRAGMA query_only=OFF')}
}
fault('directory write failures, lost replies and repeated reopens cannot partially grant or undo revocation',()=>temporary(async dir=>{
  const f=fixture(dir+'/directory.sqlite');
  try{
    const code=f.ui('pair').code;
    readOnly(f,()=>f.hub.agent(code,{action:'pair',name:'Desk'}));
    f.reopen();
    check.deepEqual(f.list(),[]);
    check.throws(()=>f.hub.agent(code,{action:'pair',name:'Desk'}));
    const d=f.pair('Desk','view'),e=f.pair('Other','view');
    for(const [action,fields] of [['rename',{name:'Studio'}],['policy',{mode:'control'}],['revoke',{}]]){
      const before=f.row(d),apply=()=>f.ui(action,{id:d.id,revision:before.revision,...fields});
      readOnly(f,apply);
      f.reopen();
      check.equal(f.row(d).mode,before.mode);
      check.equal(f.row(d).name,before.name);
      check.equal(f.row(d).revision,before.revision);
      apply(); // Lose the reply and reopen before the client retries.
      f.reopen();
      f.reopen();
      check.throws(apply);
      check.equal(f.row(e).name,'Other');
      if(action==='revoke'){
        check.equal(f.row(d),undefined);
        check.throws(()=>f.connect(d));
      }else{
        check.equal(f.row(d).revision,before.revision+1);
        check.equal(f.row(d).name,fields.name??before.name);
        check.equal(f.row(d).mode,fields.mode??before.mode);
      }
    }
    f.connect(e);
    f.bind(e,c);
    await f.observe(e,c);
  }finally{f.close()}
}));

fault('failed persistence before claim or after execution preserves the correct recovery decision',async()=>{
  for(const stage of ['claim','result']){
    const f=fixture();
    try{
      const d=f.pair();
      f.bind(d);
      const frame=await f.observe(d),reply=f.tool(a,'type',{frame,text}),p=f.poll(d);
      let writes=0;
      if(stage==='claim')readOnly(f,()=>f.claim(d,p));
      else{
        check.equal(f.claim(d,p).approved,true);
        writes++;
        readOnly(f,()=>f.result(d,p));
      }
      f.connect(d);
      check.equal((await reply).success,false);
      check.equal(f.row(d).uncertain,stage==='result');
      if(stage==='result'){
        readOnly(f,()=>f.edit(d,'acknowledge'));
        check.throws(()=>f.prepare(d,b));
        f.edit(d,'acknowledge');
      }
      f.bind(d,b);
      check.throws(()=>f.claim(d,p));
      check.throws(()=>f.result(d,p));
      check.equal(f.poll(d).job,undefined);
      await f.observe(d,b);
      check.equal(writes,Number(stage==='result'));
    }finally{f.close()}
  }
});

// Abrupt exit bypasses stop(), timers and normal DB cleanup. The target's
// synthetic side effect (one byte per applied input) outlives the process.
const interruptedHub=`
  import {appendFileSync} from 'node:fs';
  import {ComputerHub} from '../../computer.js';
  const {file,d,stage,image,text}=await Bun.stdin.json();
  const hub=new ComputerHub(file);
  const {connection}=hub.agent(d.credential,{action:'connect'});
  const send=(action,args)=>hub.agent(d.credential,{action,connection,...args});
  const {ticket}=hub.ui({action:'prepare',id:d.id,revision:d.revision,owner:'A'});
  hub.worker('A',{action:'bind',threadId:'work-A',ticket});
  const call=(kind,args)=>hub.worker('A',{action:'tool',threadId:'work-A',turnId:'turn-A',
    callId:kind,tool:'cage_computer_'+kind,arguments:args});
  const get=()=>{
    const {session,generation,job}=send('poll');
    return {session,generation,job:job.id};
  };
  const observation=call('observe',{});
  const capture=get();
  send('claim',capture);
  send('result',{...capture,image,window:'Notepad',ok:true});
  const {frame}=JSON.parse((await observation).contentItems[0].text);
  const input=call('type',{frame,text});
  if(stage==='queued')process.exit(0);
  const job=get();
  if(stage==='offered')process.exit(0);
  if(!send('claim',job).approved)process.exit(1);
  if(stage==='claimed')process.exit(0);
  appendFileSync(file+'.writes','X');
  if(stage==='applied')process.exit(0);
  send('result',{...job,ok:true});
  process.exit((await input).success?0:1);
`;
fault('process exits around input delivery and acknowledgement, then recovery is interrupted twice',()=>temporary(async dir=>{
  for(const stage of ['queued','offered','claimed','applied','confirmed']){
    const file=dir+'/'+stage+'.sqlite',f=fixture(file);
    try{
      const d=f.pair(),unknown=stage==='claimed'||stage==='applied';
      d.revision=f.row(d).revision;
      const child=Bun.spawnSync([process.execPath,'-e',interruptedHub],{cwd:import.meta.dir,
        stdin:Buffer.from(JSON.stringify({file,d,stage,image,text})),timeout:5000});
      check.equal(child.exitCode,0,child.stderr.toString());
      for(let attempt=0;attempt<3;attempt++){
        f.reopen();
        check.equal(f.row(d).online,false);
        check.equal(f.row(d).busy,false);
        check.equal(f.row(d).uncertain,unknown);
        check.throws(()=>f.poll(d));
        f.connect(d);
        check.equal(f.poll(d).session,null);
        if(unknown){
          check.equal(f.row(d).log[0].event,'unknown');
          check.throws(()=>f.prepare(d,b));
        }
        await blocked(f.tool(a));
      }
      if(unknown)f.edit(d,'acknowledge');
      f.reopen();
      f.connect(d);
      f.bind(d,b);
      await blocked(f.tool(b,'type',{frame:missing,text}));
      await f.observe(d,b);
      const effects=file+'.writes';
      if(stage==='applied'||stage==='confirmed')check.equal(readFileSync(effects,'utf8'),'X');
      else check.equal(await Bun.file(effects).exists(),false);
    }finally{f.close()}
  }
}));

fault('a delayed review of one lost receipt cannot clear a later unknown input after a restart',()=>temporary(async dir=>{
  const f=fixture(dir+'/review.sqlite');
  try{
    const d=f.pair();
    async function loseReply(actor){
      f.bind(d,actor);
      const frame=await f.observe(d,actor);
      const pending=f.tool(actor,'type',{frame,text});
      f.claim(d,f.poll(d));
      f.connect(d);
      check.match((await pending).contentItems[0].text,/unknown/i);
      check.equal(f.row(d).uncertain,true);
    }
    await loseReply(a);
    const first={id:d.id,revision:f.row(d).revision};
    f.ui('acknowledge',first);
    await loseReply(b);
    f.reopen();
    f.connect(d);
    check.throws(()=>f.ui('acknowledge',first));
    check.equal(f.row(d).uncertain,true);
    check.throws(()=>f.prepare(d,c));
    f.edit(d,'acknowledge');
    f.bind(d,c);
    await f.observe(d,c);
  }finally{f.close()}
}));

fault('input submitted on a current observation still expires while waiting for local approval',async()=>{
  for(const wait of [3999,4000,4001]){
    const f=fixture();
    try{
      const d=f.pair();
      f.bind(d);
      const frame=await f.observe(d);
      for(let i=0;i<7;i++){f.advance(8000);f.poll(d)}
      const reply=f.tool(a,'type',{frame,text}),p=f.poll(d);
      f.advance(wait);
      if(wait<4000){
        check.equal(f.claim(d,p).approved,true);
        f.result(d,p);
      }else{
        check.throws(()=>f.claim(d,p));
        f.connect(d);
      }
      check.equal((await reply).success,wait<4000);
      check.equal(f.row(d).uncertain,false);
      check.equal(f.poll(d).job,undefined);
    }finally{f.close()}
  }
});

fault('an unexpected application cannot supply the first or any later observation',async()=>{
  for(const previous of [false,true]){
    const f=fixture();
    try{
      const d=f.pair();
      f.bind(d);
      if(previous)await f.observe(d);
      const reply=f.tool(a),p=f.poll(d);
      f.claim(d,p);
      const other='data:image/jpeg;base64,/9j/AAAB';
      check.throws(()=>f.result(d,p,{window:'OtherApp',image:other}));
      f.connect(d);
      const r=await reply;
      check.equal(r.success,false);
      check.ok(!JSON.stringify([r,f.list()]).includes(other));
      check.throws(()=>f.ui('preview',{id:d.id,...a}));
      f.bind(d,b);
      await f.observe(d,b);
    }finally{f.close()}
  }
});

fault('a lost disconnect and delayed poll cannot renew an expired connection',async()=>{
  for(const elapsed of [9999,10000,10001,86400000]){
    const f=fixture();
    try{
      const d=f.pair(),old={...d},ticket=f.prepare(d);
      f.advance(elapsed);
      if(elapsed<10000){
        check.equal(f.poll(d).session,null);
        f.bind(d,a,ticket);
        check.equal(f.poll(d).owner,a.owner);
      }else{
        check.throws(()=>f.poll(old));
        check.equal(f.row(d).online,false);
        check.throws(()=>f.prepare(d));
        f.connect(d);
        check.throws(()=>f.bind(d,a,ticket));
        check.throws(()=>f.poll(old));
        f.bind(d,b);
        await f.observe(d,b);
      }
    }finally{f.close()}
  }
});

async function screenFrame(f,d,actor=a){
  const reply=f.tool(actor),p=f.poll(d);
  f.claim(d,p);
  f.result(d,p,{image,window:'Desktop',size:{width:320,height:180}});
  const response=await reply;
  check.equal(response.success,true);
  const info=JSON.parse(response.contentItems[0].text);
  check.equal(info.surface,'Desktop');
  check.deepEqual([info.width,info.height],[320,180]);
  return info;
}

const inputs={
  click:{x:0,y:179},double_click:{x:319,y:0},right_click:{x:11,y:4},
  move:{x:0,y:0},drag:{x:10,y:10,toX:319,toY:179},scroll:{x:0,y:1,steps:-10},
  type:{text:'合计 📊'},key:{key:'ctrl+f'}
};
rules('display input requires both approvals, correct owner and a fresh observation for each action',async()=>{
  for(const [mode,input,kind] of matrix(['view','control'],[undefined,false,true],Object.keys(inputs))){
    const f=fixture();
    try{
      const d=f.pair('Desk',mode);
      Object.assign(d,f.agent(d,'connect',{capability:'display-v1',input}));
      f.bind(d);
      const info=await screenFrame(f,d),allow=mode==='control'&&input===true;
      check.equal(info.mode,allow?'control':'view');
      check.equal(info.actions.includes(kind),allow);
      const args={frame:info.frame,...inputs[kind]};
      await blocked(f.tool({...a,owner:b.owner},kind,args));
      const pending=f.tool(a,kind,args),p=f.poll(d);
      if(!allow){
        check.equal(p.job,undefined);
        await blocked(pending);
        continue;
      }
      check.deepEqual(p.job.args,args);
      f.claim(d,p);
      f.result(d,p);
      check.ok((await pending).success);
      await blocked(f.tool(a,kind,args));
      check.equal(f.poll(d).job,undefined);
      check.equal(f.ui('preview',{id:d.id,...a}).image,null);
    }finally{f.close()}
  }
});

fault('a display choice cannot expand between selecting and starting a task',()=>{
  const f=fixture();
  try{
    const d=f.pair();
    const choose=(display,input)=>f.edit(d,'prepare',{owner:a.owner,display,input});
    const old=choose(false).ticket;
    Object.assign(d,f.agent(d,'connect',{capability:'display-v1',input:true}));
    check.throws(()=>f.bind(d,a,old));
    check.throws(()=>choose(false));
    check.throws(()=>choose(true,false));
    f.bind(d,a,choose(true,true).ticket);
    check.equal(f.poll(d).mode,'control');
  }finally{f.close()}
});

rules('invalid text, keys, points and scrolls never consume an authorized display frame',async()=>{
  const f=fixture();
  try{
    const d=f.pair();
    Object.assign(d,f.agent(d,'connect',{capability:'display-v1',input:true}));
    f.bind(d);
    const {frame}=await screenFrame(f,d);
    for(const [kind,bad] of [
      ...['a\u2028b','x\u2029','x\ud800','x\u00a0','x\ue000'].map(text=>['type',{text}]),
      ['move',{x:-1}],['right_click',{x:320}],['click',{y:180}],['drag',{toX:320}],
      ['drag',{toY:180}],['key',{key:'win+r'}],['scroll',{steps:0}],['scroll',{steps:11}]
    ]){
      await blocked(f.tool(a,kind,{frame,...inputs[kind],...bad}));
      check.equal(f.poll(d).job,undefined);
    }
    const reply=f.tool(a,'type',{frame,...inputs.type}),p=f.poll(d);
    f.claim(d,p);
    f.result(d,p);
    check.ok((await reply).success);
  }finally{f.close()}
});

fault('a desktop handoff clears the last preview and requires a new frame on the destination',async()=>{
  const f=fixture();
  try{
    const d=f.pair();
    Object.assign(d,f.agent(d,'connect',{capability:'display-v1',input:true}));
    f.bind(d);
    const {frame}=await screenFrame(f,d);
    f.hub.transfer(f.hub.freeze(a.owner,a.threadId),b.owner,b.threadId,b.turnId);
    check.equal(f.ui('preview',{id:d.id,...b}).image,null);
    check.throws(()=>f.ui('preview',{id:d.id,...a}));
    await blocked(f.tool(b,'key',{frame,...inputs.key}));
    const next=await screenFrame(f,d,b);
    check.notEqual(next.frame,frame);
    const pending=f.tool(b,'key',{frame:next.frame,...inputs.key}),p=f.poll(d);
    f.claim(d,p);
    f.ui('stop',{id:d.id});
    check.equal((await pending).success,false);
    check.throws(()=>f.result(d,p));
    check.equal(f.row(d).uncertain,true);
  }finally{f.close()}
});
