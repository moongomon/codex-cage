import {test} from 'bun:test';
import {fc,check,generated,rules,fault,matrix} from './support.js';
import {traverse} from '../state-graph.js';
import {recentDialogue,retitle} from '../../thread-retitle.js';
import {ThreadTitles,generateTitle} from '../../thread-titles.js';
import {TemporaryThreads} from '../../temporary-threads.js';
import {Conversations} from '../../shared-conversations.js';
import {supervisorMessageId} from '../../public/message-source.js';

const turn=(text,id='turn')=>({id,status:'completed',items:[
  {type:'userMessage',content:[{type:'text',text:text+'\nAttached file: PRIVATE\n[附件] PRIVATE'},{type:'localImage',path:'PRIVATE'}]},
  {type:'commandExecution',aggregatedOutput:'PRIVATE'},
  {type:'agentMessage',phase:'commentary',text:'PRIVATE'},
  {type:'reasoning',summary:['PRIVATE']},
  {type:'agentMessage',phase:'final_answer',text:'Answer'}
]});
const params={threadId:'chat',expectedName:'Original'};
function fixture(){
  const thread={id:'chat',name:'Original',cwd:'/workspace/fixture',status:{type:'idle'},ephemeral:false,originator:'codex-webui'};
  const f={thread,turns:[turn('Latest','last'),turn('Initial','first')],titles:new ThreadTitles(),inputs:[],writes:[],current:true};
  async function request(method,p,guard){
    check.equal(p.threadId,'chat');
    await f.before?.(method);
    if(method==='thread/read')return {thread:{...thread}};
    if(method==='thread/turns/list')return {data:f.turns};
    check.equal(method,'thread/name/set');
    guard();
    f.writes.push(p.name);
    if(f.error==='disk')throw Error('disk');
    thread.name=p.name;
    if(f.error==='lost')throw Error('lost');
    return {};
  }
  f.run=(action,extra={})=>f.titles.edit('chat',signal=>retitle({...params,action,...extra},{
    request,signal,current:()=>f.current,generate:async source=>{
      f.inputs.push(source);
      await f.gate?.promise;
      return 'Suggested';
    }
  }));
  return f;
}

test('title suggestions use existing dialogue, never attachment metadata or supervisory instructions',async()=>{
  const f=fixture(),prior=structuredClone(f.turns);
  f.turns.unshift({items:[{type:'userMessage',clientId:supervisorMessageId(),content:[{type:'text',text:'PRIVATE'}]},
    {type:'agentMessage',text:'PRIVATE'}]});
  const suggestion=await f.run('preview');
  check.deepEqual(f.inputs.map(s=>JSON.parse(s)),[[{user:'Initial',assistant:'Answer'},{user:'Latest',assistant:'Answer'}]]);
  check.equal(f.thread.name,'Original');
  check.equal(suggestion.name,'Suggested');
  check.equal((await f.run('apply',{...suggestion,name:'Swapped suggestion'})).reason,'changed');
  check.deepEqual(await f.run('apply',suggestion),{name:'Suggested'});
  check.equal(f.thread.name,'Suggested');
  check.deepEqual(f.writes,['Suggested']);
  check.deepEqual(f.turns.slice(1),prior);
  check.equal(f.inputs.length,1);
});

generated('recent transcript keeps at most eight turns in order and only visible Unicode text',
  fc.array(fc.integer({min:0,max:5000}),{maxLength:30}),lengths=>{
    const texts=lengths.map((n,i)=>i+'😀'.repeat(n));
    const source=recentDialogue(texts.map(x=>turn(x)));
    check.ok(source.isWellFormed()&&source.length<=32000);
    check.deepEqual(source?JSON.parse(source):[],texts.slice(0,8).reverse().map(s=>({user:s.slice(0,1000).toWellFormed(),assistant:'Answer'})));
  });

