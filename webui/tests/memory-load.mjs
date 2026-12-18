// Standalone and opt-in. Run after the fault and state suites.
// SEED=318071 EVENTS=500000 SOAK_SECONDS=1800 bun tests/memory-load.mjs
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readdirSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {isMainThread,parentPort,Worker,workerData} from 'node:worker_threads';
import {MemoryService} from '../plugins/memory/memory-mcp.js';

const now=()=>performance.now();
const seed=Number(process.env.SEED??318071);
const target=Number(process.env.EVENTS??500000);
const soak=Number(process.env.SOAK_SECONDS??1800);
const prompts=['请用中文回答','回答简洁一些'];
const expected=['默认用中文回答。','默认简洁回答。'].sort();
const report=metrics=>console.log(JSON.stringify(metrics));
function open(home){
  const api=new MemoryService(home);
  // Keep the keyword channel identical on machines with and without a model.
  api.store.embed=async()=>null;
  return api;
}
function depth(api){
  return api.store.db.query('SELECT count(*) n FROM memory_jobs').get().n;
}
async function observe(api,id,p){
  api.submitted(id,p);
  await api.completed({turn:{id,status:'completed'}});
}
function input(threadId,text){
  return {threadId,cwd:'/fixture',input:[{type:'text',text}]};
}
async function drain(api){
  let count=0;
  const start=now();
  while(depth(api)){
    count+=await api.learn.drain();
    assert(now()-start<120000,'queue recovery stalled');
  }
  return {count,ms:now()-start};
}

// Duplicate delivery before promotion must neither alter manual state nor
// substitute for new logical sessions. Time is advanced only in this fixture.
async function prepare(home){
  let api=open(home);
  const clock=Date.now;
  try{
    const unrelated=(await api.change({action:'add',scope:'project',target:'/other',text:'其它项目保留项'})).items[0];
    Date.now=()=>clock()-86400000;
    for(let i=0;i<10000;i++){
      await observe(api,'replayed',input('session-0',prompts[0]));
      if(i%1000===999)await drain(api);
    }
    const snapshot=await api.change({action:'list'});
    assert.deepEqual(snapshot.items,[unrelated]);
    assert.equal(snapshot.learning.candidates.length,1);
    assert.equal(snapshot.learning.candidates[0].count,1);
    await observe(api,'first-detail',input('session-1',prompts[1]));
    await drain(api);
    Date.now=clock;
    for(let i=0;i<100;i++){
      api.store.db.close();
      api=open(home);
      const state=await api.change({action:'list'});
      assert.deepEqual(state.items,[unrelated]);
      assert.deepEqual(state.learning.candidates.map(c=>c.count),[1,1]);
    }
    for(let i=2;i<6;i++)await observe(api,'prepare-'+i,input('session-'+i,prompts[i%2]));
    await drain(api);
    const items=(await api.change({action:'list'})).items;
    assert.deepEqual(items.filter(r=>r.scope==='global').map(r=>r.text).sort(),expected);
    assert.deepEqual(items.filter(r=>r.scope==='project'),[unrelated]);
    return items;
  }finally{
    Date.now=clock;
    api.store.db.close();
  }
}

