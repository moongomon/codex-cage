import {test} from 'bun:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {MemoryService} from '../plugins/memory/memory-mcp.js';
import {reviewHistory} from '../plugins/memory/memory-review.js';
import {traverse} from './state-graph.js';

const request='请用中文回答',canonical='默认用中文回答。';
const list=api=>api.change({action:'list'});
const complete=(api,id,status='completed')=>api.completed({turn:{id,status}});
const submit=(api,id,threadId,text=request)=>api.submitted(id,{
  threadId,cwd:'/demo',input:[{type:'text',text}]
});

async function fixture(run){
  const home=mkdtempSync(join(existsSync('/dev/shm')?'/dev/shm':tmpdir(),'learning-'));
  const clock=Date.now,workers=[];
  let time=Date.UTC(2026,0,1,12),counter=0;
  Date.now=()=>time;
  function reopen(i){
    workers[i]?.store.db.close();
    const api=workers[i]=new MemoryService(home);
    api.store.db.exec('PRAGMA busy_timeout=0');
    api.store.embed=async()=>null;
    api.remote=async()=>assert.fail('unexpected provider call');
  }
  try{
    reopen(0);reopen(1);
    const [original]=(await workers[0].change({action:'add',scope:'session',target:'other',text:'unrelated'})).items;
    const send=async(i,root,text=request)=>{
      const id='turn-'+(++counter);
      submit(workers[i],id,root,text);
      await complete(workers[i],id);
      return id;
    };
    const check=async(count,automatic=false,pending=0)=>{
      for(const api of workers){
        const {items,learning,error}=await list(api);
        assert.equal(error,undefined);
        assert.equal(learning.pending,pending);
        assert.deepEqual(items.filter(r=>r.id===original.id),[original]);
        const notes=items.filter(r=>r.id!==original.id);
        assert.deepEqual(notes.map(r=>[r.scope,r.text]),automatic?[['global',canonical]]:[]);
        assert.deepEqual(learning.autoIds,notes.map(r=>r.id));
        assert.deepEqual(learning.candidates.map(r=>[r.scope,r.text,r.count]),
          count?[['global',canonical,count]]:[]);
        assert.deepEqual(await api.recall({threadId:'fresh',query:'计算 2+3'}),
          automatic?[{scope:'global',text:canonical}]:[]);
      }
    };
    await run({home,workers,reopen,send,check,advance:(days=1)=>{time+=days*86400000}});
  }finally{
    Date.now=clock;
    for(const api of workers)api.store.db.close();
    rmSync(home,{recursive:true,force:true});
  }
}

// Bits encode independent logical conversations, not account or turn IDs.
// All observations here occur on one UTC date, so no subset qualifies yet.
// 8 states, 40 edges and 200 ordered adjacent pairs, including every replay.
test('graph: shared evidence survives handoff and cold reopen',()=>traverse(
  0,[0,1,2,3,4,5,6,7],['A','B','C','handoff','restart'],(trace,edge)=>fixture(async({workers,reopen,send,check})=>{
    let state=0;
    for(const action of trace){
      const from=state;
      if(action==='restart'){
        reopen(0);reopen(1);
      }else{
        const account=Number(action==='handoff'||action==='B');
        const thread=action==='handoff'?'copy-A':action;
        if(action==='handoff')await workers[1].attach({threadId:thread,cageThreadRoot:'A'});
        const id=await send(account,thread);
        await complete(workers[account],id);
        await workers[1-account].learn.drain();
        state|={A:1,B:2,C:4,handoff:1}[action];
      }
      await check([1,2,4].filter(bit=>state&bit).length);
      edge({action,from,to:state});
    }
  }),{pairs:true}
),30000);

