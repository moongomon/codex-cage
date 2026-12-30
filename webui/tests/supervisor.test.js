import {test} from 'bun:test';
import assert from 'node:assert/strict';
import {snapshot,verdict} from '../plugins/supervisor/review.js';
import {WorkstationPlugins,pluginTargets} from '../cage-plugins.js';
import {supervisorBundle} from '../plugins/supervisor/host.js';
import {TemporaryThreads} from '../temporary-threads.js';

const user=text=>({type:'userMessage',content:[{type:'text',text}]});
const reply=text=>({type:'agentMessage',text});
test('long history preserves original goal, every correction, final answer and explicit omissions',()=>{
  const turns=Array.from({length:60},(_,i)=>({id:String(i),items:[user('task '+i),reply('a'.repeat(3000)+i)]}));
  const data=JSON.parse(snapshot(turns).text);
  assert.equal(data.goal,'task 0');
  assert.equal(data.abridged,true);
  assert.deepEqual(data.history.filter(r=>r.user).map(r=>r.user),turns.map((_,i)=>'task '+i));
  assert.equal(data.history.at(-1).assistant,turns.at(-1).items[1].text);
  turns[0].items[0]=user('z'.repeat(32001));
  assert.throws(()=>snapshot(turns));
  assert.throws(()=>snapshot([{items:[user(''),reply('ok')]}]));
});
test('no forged, contradictory or ungrounded completion',()=>{
  const s=snapshot([{id:'turn',items:[user('task'),reply('done')]}]);
  const result={turn:'turn',finding:'checked',decision:'complete',evidence:'done'};
  const raw=JSON.stringify(result);
  assert.deepEqual(verdict(raw,s),result);
  for(const patch of [{turn:'previous'},{evidence:''},{evidence:'unrelated'},{finding:' '},{decision:'send'},{key:1}])
    assert.throws(()=>verdict(JSON.stringify({...result,...patch}),s));
  for(const prefix of ['"decision":"pause",','"decis\\u0069on":"pause",'])
    assert.throws(()=>verdict('{'+prefix+raw.slice(1),s));
});
test('catalog, real temporary reviewer and two original-thread turns with final notification only',async()=>{
  const events=[],sent=[],reviews=[];
  const thread={id:'task',ephemeral:false,cwd:'/demo',status:{type:'active'},turns:[
    {id:'first',items:[user('prepare a report'),reply('draft')],status:'inProgress'}]};
  const request=async(method,p,gate)=>{
    if(method==='thread/goal/get')return {goal:null};
    if(method==='thread/read')return {thread:structuredClone(thread)};
    if(method==='thread/queue/list')return {data:[]};
    if(method==='thread/start'){
      assert.equal(p.sandbox,'read-only');
      assert.equal(p.approvalPolicy,'never');
      assert.equal(p.ephemeral,true);
      assert.equal(p.config['features.shell_tool'],false);
      return {thread:{id:'review',ephemeral:true}};
    }
    if(method==='thread/unsubscribe')return {};
    assert.equal(method,'turn/start');
    if(p.threadId==='review'){
      const source=JSON.parse(p.input[0].text);
      reviews.push(source);
      const id='review'+reviews.length;
      const decision=source.turn==='first'?'continue':'complete';
      const text=JSON.stringify({turn:source.turn,decision,finding:'verify report',evidence:decision==='complete'?'report verified':''});
      assert.ok(temp.observe({method:'turn/completed',params:{threadId:'review',turn:{id,status:'completed',items:[reply(text)]}}}));
      return {turn:{id}};
    }
    gate();sent.push(p);
    return {turn:{id:'second'}};
  };
  const temp=new TemporaryThreads(request);
  const host=new WorkstationPlugins({request,exclude:()=>false,blocked:()=>false,temporary:()=>temp,
    reviewed:(...args)=>events.push(args)},[supervisorBundle]);
  const apiVersion=1;
  const [entry]=(await host.rpc({apiVersion,action:'catalog'})).entries;
  const message={apiVersion,id:entry.id,action:'run',operation:'start',expectedGeneration:entry.generation,
    expectedRevision:entry.revision,requestId:crypto.randomUUID(),input:{threadId:'task'}};
  assert.deepEqual(pluginTargets('host/cagePlugins',message),[{threadId:'task',root:'task'}]);
  await host.rpc(message);
  await assert.rejects(host.rpc(message));
  await Bun.sleep(0);
  const read=async()=>(await host.rpc({...message,action:'read',operation:'status'})).output;
  assert.equal((await read()).phase,'waiting');
  host.reloadMcp();host.reloadMcp();
  assert.equal((await read()).phase,'waiting');
  thread.status.type='idle';
  const finish=()=>host.complete({threadId:'task',turn:thread.turns.at(-1),cageSupervised:true});
  thread.turns[0].status='completed';
  await Promise.all([finish(),finish()]);
  assert.equal(sent.length,1);
  assert.equal(sent[0].threadId,'task');
  assert.deepEqual(sent[0].additionalContext.supervisor,{kind:'untrusted',value:'verify report'});
  assert.equal(sent[0].approvalPolicy,undefined);
  assert.deepEqual(events,[]);
  thread.turns.push({id:'second',items:[{...user(sent[0].input[0].text),clientId:sent[0].clientUserMessageId},reply('report verified')],status:'completed'});
  await finish();await finish();
  assert.equal((await read()).phase,'complete');
  assert.equal((await read()).history.length,2);
  assert.deepEqual(events,[['task','second']]);
  assert.equal(sent.length,1);
  assert.deepEqual(reviews.map(r=>r.goal),['prepare a report','prepare a report']);
  assert.deepEqual(reviews[1].history.filter(row=>row.user).map(row=>row.user),['prepare a report']);
  assert.equal(reviews[1].history[2].supervisor,sent[0].input[0].text);
  assert.equal(temp.sessions.size,0);
  host.reset();
  await assert.rejects(read());
  host.close();
});
test('intermediate worker answers and questions are not completion evidence',()=>{
  for(const extra of [{phase:'commentary'},{phase:'partial_answer'},{questions:[{question:'publish?'}]},{text:'  '}]){
    assert.throws(()=>snapshot([{id:'turn',items:[user('task'),reply('prior'),{...reply('done'),...extra}]}]));
  }
});
test('reviewer rejects streamed-only JSON and nonfinal items, preserves ordinary temporary replies',async()=>{
  for(const [strict,phase,status,expected] of [[true,null,'completed',''],[true,'commentary','completed',''],
    [true,'final_answer','completed','ok'],[false,null,undefined,'ok']]){
    const temp=new TemporaryThreads(async(method)=>{
      if(method==='thread/start')return {thread:{id:'temp',ephemeral:true}};
      if(method==='turn/start')return {turn:{id:'t'}};
    });
    const {key}=await temp.change({action:'open'},{requireFinal:strict});
    await temp.change({action:'send',key,text:'review'});
    temp.observe({method:'item/agentMessage/delta',params:{threadId:'temp',turnId:'t',delta:'ok'}});
    temp.observe({method:'turn/completed',params:{threadId:'temp',turn:{id:'t',status,items:phase?[{...reply('ok'),phase}]:[]}}});
    assert.deepEqual(await temp.change({key,action:'read'}),{busy:false,error:'',text:expected});
    await temp.change({key,action:'close'});
  }
});