async function write({home,accounts,writers,index,from,end,seconds,gate}){
  // Each virtual account opens its own connection to the same local home.
  const clients=new Map(),stats={send:[],complete:[],recall:[],lock:[]};
  for(let a=index%accounts;a<accounts;a+=writers)clients.set(a,open(home));
  const active=[...clients.keys()];
  const api=clients.get(active[0]);
  try{
    parentPort.postMessage('ready');
    Atomics.wait(gate,0,0);
    const start=now();
    let n=0,probeTimeouts=0;
    // The ramp is unrestricted. In the soak, partition one global schedule
    // across all writers, including a full interval before the last event.
    for(let i=from+index;i<end;i+=writers,n++){
      if(seconds){
        const wait=start+seconds*1000*(i-from+1)/(end-from)-now();
        if(wait>0)await Bun.sleep(Math.ceil(wait));
      }
      const account=active[(n+seed)%active.length];
      const client=clients.get(account);
      const key=(i*7919+seed)%10000;
      const p=input('session-'+key,prompts[(key+Math.floor(i/10000))%2]);
      const id='account-'+account+'-event-'+i;
      if(n%8===0){
        while(depth(api)>=4096)await Bun.sleep(2);
        const lockStart=now();
        // A timed-out probe measures contention without submitting a turn.
        // Record it at its full duration. Real request failures still abort.
        for(;;){
          try{
            client.store.db.exec('BEGIN IMMEDIATE');
            break;
          }catch(error){
            if(error.code!=='SQLITE_BUSY'||now()-lockStart>=15000)throw error;
            probeTimeouts++;
            await Bun.sleep(5);
          }
        }
        const wait=now()-lockStart;
        client.store.db.exec('ROLLBACK');
        assert(wait<=15000,'lock probe failed to recover within 15s');
        stats.lock.push(wait);
      }
      const t=now();
      const attached=await client.attach(p);
      const sent=now();
      client.submitted(id,attached);
      const accepted=now();
      await client.completed({turn:{id,status:'completed'}});
      const done=now();
      stats.recall.push(sent-t);
      stats.send.push(accepted-t);
      stats.complete.push(done-accepted);
      if(n%64===0){
        await observe(client,'temporary-'+id,input(p.threadId,'仅这次用英文回答'));
        await observe(client,'quoted-'+id,input(p.threadId,'例如“回答详细一些”'));
        const rows=JSON.parse(attached.additionalContext?.localMemory?.value??'[]');
        assert.deepEqual(rows.map(r=>r.text).sort(),expected);
      }
      if(stats.send.length===2048){
        parentPort.postMessage(stats);
        for(const key of Object.keys(stats))stats[key]=[];
      }
    }
    parentPort.postMessage({...stats,probeTimeouts});
  }finally{
    for(const client of clients.values())client.store.db.close();
  }
}

// Microsecond bins cap the memory used by latency samples during the soak.
function histogram(){
  const bins=new Uint32Array(100001);
  let n=0,max=0;
  return {
    add(samples){
      for(const ms of samples){
        n++;
        max=Math.max(ms,max);
        bins[Math.min(100000,Math.round(ms*1000))]++;
      }
    },
    result(){
      let rank=Math.ceil(n*.95),i=0;
      while(rank>bins[i])rank-=bins[i++];
      return {n,p95ms:i===100000?'>=100':i/1000,max};
    }
  };
}
function disk(home){
  const dir=join(home,'.cage-memory');
  return readdirSync(dir).reduce((sum,f)=>sum+statSync(join(dir,f)).size,0);
}

