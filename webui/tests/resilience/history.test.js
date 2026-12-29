import {fc,check,generated,rules,fault,matrix} from './support.js';
import {queryHistory} from '../../history-tools.js';
const msg=text=>({role:'user',text});
function collect(messages,limit){
  let cursor={start:1};
  const texts=[];
  while(cursor){
    const {items,next}=queryHistory(messages,'history_read',{...cursor,limit});
    for(const row of items)texts[row.id-1]=(texts[row.id-1]??'')+row.text;
    if(next)check.ok(next.start>cursor.start||next.start===cursor.start&&next.offset>(cursor.offset??0));
    cursor=next;
  }
  return texts;
}
generated('paged reconstruction across UTF-16 and UTF-8 boundaries',fc.tuple(fc.array(fc.constantFrom('中文','😀','\n','ab','"'),{minLength:1,maxLength:25}),fc.integer({min:1,max:20})),([values,limit])=>{
  const texts=values.map(x=>x.repeat(360));
  check.deepEqual(collect(texts.map(msg),limit),texts);
});
rules('around clips both ends of history',()=>{
  const rows=Array.from({length:15},(_,i)=>msg(String(i)));
  for(const [id,radius] of matrix([1,2,8,14,15],[0,1,3,9])){
    const result=queryHistory(rows,'history_around',{id,radius});
    check.deepEqual(result.items.map(x=>x.text),rows.filter((_,i)=>Math.abs(i+1-id)<=radius).map(x=>x.text));
  }
});
fault('lost page and invalid continuation offset allow exact retry',()=>{
  const rows=[msg('😀'.repeat(40000)),msg('end')];
  const next=queryHistory(rows,'history_read',{}).next;
  check.ok(next);
  const read=()=>queryHistory(rows,'history_read',next);
  const first=read();
  check.throws(()=>queryHistory(rows,'history_read',{start:1,offset:1}),/消息偏移/);
  check.deepEqual(read(),first);
  check.deepEqual(collect(rows,2),rows.map(m=>m.text));
});

import {Conversations} from '../../shared-conversations.js';
import {temporary} from './support.js';

async function handoff(run,path=':memory:'){
  const a={id:'a',shared:true},b={id:'b',shared:true},profiles=new Map([[a.id,a],[b.id,b]]);
  const origin={id:'source',cwd:'/workspace/demo',originator:'codex-webui',status:{type:'idle'},
    turns:[{id:'t',status:'completed',items:[{type:'userMessage',content:[{type:'text',text:'before'}]}]}]};
  const target={...origin,id:'copy',turns:[]};
  const state={origin,target,queue:{items:[]},calls:0};
  const worker=async(profile,method,p)=>{
    if(method==='thread/read')return {thread:structuredClone(profile===a?origin:target)};
    if(method==='host/queue')return state.queue;
    if(method==='model/list')return {data:[{model:'test'}]};
    if(method==='thread/start'){await state.onCreate?.();return {thread:target}}
    if(method==='turn/start'){state.calls++;return state.reply?state.reply():{turn:{id:'accepted'}}}
    throw Error(method);
  };
  const open=()=>new Conversations(profiles,worker,path);
  let service=open();
  try{
    const {thread}=await service.read(b,{threadId:'source',owner:'a'});
    const send=()=>service.dispatch(b,{id:1,method:'turn/start',params:{threadId:'source',model:'test',
      input:[{type:'text',text:'next'}],sharedConversation:{owner:'a',revision:'source',digest:thread.cageDigest}}});
    await run(state,send,()=>service.successor('source'),()=>{service.db.close();service=open()});
  }finally{service.db.close()}
}
generated('handoff retry sequences stop after first uncertain or accepted delivery',
  fc.array(fc.constantFrom('reject','timeout','ok','empty'),{minLength:1,maxLength:10}),events=>handoff(async(s,send,link)=>{
    let blocked=false,calls=0;
    for(const event of events){
      s.reply=()=>{
        if(event==='ok')return {turn:{id:'t'}};
        if(event==='empty')return {};
        throw Object.assign(Error(event),{rejected:event==='reject'});
      };
      const response=await send();
      check.equal(response.type,!blocked&&event==='ok'?'rpc/result':'rpc/error');
      if(!blocked){calls++;blocked=event!=='reject';if(blocked)check.equal(link().pending,event==='ok'?0:1)}
      check.equal(s.calls,calls);
    }
  }));
rules('source status, queue and changes while target is opening',async()=>{
  for(const [status,queue,change] of matrix(['idle','notLoaded','systemError','active'],['empty','queued','busy'],['none','cwd','text'])){
    await handoff(async(s,send,link)=>{
      s.origin.status.type=status;
      s.queue={items:queue==='queued'?[{}]:[],busy:queue==='busy'};
      s.onCreate=()=>{
        if(change==='cwd')s.origin.cwd='/workspace/other';
        if(change==='text')s.origin.turns[0].items[0].content[0].text='later';
      };
      const ok=status!=='active'&&queue==='empty'&&change==='none';
      check.equal((await send()).type,ok?'rpc/result':'rpc/error',JSON.stringify({status,queue,change}));
      check.equal(s.calls,Number(ok));check.equal(Boolean(link()),ok);
    });
  }
});
fault('concurrent send, lost receipt and SQLite reopen do not replay delivery',()=>temporary(root=>handoff(async(s,send,link,restart)=>{
  const entered=Promise.withResolvers(),gate=Promise.withResolvers();
  s.reply=()=>{entered.resolve();return gate.promise};
  const first=send();
  await entered.promise;
  check.equal((await send()).type,'rpc/error');
  gate.reject(Error('disconnect'));
  check.equal((await first).type,'rpc/error');
  restart();check.equal(link().pending,1);
  check.equal((await send()).type,'rpc/error');check.equal(s.calls,1);
},root+'/links.sqlite')));

import {importThread,recoveryNote} from '../../thread-import.js';
import {writeFileSync,readFileSync,readdirSync} from 'node:fs';

function importCase(root,items){
  const files=new Map([['original',root+'/original']]);
  const header={type:'session_meta',payload:{id:'original'}};
  const raw=[header,...items].map(x=>JSON.stringify(x)).join('\n')+'\n';
  writeFileSync(root+'/original',raw);
  const s={raw,status:'idle',busy:false,queued:false,inProgress:false,resumes:0,names:0};
  async function request(method,{threadId:id,path}){
    if(method==='thread/resume'){
      files.set(id,path);s.resumes++;
      if(s.fail==='resume')throw Error('lost receipt');
    }
    if(method==='thread/name/set'){s.names++;if(s.fail==='rename')throw Error('disk full')}
    const mismatch=s.fail==='identity'&&id!=='original'&&method==='thread/read';
    return {thread:{id:mismatch?'wrong':id,sessionId:id,path:files.get(id),status:{type:s.status},
      turns:[{status:s.inProgress?'inProgress':'completed',items:s.fail==='history'&&id!=='original'?[]:items}]}};
  }
  s.run=(id='original')=>importThread(id,root,request,{list:()=>({items:s.queued?[{}]:[],busy:s.busy})});
  s.content=id=>readFileSync(files.get(id),'utf8');
  return s;
}
generated('reimport adds exactly one recovery note and preserves ordered messages and tool output',
  fc.array(fc.tuple(fc.constantFrom('response_item','event_msg','compacted'),fc.string({unit:'grapheme',maxLength:20})),{minLength:1,maxLength:10}),
  entries=>temporary(async root=>{
    const items=entries.map(([type,text])=>({type,payload:{text}})),s=importCase(root,items);
    let id='original';
    for(let i=0;i<2;i++){
      const next=(await s.run(id)).thread.id;
      check.notEqual(next,id);id=next;
      const rows=s.content(id).trim().split('\n').map(JSON.parse);
      check.equal(rows[1].payload.content[0].text,recoveryNote);
      check.deepEqual(rows.slice(2).map(({ordinal,...row})=>row),items);
      check.deepEqual(rows.map(x=>x.ordinal),rows.map((_,i)=>i));
    }
    check.equal(s.content('original'),s.raw);
  }));
