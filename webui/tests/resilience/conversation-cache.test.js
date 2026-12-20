import {test} from 'bun:test';
import {ConversationIndex} from '../../public/conversation-cache.js';
import {traverse} from '../state-graph.js';
import {check,fc,fault,generated,matrix,rules} from './support.js';

const policy={maxEntries:4,maxBytes:31,maxItemBytes:14,ttl:53};
const index=(state,now=100,scope='session')=>new ConversationIndex(structuredClone(state),scope,now,policy);

rules('cache works at entry and byte limits, and previews never extend their expiry',()=>{
  const cache=index();
  for(const key of ['a','b','c','d'])check.ok(cache.put(key,7,cache.begin()));
  check.equal(cache.find('a').bytes,7);
  check.ok(cache.put('e',10,cache.begin()));
  check.equal(cache.find('b'),null);
  check.equal(cache.bytes,31);
  check.ok(cache.put('e',14,cache.begin()));
  check.equal(cache.find('c'),null);
  check.equal(cache.bytes,28);
  for(const [size,age] of matrix([0,1,14,15],[0,52,53,54,-1])){
    const store=index();
    check.equal(store.put('key',size,store.begin()),size>0&&size<=14);
    const opened=index(store.state,100+age);
    check.equal(!!opened.find('key'),size>0&&size<=14&&age>=0&&age<53);
    check.equal(index(opened.state,153).bytes,0);
  }
});

fault('newer results win despite completion order, duplicate receipt, eviction and restart',()=>{
  let store=index();
  const slowList=store.begin(),old=store.begin(),next=store.begin(),last=store.begin();
  check.ok(store.put('chat',3,next));
  check.ok(store.put('chat',4,last));
  store=index(store.state);
  check.ok(store.put('sidebar',1,slowList));
  check.ok(!store.put('chat',8,old));
  check.ok(!store.put('chat',7,last));
  check.equal(store.find('chat').bytes,4);
  const interrupted=index(store.state);
  interrupted.put('chat',9,interrupted.begin()); // interrupted before commit
  store=index(store.state);
  check.equal(store.find('chat').bytes,4);
  for(let i=0;i<8;i++)check.ok(store.put(String(i),10,store.begin()));
  check.equal(store.find('chat'),null);
  check.ok(!index(store.state).put('chat',8,old));
  check.ok(!index(store.state).put('chat',4,last));
  const delayed=store.begin();
  store.invalidate(['absent']);
  check.ok(!index(store.state).put('absent',3,delayed));
  check.ok(!index(store.state,100,'new-login').put('absent',3,delayed));
  check.ok(store.put('absent',3,store.begin()));
});

fault('bad metadata, clock skew and repeated scope changes fail closed',()=>{
  const a=index();
  const ticket=a.begin();
  a.put('thread',7,ticket);
  const row=a.state.rows[0];
  for(const broken of [null,{},false,[{}],{...a.state,floor:-1},{...a.state,rows:[row,row]},
    {...a.state,rows:[{...row,saved:NaN}]},{...a.state,rows:[{...row,bytes:99}]}]){
    const clean=index(broken);
    check.equal(clean.find('thread'),null);
    check.equal(clean.bytes,0);
    check.ok(!clean.put('thread',7,ticket));
    check.ok(clean.put('other',7,clean.begin()));
    check.equal(index(clean.state).find('other').bytes,7);
  }
  let reopened=a;
  for(const value of ['next','session','next']){
    reopened=index(reopened.state,100,value);
    check.equal(reopened.find('thread'),null);
    check.ok(!reopened.put('thread',7,ticket));
  }
});