// One accepted input. No second submission is possible for this trace.
// Restart discards an in-flight turn, never a committed learning job.
// 4 states, 20 edges and 100 adjacent pairs including two failed recoveries.
test('graph: late, duplicate and interrupted receipts at the durable queue boundary',()=>traverse(
  'accepted',['accepted','lost','queued','learned'],['finish','interrupt','restart','drain','busy'],
  (trace,edge)=>fixture(async({workers,reopen,check})=>{
    let state='accepted';
    submit(workers[0],'id','A');
    for(const action of trace){
      const from=state;
      if(action==='finish'||action==='interrupt'){
        await complete(workers[0],'id',action==='finish'?'completed':'interrupted');
        if(state==='accepted')state=action==='finish'?'queued':'lost';
      }else if(action==='restart'){
        reopen(0);reopen(1);
        if(state==='accepted')state='lost';
      }else if(action==='busy'){
        const db=workers[0].store.db;
        db.exec('BEGIN IMMEDIATE');
        try{
          try{await workers[1].learn.drain()}catch(e){assert.match(e.message,/locked|busy/i)}
        }finally{db.exec('ROLLBACK')}
      }else{
        await workers[1].learn.drain();
        if(state==='queued')state='learned';
      }
      await check(Number(state==='learned'),false,Number(state==='queued'));
      edge({action,from,to:state});
    }
  }),{pairs:true}
),30000);

test('fault: reversal of completion order and lost undo response cannot revive a preference',()=>fixture(
  async({workers,send,check,reopen,advance})=>{
    submit(workers[0],'late','A');
    await send(1,'B');
    advance();
    await send(1,'C');
    await complete(workers[0],'late');
    await Promise.all(workers.map(api=>api.learn.drain()));
    await check(0,true);
    const snapshot=await list(workers[1]);
    const [id]=snapshot.learning.autoIds;
    const {version}=snapshot.items.find(row=>row.id===id);
    for(const bad of [version+1,version-1,undefined,null,String(version),true]){
      await assert.rejects(workers[1].change({action:'autoUndo',id,version:bad}),/已变化/);
      assert.deepEqual(await list(workers[0]),snapshot);
    }
    reopen(1);
    submit(workers[0],'in-flight','D');
    await workers[1].change({action:'autoUndo',id,version});
    await assert.rejects(workers[0].change({action:'autoUndo',id,version}),/已变化/);
    reopen(1);
    await check(0);
    await complete(workers[0],'in-flight');
    for(const root of ['E','F','G']){
      advance();
      await send(0,root);
    }
    await workers[1].learn.drain();
    reopen(0);
    await check(0);
  }
));

// Stop exactly before/after the outermost SQLite commit. A marker is sent
// only once the child itself sees the staged effect. No result is returned
// to the caller, which must reconcile from the shared store before acting.
function crash(home,phase,commit){
  const child=Bun.spawnSync([process.execPath,'-e',`
    import {writeSync} from 'node:fs';
    import assert from 'node:assert/strict';
    import {MemoryService} from './plugins/memory/memory-mcp.js';
    Date.now=()=>Date.UTC(2026,0,2,12);
    const api=new MemoryService(process.env.HOME);
    api.store.embed=async()=>null;
    const db=api.store.db;
    db.exec('BEGIN IMMEDIATE');
    if(process.env.STEP==='enqueue'){
      api.submitted('third',{threadId:'C',cwd:'/demo',input:[{type:'text',text:'请用中文回答'}]});
      await api.completed({turn:{id:'third',status:'completed'}});
      assert.equal((await api.change({action:'list'})).learning.pending,1);
    }else{
      await api.learn.drain();
      const result=await api.change({action:'list'});
      assert.equal(result.learning.pending,0);
      assert.equal(result.learning.autoIds.length,1);
    }
    if(process.env.COMMIT==='yes')db.exec('COMMIT');
    writeSync(1,'ready');
    process.kill(process.pid,'SIGKILL');
  `],{cwd:join(import.meta.dir,'..'),timeout:10000,
    env:{HOME:home,STEP:phase,COMMIT:commit?'yes':'no',CAGE_MEMORY_MODEL_DIR:''}});
  assert.equal(child.stdout.toString(),'ready',child.stderr.toString());
  assert.equal(child.signalCode,'SIGKILL');
}

test('fault: SIGKILL on both sides of enqueue and promotion commits, then another crash during recovery',()=>fixture(
  async({home,workers,reopen,send,advance,check})=>{
    await send(0,'A');
    await send(1,'B');
    await workers[0].learn.drain();
    await check(2);
    advance();
    for(const phase of ['enqueue','promote']){
      for(const commit of [false,false,true]){
        crash(home,phase,commit);
        reopen(0);reopen(1);
        assert.equal(workers[0].store.db.query('PRAGMA integrity_check').get().integrity_check,'ok');
        if(phase==='enqueue')await check(2,false,Number(commit));
        else await check(commit?0:2,commit,Number(!commit));
      }
    }
    await workers[1].learn.drain();
    await check(0,true);
    await workers[0].change({action:'add',scope:'global',text:'next operation'});
    assert.equal((await list(workers[1])).items[0].text,'next operation');
  }
),60000);