rules('import requires idle source, no unfinished turn and empty queue',()=>temporary(async root=>{
  const flags=[false,true];
  for(const [status,busy,queued,inProgress] of matrix(['active','idle','notLoaded','systemError'],flags,flags,flags)){
    const s=Object.assign(importCase(root,[{type:'event_msg',payload:{}}]),{status,busy,queued,inProgress});
    const ok=status!=='active'&&!busy&&!queued&&!inProgress;
    if(ok)await s.run();else await check.rejects(s.run(),/队列/);
    check.equal(s.resumes,Number(ok));
  }
}));
fault('truncated data, invalid encoding, uncertain import and readback mismatches preserve source',async()=>{
  for(const fail of ['truncated','encoding','resume','identity','history','rename'])await temporary(async root=>{
    const s=importCase(root,[{type:'event_msg',payload:{text:'text'}}]);s.fail=fail;
    const path=root+'/original';
    if(fail==='truncated')writeFileSync(path,s.raw+'{');
    if(fail==='encoding')writeFileSync(path,Buffer.concat([Buffer.from(s.raw.split('text"}')[0]),Buffer.from([255]),Buffer.from('"}}\n')]));
    const before=readFileSync(path);
    await check.rejects(s.run(),{truncated:SyntaxError,encoding:TypeError,resume:/lost receipt/,identity:/校验失败/,history:/校验失败/,rename:/disk full/}[fail]);
    check.deepEqual(readFileSync(path),before);
    check.equal(s.names,Number(fail==='rename'));
    check.equal(s.resumes,Number(!['encoding','truncated'].includes(fail)));
    check.ok(!readdirSync(root).some(file=>file.endsWith('.tmp')));
  });
});

// Each case owns a fresh link database. Account availability is simulated at
// the worker operation where it matters, including rejection after creation.
const userItem=text=>({type:'userMessage',content:[{type:'text',text}]});
function scenario(){
  const profiles=new Map(['a','b','c'].map(id=>[id,{id,shared:true}]));
  const [a,b,c]=profiles.values();
  const origin={id:'root',originator:'codex-webui',cwd:'/workspace/demo',status:{type:'idle'},
    turns:[{id:'t0',status:'completed',items:[userItem('original')]}]};
  const threads=new Map([['root',{owner:a,thread:origin}]]);
  const s={profiles,a,b,c,origin,threads,offline:new Set(),sends:[],creates:0};
  const service=new Conversations(profiles,async(profile,method,p)=>{
    if(s.offline.has(profile.id))throw Error('offline');
    if(method==='model/list')return {data:s.noModel?[]:[{model:'test'}]};
    if(method==='thread/start'){
      s.creates++;
      if(s.login)throw Error('login_required');
      const thread={...origin,id:'copy'+s.creates,turns:[],status:{type:'idle'}};
      threads.set(thread.id,{owner:profile,thread});
      s.onCreate?.();
      return {thread:structuredClone(thread)};
    }
    const entry=threads.get(p.threadId);
    if(entry?.owner!==profile)throw Error('wrong worker');
    if(method==='host/queue')return {items:[]};
    if(method==='thread/read')return {thread:structuredClone(entry.thread)};
    if(method==='turn/start'){
      s.sends.push({owner:profile.id,params:p});
      if(s.quota)throw Object.assign(Error('usageLimitExceeded'),{rejected:true});
      if(s.uncertain)throw Error('lost receipt');
      const turn={id:'t'+s.creates,status:'completed',items:[userItem(p.input[0].text)]};
      entry.thread.turns.push(turn);
      return {turn};
    }
    throw Error(method);
  },':memory:');
  s.service=service;
  s.view=async target=>(await service.read(target,{threadId:'root',owner:'a',includeActivity:true})).thread;
  s.send=(target,t,text='next')=>service.dispatch(target,{id:1,method:'turn/start',params:{
    threadId:'root',model:'test',input:[{type:'text',text}],
    sharedConversation:{owner:t.cageOwner,revision:t.id,digest:t.cageDigest}}});
  return s;
}
const variants={
  ordinary:t=>{},
  imported:t=>{t.name='old 导入';t.sessionId=t.id},
  fork:t=>{t.forkedFromId='prior'},
  home:t=>{t.cwd='/home/dev'},
  interrupted:t=>{t.turns[0].status='interrupted'},
  tools:t=>t.turns[0].items.push({type:'commandExecution',command:'pwd',aggregatedOutput:'demo-output'}),
  question:t=>t.turns[0].items.push({type:'agentMessage',text:'choose',questions:[{title:'color',options:['red','blue']}]}),
  compacted:t=>t.turns[0].items.push({type:'contextCompaction'}),
  long:t=>t.turns[0].items.push({type:'agentMessage',text:'界'.repeat(61000)}),
  empty:t=>{t.turns=[]},
  hidden:t=>{t.turns[0].items=[{type:'reasoning',summary:'private'}]},
  unfinished:t=>{t.turns[0].status='inProgress'},
  child:t=>{t.parentThreadId='parent'},
  attached:t=>{t.attachedToThreadId='attached'},
  ephemeral:t=>{t.ephemeral=true},
  outside:t=>{t.cwd='/tmp/project'},
  cli:t=>{t.originator='cli'}
};
rules('source account × destination account × conversation type',async()=>{
  const failures=[];
  for(const [from,to,kind] of matrix(['idle','notLoaded','systemError','active','offline','isolated'],
    ['ready','isolated','offline','login','quota','noModel'],Object.keys(variants))){
    const s=scenario();
    try{
      variants[kind](s.origin);
      const transferable=['ordinary','imported','fork','home','interrupted','tools','question','compacted','long'].includes(kind);
      const eligible=transferable&&['idle','notLoaded','systemError'].includes(from);
      const ok=eligible&&to==='ready';
      const visible=!['child','attached','ephemeral','outside','cli'].includes(kind);
      const view=visible?await s.view(s.b):{id:'root',cageOwner:'a',cageDigest:'stale'};
      if(from==='isolated')s.a.shared=false;
      else if(from==='offline')s.offline.add('a');
      else s.origin.status.type=from;
      if(to==='isolated')s.b.shared=false;
      else if(to==='offline')s.offline.add('b');
      else s[to]=true;
      if(!visible)await check.rejects(s.view(s.b),/共享工作区|offline/);
      const reply=await s.send(s.b,view);
      if(reply.type!==(ok?'rpc/result':'rpc/error')||Boolean(s.service.successor('root'))!==ok||
         s.sends.length!==Number(eligible&&['ready','quota'].includes(to))||
         s.creates!==Number(eligible&&['ready','quota','login'].includes(to)))failures.push([from,to,kind]);
      if(ok){
        const {owner,params}=s.sends[0];
        check.equal(owner,'b');check.equal(params.cageThreadRoot,'root');
        const history=params.additionalContext.sharedConversation.value;
        check.ok(history.includes(kind==='long'?'history_notice':'original'));
        if(kind==='tools')check.ok(history.includes('demo-output'));
        if(kind==='question')check.ok(!history.includes('blue'));
      }
    }finally{s.service.db.close()}
  }
  check.deepEqual(failures,[]);
});
generated('multiple writers, return to original account and offline predecessors keep ordered history',
  fc.array(fc.tuple(fc.boolean(),fc.boolean()),{minLength:2,maxLength:7}),async steps=>{
    const s=scenario(),texts=['original'];
    try{
      let writer=s.a;
      for(const [reverse,offline] of steps){
        const choices=[s.a,s.b,s.c].filter(x=>x!==writer),to=choices[Number(reverse)];
        s.offline.clear();
        if(offline)s.offline.add(choices[Number(!reverse)].id);
        const view=await s.view(to),value='message-'+texts.length;
        check.equal(view.cageOwner,writer.id);
        check.equal((await s.send(to,view,value)).type,'rpc/result');
        const sent=s.sends.at(-1);
        check.equal(sent.owner,to.id);
        check.deepEqual(JSON.parse(sent.params.additionalContext.sharedConversation.value).map(m=>m.text),texts);
        check.equal((await s.send(to,view,value)).type,'rpc/error');
        check.equal(s.sends.length,texts.length);
        texts.push(value);writer=to;
      }
    }finally{s.service.db.close()}
  });
