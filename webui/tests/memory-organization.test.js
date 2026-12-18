import {test} from 'bun:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {MemoryService} from '../plugins/memory/memory-mcp.js';
import {traverse} from './state-graph.js';

const language='默认用中文回答。',first='回答先给结论。',brief='回答保持简洁。';
const original='请用中文回答，先给结论';
const globalNote=text=>({scope:'global',text});
const read=api=>api.change({action:'list'});
const load=(api,...items)=>api.change({action:'import',items});
const enable=(api,enabled=true)=>api.change({action:'organizationSwitch',enabled});
const undo=(api,id)=>api.change({action:'organizationUndo',id});
const texts=rows=>rows.map(r=>r.text).sort();
const contents=rows=>rows.map(({scope,target,text,pinned,enabled,automatic})=>
  JSON.stringify([scope,target,text,pinned,enabled,automatic])).sort();

async function fixture(run){
  const home=mkdtempSync(join(tmpdir(),'organization-')),workers=[];
  function reopen(){
    for(let i=0;i<2;i++){
      workers[i]?.store.db.close();
      const api=workers[i]=new MemoryService(home);
      api.store.db.exec('PRAGMA busy_timeout=0');
      api.store.embed=async()=>null;
      api.remote=async()=>assert.fail('organization contacted a provider');
    }
  }
  try{
    reopen();
    await run(workers,reopen);
  }finally{
    for(const api of workers)api.store.db.close();
    rmSync(home,{recursive:true,force:true});
  }
}

test('organization: every independent consent gate, including socket and off',()=>fixture(async workers=>{
  const [a,b]=workers;
  const initial=await load(a,globalNote(original));
  assert.equal(initial.learning.organization.enabled,false);
  assert.equal(initial.learning.organization.undoId,0);
  for(const enabled of [null,1,'true',undefined]){
    await assert.rejects(a.change({action:'organizationSwitch',enabled}));
    assert.deepEqual(await read(b),initial);
  }
  // 16 masks x 3 providers. Only the final combination can modify notes.
  let calls=0;
  a.remote=async name=>{
    if(name===undefined)return;
    calls++;
    return {items:[],enabled:true};
  };
  for(let mask=0;mask<16;mask++){
    await a.change({action:'switch',enabled:!!(mask&1)});
    await a.change({action:'capture',capture:!!(mask&2)});
    await a.change({action:'learningSwitch',enabled:!!(mask&4)});
    await enable(a,!!(mask&8));
    for(const provider of ['off','socket','builtin']){
      await a.change({action:'provider',provider});
      if(provider!=='builtin'){
        await assert.rejects(enable(a));
        await assert.rejects(undo(a,1));
      }
      b.learn.organize();
      const snapshot=b.store.change({action:'list'});
      if(mask===15&&provider==='builtin')assert.deepEqual(texts(snapshot.items),[language,first].sort());
      else assert.deepEqual(snapshot.items,initial.items);
      assert.equal(snapshot.enabled,!!(mask&1));
      assert.equal(b.prefs().capture,!!(mask&2));
      assert.equal(b.learn.snapshot().enabled,!!(mask&4));
      assert.equal(b.learn.snapshot().organization.enabled,!!(mask&8));
    }
  }
  assert.equal(calls,16);
}));

test('organization: conditional, unknown, negated and conflicting notes remain intact',()=>fixture(async([a,b])=>{
  const unsafe=[
    '只用中文回答','尽量简洁回答','Always reply in Chinese','回答简洁一点','只用英文回答，中文回答',
    '在写报告时，请用中文回答，先给结论','中文回答，除非我另有说明','不要用中文回答',
    '如果在项目甲，先给结论。回答简洁','例如“中文回答，先给结论”','执行 `echo 中文回答;先给结论`',
    '请用中文回答；回答简洁；保留原文','用中文回复，但引用请用原语言','只在周末用中文回复',
    '先给结论，回答简洁，禁止用中文回答','回答简洁，回答详细','中文回答，英文回答'
  ];
  const items=unsafe.map((text,i)=>({scope:'session',target:'t'+i,text}));
  items.push(...['请用中文回答','用英文回答'].map(globalNote),{...globalNote('先给结论'),enabled:false});
  const before=await load(a,...items);
  await enable(a);
  b.learn.organize();
  const after=await read(a);
  assert.deepEqual(after.items,before.items);
  assert.equal(after.learning.organization.undoId,0);
  assert.ok(after.learning.organization.conflicts>0);
}));