// Two reviewers hold the same snapshot. Only the first disposition may win.
// Clearing all suggestions never removes a saved entry or a topic refusal.
// 4 states, 16 edges and 64 ordered adjacent pairs.
test('graph: stale decisions from another account cannot overwrite the first review',()=>traverse(
  'open',['open','saved','rejected','cleared'],['save','reject','clear','restart'],
  (trace,edge)=>fixture(async({workers,reopen,send,check})=>{
    await send(0,'A');
    await workers[1].learn.drain();
    await check(1);
    const [{id,text,scope,target}]=(await list(workers[0])).learning.candidates;
    const save={action:'candidateSave',id,text,scope,target};
    const reject={action:'candidateReject',id};
    let state='open',index=0;
    for(const action of trace){
      const from=state,api=workers[index++%2];
      if(action==='restart'){
        reopen(0);reopen(1);
      }else if(action==='clear'){
        await api.change({action:'candidateClear'});
        if(state==='open')state='cleared';
      }else{
        const disposition=api.change(action==='save'?save:reject);
        if(state==='open'){
          await disposition;
          state=action==='save'?'saved':'rejected';
        }else await assert.rejects(disposition);
      }
      if(state==='saved'){
        for(const reader of workers){
          const {items,learning}=await list(reader);
          assert.deepEqual(items.map(r=>r.text),[canonical,'unrelated']);
          assert.deepEqual(learning.candidates,[]);
          assert.deepEqual(learning.autoIds,[]);
          assert.deepEqual(await reader.recall({threadId:'fresh',query:'计算 2+3'}),[{scope:'global',text:canonical}]);
        }
      }else await check(Number(state==='open'));
      edge({action,from,to:state});
    }
    if(state==='rejected'||state==='cleared'){
      await send(1,'B');
      await workers[0].learn.drain();
      await check(Number(state==='cleared'));
    }
  }),{pairs:true}
),30000);

test('fault: explicit preference supersedes a learned rule despite a late observation',async()=>{
  for(const language of ['中文','英文'])await fixture(async({workers,send,reopen,check,advance})=>{
    await send(0,'A');
    await send(1,'B');
    advance();
    await send(0,'C');
    await workers[1].learn.drain();
    await check(0,true);
    submit(workers[0],'lagging','D');
    await send(1,'E','以后都用'+language+'回答');
    await complete(workers[0],'lagging');
    reopen(1);
    await workers[1].learn.drain();
    const expected='默认用'+language+'回答。';
    for(const api of workers){
      assert.deepEqual(await api.recall({threadId:'fresh',query:'回答'}),[{scope:'global',text:expected}]);
      const {items,learning}=await list(api);
      assert.deepEqual(items.map(r=>r.text),[expected,'unrelated']);
      assert.deepEqual(learning.autoIds,[]);
      assert.deepEqual(learning.candidates,[]);
    }
  });
});

test('fault: failed promotion preserves the job through lease expiry and repeated restart',()=>fixture(
  async({workers,send,advance,reopen,check})=>{
    await send(0,'A');
    await send(1,'B');
    await workers[0].learn.drain();
    advance();
    await send(0,'C');
    for(let i=0;i<2;i++){
      workers[0].store.db.exec(`CREATE TEMP TRIGGER no_writes BEFORE INSERT ON notes
        BEGIN SELECT RAISE(ABORT,'simulated write failure'); END`);
      await assert.rejects(workers[0].learn.drain(),/simulated write failure/);
      reopen(0);
      await workers[1].learn.drain();
      await check(2,false,1);
      advance(31/86400);
    }
    await workers[1].learn.drain();
    await check(0,true);
  }
));