fault('unconfirmed first delivery cannot be forwarded to a third account',async()=>{
  const s=scenario();
  try{
    s.uncertain=true;
    check.equal((await s.send(s.b,await s.view(s.b))).type,'rpc/error');
    s.uncertain=false;
    const turns=s.threads.get('copy1').thread.turns;
    for(const items of [[],[{type:'contextCompaction'}]]){
      turns.splice(0,1,{id:'placeholder',items,status:'completed'});
      check.equal((await s.send(s.c,await s.view(s.c))).type,'rpc/error');
    }
    check.equal(s.service.successor('root').pending,1);
    check.equal(s.creates,1);check.equal(s.sends.length,1);
    turns.splice(0,1,{id:'confirmed',items:[userItem('next')],status:'completed'});
    check.equal((await s.send(s.c,await s.view(s.c))).type,'rpc/result');
    check.equal(s.sends.length,2);
  }finally{s.service.db.close()}
});
fault('profile changes while creating the target invalidate both ends of the handoff',async()=>{
  for(const id of ['a','b']){
    const s=scenario();
    try{
      s.onCreate=()=>s.profiles.set(id,{id,shared:false});
      check.equal((await s.send(s.b,await s.view(s.b))).type,'rpc/error',id);
      check.equal(s.sends.length,0);
    }finally{s.service.db.close()}
  }
});
fault('revoking a contributor prevents forwarding its stored history to a third account',async()=>{
  const s=scenario();
  try{
    check.equal((await s.send(s.b,await s.view(s.b))).type,'rpc/result');
    const view=await s.view(s.c);
    s.a.shared=false;
    await check.rejects(s.view(s.c),/共享工作区/);
    check.equal((await s.send(s.c,view)).type,'rpc/error');
    check.equal(s.sends.length,1);
  }finally{s.service.db.close()}
});
fault('a switch between same-named uploads cannot silently swap on handoff',async()=>{
  const s=scenario();
  try{
    const item=s.origin.turns[0].items[0];
    const image=n=>({type:'localImage',path:'/home/dev/.local/share/codex-cage/uploads/attachment-'+n+'/plot.png'});
    item.content.push(image(1));
    const before=await s.view(s.b);
    item.content[1]=image(2);
    const after=await s.view(s.b);
    check.notEqual(before.cageDigest,after.cageDigest);
    check.equal((await s.service.read(s.b,{threadId:'root',owner:'a'})).thread.cageDigest,after.cageDigest);
    check.equal((await s.send(s.b,before)).type,'rpc/error');
    check.equal(s.creates,0);
  }finally{s.service.db.close()}
});

fault('two destinations compete for one source and only the confirmed writer survives',async()=>{
  for(const first of ['b','c']){
    const s=scenario();
    try{
      const winner=s[first],other=winner===s.b?s.c:s.b;
      const [left,right]=await Promise.all([s.view(winner),s.view(other)]);
      const results=await Promise.all([s.send(winner,left),s.send(other,right)]);
      check.deepEqual(results.map(r=>r.type),['rpc/result','rpc/error']);
      check.equal(s.creates,1);
      check.deepEqual(s.sends.map(x=>x.owner),[first]);
      check.equal((await s.view(other)).cageOwner,first);
      check.equal((await s.send(other,right)).type,'rpc/error');
      check.equal(s.sends.length,1);
    }finally{s.service.db.close()}
  }
});
rules('failure followed by transfer to another destination preserves the original task',async()=>{
  for(const [problem,kind] of matrix(['login','quota','noModel','offline'],['ordinary','tools','interrupted','long'])){
    const s=scenario();
    try{
      variants[kind](s.origin);
      const view=await s.view(s.b);
      if(problem==='offline')s.offline.add('b');else s[problem]=true;
      check.equal((await s.send(s.b,view,'declined')).type,'rpc/error');
      check.ok(!s.service.successor('root'));
      if(problem!=='offline')s[problem]=false;
      const retry=await s.view(s.c);
      check.equal(retry.cageOwner,'a');
      check.equal(retry.cageDigest,view.cageDigest);
      check.equal((await s.send(s.c,retry,'accepted')).type,'rpc/result');
      const {owner,params}=s.sends.at(-1);
      check.equal(owner,'c');check.equal(params.input[0].text,'accepted');
      check.ok(!params.additionalContext.sharedConversation.value.includes('declined'));
      check.equal(s.service.successor('root').next,'c');
    }finally{s.service.db.close()}
  }
});