rules('title preview and apply reject unavailable chats before content and never rename empty chats',async()=>{
  for(const [status,kind,empty,action] of matrix(['idle','notLoaded','systemError','active','unknown'],
    ['normal','ephemeral','archived','moved','different','renamed'],[true,false],['preview','apply'])){
    const f=fixture(),proposal=await f.run('preview');
    f.inputs.length=0;
    f.thread.status={type:status};
    Object.assign(f.thread,{ephemeral:{ephemeral:true},archived:{path:'/data/archived_sessions/a'},
      different:{id:'another'},renamed:{name:'manual'}}[kind]);
    f.current=kind!=='moved';
    if(empty)f.turns=[turn('   ')];
    const original=structuredClone(f.thread);
    const result=await f.run(action,action==='apply'?proposal:{});
    const eligible=['idle','notLoaded','systemError'].includes(status)&&kind==='normal';
    check.equal(result.reason,!eligible?'changed':empty?'empty':undefined);
    const ok=eligible&&!empty;
    check.equal(f.inputs.length,Number(ok&&action==='preview'));
    check.deepEqual(f.writes,ok&&action==='apply'?['Suggested']:[]);
    check.deepEqual(f.thread,ok&&action==='apply'?{...original,name:'Suggested'}:original);
  }
});

rules('only the authorized shared head can receive a title request on its own worker',async()=>{
  const actor={id:'viewer',shared:true},writer={id:'writer',shared:true},privateActor={id:'isolated',shared:false};
  const people=new Map([actor,writer,privateActor].map(p=>[p.id,p]));
  const f=fixture(),calls=[];
  const gateway=new Conversations(people,async(profile,method,p)=>{
    if(method==='thread/read')return {thread:f.thread};
    check.equal(method,'host/thread/retitle');
    calls.push([profile.id,p]);
    return {name:'Suggested'};
  },':memory:');
  try{
    for(const [viewer,visible,link,action] of matrix([actor,privateActor],[true,false],
      ['none','old','head','pending'],['preview','apply'])){
      gateway.db.exec('DELETE FROM links');
      if(link!=='none')gateway.db.query('INSERT INTO links VALUES(?,?,?,?,?,?,?,?)')
        .run(link==='old'?'chat':'before',link==='old'?'after':'chat','root','viewer','writer','','[]',Number(link==='pending'));
      f.thread.cwd=visible?'/workspace/fixture':'/out';
      calls.length=0;
      const reply=await gateway.dispatch(viewer,{method:'host/thread/retitle',
        params:{...params,owner:'writer',action,text:'PRIVATE'}});
      const allowed=viewer===actor&&visible&&['none','head'].includes(link);
      check.equal(reply.type,allowed?'rpc/result':'rpc/error');
      check.deepEqual(calls.map(([id])=>id),allowed?['writer']:[]);
      check.ok(!JSON.stringify(calls).includes('PRIVATE'));
    }
  }finally{gateway.db.close()}
});

fault('late preview after handoff cannot block a writer or authorize a stale save',async()=>{
  const actor={id:'viewer',shared:true},writer={id:'writer',shared:true};
  const profiles=new Map([actor,writer].map(p=>[p.id,p]));
  const f=fixture(),started=Promise.withResolvers(),finish=Promise.withResolvers();
  let writes=0;
  const gateway=new Conversations(profiles,async(profile,method,p)=>{
    check.equal(profile,writer);
    if(method==='thread/read')return {thread:f.thread};
    if(p.action==='preview'){started.resolve();return finish.promise}
    writes++;
  },':memory:');
  const call=action=>gateway.dispatch(actor,{method:'host/thread/retitle',params:{...params,owner:'writer',action}});
  try{
    const pending=call('preview');
    await started.promise;
    await gateway.exclusive('chat',async()=>{
      gateway.db.query('INSERT INTO links VALUES(?,?,?,?,?,?,?,?)')
        .run('chat','new','chat','writer','viewer','','[]',0);
    });
    finish.resolve({name:'Late',revision:'old'});
    check.equal((await pending).type,'rpc/error');
    check.equal((await call('apply')).type,'rpc/error');
    check.equal(writes,0);
  }finally{gateway.db.close()}
});