generated('cache evictions, overwrites and reopen sequences agree with a bounded reader history',
  fc.array(fc.tuple(fc.constantFrom('write','read','delete','tick','logout'),fc.constantFrom('🔥','__proto__','0','a','b','c'),
    fc.integer({min:0,max:20})),{minLength:25,maxLength:180}),actions=>{
    let cache=index(),now=100;
    const visible=new Map();
    for(const [op,key,n] of actions){
      if(op==='tick')now+=n;
      for(const [id,{saved}] of visible)if(now-saved>=53)visible.delete(id);
      cache=index(cache.state,now);
      if(op==='write'){
        visible.delete(key);
        if(n>0&&n<=14){
          visible.set(key,{n,saved:now});
          while(visible.size>4||[...visible.values()].reduce((s,x)=>s+x.n,0)>31)visible.delete(visible.keys().next().value);
        }
        check.equal(cache.put(key,n,cache.begin()),visible.has(key));
      }
      if(op==='logout'){visible.clear();cache=index(undefined,now)}
      if(op==='read'){
        const item=visible.get(key);
        check.equal(cache.find(key)?.bytes,item?.n);
        if(item){visible.delete(key);visible.set(key,item)}
      }
      if(op==='delete'){visible.delete(key);cache.invalidate([key])}
      check.deepEqual(cache.state.rows.map(x=>[x.key,x.bytes]),[...visible].map(([id,x])=>[id,x.n]));
      check.equal(cache.bytes,[...visible.values()].reduce((s,x)=>s+x.n,0));
    }
  });

// A pending receipt can survive a deletion (blocked) or a session replacement
// (revoked). A full tab restart loses its pending callbacks, retaining only disk.
test('graph: preview reads, pending deliveries, deletions, logout and reopens',async()=>{
  const actions=['request','deliver','read','delete','logout','restart'];
  const expected={
    empty:     ['loading',   'empty', 'empty',     'empty',  'empty',  'empty'],
    loading:   ['loading',   'shown', 'loading',   'blocked','revoked','empty'],
    shown:     ['refreshing','shown', 'shown',     'empty',  'empty',  'shown'],
    refreshing:['refreshing','shown', 'refreshing','blocked','revoked','shown'],
    blocked:   ['loading',   'empty', 'blocked',   'blocked','revoked','empty'],
    revoked:   ['loading',   'empty', 'revoked',   'revoked','revoked','empty']
  };
  let traces=0;
  await traverse('empty',Object.keys(expected),actions,(trace,step)=>{
    traces++;
    let cache=index(),from='empty',ticket;
    for(const action of trace){
      const to=expected[from][actions.indexOf(action)];
      if(action==='request')ticket=cache.begin();
      if(action==='deliver'){
        check.equal(cache.put('chat',4,ticket),from==='loading'||from==='refreshing');
        ticket=null;
      }
      if(action==='delete')cache.invalidate(['chat']);
      if(action==='logout')cache=index();
      if(action==='restart'){cache=index(cache.state);ticket=null}
      check.equal(!!cache.find('chat'),to==='shown'||to==='refreshing');
      check.equal(!!ticket,!['empty','shown'].includes(to));
      step({action,from,to});
      from=to;
    }
  },{pairs:true});
  check.equal(traces,36+216);
});

import {previewPolicy,textPreview} from '../../public/history-preview.js';

rules('only user and assistant text in a verified audience may appear in a preview',()=>{
  const profiles=[{id:'a',shared:true},{id:'b',shared:true},{id:'solo',shared:false}];
  for(const [current,owner,published,ephemeral,cwd,child] of matrix(profiles,profiles,[false,true],
    [false,true],['/workspace/project','/home/dev/project','/other','/workspace/../other'],[false,true])){
    const policy=previewPolicy('session',{current,profiles});
    const thread={id:'thread',cageOwner:owner.id,cageShared:published,ephemeral,cwd,
      parentThreadId:child?'parent':null,preview:'Attached file: "hidden"',turns:[{
        items:[{id:'question',type:'userMessage',content:[{type:'text',text:'raw · 0\nAttached file: "hidden"'},
          {type:'localImage',path:'hidden'}]},
          {type:'reasoning',text:'hidden'},{type:'commandExecution',aggregatedOutput:'hidden'},
          {id:'answer',type:'agentMessage',text:'<b>value</b>',metadata:'hidden'}]
      }]};
    const shared=current.shared&&owner.shared&&published&&!ephemeral&&!child&&
      ['/workspace/project','/home/dev/project'].includes(cwd);
    const visible=!ephemeral&&(current===owner||shared);
    const result=textPreview(thread,policy);
    check.equal(Boolean(result),visible);
    if(!visible)continue;
    check.equal(result.cageShared,shared);
    check.ok(!JSON.stringify(result).includes('hidden'));
    check.deepEqual(result.turns[0].items.map(i=>i.text),['raw · 0\n','<b>value</b>']);
    check.equal(result.cwd,shared?cwd:'');
  }
});