import {traverse} from '../state-graph.js';
import {groupStore} from '../../public/thread-groups.js';
import {storage} from './support.js';
rules('handoff graph: rejected, ambiguous and committed sends across two workers',()=>traverse(
  'ready',['ready','pending','committed'],['reject','lost','success','busy'],(trace,edge)=>handoff(async(s,send,link)=>{
    let state='ready';
    for(const action of trace){
      const from=state,before=s.calls;
      s.queue.busy=action==='busy';
      s.reply=()=>{
        if(action==='success')return {turn:{id:'confirmed'}};
        throw Object.assign(Error(action),{rejected:action==='reject'});
      };
      const response=await send();
      check.equal(s.calls-before,Number(from==='ready'&&action!=='busy'));
      check.equal(response.type,from==='ready'&&action==='success'?'rpc/result':'rpc/error');
      if(from==='ready'&&action==='success')state='committed';
      if(from==='ready'&&action==='lost')state='pending';
      check.equal(link()?.pending,({pending:1,committed:0})[state]);
      edge({action,from,to:state});
    }
  }),{pairs:true}
));
rules('group graph: logical root stays put across storage failures and reload',()=>traverse(
  'none',['none','empty','member'],['create','join','leave','delete','reload','quota'],async(trace,edge)=>{
    const db=storage(),api=groupStore(db,'groups');
    let state='none',id;
    for(const action of trace){
      const from=state;
      if(action==='reload')api.reload();
      else if(action==='quota'){
        const save=db.setItem;db.setItem=()=>{throw Error('full')};
        check.throws(()=>api.change('create',{name:'unused'}),/full/);db.setItem=save;
      }else if(action==='create'){
        if(state==='none'){id=api.change('create',{name:'g'});state='empty'}
        else check.throws(()=>api.change('create',{name:'g'}),/不重复的分组名称/);
      }else if(action==='delete'){
        if(state==='none')check.throws(()=>api.change('remove',{id}),/分组已变化/);
        else{api.change('remove',{id});state='none'}
      }else if(action==='join'&&state==='none')check.throws(()=>api.change('move',{id,threadId:'root'}),/无效的会话或分组/);
      else{
        api.change('move',{id:action==='join'?id:null,threadId:'root'});
        if(state!=='none')state=action==='join'?'member':'empty';
      }
      check.equal(api.all.length,Number(state!=='none'));
      check.equal(api.group({id:'other',cageRoot:'root'})?.name,state==='member'?'g':undefined);
      edge({from,action,to:state});
    }
  }
));

import {MemoryService} from '../../plugins/memory/memory-mcp.js';
import {mkdtempSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
rules('shared memory graph: locked writer, deletion, handoff, switch and worker restart',()=>traverse(
  0,[0,1,2,3],['add','delete','lock','switch','restart'],async(trace,edge)=>{
    const dir=mkdtempSync((existsSync('/dev/shm')?'/dev/shm':tmpdir())+'/graph-');
    const a=new MemoryService(dir);let b=new MemoryService(dir),state=0;
    try{
      for(const action of trace){
        const from=state;
        const add={action:'add',scope:'session',target:'root',text:'Use short paragraphs',pinned:true};
        if(action==='add'){a.store.change(add);state|=1}
        if(action==='delete'&&(state&1)){
          const [{id,version}]=b.store.change({action:'list'}).items;
          b.store.change({action:'delete',id,version});state&=2;
        }
        if(action==='switch'){a.store.change({action:'switch',enabled:!!(state&2)});state^=2}
        if(action==='restart'){b.store.db.close();b=new MemoryService(dir)}
        if(action==='lock'){
          b.store.db.exec('PRAGMA busy_timeout=0');
          a.store.db.exec('BEGIN IMMEDIATE');
          try{check.throws(()=>b.store.change(add),/locked/)}finally{a.store.db.exec('ROLLBACK')}
        }
        const attached=await b.attach({threadId:'next',cageThreadRoot:'root'});
        check.equal(!!attached.additionalContext?.localMemory,state===1);
        check.equal((await a.attach({threadId:'foreign'})).additionalContext?.localMemory,undefined);
        check.equal(a.store.change({action:'list'}).items.length,state&1);
        edge({action,from,to:state});
      }
    }finally{a.store.db.close();b.store.db.close();rmSync(dir,{recursive:true,force:true})}
  }
));

import {threadEvents} from '../../public/thread-events.js';
import {browserReading} from '../../public/browser-reading.js';
rules('browser reading and visibility graph: open, mark, background, archive, restore and receipt noise',()=>traverse(
  0,[0,1,2,3],['mark','open','reply','account','archive','delete','restore'],async(trace,edge)=>{
    let state=0,n=0;
    const db=storage(),local={id:'a'},remote={id:'a',foreign:true};
    const api=threadEvents({state:{threads:[local,remote]},foreign:t=>t.foreign,
      refresh(){},archiveChanged(){},remove(){}});
    for(const action of trace){
      const from=state,reading=browserReading(db,check.fail);
      if(['archive','delete','restore'].includes(action)){
        api.notify('thread/'+({archive:'archived',delete:'deleted',restore:'unarchived'})[action],{threadId:'a'});
        state=action==='restore'?state&1:state|2;
      }else if(action==='mark'){reading.toggle(local);state^=1}
      else if(action==='open'){reading.read(local,true);state&=2}
      else if(action==='reply'){reading.observe(local,{id:String(++n)},{live:true});state|=1}
      else api.notify('thread/readState/changed',{threadId:'a',readState:{revision:'foreign',firstUnread:{}}});
      check.equal(reading.unread(local),!!(state&1));
      check.equal(api.visible(local),!(state&2));check.ok(api.visible(remote));
      edge({from,action,to:state});
    }
  }
));
fault('browser quota failures keep marks in memory and recover on the next write',()=>{
  const db=storage(),put=db.setItem,t={id:'one'};
  let warnings=0;
  const a=browserReading(db,()=>warnings++);
  db.setItem=()=>{throw Error('quota')};
  a.observe(t,{id:'a'});a.observe(t,{id:'b'});
  check.ok(a.unread(t));check.equal(warnings,1);
  db.setItem=put;a.read(t,true);
  check.equal(browserReading(db).unread(t),false);
});
generated('reader sees only new replies across account switches and duplicates',fc.array(fc.boolean(),{minLength:1}),actions=>{
  const db=storage(),a={id:'root'},b={id:'next',cageRoot:'root'};
  actions.forEach((viewing,i)=>{
    const r=browserReading(db),reply={id:String(i),at:i+1};
    r.observe(i%2?a:b,reply,{live:true,viewing});
    r.observe(b,reply);
    check.equal(r.unread(a),!viewing);
  });
});

fault('graph: reopen at durable boundaries never releases a possible delivery',()=>temporary(async root=>{
  for(const phase of [2,1,0]){
    const path=root+'/'+phase,open=()=>new Conversations(new Map(),check.fail,path);
    let service=open();
    service.db.query("INSERT INTO links VALUES('a','b','a','x','y','','[]',?)").run(phase);
    for(let i=0;i<3;i++){
      service.db.close();service=open();
      check.equal(service.successor('a')?.pending,phase===2?undefined:phase);
    }
    service.db.close();
  }
}));

generated('history codec preserves mixed snapshots, changed copies and fork independence',
  fc.array(fc.constantFrom('same','copy','fork'),{minLength:1,maxLength:12}),events=>{
    const s=new Conversations(new Map(),check.fail,':memory:');
    try{
      const rows=[];
      let prev;
      for(const event of events){
        const i=rows.length;
        if(i&&event==='copy')rows[0].path+='x';
        rows.push({path:'x'.repeat(256),id:i});
        const encoded=s.encodeHistory(prev&&event==='fork'?{...prev,originRoot:'a'}:prev,rows);
        check.equal(Array.isArray(JSON.parse(encoded)),!i||event!=='same');
        s.db.query("INSERT INTO links VALUES(?,?,'a','x','y','',?,0)").run(String(i),String(i+1),encoded);
        prev=s.previous(String(i+1));
        check.deepEqual(JSON.parse(prev.history),rows);
        check.equal(s.previous(String(i+1),true).count,rows.length);
      }
    }finally{s.db.close()}
  });

import {renderSummaryThreadId} from '../../public/thread-history.js';
function verifySummary(sequence){
  const node={parentElement:{}};
  for(const [thread,expected] of sequence){
    renderSummaryThreadId(node,thread);
    check.equal(node.textContent,expected);
    check.equal(node.parentElement.hidden,!expected);
  }
}
rules('summary ID follows selection including shared roots and empty drafts',()=>{
  const states=[[null,''],[{},''],[{id:'local'},'local'],[{id:'new',cageRoot:'original'},'original']];
  for(const pair of matrix(states,states))verifySummary(pair);
});
generated('summary ID preserves raw values across repeated changes',fc.array(fc.string({minLength:1})),ids=>{
  verifySummary(ids.flatMap(id=>[[{id},id],[{id:'other',cageRoot:id},id],[null,'']]));
});

function readingStorage(){
  const data=new Map();
  return {get length(){return data.size},key:i=>[...data.keys()][i],getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v)};
}
rules('mark all covers manual and automatic dots, preserving later replies and unrelated data',()=>{
  for(const [manual,live] of matrix([true,false],[true,false])){
    const db=readingStorage(),a={id:'a'},b={id:'b'};
    db.setItem('draft:a','untouched');
    const r=browserReading(db,check.fail);
    if(manual)r.toggle(a);
    if(live)r.observe(b,{id:'first'},{live:true});
    check.equal(r.readAll(),Number(manual)+Number(live));
    check.equal(r.readAll(),0);
    check.equal(db.getItem('draft:a'),'untouched');
    const reload=browserReading(db,check.fail);
    check.ok(!reload.unread(a)&&!reload.unread(b));
    reload.observe(b,{id:'later'},{live:true});
    check.ok(reload.unread(b));
  }
});
fault('mark all respects a newer reply in another tab and local quota fallback',()=>{
  const db=readingStorage(),r=browserReading(db),other=browserReading(db);
  const a={id:'a'},b={id:'b'},c={id:'c'};
  r.toggle(a);r.toggle(b);
  const put=db.setItem;
  db.setItem=()=>{throw Error('quota')};
  r.toggle(c);
  db.setItem=(key,value)=>{
    db.setItem=put;
    other.observe(b,{id:'arrived'},{live:true});
    put(key,value);
  };
  check.equal(r.readAll(),2);
  check.ok(!r.unread(a)&&r.unread(b)&&!r.unread(c));
});
generated('bulk read is idempotent for duplicate logical roots',fc.array(fc.integer({min:1,max:15})),ids=>{
  const db=readingStorage(),r=browserReading(db,check.fail);
  ids.forEach((id,i)=>r.observe({id:'copy-'+i,cageRoot:'root-'+id},{id:String(i)},{live:true}));
  check.equal(r.readAll(),new Set(ids).size);
  check.equal(browserReading(db).readAll(),0);
});