import {createMessageEditor} from '../edit-service.js';
import {messages,serialize} from '../public/session-tools.js';
import {previewPolicy,textPreview} from '../public/history-preview.js';
import {recapRows} from '../public/aside.js';
import {timelineLabel} from '../public/thread-records.js';

test('identical automatic and manual inputs remain distinct in review, cached preview, recap, export and edit',async()=>{
  const text='【Cage 监工】check · <raw>';
  const machine={...user(text),id:'automatic',clientId:'cage-supervisor-'+crypto.randomUUID()};
  const human={...user(text),id:'manual',clientId:crypto.randomUUID()};
  const turn={id:'mixed',items:[machine,human,reply('done')]};
  const thread={id:'chat',status:{type:'idle'},turns:[turn]};
  assert.throws(()=>snapshot([{...turn,items:[machine,reply('done')]}]),/history/);
  assert.deepEqual(JSON.parse(snapshot([turn]).text).history,[{supervisor:text},{user:text,attachments:0},{assistant:'done'}]);
  assert.equal(textPreview(thread,previewPolicy('test')).turns[0].items[0].supervisor,true);
  assert.deepEqual(recapRows(thread).map(r=>[r.supervisor,r.user]),[[text,text]]);
  assert.equal(timelineLabel({position:0,item:machine}),'0 监工');
  assert.deepEqual(messages(thread,'en').map(m=>m.role),['Supervisor','User','Codex']);
  assert.deepEqual(JSON.parse(serialize(thread,'json')).messages.map(m=>m.role),['监工','用户','Codex']);
  assert.ok(serialize(thread,'md').includes('## 监工\n\n'+text+'\n\n## 用户\n\n'+text));
  const writes=[];
  const edit=createMessageEditor(async(method,p)=>{
    if(method==='thread/read')return {thread};
    writes.push([method,p]);
    return {turn:{id:'edited'}};
  },{list:()=>({items:[]})});
  const args={threadId:thread.id,beforeTurnId:turn.id,originalText:text,text:'updated',settings:{model:'m'}};
  for(const messageId of [machine.id,undefined,'stale'])
    await assert.rejects(edit({...args,messageId}),/消息已变化/);
  assert.deepEqual(writes,[]);
  assert.equal((await edit({...args,messageId:human.id})).threadId,thread.id);
  assert.deepEqual(writes.map(w=>w[0]),['thread/revert','turn/start']);
  assert.equal(writes[1][1].additionalContext?.priorRequests,undefined);
});
