import {test} from 'bun:test';
import {Database} from 'bun:sqlite';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {RedactionHistory} from '../../redaction-history.js';
import {traverse} from '../state-graph.js';

import {check,fc,generated,rules,fault,matrix,temporary} from './support.js';
import {Redaction} from '../../redaction.js';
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
  const host=new Redaction({codexHome,route:'api'});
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
  const h=new Redaction({codexHome,route:'api'});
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