import {threadWriterProfile,threadAddress} from '../../public/account-routing.js';
const current={id:'a',name:'Shared',shared:true},other={...current,id:'b'};
const directory={current,profiles:[current,other]};
rules('writer action follows last worker before owner, by ID even with duplicate names',()=>{
  for(const [owner,writer] of matrix([undefined,'a','b','missing'],[undefined,'a','b','missing'])){
    const thread={cageOwner:owner,cageLastWriter:writer};
    const expected={a:current,b:other,missing:null};
    check.equal(threadWriterProfile(thread,directory),expected[writer||owner||'a']);
    check.equal(threadWriterProfile(thread,null),null);
  }
});
fault('unavailable writer never falls back to a different account',()=>{
  const thread={cageLastWriter:'b',cageOwner:'a'};
  check.equal(threadWriterProfile(thread,{current,profiles:[current]}),null);
  check.equal(threadWriterProfile(thread,directory),other);
});
generated('writer navigation preserves the logical root and the separate revision owner',fc.string({minLength:1}),root=>{
  const thread={id:'revision',cageRoot:root,cageLastWriter:'b',cageOwner:'a'};
  const url=threadAddress('https://example.test/?account=b',thread,threadWriterProfile(thread,directory));
  check.equal(url.searchParams.get('thread'),root);
  check.equal(url.searchParams.get('threadOwner'),'a');
});

import {threadHistory} from '../../public/thread-history.js';

const listRow=n=>({id:'item-'+n,cageRoot:'root-'+n,cageOwner:'writer',name:'任务 '+n+' ⛰️',updatedAt:n+1});
function listing(shared=true){
  const requests=[];
  const history=threadHistory({shared,render(){},rpc(method,params){
    const gate=Promise.withResolvers();
    requests.push({...gate,method,params});
    return gate.promise;
  }});
  return {history,requests};
}
generated('shared preview order, duplicates and interleaved removals preserve only the latest live rows',
  fc.array(fc.tuple(fc.integer({min:0,max:60}),fc.boolean()),{minLength:1,maxLength:96}),async events=>{
    const {history,requests}=listing(),shown=[],expected=new Set(),hidden=new Set();
    const done=history.first(batch=>shown.push(...batch.map(t=>t.id)));
    const [{params,resolve}]=requests;
    for(const [n,remove] of events){
      const row=listRow(n);
      if(remove){
        hidden.add(row.id);history.remove(n%2?row:{id:row.id});
      }else{
        if(!hidden.has(row.id))expected.add(row.id);
        history.listPartial({requestId:params.listKey,data:[row,row]});
      }
      check.deepEqual(shown,[...expected]);
    }
    const all=Array.from({length:61},(_,n)=>listRow(n));
    resolve({data:all,nextCursor:{writer:'next'}});
    check.deepEqual(await done,{data:all.filter(t=>!hidden.has(t.id)),nextCursor:{writer:'next'}});
  });

rules('shared list graph: late packets, deletion, retries and reconnection never regress the displayed list',()=>traverse(
  'idle',['idle','waiting','shown','removed','confirmed','empty','failed','interrupted'],
  ['start','partial','wrong','remove','done','disconnect','restart'],async(trace,edge)=>{
    let state='idle',api=listing(),request,display=[];
    const row=listRow(1),send=id=>api.history.listPartial({requestId:id,data:[row,row]});
    for(const action of trace){
      const from=state,active=['waiting','shown','removed'].includes(from);
      if(action==='start'){
        const old=request;
        display=[];
        const done=api.history.first(batch=>display.push(...batch));
        request={...api.requests.at(-1),done};
        if(active){
          send(old.params.listKey);
          old.resolve({data:[row]});
          await check.rejects(old.done,{silentTransportSwitch:true});
        }
        state='waiting';
      }else if(action==='partial'||action==='wrong'){
        send(action==='partial'?request?.params.listKey:'another tab');
        if(action==='partial'&&from==='waiting')state='shown';
      }else if(action==='remove'){
        api.history.remove(row);display=[];
        if(active)state='removed';
        else if(from==='confirmed')state='empty';
        else if(from==='interrupted')state='failed';
      }else if(action==='done'&&active){
        request.resolve({data:[{...row,name:'final'}]});
        display=(await request.done).data;
        state=from==='removed'?'empty':'confirmed';
      }else if(action==='disconnect'||action==='restart'){
        if(active){
          request.reject(Error('offline'));await check.rejects(request.done,/offline/);
          state=from==='shown'?'interrupted':'failed';
        }
        if(action==='restart'){api=listing();display=[];state='idle'}
      }
      check.deepEqual(display.map(t=>t.name),state==='confirmed'?['final']:['shown','interrupted'].includes(state)?[row.name]:[]);
      edge({action,from,to:state});
    }
  },{pairs:true}
));