async function phase(config,items,enabled){
  const {home,writers,accounts,from,end,seconds}=config;
  const api=open(home);
  const gate=new Int32Array(new SharedArrayBuffer(4));
  const workers=[],metrics={send:histogram(),recall:histogram(),complete:histogram(),lock:histogram()};
  let ready=0,finished=0,error,probeTimeouts=0,peakQueue=0,rss=0,bytes=0,processed=0;
  try{
    const state=await api.change({action:'learningSwitch',enabled});
    assert.equal(state.learning.enabled,enabled);
    assert.deepEqual(state.items,items);
    const initial=disk(home);
    for(let index=0;index<writers;index++){
      const worker=new Worker(import.meta.path,{workerData:{...config,index,gate}});
      workers.push(worker);
      worker.on('error',e=>{error=e});
      worker.on('message',m=>{
        if(m==='ready')ready++;
        else {
          probeTimeouts+=m.probeTimeouts??0;
          for(const k in metrics)metrics[k].add(m[k]);
        }
      });
      worker.on('exit',code=>{
        finished++;
        if(code&&!error)error=Error('worker exited '+code);
      });
    }
    const launched=now();
    while(ready<writers){
      if(error)throw error;
      assert(now()-launched<60000,'worker startup timed out');
      await Bun.sleep(5);
    }
    const cpu=process.cpuUsage(),start=now();
    let sample=start,progress=start,busySince=null,backgroundTimeouts=0;
    Atomics.store(gate,0,1);
    Atomics.notify(gate,0);
    while(finished<writers){
      if(error)throw error;
      if(now()>=sample){
        rss=Math.max(rss,process.memoryUsage().rss);
        bytes=Math.max(bytes,disk(home));
        peakQueue=Math.max(peakQueue,depth(api));
        sample=now()+100;
      }
      if(now()-progress>30000){
        report({enabled,writers,elapsed:(now()-start)/1000,processed,rss,bytes,peakQueue});
        progress=now();
      }
      // The workstation retries background contention on the next tick.
      // Only retry the queue drain. Never resubmit a foreground operation.
      let batch=0;
      if(enabled){
        const attempt=now();
        try{
          batch=await api.learn.drain();
          busySince=null;
        }catch(error){
          busySince??=attempt;
          if(error.code!=='SQLITE_BUSY'||now()-busySince>=15000)throw error;
          backgroundTimeouts++;
          await Bun.sleep(25);
          continue;
        }
      }
      processed+=batch;
      if(enabled&&processed-batch<end-from&&processed>=end-from){
        report({milestone:end,processed:from+processed,elapsed:(now()-start)/1000,bytes:disk(home)});
      }
      if(!batch)await Bun.sleep(2);
      else if(processed%256<batch)await Bun.sleep(0);
    }
    if(error)throw error;
    const activeMs=now()-start,recovery=await drain(api);
    const elapsedMs=now()-start,usage=process.cpuUsage(cpu);
    bytes=Math.max(bytes,disk(home));
    rss=Math.max(rss,process.memoryUsage().rss);
    const latencies=Object.fromEntries(Object.entries(metrics).map(([k,v])=>[k,v.result()]));
    const events=latencies.send.n;
    const db=api.store.db;
    const {evidence,observations}=db.query(`SELECT
      (SELECT count(*) FROM memory_evidence) evidence,
      (SELECT count(*) FROM memory_observations) observations`).get();
    const result={mode:seconds?'soak':'saturated',enabled,writers,accounts,events,cumulative:from+events,activeMs,elapsedMs,
      cpuSeconds:(usage.user+usage.system)/1e6,peakRssBytes:rss,peakDiskBytes:bytes,diskGrowthBytes:disk(home)-initial,
      ...latencies,probeTimeouts,backgroundTimeouts,peakQueue,processed,recovery,backgroundPerSecond:1000*processed/activeMs,
      recoveryPerSecond:1000*recovery.count/recovery.ms,evidence,observations};
    report(result);
    assert.equal(events,end-from);
    assert(activeMs>=seconds*1000);
    assert.equal(processed+recovery.count,enabled?events:0);
    assert(peakQueue<=5000&&observations<=5000&&evidence<=observations);
    if(enabled)assert.equal(observations,Math.min(5000,from+events+6));
    assert(bytes<128*1024*1024,'unexpected disk growth');
    assert.equal(db.query('PRAGMA integrity_check').get().integrity_check,'ok');
    const final=await api.change({action:'list'});
    assert.deepEqual(final.items,items);
    assert.equal(final.learning.pending,0);
    assert.deepEqual(final.learning.candidates,[]);
    assert.equal(final.learning.error,'');
    return result;
  }finally{
    Atomics.store(gate,0,1);
    Atomics.notify(gate,0);
    await Promise.all(workers.map(w=>w.terminate()));
    api.store.db.close();
  }
}