test('fault: disconnected local history review resumes without counting copied or live turns twice',()=>fixture(
  async({workers,send,reopen,advance,check})=>{
    const first=Date.now();
    const live=await send(0,'A');
    advance();
    await workers[1].attach({threadId:'copy',cageThreadRoot:'A'});
    let failing=true;
    const read=async(method,{cursor,threadId})=>{
      if(method==='thread/list'){
        if(cursor&&failing)throw Error('simulated disconnect');
        const ids=cursor?['C']:['A','copy','B'];
        return {data:ids.map(id=>({id,updatedAt:Date.now()/1000})),nextCursor:cursor?null:'next'};
      }
      assert.equal(method,'thread/read');
      return {thread:{id:threadId,cwd:'/demo',turns:[{
        id:threadId==='A'?live:'history-'+threadId,
        status:'completed',startedAtMs:threadId==='C'?Date.now():first,
        items:[{type:'userMessage',content:[{type:'text',text:request}]}]
      }]}};
    };
    const review=()=>reviewHistory(workers[1],read,()=>false);
    await assert.rejects(review(),/simulated disconnect/);
    reopen(1);
    await workers[1].learn.drain();
    await check(2);
    failing=false;
    await review();
    await workers[0].learn.drain();
    await check(0,true);
    await review();
    await check(0,true);
    workers[1].learn.invalidate('C',['history-C']);
    await check(2);
  }
));

test('fault: first handoff during a writer lock counts once across review and restart',()=>fixture(
  async({workers,send,advance,check,reopen})=>{
    const [a,b]=workers;
    await send(0,'A');
    advance();
    await send(1,'B');
    await a.learn.drain();
    await check(2);
    a.store.db.exec('BEGIN IMMEDIATE');
    try{
      const attached=await b.attach({threadId:'copy',cageThreadRoot:'A',input:[{type:'text',text:request}]});
      assert(!('cageThreadRoot' in attached));
      b.submitted('copy-turn',attached);
    }finally{a.store.db.exec('ROLLBACK')}
    await complete(b,'copy-turn');
    await a.learn.drain();
    await check(2);
    const until=performance.now()+2000;
    while(a.store.root('copy')!=='A'&&performance.now()<until)await Bun.sleep(10);
    assert.equal(a.store.root('copy'),'A');
    reopen(1);
    const copy={id:'copy',updatedAt:Date.now()/1000,turns:[{id:'copy-turn',startedAtMs:Date.now(),
      status:'completed',items:[{type:'userMessage',content:[{type:'text',text:request}]}]}]};
    await reviewHistory(workers[1],async m=>m==='thread/list'?{data:[copy]}:{thread:copy},()=>false);
    await a.learn.drain();
    await check(2);
    await send(1,'C');
    await a.learn.drain();
    await check(0,true);
  }
));

test('fault: late history and receipts cannot relearn an edited preference across workers',()=>fixture(
  async({workers,send,advance,reopen,check})=>{
    const [a,b]=workers;
    await send(0,'A');
    advance();
    await send(1,'B');
    const id=await send(0,'C');
    await b.learn.drain();
    await check(0,true);
    const old={id:'C',updatedAt:Date.now()/1000,turns:[{id,startedAtMs:Date.now(),status:'completed',
      items:[{type:'userMessage',content:[{type:'text',text:request}]}]}]};
    const started=Promise.withResolvers(),reply=Promise.withResolvers();
    const reading=reviewHistory(b,async method=>{
      if(method==='thread/list')return {data:[old]};
      started.resolve();
      return reply.promise;
    },()=>false);
    await started.promise;
    submit(b,id,'C');
    const {createMessageEditor}=await import('../edit-service.js');
    let reject=true;
    const edit=createMessageEditor(async(method,params)=>{
      if(method==='thread/read')return {thread:{...old,status:{type:'idle'},cwd:'/demo'}};
      if(method==='thread/revert')return {thread:{id:'C'}};
      assert.equal(method,'turn/start');
      const sent=await a.attach(params);
      assert.equal(sent.additionalContext?.localMemory,undefined);
      assert(!('cageReplacedTurns' in sent));
      if(reject)throw Object.assign(Error('expected rejection'),{rejected:true});
      return {turn:{id:'replacement'}};
    },{list:()=>({busy:false,items:[]})},{prepare:()=>({restore(){}})},(thread,ids)=>a.invalidate(thread,ids));
    const args={threadId:'C',beforeTurnId:id,text:'计算三加六',settings:{model:'fixture'}};
    await assert.rejects(edit(args),/expected rejection/);
    await check(0,true);
    reject=false;
    await edit(args);
    await check(2);
    reply.resolve({thread:old});
    await reading;
    await complete(b,id);
    reopen(0);
    await workers[0].learn.drain();
    await check(2);
    await send(1,'C');
    await workers[0].learn.drain();
    await check(0,true);
    advance(32);
    await workers[0].learn.drain();
    assert.equal(b.store.db.query('SELECT count(*) n FROM learning_retractions').get().n,0);
  }
));