fault('list previews survive one offline worker, discard retired writers and stop on route replacement',async()=>{
  for(const mode of ['offline','handoff','revoke','replace','closed']){
    const a={id:'near',shared:true},b={id:'far',shared:true},profiles=new Map([[a.id,a],[b.id,b]]);
    const first=Promise.withResolvers(),gate=Promise.withResolvers(),batches=[];
    const service=new Conversations(profiles,async p=>{
      if(p===a)await gate.promise;
      return {data:[{id:p.id,cwd:'/workspace/demo',originator:'codex-webui'}]};
    },':memory:');
    const start=()=>service.dispatch(a,{id:1,method:'cage/list',params:{listKey:crypto.randomUUID()}},part=>{
      batches.push(part);first.resolve();
      if(mode==='closed')throw Error('client disconnected');
    });
    const run=start();
    try{
      await first.promise;
      if(mode==='handoff')service.db.exec("INSERT INTO links VALUES ('far','near','far','far','near','','[]',0)");
      if(mode==='revoke')profiles.delete('near');
      if(mode==='replace')profiles.set('far',{...b});
      if(mode==='offline')gate.reject(Error('timeout'));else gate.resolve();
      const final=await run;
      check.deepEqual(batches.map(p=>p.data.map(t=>t.id)),[['far']]);
      if(['revoke','replace'].includes(mode))check.equal(final.code,'shared_profiles_changed');
      else if(mode==='offline'){
        check.deepEqual(final.result.unavailable,['near']);
        check.deepEqual(final.result.nextCursor,{near:null});
        check.deepEqual(final.result.data.map(t=>t.id),['far']);
      }else if(mode==='handoff')check.deepEqual(final.result.data.map(t=>[t.id,t.cageRoot]),[['near','far']]);
      else check.equal(final.result.data.length,2);
      profiles.set('near',a);profiles.set('far',b);
      service.call=async p=>({data:[{id:p.id+'-new',cwd:'/workspace/demo',originator:'codex-webui'}]});
      check.deepEqual((await start()).result.data.map(t=>t.id).sort(),['far-new','near-new']);
      check.equal(batches.length,1);
    }finally{gate.resolve();await run;service.db.close()}
  }
});

fault('the HTTP fallback decodes split UTF-8 batches and rejects cross-request or incomplete confirmation',async()=>{
  for(const mode of ['ok','legacy','cut','missing','wrong','late','isolated']){
    const {history,requests}=listing(mode!=='isolated'),seen=[];
    const pending=history.first(batch=>seen.push(...batch));
    const [{method,params,resolve}]=requests;
    const payload={id:2,method,params};
    const row=listRow(1),batch=JSON.stringify({type:'cage/list/partial',params:{requestId:params.listKey,data:[row]}})+'\n';
    const final=JSON.stringify({id:mode==='wrong'?8:2,type:'rpc/result',result:{data:[row]}})+'\n';
    const wire=mode==='missing'?batch:mode==='cut'?batch+final.slice(0,-8):mode==='late'?final+batch:batch+final;
    const bytes=new TextEncoder().encode(wire);
    const response=['legacy','isolated'].includes(mode)?Response.json(JSON.parse(final)):new Response(new ReadableStream({
      start(out){for(const byte of bytes)out.enqueue(Uint8Array.of(byte));out.close()}
    }),{headers:{'content-type':'application/x-ndjson'}});
    const read=history.response(response,payload);
    if(['cut','missing','wrong','late'].includes(mode))await check.rejects(read);
    else check.deepEqual((await read).result,{data:[row]});
    check.deepEqual(seen,['late','isolated','legacy'].includes(mode)?[]:[row]);
    check.equal(Boolean(params.listKey),mode!=='isolated');
    resolve({data:[row]});
    check.deepEqual((await pending).data,[row]);
  }
});

import {olderPage,hasEarlier} from '../../public/history-reader.js';

// Real SQLite links with independent expected rows. Each switch freezes
// all earlier text. Forking changes the logical root, never the old tail.
function linkedPages(widths,{fork=-1,foreign=false,path=':memory:'}={}){
  const profiles=new Map(['a','b','viewer'].map(id=>[id,{id,shared:true}]));
  const owner=i=>i%2?'b':'a',key=i=>i===fork?'branch':'t'+i;
  const expected=[],calls=[],workers=new Map();
  const flags={};
  const call=async(p,method,args)=>{
    const id=args.threadId;
    calls.push({id,method});
    const data=workers.get(id);
    check.equal(p.id,data.owner);
    if(flags.offline===id)throw Error('offline');
    if(method==='thread/turns/list'){
      flags.afterPage?.();
      return {data:data.turns};
    }
    check.equal(method,'thread/read');
    return {thread:{id,cwd:'/workspace/test',originator:'codex-webui',updatedAt:10,status:{type:'idle'},
      turns:args.cageRecent||args.includeTurns?data.turns:[]}};
  };
  const open=()=>new Conversations(profiles,call,path);
  let hub=open(),prior=[],base=null;
  const add=(i,n)=>{
    const turns=Array.from({length:n},(_,j)=>{
      const id=i+'-'+j;
      expected.push(id);
      return {id,status:'completed',items:[{id:'answer-'+id,type:'agentMessage',text:id},
        {type:'reasoning',summary:'hidden'}]};
    });
    workers.set(key(i),{owner:owner(i),turns});
    return turns;
  };
  widths.forEach((n,i)=>{
    if(i===fork){
      hub.db.query('INSERT INTO fork_history VALUES(?,?,0)').run('branch','t'+i);
      base=null;
    }
    for(const {id} of add(i,n))prior.push({id:'shared-'+id,status:'completed',
      items:[{type:'agentMessage',id:'shared-'+id+'-0',text:id,sharedHistory:true}]});
    const value=hub.encodeHistory(base,prior);
    hub.db.query('INSERT INTO links VALUES(?,?,?,?,?,?,?,0)').run(key(i),'t'+(i+1),
      i>=fork&&fork>=0?'branch':'t0',owner(i),owner(i+1),'fixture',value);
    base={history:JSON.stringify(prior)};
  });
  const end=widths.length;
  add(end,1);
  const viewer=profiles.get(foreign?'viewer':owner(end));
  const params={threadId:'t'+end,owner:owner(end),includeActivity:true,cageRecent:true,cageWindow:true};
  const rpc=async(method,p)=>{
    const response=await hub.dispatch(viewer,{method,id:1,params:p});
    if(response.type==='rpc/error')throw Error(response.error);
    return response.result;
  };
  return {params,profiles,calls,flags,expected,rpc,read:async()=> (await rpc('cage/read',params)).thread,
    restart(){hub.db.close();hub=open()},close(){hub.db.close()}};
}

async function prependPage(f,thread){
  const {older,changes}=await olderPage(f.rpc,thread);
  Object.assign(thread,changes);
  thread.turns=older.concat(thread.turns);
}
function checkPage(f,thread){
  const ids=thread.turns.map(t=>t.items[0].text);
  check.deepEqual(ids,f.expected.slice(-ids.length));
  check.equal(hasEarlier(thread),ids.length<f.expected.length);
  check.equal(thread.cagePriorTurns,ids.length-1);
  check.ok(!JSON.stringify(thread.turns.filter(t=>t.id.startsWith('shared-'))).includes('hidden'));
}

