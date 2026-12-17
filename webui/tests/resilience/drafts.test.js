import {fc,check,generated,rules,fault,matrix,storage} from './support.js';
import {draftStore,threadDraftKey} from '../../public/drafts.js';
generated('draft operations survive reopening',fc.array(fc.tuple(fc.constantFrom('a','b'),fc.string()),{minLength:1}),ops=>{
  const db=storage(),expected={a:'',b:''};
  for(const [key,text] of ops){
    draftStore(db,check.fail).write(key,{text});
    expected[key]=text;
    for(const k of ['a','b'])check.equal(draftStore(db,check.fail).read(k).text,expected[k]);
  }
});
rules('logical thread keys survive handoff',()=>{
  for(const [id,cageRoot] of matrix(['one','two'],[undefined,'old']))
    check.equal(threadDraftKey({id,cageRoot}),'draft:thread:'+(cageRoot||id));
});
fault('quota failure and malformed storage preserve previous draft and warn once',()=>{
  const db=storage(),put=db.setItem;
  let warnings=0;
  const store=draftStore(db,()=>warnings++);
  store.write('a',{text:'first'});
  db.setItem=()=>{throw Error('quota')};
  store.write('a',{text:'lost'});
  put('b','{');
  check.equal(store.read('b').text,'');
  check.equal(store.read('a').text,'first');
  check.equal(warnings,1);
  db.setItem=put;
  store.write('a',{text:'recovered'});
  check.equal(store.read('a').text,'recovered');
});

import {createMessageEditor} from '../../edit-service.js';
import {currentRows,upgradeRecording} from '../../edit-rollouts.js';
import {threadHistory} from '../../public/thread-history.js';

generated('edited versions never add sidebar entries or replace unrelated titles',fc.array(fc.uuid(),{minLength:1,maxLength:16}),async ids=>{
  ids=[...new Set(ids)];
  const original=ids.map(id=>({id,name:id,path:id+'.jsonl'}));
  const active={...original[0],path:ids[0]+'_current.jsonl'};
  const read=async id=>({thread:id===active.id?active:original.find(t=>t.id===id)});
  const rows=await currentRows([...original,active],read);
  check.deepEqual(await currentRows(original,read),original.slice(1));
  check.deepEqual(await currentRows([{thread:original[0],snippet:'old'}],read),[]);
  check.deepEqual(await currentRows([active],read),[active]);
  check.equal(rows.find(t=>t.id===active.id).path,active.path);
  let visible;
  threadHistory({apply:items=>visible=items,render(){}}).accept({data:rows.concat(rows)},[]);
  check.deepEqual(visible.map(t=>t.id).sort(),ids.sort());
  check.ok(visible.every(t=>t.id===t.name));
});

rules('edit the selected turn once under the original ID, even after handoff or steering',async()=>{
  for(const [shared,steering,first,historyMode] of matrix([true,false],[true,false],[true,false],['legacy','paginated'])){
    const messages=['one','two'].map(id=>({id,type:'userMessage',content:[{type:'text',text:id}]}));
    const target={id:'target',items:messages};
    const thread={id:'owner',historyMode,status:{type:'idle'},turns:first?[target]:[{id:'previous',items:[]},target]};
    const calls=[];
    const edit=createMessageEditor(async(method,p)=>{
      if(method==='thread/read')return {thread};
      calls.push([method,p]);
      if(method==='turn/start')return {turn:{id:'sent'}};
    },{list:()=>({items:[]})});
    const result=await edit({threadId:'owner',beforeTurnId:'target',messageId:steering?'two':'one',
      text:'edited',settings:{model:'m'},editBinding:shared?{root:'original',history:{value:'before'}}:undefined});
    check.equal(result.threadId,'owner');
    check.equal(result.forked,false);
    check.deepEqual(calls.map(([method,p])=>[method,p.threadId]),[['thread/revert','owner'],['turn/start','owner']]);
    const sent=calls[1][1];
    check.equal(sent.cageMemoryRoot,shared?'original':undefined);
    check.equal(sent.additionalContext?.sharedConversation?.value,shared&&first?'before':undefined);
    check.equal(sent.additionalContext?.priorRequests?.value,steering?'["one"]':undefined);
  }
});

fault('interleaved edits, checkpoint refusal, rejected send and lost confirmation never fork or auto-replay',async()=>{
  for(const outcome of ['checkpoint','reject','lost','missing','ok']){
    let restored=0,sends=0,changes=0;
    const gate=Promise.withResolvers();
    const edit=createMessageEditor(async(method,p)=>{
      if(method==='thread/read')return {thread:{id:'a',status:{type:'idle'},turns:[{id:'u',items:[{type:'userMessage',content:[]}]}]}};
      if(method==='thread/revert'){changes++;return}
      check.equal(method,'turn/start');check.equal(p.threadId,'a');sends++;
      if(outcome==='reject'||outcome==='lost')throw Object.assign(Error(outcome),{rejected:outcome==='reject'});
      return outcome==='ok'?{turn:{id:'new'}}:{};
    },{list:()=>({items:[]})},{async prepare(){
      await gate.promise;
      if(outcome==='checkpoint')throw Error('offline');
      return {restore(){restored++}};
    }});
    const save=()=>edit({threadId:'a',beforeTurnId:'u',text:'edit',settings:{model:'m'}});
    const pending=save();
    await check.rejects(save(),/正在重发/);
    gate.resolve();
    if(outcome==='ok'){
      check.deepEqual(await pending,{threadId:'a',turn:{id:'new'},forked:false});
    }else{
      const reason={checkpoint:/^offline$/,reject:/^reject$/,lost:/^lost$/,missing:/未确认重发结果/};
      await check.rejects(pending,{message:reason[outcome]});
    }
    check.equal(changes,Number(outcome!=='checkpoint'));
    check.equal(sends,changes);
    check.equal(restored,Number(outcome==='reject'));
  }
});

