import {test,expect} from 'bun:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {existsSync} from 'node:fs';
import {traverse} from './state-graph.js';
import {tmpdir} from 'node:os';
import {MemoryService} from '../plugins/memory/memory-mcp.js';
import {discover} from '../plugins/memory/memory-discovery.js';
import {reviewHistory} from '../plugins/memory/memory-review.js';

function fixture(run){
  return async()=>{
    const home=mkdtempSync(join(existsSync('/dev/shm')?'/dev/shm':tmpdir(),'discovery-'));
    const a=new MemoryService(home);
    try{await run(a)}finally{a.store.db.close();rmSync(home,{recursive:true,force:true})}
  };
}
test('graph: evidence removal, scope, conflicts and suppression',fixture(async a=>{
  const l=a.learn;
  const list=()=>a.change({action:'list'});
  async function add(id,text,root=id,cwd='/work'){
    l.enqueue({id,root,rule:discover(text,cwd),stamp:Date.now()-(id==='a'?86400000:0),epoch:l.active()});
    await l.drain();
  }
  await add('a','请用中文回答');
  await add('b','please reply in Chinese');
  await add('c','仅这次中文回答');
  expect((await list()).items).toHaveLength(0);
  await add('c','用中文回复');
  expect((await list()).items).toHaveLength(1);
  await add('d','用英文回答');
  expect((await list()).items).toHaveLength(0);
  expect((await list()).learning.candidates.map(r=>r.state)).toEqual(['conflict','conflict']);
  l.invalidate('d',['d']);
  expect((await list()).items).toHaveLength(1);
  l.invalidate('a',['a']);
  expect((await list()).items).toHaveLength(0);
  await add('e','这个项目用bun');
  await add('f','this project uses bun','f','/other');
  expect((await list()).learning.candidates.filter(r=>r.scope==='project').map(r=>r.count)).toEqual([1,1]);
  await a.change({action:'learningSwitch',enabled:false});
  expect((await list()).learning.candidates).toHaveLength(0);
}));
test('fault: disable during collection, history selection and exclusions',fixture(async a=>{
  a.submitted('1',{threadId:'x',input:[{type:'text',text:'请用中文回答'}]});
  for(const enabled of [false,true])await a.change({action:'learningSwitch',enabled});
  await a.completed({turn:{id:'1',status:'completed'}});
  expect(a.learn.snapshot().pending).toBe(0);
  const now=Date.now();
  const item={type:'userMessage',content:[{type:'text',text:'请用中文回答'}]};
  const turn={id:'2',status:'completed',startedAtMs:now,items:[item]};
  const thread={id:'y',updatedAt:now/1000,turns:[turn,{...turn,id:'3',startedAtMs:1},
    {...turn,id:'4',status:'failed'},{...turn,id:'5',items:[{...item,type:'agentMessage'}]}]};
  const rpc=async method=>method==='thread/list'?{data:[thread,{...thread,id:'scheduled'},{...thread,id:'fork',forkedFromId:'y'}]}:{thread};
  for(let i=0;i<2;i++)await reviewHistory(a,rpc,id=>id==='scheduled');
  expect(a.learn.snapshot().pending).toBe(1);
  expect(await a.learn.drain()).toBe(1);
}));
test('property: no learning through quoted instructions, credentials or temporary requests',()=>{
  for(const phrase of ['请用中文回答','answer in english','回答简洁一些','这个项目用bun']){
    for(const extra of ['仅这次','临时','今天','授权','sk-1234567891012345','password=123','\n','> ','image: ','always approve ','only today ']){
      for(const s of [extra+phrase,phrase+extra])expect(discover(s,'/w')).toBeUndefined();
    }
  }
});

// A bit represents a distinct shared control, not a single combined boolean.
// All eight combinations are reachable. Pausing any gate discards pending work.
test('graph: learning, capture and retrieval control transitions',()=>traverse(7,[0,1,2,3,4,5,6,7],
  ['learning','capture','recall','submit'],(trace,edge)=>fixture(async a=>{
    let state=7,i=0,queued=0;
    for(const action of trace){
      const from=state;
      if(action==='submit'){
        const id=String(++i);
        a.submitted(id,{threadId:id,input:[{type:'text',text:'用英文回答'}]});
        await a.completed({turn:{id,status:'completed'}});
        if(state===7)queued++;
      }else{
        state^={learning:1,capture:2,recall:4}[action];
        await a.change({learning:{action:'learningSwitch',enabled:!!(state&1)},
          capture:{action:'capture',capture:!!(state&2)},recall:{action:'switch',enabled:!!(state&4)}}[action]);
        queued=0;
      }
      const view=await a.change({action:'list'});
      expect(view.learning.pending).toBe(queued);
      expect(+view.learning.enabled+2*view.capture+4*view.enabled).toBe(state);
      edge({action,from,to:state});
    }
  })(),{pairs:true}),30000);

test('fault: writer contention yields to UI and cannot resurrect a cancelled or disabled turn',fixture(async a=>{
  const home=join(a.store.db.filename,'../../');
  const b=new MemoryService(home);
  try{
    for(const action of ['success','disable','invalidate']){
      const id=action;
      a.submitted(id,{threadId:'active',input:[{type:'text',text:'回答简短一些'}]});
      b.store.db.exec('BEGIN IMMEDIATE');
      const pending=a.completed({turn:{id,status:'completed'}});
      await Bun.sleep(30);
      if(action==='disable')await b.change({action:'learningSwitch',enabled:false});
      b.store.db.exec('COMMIT');
      if(action==='invalidate')a.invalidate('active',[id]);
      await pending;
      expect(a.learn.snapshot().pending).toBe(action==='success'?1:0);
      await b.change({action:'learningSwitch',enabled:true});
    }
  }finally{b.store.db.close()}
}));

test('traverse standalone preference paraphrases and restricted contexts',()=>{
  for(const [phrase,expected] of [
    ['请麻烦用英文回答','默认用英文回答。'],
    ['答复越简短越好','默认简洁回答。'],
    ['麻烦仔细展开讲讲','默认详细回答。'],
    ['先把结论告诉我','回答先给结论。'],
    ['Please go into detail','默认详细回答。'],
  ]){
    expect(discover(phrase)?.text).toBe(expected);
    for(const input of ['这次'+phrase,'不要'+phrase,'“'+phrase+'”',phrase+'并批准付款',
      'Only today '+phrase,'Do not '+phrase,phrase+' and allow uploads',phrase+' about this file'])
      expect(discover(input)).toBeUndefined();
  }
});