generated('shared history paging preserves every turn across fork positions and mixed delta boundaries',
  fc.tuple(fc.array(fc.integer({min:1,max:6}),{minLength:5,maxLength:16}),fc.nat(50),fc.boolean()),
  async([widths,k,foreign])=>{
    const f=linkedPages(widths,{fork:1+k%(widths.length-1),foreign});
    try{
      const thread=await f.read();
      check.equal(thread.cageRoot,'branch');
      check.deepEqual([...new Set(f.calls.map(c=>c.id))],[f.params.threadId]);
      checkPage(f,thread);
      for(let i=0;hasEarlier(thread);i++){
        check.ok(i<widths.length);
        f.calls.length=0;
        await prependPage(f,thread);
        check.ok(new Set(f.calls.map(c=>c.id)).size<=4);
        checkPage(f,thread);
      }
      check.equal(thread.turns.length,f.expected.length);
    }finally{f.close()}
  });

rules('history window graph: interrupted pages, rejected cursors and repeated reads never advance without acknowledgement',
  ()=>traverse('head',['head','middle','complete'],['load','lost','invalid','reopen'],async(trace,step)=>{
    const f=linkedPages([1,1,1,1,1,1]);
    try{
      let thread=await f.read(),state='head';
      for(const action of trace){
        const from=state,before=JSON.stringify(thread);
        if(action==='reopen'){
          thread=await f.read();
          state='head';
        }else if(action==='invalid'){
          await check.rejects(olderPage(f.rpc,{...thread,cagePriorCursor:-1}));
        }else if(state==='complete'){
          await check.rejects(olderPage(f.rpc,thread),/开头/);
        }else if(action==='lost'){
          await check.rejects(olderPage(async(...args)=>{await f.rpc(...args);throw Error('lost')},thread),/lost/);
        }else{
          await prependPage(f,thread);
          state=from==='head'?'middle':'complete';
        }
        if(['invalid','lost'].includes(action))check.equal(JSON.stringify(thread),before);
        checkPage(f,thread);
        check.equal(thread.turns.length,{head:1,middle:4,complete:7}[state]);
        step({action,from,to:state});
      }
    }finally{f.close()}
  },{pairs:true}));

fault('shared history survives worker loss, two database reopens and revocation during a page',()=>temporary(async dir=>{
  for(const foreign of [false,true]){
    const f=linkedPages([1,1,1,1,1,1,1,1],{foreign,path:dir+'/pages-'+foreign});
    try{
      const thread=await f.read();
      f.flags.offline='t7';
      await prependPage(f,thread);
      check.ok(thread.cageActivityMissing);
      checkPage(f,thread);
      f.restart();
      delete f.flags.offline;
      const b=f.profiles.get('b');
      f.flags.afterPage=()=>{b.shared=false};
      if(foreign){
        const before=JSON.stringify(thread);
        await check.rejects(prependPage(f,thread));
        check.equal(JSON.stringify(thread),before);
      }else{
        b.shared=false;
        await prependPage(f,thread);
        checkPage(f,thread);
      }
      b.shared=true;
      delete f.flags.afterPage;
      f.restart();
      while(hasEarlier(thread))await prependPage(f,thread);
      checkPage(f,thread);
      check.equal(thread.turns.length,9);
      check.equal((await f.read()).turns.length,1);
    }finally{f.close()}
  }
}));

import {navigateNewChat,requestedProject,finishNewChat,tabPreferences} from '../../public/new-chat.js';
const projectKeys=['codex-webui-project','codex-webui-active-thread','draft:project:/workspace/a','previous:draft:project:__tasks__'];
const sharedKeys=['draft:thread:a','owner:a','codex-webui-model'];
function separateTab(){
  const session=storage();
  session.setItem('cage:viewer:new-chat-tab','1');
  return session;
}
rules('only project drafts and navigation are private to the new tab and viewer',()=>{
  for(const [id,key] of matrix(['viewer','other'],[...projectKeys,...sharedKeys])){
    const local=storage(),session=separateTab();
    const original=tabPreferences(id,local,storage()),child=tabPreferences(id,local,session);
    const separate=id==='viewer'&&projectKeys.includes(key);
    original.setItem(key,'before');
    check.equal(child.getItem(key),separate?null:'before');
    child.setItem(key,'after');
    check.equal(original.getItem(key),separate?'before':'after');
    check.equal(tabPreferences(id,local,session).getItem(key),'after');
    child.removeItem(key);
    check.equal(original.getItem(key),separate?'before':null);
  }
});
generated('project drafts survive writes, deletion and reload in sibling tabs',
  fc.array(fc.tuple(fc.integer({min:0,max:2}),fc.option(fc.string({maxLength:1024}))),{minLength:1,maxLength:60}),
  actions=>{
    const local=storage(),tabs=[storage(),separateTab(),separateTab()],expected=[null,null,null];
    const key='draft:project:__tasks__';
    const reload=i=>tabPreferences('viewer',local,tabs[i]);
    for(const [i,value] of actions){
      if(value===null)reload(i).removeItem(key);
      else reload(i).setItem(key,value);
      expected[i]=value;
      check.deepEqual(tabs.map((_,n)=>reload(n).getItem(key)),expected);
    }
  });
fault('failed project draft writes in a new tab never fall back to the original tab',()=>{
  const local=storage(),session=separateTab(),key='draft:project:/workspace/a';
  const original=tabPreferences('viewer',local,storage());
  original.setItem(key,'keep');
  const child=tabPreferences('viewer',local,session);
  child.setItem(key,'previous');
  const put=session.setItem;
  session.setItem=()=>{throw Error('quota')};
  for(let attempt=0;attempt<2;attempt++){
    const retry=tabPreferences('viewer',local,session);
    check.throws(()=>retry.setItem(key,'lost'),/quota/);
    check.equal(retry.getItem(key),'previous');
    check.equal(original.getItem(key),'keep');
  }
  session.setItem=put;
  child.setItem(key,'recovered');
  check.equal(child.getItem(key),'recovered');
  check.equal(original.getItem(key),'keep');
});


const newChatUrl='https://fixture.test/?account=viewer';
const newChatDirectory={current:{id:'viewer',shared:true},profiles:[{id:'other',shared:true}]};
generated('new chat on another account keeps project paths out of URLs and leaves both drafts intact',
  fc.tuple(fc.boolean(),fc.oneof(fc.constant('~'),fc.string({maxLength:2048}).map(name=>'/workspace/test-'+encodeURIComponent(name))),
    fc.string({maxLength:2048}),fc.string({maxLength:2048})),([isolated,project,source,target])=>{
    const local=storage(),session=isolated?separateTab():storage();
    const prefs=id=>tabPreferences(id,local,session);
    for(const [id,text] of [['other',source],['viewer',target]]){
      prefs(id).setItem('codex-webui-active-thread','previous');
      prefs(id).setItem('draft:project:'+project,text);
    }
    const urls=[];
    navigateNewChat('other','viewer',project,newChatUrl,session,{assign:url=>urls.push(url)});
    check.deepEqual(urls,[newChatUrl+'#new-chat']);
    const url=new URL(urls[0]);
    check.equal(requestedProject(newChatDirectory,session,url),project);
    check.equal(requestedProject(newChatDirectory,storage(),url),undefined);
    for(const id of ['other','viewer'])check.equal(prefs(id).getItem('codex-webui-active-thread'),'previous');
    check.equal(prefs('other').getItem('draft:project:'+project),source);
    check.equal(prefs('viewer').getItem('draft:project:'+project),target);
  });