// Two possible first writers, 3 states, 12 edges and 48 adjacent pairs.
// An acknowledged save and a lost reply have the same persisted outcome.
test('graph: equivalent manual writes and retries across two accounts',()=>traverse(
  'empty',['empty','A','B'],['A','B','lostReply','restart'],(trace,edge)=>fixture(async({workers,reopen})=>{
    const texts={A:'默认使用中文回答',B:'请始终用中文回复'};
    const unrelated=(await list(workers[0])).items[0];
    let state='empty',original;
    for(const action of trace){
      const from=state;
      if(action==='restart'){reopen(0);reopen(1)}
      else{
        const who=action==='lostReply'?'B':action;
        const result=await workers[Number(who==='B')].change({action:'add',scope:'global',text:texts[who],pinned:who==='A'});
        if(action==='lostReply')reopen(1);
        else assert.equal(result.duplicateId,original?.id);
        if(state==='empty')state=who;
      }
      for(const api of workers){
        const rows=(await list(api)).items;
        if(state==='empty')assert.deepEqual(rows,[unrelated]);
        else{
          original??={...rows[0],text:texts[state],pinned:state==='A',version:1,scope:'global',target:'',enabled:true};
          assert.deepEqual(rows,[original,unrelated]);
        }
      }
      edge({from,to:state,action});
    }
  }),{pairs:true}
));

test('fault: manual similarity during concurrent changes, failed encoder and stale review',async()=>{
  for(const action of ['edit','disable','delete','off','race','offline','timeout','lock']){
    await fixture(async({workers,reopen})=>{
      const [a,b]=workers;
      const add=text=>({action:'add',scope:'global',text});
      const [first,other]=(await b.change(add('请保留原始文件名'))).items;
      const gate=Promise.withResolvers(),started=Promise.withResolvers();
      a.store.embed=async texts=>{
        assert.deepEqual(texts,['默认使用中文回答',first.text]);
        started.resolve();
        await gate.promise;
        if(action==='offline')throw Error('encoder unavailable');
        if(action==='timeout')return null;
        return texts.map(()=>Float32Array.of(1));
      };
      const pending=a.change(add('默认使用中文回答'));
      await started.promise;
      if(action==='edit'||action==='disable')await b.change({...first,action:'edit',enabled:action==='edit',text:'保留附件扩展名'});
      if(action==='delete')await b.change({...first,action:'delete'});
      if(action==='race')await b.change(add('请始终用中文回复'));
      if(action==='off'){
        await b.change({action:'provider',provider:'off'});
        await b.change({action:'provider',provider:'builtin'});
      }
      if(action==='lock')b.store.db.exec('BEGIN IMMEDIATE');
      gate.resolve();
      if(action==='off')await assert.rejects(pending,/设置已变化/);
      else if(action==='lock'){
        try{await assert.rejects(pending,/busy|locked/)}finally{b.store.db.exec('ROLLBACK')}
      }else await pending;
      reopen(0);reopen(1);
      const rows=(await list(workers[1])).items;
      assert.deepEqual(rows.at(-1),other);
      const before=['off','lock'].includes(action);
      const expected=action==='race'?'请始终用中文回复':'默认使用中文回答';
      assert.deepEqual(rows.slice(0,-1).map(r=>r.text),[
        ...before?[]:[expected],...action==='delete'?[]:[['edit','disable'].includes(action)?'保留附件扩展名':first.text]
      ]);
      const retried=await workers[0].change(add('请始终用中文回复'));
      assert.equal(retried.items.length,rows.length+Number(before));
      assert.equal(retried.items[0].text,before?'请始终用中文回复':expected);
    });
  }
});

