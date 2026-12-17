import {test} from 'bun:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {MemoryService} from '../memory-mcp.js';
import {reviewHistory} from '../memory-review.js';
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
        if(action==='handoff')await workers[1].attach({threadId:thread,cageMemoryRoot:'A'});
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
    const [id]=(await list(workers[1])).learning.autoIds;
    submit(workers[0],'in-flight','D');
    await workers[1].change({action:'autoUndo',id});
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
    import {MemoryService} from './memory-mcp.js';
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
    await workers[1].attach({threadId:'copy',cageMemoryRoot:'A'});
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
      const attached=await b.attach({threadId:'copy',cageMemoryRoot:'A',input:[{type:'text',text:request}]});
      assert(!('cageMemoryRoot' in attached));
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