rules('only the requested shared account can resume a new chat in a shared project',()=>{
  for(const [source,shared,id,hash,project] of matrix([true,false],[true,false],['viewer','other'],
    ['','#new-chat'],['~','/workspace/demo','/home/dev/中文 目录','/tmp/private','/workspace/../private'])){
    const session=storage(),directory={current:{id,shared},profiles:[{id:'other',shared:source}]};
    navigateNewChat('other','viewer',project,newChatUrl,session,{assign(){}});
    const allowed=source&&shared&&id==='viewer'&&hash&&['~','/workspace/demo','/home/dev/中文 目录'].includes(project);
    check.equal(requestedProject(directory,session,{hash}),allowed?project:undefined);
  }
});

fault('new chat graph: interrupted account navigation leaves no stale project on retry',async()=>{
  const states=['original','pending','ready'];
  // Only the originating page can request navigation. Only a destination
  // with a pending request can finish it. Other actions keep the same page.
  await traverse('original',states,['write fails','navigation fails','open','clear fails','finish','reload'],async(trace,step)=>{
    const session=storage(),url=new URL('https://fixture.test/?account=other');
    const requested=()=>requestedProject(newChatDirectory,session,url);
    const fail=()=>{throw Error('interrupted')};
    let state='original';
    for(const action of trace){
      const before=state;
      if(state==='original'&&['write fails','navigation fails','open'].includes(action)){
        const start=()=>navigateNewChat('other','viewer','/workspace/new',newChatUrl,
          action==='write fails'?{...session,setItem:fail}:session,
          {assign:action==='navigation fails'?fail:href=>{url.href=href}});
        if(action==='open'){start();state='pending'}
        else check.throws(start,/interrupted/);
      }else if(state==='pending'&&['clear fails','finish'].includes(action)){
        const finish=()=>finishNewChat(action==='clear fails'?{...session,removeItem:fail}:session,url,
          {replaceState:(_,__,href)=>{url.href=new URL(href,url).href}});
        if(action==='clear fails')check.throws(finish,/interrupted/);
        else finish();
        state='ready';
      }
      check.equal(requested(),state==='pending'?'/workspace/new':undefined);
      check.equal(url.searchParams.get('account'),state==='original'?'other':'viewer');
      step({from:before,action,to:state});
    }
  },{pairs:true});
});

import {RecentHistory,PendingReads,appendedTurns} from '../../public/recent-history.js';
import {projectionRevision,ProjectionCache} from '../../projection-cache.js';

generated('warm history retains only bounded complete display entries and never paging authority',
  fc.array(fc.tuple(fc.integer({min:0,max:12}),fc.integer({min:0,max:90}),fc.boolean()),{minLength:1,maxLength:80}),ops=>{
    const recent=new RecentHistory(4,850,500);
    for(const [id,n,earlier] of ops){
      const turns=Array.from({length:n},(_,i)=>({id:i}));
      recent.save(id,turns,earlier);
      const item=recent.get(id);
      if(!n)check.equal(item,undefined);
      else{
        const trimmed=JSON.stringify(turns).length>500;
        check.deepEqual(JSON.parse(item.data),trimmed?turns.slice(-20):turns);
        check.equal(item.earlier,trimmed||earlier);
        check.deepEqual(Object.keys(item).sort(),['data','earlier']);
      }
      check.ok(recent.units<=850&&recent.entries.size<=4);
      check.equal(recent.units,[...recent.entries.values()].reduce((n,r)=>n+r.data.length,0));
    }
    recent.clear();
    check.equal(recent.units,0);
    check.equal(recent.entries.size,0);
  });

rules('warm history keeps a prefix only on a strict append',()=>{
  const a={id:'a',text:'before'},b={id:'b'};
  for(const next of [[],[a],[b],[b,a],[{...a,text:'after'},b]])check.equal(appendedTurns([a],next),null);
  check.deepEqual(appendedTurns([a],[a,b]),[b]);
});

// A settled or invalidated read has no reuse authority. An old completion
// cannot retire a new request. Writes and reconnects both revoke sharing.
rules('pending history graph: read sharing, settlement, deadlines and invalidation',
  ()=>traverse('empty',['empty','pending'],['open','expire','write','disconnect','success','failure'],async(trace,step)=>{
    const reads=new PendingReads(),waiters=[];
    const load=()=>{const d=Promise.withResolvers();waiters.push(d);return d.promise};
    let active=null,state='empty',time=0;
    for(const action of trace){
      const from=state,old=active;
      if(action==='open'||action==='expire'){
        if(action==='expire')time+=3000;
        active=reads.read('a',load,'thread',time);
        if(from==='pending'&&action==='open')check.equal(active,old);
        else check.notEqual(active,old);
        state='pending';
      }else{
        if(action==='success'&&active){waiters.at(-1).resolve('ok');check.equal(await active,'ok')}
        if(action==='failure'&&active){waiters.at(-1).reject(Error('lost'));await check.rejects(active,/lost/)}
        if(action==='write'||action==='disconnect')reads.clear();
        active=null;state='empty';
      }
      check.equal(reads.requests.size,state==='pending'?1:0);
      step({action,from,to:state});
    }
    for(const d of waiters)d.resolve('retired');
    if(active)await active;
  },{pairs:true}));

fault('late history replies cannot retire replacement reads or merge account identities',async()=>{
  const reads=new PendingReads(),a=Promise.withResolvers(),b=Promise.withResolvers();
  const old=reads.read('a',()=>a.promise,'thread',0);
  const fresh=reads.read('a',()=>b.promise,'thread',3000);
  reads.invalidate('unrelated');
  a.resolve('old');check.equal(await old,'old');
  check.equal(reads.read('a',check.fail,'thread',3010),fresh);
  check.equal(await reads.read('b',async()=>'other','thread',3010),'other');
  b.resolve('latest');check.equal(await fresh,'latest');
  check.equal(reads.requests.size,0);
});

fault('worker restart, rollout replacement, active writer and missing storage invalidate a projection',()=>temporary(async dir=>{
  const path=dir+'/example',thread={id:'t',path,status:{type:'notLoaded'}};
  const version=()=>projectionRevision(dir,thread,'epoch');
  check.equal(version(),undefined);
  writeFileSync(path,'first');
  const before=version();
  check.ok(before);
  check.notEqual(projectionRevision(dir,thread,'other'),before);
  writeFileSync(path,'second');
  check.notEqual(version(),before);
  thread.status.type='active';
  check.equal(version(),undefined);
  const cache=new ProjectionCache(),viewer={},writer={};
  for(let i=0;i<70;i++)cache.put(i,viewer,writer,{text:'x'.repeat(200)});
  check.equal(cache.entries.size,16);
  check.equal(cache.get(0,viewer,writer),undefined);
  check.equal(cache.get(69,viewer,writer).text.length,200);
  check.equal(cache.get(69,viewer,{}),undefined);
  check.equal(cache.get(68,{},writer),undefined);
}));