test('fault: split writes commit together, survive lost receipts, and recheck competing accounts',()=>fixture(
  async({workers,reopen})=>{
    const [a,b]=workers;
    const add=text=>({action:'add',scope:'global',pinned:true,text});
    const [prior]=(await a.change(add('保留已有文件名'))).items;
    const batch=add('始终使用中文回答，请保持内容简洁，先给结论');
    const gate=Promise.withResolvers(),started=Promise.withResolvers();
    a.store.embed=async()=>{started.resolve();await gate.promise;return null};
    const pending=a.change(batch);
    await started.promise;
    const [language]=(await b.change(add('默认使用中文回复'))).items;
    gate.resolve();
    const saved=await pending;
    assert.deepEqual(saved.parts.map(r=>r.status),['duplicate','saved','saved']);
    assert.deepEqual(saved.items.filter(r=>r.scope==='global').slice(2),[language,prior]);
    reopen(0);reopen(1);
    const before=(await list(workers[0])).items;
    assert.deepEqual((await workers[1].change(batch)).items,before);
    const write={...add('先给结论，保持简洁'),scope:'project',target:'/new'};
    for(let i=0;i<2;i++){
      workers[0].store.db.exec(`CREATE TEMP TRIGGER fail_second BEFORE INSERT ON notes
        WHEN new.text='保持简洁' BEGIN SELECT RAISE(ABORT,'injected storage failure'); END`);
      await assert.rejects(workers[0].change(write),/injected storage failure/);
      assert.deepEqual((await list(workers[1])).items,before);
      assert.equal(workers[1].store.db.query('SELECT count(*) n FROM pins').get().n,4);
      reopen(0);
    }
    const result=await workers[0].change(write);
    assert.deepEqual(result.items.slice(0,2).map(r=>r.text),['保持简洁','先给结论']);
    assert.deepEqual(result.items.slice(2),before);
    reopen(0);reopen(1);
    assert.deepEqual((await workers[1].change(write)).items,result.items);
  }
));

// The original language stays fixed. A second language or two detail levels
// cannot coexist. 3 states, 18 edges and 108 ordered adjacent pairs.
test('graph: partial conflicts, lost receipts and independent preference removal',()=>traverse(
  'empty',['empty','short','long'],['short','long','lost','remove','editConflict','restart'],
  (trace,edge)=>fixture(async({workers,reopen})=>{
    const {items:baseline}=await workers[0].change({action:'add',scope:'global',text:'默认使用中文回复'});
    const texts={short:'保持简洁',long:'详细回答'};
    let state='empty',note,step=0;
    for(const action of trace){
      const from=state,api=workers[step++%2];
      const revision=note??{id:999,version:1};
      if(action==='restart'){reopen(0);reopen(1)}
      else if(action==='remove'){
        const removal=api.change({action:'delete',id:revision.id,version:revision.version});
        if(note){await removal;note=undefined;state='empty'}
        else await assert.rejects(removal,/变化/);
      }else if(action==='editConflict'){
        await assert.rejects(api.change({...revision,action:'edit',enabled:true,text:'用英文回答，先给结论'}),note?/冲突/:/变化/);
      }else{
        const key=action==='lost'?'short':action;
        const language=key==='short'?'请用中文回复':'请用英文回答';
        const result=await api.change({action:'add',scope:'global',text:language+'，'+texts[key],pinned:true});
        if(action==='lost')reopen((step-1)%2);
        else assert.deepEqual(result.parts.map(p=>p.status),[
          key==='short'?'duplicate':'conflict',state==='empty'?'saved':state===key?'duplicate':'conflict'
        ]);
        if(!note)state=key;
      }
      for(const reader of workers){
        const {items}=await list(reader);
        if(state!=='empty')note??={...baseline[0],id:items[0].id,text:texts[state],pinned:true};
        assert.deepEqual(items,note?[note,...baseline]:baseline);
      }
      edge({from,to:state,action});
    }
  }),{pairs:true}
),30000);

const defaults={version:1,recall:88.5,similar:93.5,conversations:3,related:90};
const saveThresholds=(api,p)=>api.change({action:'thresholds',...defaults,...p});

