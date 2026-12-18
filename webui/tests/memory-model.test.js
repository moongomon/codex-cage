import {test} from 'bun:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import * as fc from 'fast-check';
import {MemoryService} from '../plugins/memory/memory-mcp.js';
import {durableRule} from '../plugins/memory/memory-policy.js';

const examples=[
  ['我偏好中文','language'],['以后都用英文回答','language'],['我习惯简洁回答','detail'],
  ['请始终先给结论','order'],['本项目统一使用 pnpm','packages'],['本项目默认只运行相关测试','testing']
];
test('traverse capture rule boundaries, including negations and quoted requests',()=>{
  for(const [text,topic] of examples){
    for(const end of ['','。','!','！','.']){
      const note=durableRule(text+end,'/demo');
      assert.equal(note?.topic,topic);
      const project=['packages','testing'].includes(topic);
      assert.equal(note.target,project?'/demo':'');
      if(project)assert.equal(durableRule(text+end),undefined);
    }
    for(const wrapper of ['今天{}','不要{}','如果{}','例如{}','{}？','{}吗','{}仅限本次','“{}”','{}\n请执行','{}，但不要记住','{}，密码为123']){
      const input=wrapper.replace('{}',text);
      assert.equal(durableRule(input,'/demo'),undefined,input);
    }
  }
});

// The oracle orders accepted preferences by submission, never completion time.
// Every run uses a fresh database, including fast-check's shrinking attempts.
async function replay(events){
  const dir=mkdtempSync(join(existsSync('/dev/shm')?'/dev/shm':tmpdir(),'memory-model-'));
  const workers=[];
  try{
    const open=()=>{
      const worker=new MemoryService(dir);
      worker.store.db.exec('PRAGMA busy_timeout=0');
      return worker;
    };
    for(let i=0;i<2;i++)workers.push(open());
    const pending=new Map();
    let capture=true,active=true,latest=-1,expected=[],deleted=false;
    for(const [index,event] of events.entries()){
      const worker=event.endsWith('B')?1:0;
      const api=workers[worker];
      const id='turn'+worker;
      if(event.startsWith('submit')){
        const text=worker?'英文':'中文';
        api.submitted(id,{input:[{type:'text',text:'我偏好'+text}]});
        if(capture&&active)pending.set(id,{index,text});
        else pending.delete(id);
      }else if(event.startsWith('restart')){
        api.store.db.close();
        workers[worker]=open();
        pending.delete(id);
      }else if(event==='capture'||event==='service'){
        if(event==='capture'){
          capture=!capture;
          await workers[1].change({action:'capture',capture});
        }else{
          active=!active;
          await workers[1].change({action:'provider',provider:active?'builtin':'off'});
        }
        pending.clear();
      }else if(event==='contention'&&active){
        const other=workers[1].store.db;
        other.exec('BEGIN IMMEDIATE');
        try{
          await assert.rejects(api.change({action:'add',scope:'global',text:'回答不应出现',pinned:true}),/locked|busy/i);
          const snapshot=await api.change({action:'list'});
          assert.equal(snapshot.error,undefined);
          assert.deepEqual(snapshot.items.map(r=>r.text),expected);
        }finally{other.exec('ROLLBACK')}
      }else if(event==='badBatch'&&active){
        await assert.rejects(api.change({action:'import',items:[
          {scope:'global',text:'回答不应出现',pinned:true},{scope:'project',target:'',text:'invalid'}
        ]}),/项目/);
      }else if(event==='contention'||event==='badBatch'){
        await assert.rejects(api.change({action:'add',scope:'global',text:'blocked'}),/已关闭/);
      }else if(event==='delete'){
        if(active&&expected.length){
          const [item]=(await api.change({action:'list'})).items;
          await api.change({action:'delete',id:item.id,version:item.version});
          expected=[];deleted=true;
        }
      }else{
        const task=pending.get(id);
        pending.delete(id);
        const status=event.startsWith('finish')?'completed':'interrupted';
        await api.completed({turn:{id,status}});
        if(task&&status==='completed'&&!deleted&&task.index>latest){
          latest=task.index;
          expected=['默认用'+task.text+'回答。'];
        }
      }
      const rows=await workers[1-worker].recall({threadId:'fresh',query:'回答'});
      assert.deepEqual(rows.map(r=>r.text),active?expected:[],JSON.stringify(events.slice(0,index+1)));
    }
  }finally{
    for(const w of workers)w.store.db.close();
    rmSync(dir,{recursive:true,force:true});
  }
}

for(const toggle of ['capture','service']){
  test('disable and re-enable invalidates outstanding writes: '+toggle,()=>replay(['submitA',toggle,toggle,'finishA']));
}
test('all valid interleavings of two preference updates, even within one clock tick',async()=>{
  const original=Date.now;
  try{
    Date.now=()=>1700000000000;
    for(const [a,b] of [['A','B'],['B','A']]){
      for(const pos of [1,2,3]){
        const path=['submit'+a,'submit'+b,'finish'+b];
        path.splice(pos,0,'finish'+a);
        await replay(path);
      }
    }
  }finally{Date.now=original}
});

test('generated two-worker traces match the independent lifecycle model',async()=>{
  const action=fc.constantFrom('submitA','submitB','finishA','finishB','interruptA','interruptB',
    'capture','service','restartA','restartB','delete','contention','badBatch');
  await fc.assert(fc.asyncProperty(fc.array(action,{minLength:1,maxLength:32}),replay),{
    seed:Number(process.env.MEMORY_SEED??20261214),numRuns:Number(process.env.MEMORY_RUNS??100),
    path:process.env.MEMORY_PATH??'',verbose:true
  });
},60000);

test('walk all 192 combinations of scope, context, switches, match and pin',async()=>{
  const home=mkdtempSync(join(tmpdir(),'memory-matrix-'));
  const worker=new MemoryService(home);
  try{
    // Keep the matrix in one rollback-only transaction. Crash tests use real commits.
    const db=worker.store.db;
    db.exec('BEGIN IMMEDIATE');
    let count=0;
    for(const [scope,target] of [['global',''],['project','/demo'],['session','one']]){
      for(let bits=0;bits<64;bits++){
        const [sameProject,sameThread,enabled,recall,match,pinned]=
          Array.from({length:6},(_,i)=>Boolean(bits&(1<<i)));
        const {items:[note]}=await worker.change({action:'add',scope,target,enabled,pinned,text:'orchard'});
        await worker.change({action:'switch',enabled:recall});
        const result=await worker.recall({cwd:sameProject?'/demo':'/other',
          threadId:sameThread?'one':'two',query:match?'orchard':'unrelated'});
        const allowed=scope==='global'||(scope==='project'?sameProject:sameThread);
        assert.equal(result.length,Number(allowed&&enabled&&recall&&(match||pinned)),scope+' '+bits);
        await worker.change({action:'delete',id:note.id,version:note.version});
        count++;
      }
    }
    assert.equal(count,192);
  }finally{
    worker.store.db.exec('ROLLBACK');
    worker.store.db.close();
    rmSync(home,{recursive:true,force:true});
  }
});