fault('restart, overlapping preview, concurrent rename and stale history at save boundaries',async()=>{
  const f=fixture();
  f.gate=Promise.withResolvers();
  const stale=f.run('preview');
  while(!f.inputs.length)await Bun.sleep(1);
  check.equal((await f.run('preview')).reason,'changed');
  f.titles.reset();
  f.gate.resolve();
  check.equal((await stale).reason,'failed');
  const proposal=await f.run('preview');
  f.turns[0]=turn('Edited','last');
  check.equal((await f.run('apply',proposal)).reason,'changed');
  for(const method of ['thread/read','thread/turns/list','thread/name/set']){
    const next=await f.run('preview');
    f.before=m=>{if(m===method){f.thread.name='Manual';f.titles.cancel('chat')}};
    const result=await f.run('apply',next).catch(()=>({reason:'changed'}));
    check.equal(result.reason,'changed');
    check.equal(f.thread.name,'Manual');
    check.equal(f.writes.length,0);
    f.before=null;f.thread.name='Original';
  }
  check.equal((await f.run('apply',await f.run('preview'))).name,'Suggested');
  check.deepEqual(f.writes,['Suggested']);
  check.equal(f.titles.edits.size,0);
});

fault('temporary thread closes on rejected sends, malformed output, interruption and timeout',async()=>{
  for(const failure of ['send','interrupted','timeout','malformed','commentary','ok']){
    const controller=new AbortController(),calls=[];
    const temp=new TemporaryThreads(async(method,p)=>{
      calls.push(method);
      if(method==='config/read')return {config:{mcp_servers:{demo:{enabled:true}}}};
      if(method==='thread/start'){
        check.equal(p.sandbox,'read-only');
        check.equal(p.approvalPolicy,'never');
        check.equal(p.config.mcp_servers.demo.enabled,false);
        check.equal(p.config['features.shell_tool'],false);
        return {thread:{id:'temp',ephemeral:true}};
      }
      check.equal(p.threadId,'temp');
      if(method==='turn/start'){
        if(failure==='send')throw Error('disconnected');
        if(failure==='timeout')controller.abort();
        else temp.observe({method:'turn/completed',params:{threadId:'temp',turn:{id:'reply',
          status:failure==='interrupted'?'interrupted':'completed',items:[{type:'agentMessage',
          phase:failure==='commentary'?'commentary':'final_answer',text:failure==='malformed'?'?':'{"title":"Suggestion"}'}]}}});
        return {turn:{id:'reply'}};
      }
    });
    const result=await generateTitle(temp,'text','fixture',controller.signal,true).catch(()=>null);
    check.equal(result??null,failure==='ok'?'Suggestion':null);
    check.deepEqual(calls,['config/read','thread/start','turn/start',...failure==='timeout'?['turn/interrupt']:[],'thread/unsubscribe']);
    check.equal(temp.sessions.size,0);
  }
});

test('graph: original, preview, stale, saved and lost receipt across retries and reopen',async()=>{
  // The browser discards the proposal when reopening. Unknown is a committed
  // write with no receipt. Retrying that stale revision cannot write twice.
  const transitions={
    initial:{preview:'ready',rename:'manual'},
    ready:{save:'saved',lose:'unknown',rename:'manual',reopen:'initial'},
    manual:{},saved:{rename:'manual'},unknown:{rename:'manual',reopen:'saved'}
  };
  await traverse('initial',Object.keys(transitions),['preview','save','lose','disk','rename','reopen','invalid'],async(trace,step)=>{
    const f=fixture();
    let proposal,state='initial';
    for(const action of trace){
      const from=state;
      state=transitions[from][action]||from;
      const n=f.writes.length;
      if(action==='preview'){
        const result=await f.run('preview');
        if(result.name)proposal=result;
      }else if(action==='rename')f.thread.name='Manual';
      else if(action==='reopen'){f.titles.reset();f.titles=new ThreadTitles();proposal=null}
      else if(action==='invalid')await check.rejects(f.run(action));
      else{
        f.error=action==='save'?null:action==='lose'?'lost':'disk';
        const write=f.run('apply',proposal||{});
        if(from==='ready'&&f.error)await check.rejects(write,new RegExp(f.error));
        else check.equal((await write).name,from==='ready'?'Suggested':undefined);
      }
      check.equal(f.writes.length-n,Number(from==='ready'&&['save','lose','disk'].includes(action)));
      check.equal(f.thread.name,state==='manual'?'Manual':['saved','unknown'].includes(state)?'Suggested':'Original');
      check.equal(f.titles.edits.size,0);
      step({from,to:state,action});
    }
  },{pairs:true});
});