// Both editors started from revision 1. Only one can win, including after
// losing the reply and reopening both clients. 3 states, 12 edges, 48 pairs.
test('graph: threshold updates tolerate stale writers and lost receipts',()=>traverse(
  'initial',['initial','A','B'],['A','B','lost','restart'],(trace,edge)=>fixture(async({workers,reopen})=>{
    const choices={initial:defaults,A:{version:2,recall:70,similar:81.1,conversations:2,related:77.7},
      B:{version:2,recall:99.9,similar:82.2,conversations:10,related:100}};
    const baseline=await list(workers[0]);
    let state='initial';
    for(const action of trace){
      const from=state;
      if(action==='restart'){reopen(0);reopen(1)}
      else{
        const actor=action==='lost'?'B':action;
        const call=saveThresholds(workers[Number(actor==='B')],{...choices[actor],version:1});
        if(state==='initial'){
          const response=await call;
          if(action!=='lost')assert.deepEqual(response.thresholds,choices[actor]);
          state=actor;
        }else await assert.rejects(call,/已变化/);
        if(action==='lost')reopen(1);
      }
      for(const api of workers)assert.deepEqual(await list(api),{...baseline,thresholds:choices[state]});
      edge({action,from,to:state});
    }
  }),{pairs:true}
),30000);

test('fault: threshold write rollback, contention, restart and legacy defaults preserve notes and evidence',()=>fixture(
  async({workers,reopen,advance,send,check})=>{
    await send(0,'A');
    await send(1,'B');
    advance();
    await send(1,'C');
    await workers[0].learn.drain();
    await check(0,true);
    const baseline=await list(workers[1]);
    workers[1].store.db.close();
    workers[0].store.db.exec('DROP TABLE memory_thresholds; ALTER TABLE memory_candidates DROP COLUMN minimum');
    workers[1]=undefined;
    for(let i=0;i<2;i++){
      reopen(0);reopen(1);
      for(const api of workers)assert.deepEqual(await list(api),baseline);
      const db=workers[0].store.db;
      db.exec('BEGIN IMMEDIATE');
      try{await assert.rejects(saveThresholds(workers[1],{recall:70}),/locked|busy/)}
      finally{db.exec('ROLLBACK')}
      db.exec(`CREATE TEMP TRIGGER fail_clock BEFORE UPDATE ON recall_clock
        BEGIN SELECT RAISE(ABORT,'injected clock failure'); END`);
      await assert.rejects(saveThresholds(workers[0],{recall:70}),/injected clock failure/);
      assert.deepEqual(await list(workers[1]),baseline);
    }
    reopen(0);
    await saveThresholds(workers[1],{recall:70,conversations:10});
    reopen(1);
    for(const api of workers){
      assert.deepEqual(await list(api),{...baseline,thresholds:{...defaults,version:2,recall:70,conversations:10}});
      assert.equal(api.store.db.query('PRAGMA integrity_check').get().integrity_check,'ok');
    }
    await check(0,true);
  }
));

test('rules: learning thresholds span two dates and keep the original evidence requirement on replacement',async()=>{
  for(let minimum=2;minimum<=10;minimum++)await fixture(async({workers,send,check,advance,reopen})=>{
    await saveThresholds(workers[0],{conversations:minimum});
    const ids=[];
    for(let i=0;i<minimum;i++){
      if(i===1)advance();
      ids.push(await send(i%2,'root-'+i));
      await workers[1-i%2].learn.drain();
      if(!i){
        await send(0,'root-0');
        await workers[0].learn.drain();
      }
      await check(i+1<minimum?i+1:0,i+1===minimum);
    }
    const before=(await list(workers[1])).items;
    const different=minimum===2?10:2;
    await saveThresholds(workers[0],{version:2,conversations:different});
    reopen(0);reopen(1);
    for(const api of workers){
      assert.deepEqual((await list(api)).items,before);
      const turn=await api.attach({threadId:'root-1',cageReplacedTurns:[ids[1]]});
      assert(!turn.additionalContext?.localMemory);
    }
    const last=await send(1,'extra');
    await workers[0].learn.drain();
    const stillValid=await workers[1].attach({threadId:'extra',cageReplacedTurns:[last]});
    assert(JSON.parse(stillValid.additionalContext.localMemory.value).some(n=>n.text===canonical));
    workers[1].invalidate('extra',[last]);
    await check(0,true);
    workers[1].invalidate('root-1',[ids[1]]);
    await check(minimum-1);
  });
  await fixture(async({workers,send,check,advance})=>{
    await saveThresholds(workers[1],{conversations:2});
    for(const thread of ['A','B','C'])await send(0,thread);
    await workers[1].learn.drain();
    await check(3);
    advance();
    await send(0,'D');
    await workers[0].learn.drain();
    await check(0,true);
  });
});