generated('even a large paged conversation keeps only its latest textual suffix',
  fc.integer({min:0,max:230}),count=>{
    const policy=previewPolicy('session');
    const turns=Array.from({length:count},(_,i)=>({items:[{type:'agentMessage',text:String(i)}]}));
    const result=textPreview({id:'thread',turns,olderCursor:'untrusted'},policy);
    check.deepEqual(result.turns.map(t=>t.items[0].text),turns.slice(-20).map(t=>t.items[0].text));
    check.ok(!('olderCursor' in result));
  });

import {openingDraft,composeTarget} from '../../public/sync-composer.js';

rules('verification accepts only a matching native ID or a confirmed shared root',async()=>{
  for(const [shared,id,cageRoot,cageOwner,cwd] of matrix([false,true],['chat','other'],
    [undefined,'chat','other'],[undefined,'viewer'],['','/workspace/project'])){
    const thread={id,cageRoot,cageOwner,cwd};
    let count=0;
    const target=await composeTarget(openingDraft('chat','viewer'),shared,async(method,params)=>{
      count++;
      check.equal(method,shared?'cage/compose':'thread/read');
      check.equal(params.threadId,'chat');
      if(!shared)check.equal(params.includeTurns,false);
      return {thread};
    });
    check.equal(count,1);
    check.equal(Boolean(target),Boolean(cwd&&(!shared||cageOwner)&&(id==='chat'||(shared&&cageRoot==='chat'))));
  }
});

fault('denial and transport failure never use a previously successful read',async()=>{
  const opening=openingDraft('chat','viewer');
  opening.finish({thread:{id:'chat',cwd:'/workspace/demo',cageOwner:'viewer'}});
  for(const message of ['Permission denied','Disconnected','Timeout']){
    await check.rejects(composeTarget(opening,true,async()=>{throw Error(message)}),{message});
  }
  const deferred=Promise.withResolvers(),stale=openingDraft('chat','viewer');
  const pending=composeTarget(stale,true,()=>deferred.promise);
  stale.finish(null);
  deferred.resolve(await opening.loaded);
  await check.rejects(pending,{name:'AbortError'});
});

generated('private thread IDs cannot be redirected by a shared root',fc.tuple(
  fc.string({minLength:1,maxLength:128}),fc.string({minLength:1,maxLength:128})),async([id,other])=>{
  const target=await composeTarget(openingDraft(id),false,async()=>({
    thread:{id:other,cageRoot:id,cwd:'/workspace/project'}
  }));
  check.equal(Boolean(target),id===other);
});

test('graph: legacy composer waits for live history and discards late reads after navigation',async()=>{
  // A read settles only once. A new visit always starts with a new target.
  // Probe is a read-only query, never an instruction to replay a delivery.
  const actions=['read','cancel','visit','probe'];
  const expected={
    loading:['ready','retired','loading','loading'],
    ready:['ready','retired','loading','ready'],
    retired:['retired','retired','loading','retired']
  };
  const reply={thread:{id:'chat',cageOwner:'writer',cwd:'/workspace/demo'}};
  let count=0;
  await traverse('loading',Object.keys(expected),actions,async(trace,step)=>{
    count++;
    let from='loading',opening=openingDraft('chat','writer');
    for(const action of trace){
      const to=expected[from][actions.indexOf(action)];
      if(action==='read')opening.finish(reply);
      if(action==='cancel')opening.finish(null);
      if(action==='visit'){
        opening.finish(null);
        opening=openingDraft('chat','writer');
      }
      if(action==='probe'){
        const probe=composeTarget(opening,true,async()=>{throw Error('Unknown method')});
        if(from==='retired')await check.rejects(probe,{name:'AbortError'});
        else if(from==='ready')check.deepEqual((await probe).thread,reply.thread);
        else{
          // No response is possible yet. Retire this probe after the trace.
          const mark=Symbol();
          check.equal(await Promise.race([probe.catch(()=>null),Promise.resolve(mark)]),mark);
        }
      }
      check.equal(opening.signal.aborted,to==='retired');
      step({action,from,to});
      from=to;
    }
    opening.finish(null);
  },{pairs:true});
  check.equal(count,12+48);
});
