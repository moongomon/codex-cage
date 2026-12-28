import {test} from 'bun:test';
import {Database} from 'bun:sqlite';
import {writeFileSync,readFileSync,unlinkSync,renameSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {RedactionHistory} from '../../redaction-history.js';
import {traverse} from '../state-graph.js';

import {check,fc,generated,rules,fault,matrix,temporary} from './support.js';
import {Redaction,ProviderTurns} from '../../redaction.js';
import {nativeShape} from '../../redaction-fields.js';
import {Detectors} from '../../redaction-engine.js';

generated('masked secrets keep surrounding Unicode intact and physical threads isolated',
  fc.tuple(fc.nat(),fc.string({unit:'grapheme',maxLength:8})),async([n,decoration])=>{
    const d=new Detectors();
    try{
      const term='HarborSynthetic'+n,text=decoration+' '+term+' '+decoration;
      const inspect=async id=>JSON.parse((await d.inspect(id,text,{words:[term]})).bytes);
      const first=await inspect('one');
      check.equal(first,await inspect('one'));
      check.notEqual(first,await inspect('two'));
      check.equal(first.replace(/\{\{TERM_[a-z2-7]+\}\}/,term),text);
      check.ok(!first.includes(term));
    }finally{d.close()}
  });

rules('text is the only input path across direct and queued turns',()=>{
  for(const [method,value] of matrix(['thread/queue/add','thread/queue/update','turn/start'],[null,{},'opaque'])){
    const call=()=>nativeShape(method,{threadId:'t',input:[{type:'text',text:'example'}],responsesapiClientMetadata:value});
    if(method==='thread/queue/update'&&value===null)check.equal(call(),true);
    else check.throws(call,/Privacy/);
  }
  for(const [method,type,unknown] of matrix(['turn/start','turn/steer','thread/queue/add','thread/queue/update'],
    ['text','image','localImage','file','audio','unknown'],[false,true])){
    const input=[{type,text:'sample'}];
    const call=()=>nativeShape(method,{threadId:'one',input,...unknown?{extra:'sample'}:{}});
    if(type==='text'&&!unknown)check.equal(call(),true);
    else check.throws(call,/Privacy/);
  }
});

fault('a late result cannot outlive an account reset, or a second reset during recovery',()=>temporary(async codexHome=>{
  const host=new Redaction({codexHome,settingsHome:'',route:'api'});
  try{
    const original=host.detectors.inspect.bind(host.detectors);
    for(let i=0;i<2;i++){
      const gate=Promise.withResolvers();
      host.detectors.inspect=()=>gate.promise;
      const result=host.check('t','protected','outbound');
      host.reset();
      gate.resolve({bytes:'"old"',stats:{count:0}});
      await check.rejects(result);
      check.deepEqual(host.history,[]);
    }
    host.detectors.inspect=original;
    const current=await host.check('t','clean','outbound');
    check.equal(host.dispatched(current),'"clean"');
    host.reset();
    check.throws(()=>host.dispatched(current));
  }finally{host.close()}
}));

const hit={stage:'inbound',at:0,ms:0,count:1,distinct:1,hits:{TERM:1},sources:{input:1},blocked:false};
const pageIds=(log,filter={})=>{
  const ids=[];
  let page;
  do{
    page=log.page({...filter,before:page?.next??filter.before});
    check.ok(page.rows.length<=50);
    ids.push(...page.rows.map(r=>r.id));
    if(page.next)check.equal(page.next,ids.at(-1));
  }while(page.next);
  return ids;
};

test('graph: only a matching receipt or native user item binds a pending inspection once',()=>temporary(async dir=>{
  // One completed inspection per trace. Logins and transport failures are
  // separate fixtures. Both confirmed turn IDs are terminal for this row.
  const file=join(dir,'log');
  let n=0,log=new RedactionHistory(file,'api','a');
  try{
    await traverse('pending',['pending','A','B'],['accept','recover','wrong','reopen'],async(trace,step)=>{
      const thread='t'+n++,id=log.add(thread,hit,'client');
      let state='pending';
      for(const action of trace){
        const from=state;
        if(action==='accept')log.bind(id,thread,'A');
        if(action==='recover')log.recover(thread,'B','client');
        if(action==='wrong')log.recover(thread,'A','unrelated');
        if(action==='reopen'){
          log.close();log=new RedactionHistory(file,'api','a');
        }
        if(state==='pending')state=({accept:'A',recover:'B'})[action]??state;
        for(const turn of ['A','B'])check.deepEqual(pageIds(log,{thread,turn}),turn===state?[id]:[]);
        step({action,from,to:state});
      }
    },{pairs:true});
    check.equal(pageIds(log).length,60);
  }finally{log.close()}
}),30000);

generated('account history paging preserves all rows across equal timestamps and intervening writes',
  fc.array(fc.tuple(fc.boolean(),fc.boolean()),{minLength:201,maxLength:330}),entries=>temporary(dir=>{
    const log=new RedactionHistory(join(dir,'history'),'api','a');
    try{
      const expected=[];
      log.db.transaction(()=>{
        for(const [sameThread,sameTurn] of entries){
          const id=log.add(sameThread?'t':'u',{...hit,turn:sameTurn?'A':'B'});
          if(sameThread&&sameTurn)expected.unshift(id);
        }
      })();
      const first=log.page();
      log.add('other',hit);
      const rest=first.next?pageIds(log,{before:first.next}):[];
      check.deepEqual([...first.rows.map(r=>r.id),...rest],entries.map((_,i)=>entries.length-i));
      check.deepEqual(pageIds(log,{thread:'t',turn:'A'}),expected);
    }finally{log.close()}
  }));

rules('blocked checks have no delivery receipt, routes and logins isolate identical turns',()=>temporary(async dir=>{
  const file=join(dir,'checks');
  for(const [route,account] of matrix(['chatgpt','api'],['a','b'])){
    const log=new RedactionHistory(file,route,account);
    try{
      check.deepEqual(pageIds(log),[]);
      for(const blocked of [true,false]){
        const client=String(blocked);
        log.add('t',{...hit,blocked},client);
        log.recover('t','turn',client);
        check.equal(pageIds(log,{thread:'t',turn:'turn'}).length,Number(!blocked));
      }
      for(const bad of [{thread:'t'},{turn:'turn'},{before:0},{before:-1},{before:1.5}])check.throws(()=>log.page(bad));
    }finally{log.close()}
  }
}));

fault('a locked archive stops delivery, recovery after a lost receipt survives a second restart',()=>temporary(async codexHome=>{
  writeFileSync(join(codexHome,'auth.json'),JSON.stringify({OPENAI_API_KEY:'fixture'}));
  const h=new Redaction({codexHome,settingsHome:'',route:'api'});
  const open=()=>h.opened({id:'t',ephemeral:false});
  const inspect=()=>h.prepare({method:'turn/start',params:{threadId:'t',input:[{type:'text',text:'example'}],clientUserMessageId:'receipt'}});
  try{
    open();
    const pending=await inspect();
    h.dispatched(pending);
    const lock=new Database(join(h.dir,'checks.sqlite'));
    try{
      lock.exec('BEGIN IMMEDIATE');
      check.throws(()=>h.accepted(pending,'turn'));
      await check.rejects(inspect());
      h.reset();open();
      await check.rejects(inspect());
    }finally{lock.exec('ROLLBACK');lock.close()}
    for(let i=0;i<2;i++){
      h.reset();open();
      h.recover('t','turn',{type:'userMessage',clientId:'receipt'});
      check.deepEqual(h.records({thread:'t',turn:'turn'}).rows.map(r=>r.id),[pending.id]);
    }
    const next=await inspect();
    h.accepted(next,'next');
    h.recover('t','turn',{type:'userMessage',clientId:'receipt'});
    check.equal(h.history.length,2);
    check.equal(h.history[0].turn,'next');
  }finally{h.close()}
}));

const openGlobal=(root,name,route='')=>{
  const codexHome=join(root,name);
  mkdirSync(codexHome,{recursive:true});
  writeFileSync(join(codexHome,'auth.json'),JSON.stringify({OPENAI_API_KEY:'fixture-'+name}));
  return new Redaction({codexHome,settingsHome:join(root,'global'),route});
};
const toggle=(h,on,extra={},transition)=>h.setProtection({login:h.login().id,protection:on,...extra},()=>{},transition);

fault('shared readers fence switching, simultaneous writes conflict and a lost receipt never replays',()=>temporary(async dir=>{
  const a=openGlobal(dir,'a'),b=openGlobal(dir,'b');
  try{
    a.hold();
    await check.rejects(toggle(b,true));
    check.equal(b.route,'');
    check(a.valid());
    a.release();
    const revision=a.revision;
    const results=await Promise.allSettled([a.save({addWords:['first']},revision),b.save({addWords:['second']},revision)]);
    check.equal(results.filter(r=>r.status==='fulfilled').length,1);
    a.refresh();b.refresh();
    check.equal(a.policy.words.length,1);
    check.deepEqual(a.policy,b.policy);
    await check.rejects(toggle(a,true,{},commit=>{commit();throw Error('lost receipt')}));
    await check.rejects(toggle(b,true));
    check.throws(()=>b.refresh(()=>{throw Error('bridge busy')}));
    check(!b.valid());
    for(let i=0;i<2;i++){
      const h=openGlobal(dir,'c');
      try{
        check.equal(h.route,'api');
        check.equal(h.revision,a.revision);
      }finally{h.close()}
    }
    b.refresh();
    check.equal(a.revision,b.revision);
    await toggle(b,false,{confirmOff:true});
    a.refresh();
    check.equal(a.publicConfig().state,'preview');
  }finally{a.close();b.close()}
}));

fault('missing, truncated, replaced and damaged global stores never silently restore preview',()=>temporary(async root=>{
  for(const damage of ['remove','truncate','drop','replace']){
    const dir=join(root,damage);
    const h=openGlobal(dir,'one');
    await toggle(h,true);
    const file=h.shared.path;
    h.close();
    const original=readFileSync(file);
    if(damage==='remove')unlinkSync(file);
    if(damage==='truncate')writeFileSync(file,'');
    if(damage==='drop'){
      const db=new Database(file);
      db.exec('DROP TABLE settings');db.close();
    }
    if(damage==='replace'){
      const live=openGlobal(dir,'other');
      renameSync(file,file+'.old');
      writeFileSync(file,'broken');
      check(!live.valid());
      check.throws(()=>live.hold());
      live.close();
    }
    for(let i=0;i<2;i++){
      const bad=openGlobal(dir,'two');
      try{
        check(!bad.valid());
        check(bad.route);
        await check.rejects(toggle(bad,false,{confirmOff:true}));
      }finally{bad.close()}
    }
    writeFileSync(file,original);
    const restored=openGlobal(dir,'two');
    check(restored.valid());check.equal(restored.route,'api');
    restored.close();
  }
}));

rules('global deployment pins persist, old local terms are never published, only equivalent or stronger rules restore delivery',()=>temporary(async root=>{
  for(const mode of ['preview','api','chatgpt']){
    const dir=join(root,mode),codexHome=join(dir,'old');
    mkdirSync(codexHome,{recursive:true});
    const route=mode==='preview'?'':mode;
    const local=new Redaction({codexHome,settingsHome:'',route});
    await local.save({addWords:['LegacyExample']},local.revision);
    local.close();
    const a=openGlobal(dir,'new',route),b=openGlobal(dir,'old',route);
    try{
      check.deepEqual(a.policy.words,[]);
      check.equal(b.valid(),!route);
      if(route){
        await check.rejects(toggle(a,false,{confirmOff:true}));
        await a.save({addWords:['LegacyExample']},a.revision);
        b.refresh();
        check(b.valid());
        check.equal(b.route,route);
        const restart=openGlobal(dir,'late');
        check.equal(restart.route,route);
        check(!restart.publicConfig().canSwitch);
        restart.close();
      }
    }finally{a.close();b.close()}
  }
}));

test('graph: global protection changes are explicit, confirmed and survive a restart',()=>temporary(async root=>{
  let n=0;
  // A fresh, signed-in deployment. Pins, login loss and damaged stores are
  // separate fixtures because no UI action can produce those conditions.
  await traverse('off',['off','on'],['enable','disable','confirm','restart','stale'],async(trace,step)=>{
    let state='off',dir=join(root,String(n++)),h=openGlobal(dir,'station');
    // Keep graph traversal independent of Go process launch latency.
    h.detectors.inspect=async()=>({});
    try{
      for(const action of trace){
        const from=state,rev=h.revision;
        if(action==='restart'){
          h.close();h=openGlobal(dir,'station');h.detectors.inspect=async()=>({});
        }else if(action==='enable'&&state==='off'){await toggle(h,true);state='on'}
        else if(action==='confirm'&&state==='on'){await toggle(h,false,{confirmOff:true});state='off'}
        else if(action==='stale')await check.rejects(toggle(h,true,{login:'old'}));
        else await check.rejects(toggle(h,action==='enable',action==='confirm'?{confirmOff:true}:{}));
        check.equal(h.route,state==='on'?'api':'');
        check(h.valid());
        check.equal(h.revision===rev,from===state);
        step({action,from,to:state});
      }
    }finally{h.close()}
  },{pairs:true});
  check.equal(n,60);
}),30000);

generated('global rule edits preserve a single order across stale clients and reopens',
  fc.array(fc.tuple(fc.boolean(),fc.constantFrom('add','reload','reopen'),fc.nat()),{minLength:2,maxLength:14}),actions=>temporary(async dir=>{
    const clients=[openGlobal(dir,'a'),openGlobal(dir,'b')],expected=[];
    let version=0;
    const seen=[0,0];
    try{
      for(const [second,action,id] of actions){
        const i=Number(second),h=clients[i],term='Rule'+id;
        if(action==='add'){
          h.detectors.inspect=async()=>({});
          const pending=h.save({addWords:[term]},h.revision);
          if(seen[i]!==version)await check.rejects(pending);
          else{
            await pending;
            if(!expected.includes(term))expected.push(term);
            seen[i]=++version;
          }
        }else{
          if(action==='reopen'){h.close();clients[i]=openGlobal(dir,i?'b':'a')}
          else h.refresh();
          seen[i]=version;
        }
        for(const [j,c] of clients.entries()){
          check.equal(c.valid(),seen[j]===version);
          if(c.valid())check.deepEqual(c.policy.words,expected);
        }
      }
    }finally{for(const c of clients)c.close()}
  }));

rules('a start reply and delayed notifications keep the provider pinned exactly until completion',()=>{
  for(const [method,status,order] of matrix(['turn/start','review/start','thread/queue/start'],
    ['inProgress','failed','completed','interrupted'],['early','late','restart'])){
    const turns=new ProviderTurns();
    const reply=turns.begin(method);
    check(turns.busy);
    turns.completed('other');
    if(order==='early')turns.completed('sample');
    if(order==='restart')turns.reset();
    reply({id:'sample',status});
    check.equal(turns.busy,order==='late'&&status==='inProgress');
    turns.completed('sample');
    reply({id:'sample',status:'inProgress'});
    check(!turns.busy);
    turns.begin(method)();
    check(!turns.busy);
  }
});

rules('masking configuration is independent of upstream credentials across restart and login loss',()=>temporary(async root=>{
  for(const [shared,signedIn] of matrix([true,false],[false,true])){
    const codexHome=join(root,String(shared)+String(signedIn));
    mkdirSync(codexHome);
    const open=()=>new Redaction({codexHome,settingsHome:shared?join(codexHome,'global'):''});
    const auth=join(codexHome,'auth.json');
    const login=()=>writeFileSync(auth,JSON.stringify({OPENAI_API_KEY:'synthetic'}));
    if(signedIn)login();
    let h=open();
    try{
      await h.save({addWords:['HarborFixture']},h.revision);
      await h.setProtection({protection:true},()=>{});
      if(signedIn)unlinkSync(auth);
      for(let n=0;n<2;n++){
        h.close();h=open();
        check(h.valid());check.equal(h.route,'pending');
        await check.rejects(h.prepare({method:'turn/start',params:{threadId:'one',input:[{type:'text',text:'HarborFixture'}]}}));
        check(!(await h.preview({},'HarborFixture')).text.includes('HarborFixture'));
      }
      login();check(h.refresh());check.equal(h.route,'api');
      unlinkSync(auth);check(h.refresh());check.equal(h.route,'pending');
      await h.setProtection({protection:false,confirmOff:true},()=>{});
      h.close();h=open();
      check(h.valid());check.equal(h.route,'');
    }finally{h.close()}
  }
}));

fault('enable during a preview turn survives a lost reply and two restarts without replay',()=>temporary(async root=>{
  const a=openGlobal(root,'source'),b=openGlobal(root,'peer');
  let sent=0;
  try{
    check.throws(()=>a.dispatchPreview('turn/start',()=>{throw Error('pipe closed')}),/pipe closed/);
    check(!a.shared.reader);
    a.dispatchPreview('turn/start',()=>{sent++});
    b.dispatchPreview('turn/start',()=>{sent++});
    await check.rejects(toggle(a,true,{},(_,publish)=>{publish();throw Error('lost reply')}),/lost reply/);
    for(const station of [a,b]){
      check(station.publicConfig().enabling);
      check(!station.valid());
      check.throws(()=>station.dispatchPreview('turn/start',()=>{sent++}));
      await check.rejects(toggle(station,true));
      check.throws(()=>station.refresh(()=>{throw Error('busy')}));
    }
    for(let i=0;i<2;i++){
      const restored=openGlobal(root,'restored');
      try{
        check.equal(restored.route,'api');
        check(restored.valid());
        check.throws(()=>restored.dispatchPreview('turn/start',()=>{sent++}));
      }finally{restored.close()}
    }
    a.refresh();b.refresh();
    check.equal(a.revision,b.revision);
    check.equal(sent,2);
    check.equal(a.route,'api');
    check.equal(b.route,'api');
    check(!a.publicConfig().enabling);
    b.hold();
    await check.rejects(toggle(a,false,{confirmOff:true}));
    b.release();
    await toggle(a,false,{confirmOff:true});
    b.refresh();
    b.dispatchPreview('turn/start',()=>{sent++});
    check.equal(sent,3);
  }finally{a.close();b.close()}
}));

rules('stale preview allows observation and cancellation only',()=>temporary(async root=>{
  const a=openGlobal(root,'one'),b=openGlobal(root,'two');
  try{
    a.dispatchPreview('turn/start',()=>{});
    await toggle(b,true);
    for(const method of ['turn/start','turn/steer','thread/queue/start','thread/resume','thread/goal/set','review/start',undefined,'unknown']){
      let writes=0;
      check.throws(()=>a.dispatchPreview(method,()=>{writes++}));
      check.equal(writes,0);
    }
    for(const method of ['turn/interrupt','thread/read','thread/unsubscribe','thread/queue/delete'])
      check.equal(a.dispatchPreview(method,()=>method),method);
    a.refresh();
    check.equal(a.route,'api');
  }finally{a.close();b.close()}
}));

generated('each preview dispatch releases its own reader on success and failure',
  fc.array(fc.boolean(),{minLength:1,maxLength:20}),trace=>temporary(async root=>{
    const h=openGlobal(root,'dispatch');
    try{
      for(const fail of trace){
        const send=()=>h.dispatchPreview('turn/start',()=>{if(fail)throw Error('offline');return 1});
        if(fail)check.throws(send,/offline/);
        else check.equal(send(),1);
        check(!h.shared.reader);
      }
    }finally{h.close()}
  }));

generated('tool text cannot hide a term at a generated output or terminal boundary',
  fc.tuple(fc.integer({min:1,max:15}),fc.nat(40),fc.constantFrom(String.raw`\x1b`,String.raw`\u001b[31m`,'\x1b[31m')),
  async([cut,split,escape])=>{
    const detector=new Detectors();
    const word='MarshmallowFjord';
    const text=word.slice(0,cut)+escape+word.slice(cut);
    const output=[text.slice(0,split),text.slice(split)].map(text=>({type:'input_text',text}));
    const payload={model:'sample',input:[{type:'custom_tool_call_output',call_id:'example',output}]};
    try{
      const result=await detector.inspect(null,payload,{words:[word]},'outbound');
      check.equal(result.stats.blocked,true);
      check.equal(result.bytes,null);
    }catch(e){
      if(e.code!=='redaction_stopped')throw e;
      // Splitting an escape token itself is rejected before detection.
      check(split>cut&&split<cut+escape.length);
    }finally{detector.close()}
  });

const terminalResult=(type,output)=>({model:'sample',input:[{type,call_id:'example',output}]});
const terminalParts=(...texts)=>texts.map(text=>({type:'input_text',text}));

rules('escaped unit names stay intact only in inspected terminal output',async()=>{
  const d=new Detectors();
  try{
    for(const [type,shape,escape] of matrix(['function_call_output','custom_tool_call_output'],
      ['scalar','json','parts','metadata'],[String.raw`\x2d`,String.raw`\x40`,String.raw`\u002D`,String.raw`\x20`])){
      const output='demo'+escape+'volume.mount';
      const json=JSON.stringify({output});
      const body=terminalResult(type,{scalar:output,json,parts:terminalParts('status\n',json),
        metadata:terminalParts(JSON.stringify({output:'ok',note:output}))}[shape]);
      const inspect=()=>d.inspect('one',body,{},'outbound');
      if(shape==='metadata')await check.rejects(inspect,{code:'redaction_stopped'});
      else check.deepEqual(JSON.parse((await inspect()).bytes),body);
    }
  }finally{d.close()}
});

generated('JSON terminal escapes cannot conceal a term at any output boundary',
  fc.tuple(fc.integer({min:1,max:15}),fc.boolean(),fc.boolean(),
    fc.constantFrom(String.raw`\x1b`,String.raw`\u001b[31m`,'\x1b[31m')),
  async([cut,left,right,escape])=>{
    const d=new Detectors(),word='MarshmallowFjord';
    const part=(output,wrap)=>wrap?JSON.stringify({output}):output;
    const output=terminalParts(part(word.slice(0,cut)+escape,left),part(word.slice(cut),right||!left));
    try{
      const result=await d.inspect('one',terminalResult('custom_tool_call_output',output),{words:[word]},'outbound');
      check.equal(result.stats.blocked,true);
      check.equal(result.bytes,null);
    }finally{d.close()}
  });

fault('two detector losses during JSON tool history checks never release unchecked output',async()=>{
  const d=new Detectors();
  const output=terminalParts('Result\n',JSON.stringify({output:String.raw`demo\x2dunit.mount`}));
  const body=terminalResult('custom_tool_call_output',output);
  const inspect=()=>d.inspect('one',body,{},'outbound');
  try{
    for(let i=0;i<2;i++){
      const pending=inspect();
      d.forget('one');
      await check.rejects(pending,{code:'redaction_stopped'});
    }
    check.deepEqual(JSON.parse((await inspect()).bytes),body);
  }finally{d.close()}
});

rules('only an answered turn followed by a new user message may withhold opaque tool text',async()=>{
  const d=new Detectors();
  try{
    for(const [type,answered,next] of matrix(['function_call_output','custom_tool_call_output'],[false,true],[false,true])){
      const item=terminalResult(type,terminalParts('old',String.raw`\uD800`)).input[0];
      const user={type:'message',role:'user',content:terminalParts('continue')};
      const answer={type:'message',role:'assistant',phase:answered?'final_answer':'commentary',content:[{type:'output_text',text:'answer'}]};
      const input=[user,item,answer,...next?[user]:[]];
      const inspect=()=>d.inspect('session',{model:'sample',input},{},'outbound');
      if(!answered||!next)await check.rejects(inspect,{code:'redaction_stopped'});
      else{
        const {bytes}=await inspect();
        check(!bytes.includes('D800'));
        const sent=JSON.parse(bytes).input;
        check.deepEqual([sent[0],sent[2],sent[3]],[user,answer,user]);
        check.equal(sent[1].call_id,item.call_id);
      }
    }
  }finally{d.close()}
});

generated('a visible credential beside escaped tool text is masked in each nested representation',
  fc.tuple(fc.nat(99999),fc.boolean(),fc.constantFrom('output','result','message'),fc.boolean()),
  async([number,segmented,key,nested])=>{
    const d=new Detectors(),value='FictionalOrchid'+number;
    const unit=String.raw`example\x2dvolume.mount`;
    const text=unit+' password='+value;
    const json=JSON.stringify({[key]:nested?JSON.stringify({output:text}):text});
    const body=terminalResult('function_call_output',segmented?terminalParts('result\n',json):json);
    try{
      const {bytes}=await d.inspect('one',body,{},'outbound');
      check(bytes&&!bytes.includes(value));
      const output=JSON.parse(bytes).input[0].output;
      const field=JSON.parse(segmented?output[1].text:output)[key];
      const masked=nested?JSON.parse(field).output:field;
      check.equal(masked.split(' ')[0],unit);
      check.match(masked,/password=\{\{SECRET_[a-z2-7]{8}\}\}$/);
    }finally{d.close()}
  });

fault('withheld prior output cannot hide a current block or survive a failed inspection as a permit',async()=>{
  const d=new Detectors();
  const user=text=>({type:'message',role:'user',content:terminalParts(text)});
  const body={model:'sample',input:[user('prior'),...terminalResult('function_call_output',String.raw`\uD800`).input,
    {type:'message',role:'assistant',phase:'final_answer',content:[{type:'output_text',text:'done'}]},user('next')]};
  const inspect=()=>d.inspect('one',body,{words:['FictionalCove'],block:['TERM']},'outbound');
  try{
    for(let i=0;i<2;i++){
      const task=inspect();
      d.forget('one');
      await check.rejects(task,{code:'redaction_stopped'});
    }
    body.input.push(user('FictionalCove'));
    check.equal((await inspect()).bytes,null);
    body.input.pop();
    const sent=await inspect();
    check(sent.bytes&&!sent.bytes.includes('D800'));
  }finally{d.close()}
});
