import assert from 'node:assert/strict';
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
    {...turn,id:'4',status:'failed'},{...turn,id:'5',items:[{...item,type:'agentMessage'}]},
    {...turn,id:'6',items:[{...item,clientId:'cage-supervisor-'+crypto.randomUUID()}]}]};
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

const vector=score=>{
  const result=new Float32Array(384);
  result[0]=score;
  result[1]=Math.sqrt(1-score*score);
  return result;
};
const dayMs=86400000;
const semanticMessages=['周报先展示交付进度','把完成了哪些工作放在周报开头','每周总结先列本周成果'];
const enableDiscovery=a=>a.change({action:'organizationSwitch',enabled:true});
function semanticTurn(a,n,text,cwd='/repo',root='s'+n){
  const id='m'+n,threadId=root;
  a.submitted(id,{threadId,cwd,input:[{type:'text',text}]});
  return a.completed({threadId,turn:{id,status:'completed'}});
}
test('semantic statistics: threshold boundaries, unique roots, chronology and explicit review',fixture(async a=>{
  const clock=Date.now,start=clock()-4*dayMs;
  try{
    await enableDiscovery(a);
    const scores=new Map(semanticMessages.map((s,i)=>[s,[1,.935,.97][i]]));
    a.store.embed=async texts=>texts.map(s=>vector(scores.get(s)??0));
    Date.now=()=>start;
    await semanticTurn(a,0,semanticMessages[0]);
    await semanticTurn(a,1,semanticMessages[1]);
    await semanticTurn(a,2,semanticMessages[2]);
    expect(a.learn.snapshot().candidates).toEqual([]);
    Date.now=()=>start+dayMs;
    for(let i=3;i<15;i++)await semanticTurn(a,i,semanticMessages[1],'/repo','s1');
    await semanticTurn(a,15,semanticMessages[2],'/other');
    expect(a.learn.snapshot().candidates).toEqual([]);
    await semanticTurn(a,16,semanticMessages[2]);
    const [c]=a.learn.snapshot().candidates;
    expect(c.count).toBe(4);
    expect(a.learn.snapshot().semantic).toEqual({messages:17,conversations:5,recurring:1});
    expect(c.pattern).toEqual({days:2,similarity:95.8});
    expect(c.scope).toBe('project');
    expect((await a.change({action:'list'})).items).toEqual([]);
    await assert.rejects(a.change({action:'candidateSave',id:c.id,text:c.text}));
    const saved=await a.change({action:'candidateSave',id:c.id,text:'周报优先说明交付进度'});
    expect(saved.items.map(n=>[n.target,n.text])).toEqual([['/repo','周报优先说明交付进度']]);
    await semanticTurn(a,17,semanticMessages[2]);
    expect(a.learn.snapshot().candidates).toEqual([]);
  }finally{Date.now=clock}
}));

test('semantic history: late results, damaged embeddings, retraction and repeated review',fixture(async a=>{
  const now=Date.now(),rows=semanticMessages.map((text,i)=>({id:'s'+i,cwd:'/repo',updatedAt:now/1000,
    turns:[{id:'m'+i,status:'completed',startedAtMs:now-i*dayMs,items:[{type:'userMessage',content:[{type:'text',text}]}]}]}));
  const review=()=>reviewHistory(a,async(method,p)=>method==='thread/list'?{data:rows}:{thread:rows.find(r=>r.id===p.threadId)},()=>false);
  await enableDiscovery(a);
  const delay=Promise.withResolvers();
  const started=Promise.withResolvers();
  a.store.embed=()=>{started.resolve();return delay.promise};
  const pending=assert.rejects(review());
  await started.promise;
  await a.change({action:'organizationSwitch',enabled:false});
  await enableDiscovery(a);
  delay.resolve(rows.map(()=>vector(1)));
  await pending;
  for(const invalid of [null,[],[vector(1),vector(1),vector(NaN)]]){
    a.store.embed=async()=>invalid;
    await assert.rejects(review());
    expect(a.learn.snapshot().candidates).toEqual([]);
  }
  a.store.embed=async texts=>texts.map(()=>vector(1));
  await review();await review();
  expect(a.learn.snapshot().candidates.map(c=>c.count)).toEqual([3]);
  a.invalidate('s1',['m1']);
  await review();
  expect(a.learn.snapshot().candidates).toEqual([]);
  expect((await a.change({action:'list'})).items).toEqual([]);
}));

test('semantic statistics: no fixed subjects, temporary and sensitive samples excluded, groups expire',fixture(async a=>{
  const clock=Date.now,start=clock();
  try{
    await enableDiscovery(a);
    const observed=[];
    a.store.embed=async texts=>{observed.push(...texts);return texts.map(()=>vector(1))};
    for(const [i,x] of ['密码','护照号','令牌','邮箱','key','临时','> ','示例','验证码','\n'].entries())
      await semanticTurn(a,i,'我常用 '+x+' abcdefg');
    expect(observed).toEqual([]);
    for(const i of [0,1,2,32,33,34]){
      Date.now=()=>start+i*dayMs;
      await semanticTurn(a,100+i,'想用新造词 Nivaro 处理物料 '+i);
      expect(a.learn.snapshot().candidates.map(c=>[c.count,c.pattern.days])).toEqual([2,34].includes(i)?[[3,3]]:[]);
    }
    const [c]=a.learn.snapshot().candidates;
    await a.change({action:'candidateReject',id:c.id});
    await semanticTurn(a,200,'将 Nivaro 作为物料工具');
    expect(a.learn.snapshot().candidates).toEqual([]);
  }finally{Date.now=clock}
}));