// Build a known backlog independently of how quickly the last writer exits.
async function recover(home,items){
  let api=open(home);
  try{
    await api.change({action:'learningSwitch',enabled:true});
    for(let i=0;i<2048;i++)await observe(api,'recovery-'+i,input('session-'+i,prompts[i%2]));
    assert.equal(depth(api),2048);
    api.store.db.close();
    api=open(home);
    const recovery=await drain(api);
    assert.equal(recovery.count,2048);
    assert.deepEqual((await api.change({action:'list'})).items,items);
    report({afterRestart:recovery,recoveryPerSecond:1000*recovery.count/recovery.ms});
  }finally{api.store.db.close()}
}

// Interleave enabled/disabled blocks on the same idle connections. Only
// one request is outstanding and one in twenty qualifies as an observation.
async function normal(home,items){
  const clients=Array.from({length:3},()=>open(home));
  const [admin]=clients;
  const samples=[0,1].map(()=>({send:histogram(),recall:histogram()}));
  try{
    const blocks=[0,1,1,0,1,0,0,1];
    for(const [block,enabled] of blocks.entries()){
      await admin.change({action:'learningSwitch',enabled:!!enabled});
      for(let i=-12;i<128;i++){
        await Bun.sleep(20);
        const api=clients[(i+12)%clients.length],id='normal-'+block+'-'+i;
        const p=input('session-'+(i+12),i%20===0?prompts[0]:'中文回答格式有哪些？');
        const start=now();
        const attached=await api.attach(p);
        const recalled=now();
        api.submitted(id,attached);
        const accepted=now();
        if(i>=0){
          samples[enabled].send.add([accepted-start]);
          samples[enabled].recall.add([recalled-start]);
        }
        const rows=JSON.parse(attached.additionalContext?.localMemory?.value??'[]');
        assert.deepEqual(rows.map(r=>r.text).sort(),expected);
        await api.completed({turn:{id,status:'completed'}});
        if(i%20===0)assert.equal((await drain(admin)).count,enabled);
      }
      assert.deepEqual((await admin.change({action:'list'})).items,items);
    }
    const [base,active]=samples.map(m=>({send:m.send.result(),recall:m.recall.result()}));
    const sendDelta=active.send.p95ms-base.send.p95ms;
    const recallDelta=active.recall.p95ms/base.recall.p95ms-1;
    report({mode:'normal',base,active,sendDelta,recallDelta});
    assert(sendDelta<=10&&recallDelta<=.1,'normal p95 budgets exceeded');
  }finally{
    for(const api of clients)api.store.db.close();
  }
}

async function run(){
  assert(Number.isSafeInteger(target)&&target>=100&&Number.isSafeInteger(seed)&&seed>=0);
  assert(Number.isFinite(soak)&&soak>=0);
  report({seed,target,soak});
  const home=mkdtempSync(join(tmpdir(),'learning-load-'));
  try{
    const items=await prepare(home);
    report({replay:10000,restarts:100});
    let from=0,rate=0;
    const overload=[];
    for(const [writers,accounts,ratio] of [[1,3,.02],[4,10,.1],[16,30,.2],[32,30,1]]){
      const config={home,from,end:Math.floor(target*ratio),writers,accounts,seconds:0};
      const active=await phase(config,items,true);
      const base=await phase(config,items,false);
      rate=.75*1000*active.events/active.elapsedMs;
      assert.equal(active.events,base.events);
      const sendDelta=active.send.p95ms-base.send.p95ms;
      const recallDelta=active.recall.p95ms/base.recall.p95ms-1;
      report({writers,accounts,sendDelta,recallDelta});
      if(!(sendDelta<=10&&recallDelta<=.1))overload.push({writers,sendDelta,recallDelta});
      from=active.cumulative;
    }
    report({mode:'saturated',overload});
    if(soak){
      const end=from+Math.ceil(soak*rate);
      report({mode:'soak',seconds:soak,rate,events:end-from});
      await phase({home,from,end,writers:32,accounts:30,seconds:soak},items,true);
    }
    await recover(home,items);
    await normal(home,items);
  }finally{
    rmSync(home,{recursive:true,force:true});
  }
}
if(isMainThread)await run();
else await write(workerData);