generated('legacy conversion preserves original events including large integers',fc.string(),value=>{
  const event='{"type":"event_msg","payload":{"text":'+JSON.stringify(value)+',"number":9007199254740993}}';
  const raw='{"type":"session_meta","payload":{"id":"a"}}\n'+event+'\n';
  const upgraded=upgradeRecording(raw,'a');
  check.ok(upgraded.includes(event.slice(1)));
  check.throws(()=>upgradeRecording(raw,'b'),/会话已变化/);
  check.throws(()=>upgradeRecording(upgraded,'a'),/会话已变化/);
});

generated('legacy messages remain readable in their original turn',fc.string(),message=>{
  const raw=images=>[
    {type:'session_meta',payload:{id:'a'}},
    {type:'event_msg',payload:{type:'task_started',turn_id:'t'}},
    ...['user_message','agent_message'].map(type=>({type:'event_msg',timestamp:'2026-01-01T00:00:00Z',
      payload:{type,message,images}}))
  ].map(row=>JSON.stringify(row)).join('\n');
  const rows=upgradeRecording(raw([]),'a').trim().split('\n').map(line=>JSON.parse(line));
  check.deepEqual(rows.slice(2).map(({payload:p})=>[p.turn_id,p.item.type,p.item.content[0].text]),
    [['t','UserMessage',message],['t','AgentMessage',message]]);
  check.throws(()=>upgradeRecording(raw(['attachment']),'a'),/无法完整转换/);
});

import {expectRequests,ExpectedRejection,recordFailure} from '../fixture-outcomes.mjs';

rules('a protocol rejection cannot hide an assertion or unexpected handler error',()=>{
  for(const error of [new ExpectedRejection('offline'),Error('offline'),new TypeError('offline'),new check.AssertionError({message:'offline'})]){
    const errors=[];
    check.equal(recordFailure(errors,'host/edit',error),'offline');
    check.equal(errors.length,error instanceof ExpectedRejection?0:1);
  }
});

generated('request assertions distinguish exact content, destination, omission and replay',fc.string(),text=>{
  const request={method:'host/edit',params:{threadId:'one',text}};
  const verify=rows=>expectRequests(rows,'host/edit',[{threadId:'one',text}]);
  verify([request]);
  for(const rows of [[],[request,request],[{...request,params:{threadId:'two',text}}],
    [{...request,params:{threadId:'one',text:text+'!'}}]]){
    check.throws(()=>verify(rows),{code:'ERR_ASSERTION'});
  }
});

import {Database} from 'bun:sqlite';
import {temporary} from './support.js';
import {indexedPaths,matchingRows} from '../../edit-rollouts.js';

fault('separate pages and partial search suppress superseded versions even after reopening',()=>temporary(async home=>{
  const root=home+'/sessions',id=crypto.randomUUID();
  const old={id,path:root+'/rollout-'+id+'.jsonl',preview:'previous'};
  const current={id,path:root+'/rollout-'+id+'_'+crypto.randomUUID()+'.jsonl',preview:'edited'};
  const page=[{thread:old,snippet:'previous'}];
  check.deepEqual(matchingRows(page,indexedPaths(page,root)),[]);
  await check.rejects(currentRows(page,async()=>{throw Error('offline')},root),/offline/);
  const db=new Database(home+'/state_5.sqlite');
  db.exec('CREATE TABLE threads(id TEXT PRIMARY KEY,rollout_path TEXT)');
  db.query('INSERT INTO threads VALUES(?,?)').run(id,current.path);
  db.close();
  const partial=rows=>matchingRows(rows,indexedPaths(rows,root));
  check.deepEqual(partial(page),[]);
  check.deepEqual(partial([{thread:current,snippet:'edited'}]),[{thread:current,snippet:'edited'}]);
  for(const order of [[old,current],[current,old]]){
    const pages=await Promise.all(order.map(row=>currentRows([row],check.fail,root)));
    check.deepEqual(pages.flat(),[current]);
  }
  const fallback=async()=>({thread:current});
  check.deepEqual(await currentRows(page,fallback),[]);
  await check.rejects(currentRows(page,async()=>({thread:{...old,id:'another'}})),/会话已变化/);
}));

rules('sidebar reply marker uses only the last completed answer, without message text',()=>temporary(async home=>{
  const db=new Database(home+'/thread_history_1.sqlite');
  db.exec(`CREATE TABLE thread_turns(thread_id,turn_id,completed_at,rollout_ordinal,status,final_agent_item_id);
    INSERT INTO thread_turns VALUES ('a','first',10,1,'completed','private'),
      ('a','second',10,2,'completed','private'),('a','third',11,3,'interrupted','private'),
      ('a','fourth',12,4,'completed',NULL),('b','other',13,1,'completed','private');`);
  db.close();
  const rows=await currentRows([{id:'a'},{id:'empty'}],check.fail,home+'/sessions');
  check.deepEqual(rows,[{id:'a',cageLastReply:{id:'second',at:10}},{id:'empty',cageLastReply:null}]);
}));