test('graph: organization consent, idle passes and undo across all adjacent actions',()=>fixture(async([a])=>{
  await load(a,globalNote(original));
  const db=a.store.db;
  // 4 reachable states, 16 transitions, 64 pairs. Undo without a batch rejects.
  await traverse('off',['off','on','done','paused'],['enable','pause','tick','undo'],async(trace,step)=>{
    db.exec('SAVEPOINT graph');
    try{
      let state='off';
      for(const action of trace){
        const from=state,done=['done','paused'].includes(state);
        if(action==='tick'){
          a.learn.organize();
          if(state==='on')state='done';
        }else if(action==='undo'){
          if(done){await undo(a,1);state='off'}
          else await assert.rejects(undo(a,1));
        }else{
          const on=action==='enable';
          await enable(a,on);
          state=done?(on?'done':'paused'):(on?'on':'off');
        }
        const {items,learning:{organization:o}}=await read(a);
        assert.equal(o.enabled,['done','on'].includes(state));
        assert.equal(!!o.undoId,['done','paused'].includes(state));
        assert.deepEqual(texts(items),o.undoId?[language,first].sort():[original]);
        step({from,to:state,action});
      }
    }finally{db.exec('ROLLBACK TO graph; RELEASE graph')}
  },{pairs:true});
}));

test('generated phrasing, scopes, pins and restart preserve meaning and reach a fixed point',()=>fixture(async(workers,reopen)=>{
  const notes=[];
  for(const start of ['中文回答','请用中文回复','Reply in Chinese'])
    for(const end of ['回答简短','简洁回答','Be concise'])
      for(const sep of ['，','；','\n',' and '])
        for(const pinned of [true,false])notes.push({scope:'session',target:String(notes.length),text:start+sep+end,pinned});
  const before=await load(workers[0],...notes);
  await enable(workers[1]);
  await workers[0].learn.drain();
  reopen();
  const after=await read(workers[1]);
  for(const note of notes){
    const rows=after.items.filter(r=>r.target===note.target);
    assert.deepEqual(texts(rows),[brief,language].sort(),note.text);
    assert(rows.every(r=>r.pinned===note.pinned&&r.scope===note.scope));
  }
  workers[1].learn.organize();
  assert.deepEqual(await read(workers[0]),after);
  const restored=await undo(workers[1],after.learning.organization.undoId);
  assert.deepEqual(contents(restored.items),contents(before.items));
}));

test('fault: failed split rolls back, retry survives restart, peer deletion invalidates undo',()=>fixture(async(workers,reopen)=>{
  const before=await load(workers[0],globalNote(language),globalNote(original));
  await enable(workers[0]);
  workers[1].store.db.exec("CREATE TEMP TRIGGER fail BEFORE INSERT ON notes BEGIN SELECT RAISE(ABORT,'injected'); END");
  assert.throws(()=>workers[1].learn.organize(),/injected/);
  assert.deepEqual((await read(workers[0])).items,before.items);
  reopen();
  await workers[1].learn.drain();
  const {items,learning}=await read(workers[0]);
  assert.deepEqual(texts(items),[language,first].sort());
  const {id,version}=items.find(i=>i.text===language);
  await workers[0].change({action:'delete',id,version});
  reopen();
  await assert.rejects(undo(workers[1],learning.organization.undoId));
  assert.deepEqual(texts((await read(workers[0])).items),[first]);
}));

test('fault: capacity rollback leaves learning available and retries after cleanup',()=>fixture(async([a,b])=>{
  const before=await load(a,...Array.from({length:1000},(_,i)=>globalNote(i?'row'+i:original)));
  await enable(a);
  a.learn.enqueue({id:'1',root:'1',stamp:Date.now(),epoch:a.learn.active(),
    rule:{scope:'global',target:'',topic:'detail',text:brief,safe:true}});
  await assert.rejects(a.learn.drain(),/1000/);
  assert.equal(b.learn.snapshot().pending,0);
  assert.deepEqual((await read(b)).items,before.items);
  const {id,version}=before.items[0];
  await b.change({action:'delete',id,version});
  await a.learn.drain();
  assert.equal((await read(b)).items.length,1000);
  assert(b.learn.snapshot().organization.undoId);
}));

test('organization: merge only within target, preserve pin and undo only the latest change',()=>fixture(async([a,b])=>{
  const project={scope:'project',target:'/one'};
  const initial=await load(a,{...project,text:language},{...project,text:original,pinned:true},
    {...project,target:'/two',text:'用英文回答'});
  await enable(a);
  await b.learn.drain();
  const firstBatch=await read(a);
  assert.deepEqual(texts(firstBatch.items.filter(i=>i.target==='/one'&&i.pinned)),[language,first].sort());
  assert.deepEqual(texts(firstBatch.items.filter(i=>i.target==='/two')),['默认用英文回答。']);
  assert.deepEqual(contents((await undo(a,firstBatch.learning.organization.undoId)).items),contents(initial.items));
  await enable(b);
  a.learn.organize();
  const previous=await read(a);
  await load(b,globalNote('简洁回答'));
  b.learn.organize();
  await assert.rejects(undo(a,previous.learning.organization.undoId));
  const current=await read(a);
  assert(current.items.some(r=>r.text===brief));
  const restored=await undo(b,current.learning.organization.undoId);
  assert.deepEqual(restored.items.filter(i=>i.scope==='project'),previous.items);
  assert.deepEqual(texts(restored.items.filter(i=>i.scope==='global')),['简洁回答']);
}));