test('fault: in-flight recall, similarity review and learning use the latest shared thresholds',async()=>{
  for(const mode of ['recall','manual','learn','allow'])await fixture(async({workers,send,advance,reopen})=>{
    const [a,b]=workers;
    const original=await a.change({action:'add',scope:'global',text:'保留文件原名'});
    const {items:before}=original;
    const wait=Promise.withResolvers(),entered=Promise.withResolvers();
    const delay=async texts=>{
      entered.resolve();await wait.promise;
      return texts.map((_,i)=>i?Float32Array.of(0.91):Float32Array.of(1));
    };
    if(mode==='recall'){
      const background={async run(){entered.resolve();await wait.promise;return [{scope:'global',text:before[0].text}]}};
      const pending=a.attach({threadId:'x'},background);
      await entered.promise;
      await saveThresholds(b,{recall:98});
      wait.resolve();
      assert(!(await pending).additionalContext);
      assert.equal((await a.recall({threadId:'x',query:before[0].text}))[0].text,before[0].text);
    }else if(mode==='manual'){
      a.store.embed=delay;
      const pending=a.change({action:'add',scope:'global',text:'请保留附件原名'});
      await entered.promise;
      await saveThresholds(b,{similar:90});
      wait.resolve();
      const reviewed=await pending;
      assert.equal(reviewed.similarId,before[0].id);
      assert.deepEqual(reviewed.items,before);
    }else{
      const allow=mode==='allow';
      await saveThresholds(b,{related:allow?90:95,conversations:2});
      await send(0,'A');
      await a.learn.drain();
      advance();
      await send(1,'B');
      a.store.embed=delay;
      const pending=a.learn.drain();
      await entered.promise;
      await saveThresholds(b,{version:2,related:allow?95:90,conversations:2});
      wait.resolve();
      assert.equal(await pending,1);
      reopen(0);reopen(1);
      for(const api of workers){
        const result=await list(api);
        assert.equal(result.learning.pending,0);
        assert.deepEqual(result.items.slice(Number(allow)),before);
        if(allow)assert.equal(result.items[0].text,canonical);
        else assert.equal(result.learning.candidates[0].state,'conflict');
      }
      return;
    }
    assert.deepEqual((await list(a)).items,before);
  });
});

test('fault: retracting a conversation cannot bypass the learned similarity cutoff',()=>fixture(
  async({workers,send,advance,reopen})=>{
    const [a,b]=workers;
    const {items}=await a.change({action:'add',scope:'global',text:'保留文件原名'});
    await saveThresholds(a,{related:75,conversations:2});
    const encode=async texts=>texts.map((_,i)=>i?Float32Array.of(0.8):Float32Array.of(1));
    b.store.embed=encode;
    await send(0,'A');
    advance();
    await send(1,'B');
    const extra=await send(0,'C');
    await b.learn.drain();
    assert.deepEqual((await list(a)).items,items);
    assert.equal((await list(a)).learning.candidates[0].state,'conflict');
    reopen(0);
    workers[0].invalidate('C',[extra]);
    assert.deepEqual((await list(b)).items,items);
    assert.equal((await list(b)).learning.candidates[0].count,2);
    await saveThresholds(b,{version:2,related:90,conversations:2});
    assert.deepEqual((await list(b)).items,items);
    await send(0,'D');
    await b.learn.drain();
    const after=await list(workers[0]);
    assert.equal(after.items[0].text,canonical);
    assert.deepEqual(after.items.slice(1),items);
  }
));

test('fault: stale automation settings cannot silently clear observations after another account resumes learning',async()=>{
  for(const action of ['switch','learningSwitch','capture'])await fixture(async({workers,send,check,reopen})=>{
    const toggle=enabled=>({action,[action==='capture'?'capture':'enabled']:enabled});
    const stale=await workers[0].change(toggle(false));
    reopen(1);
    await workers[1].change(toggle(true));
    await send(1,'new');
    await workers[1].learn.drain();
    await check(1);
    for(const request of [{action:'capture',capture:false},{action:'provider',provider:'off'},
      {action:'switch',enabled:false},{action:'learningSwitch',enabled:false}]){
      await assert.rejects(workers[0].change({...request,expectedEpoch:stale.epoch}),/设置已变化/);
      await check(1);
    }
    reopen(0);
    const current=await list(workers[0]);
    await workers[0].change({...toggle(false),expectedEpoch:current.epoch});
    await check(0);
  });
});
