import {test} from 'bun:test';
import assert from 'node:assert/strict';
import {visibleRows,withPrior,rankMessages} from '../thread-extract.js';
import {batches,localSelection} from '../public/extract-filter.js';
import {supervisorMessageId} from '../public/message-source.js';
import {Conversations} from '../shared-conversations.js';

const user=text=>({type:'userMessage',content:[{type:'text',text}]});
const agent=text=>({type:'agentMessage',text});
const turn=(...items)=>({status:'completed',items});
const turns=[turn(user('增加隐私脱敏'),agent('已配置规则')),turn(user('测试一下'),agent('通过')),
  turn(user('更换字体'),agent('done')),turn(user('脱敏设置要全局生效'),agent('saved'))];
const rows=visibleRows(turns);

test('local matching returns noncontiguous turns and short followups, with a fresh result for each target',()=>{
  assert.deepEqual([...localSelection(rows,'添加脱敏功能')],[0,1,2,3,6,7]);
  assert.deepEqual([...localSelection(rows,'字体')],[4,5]);
  for(const goal of ['','  ','*[]','主题切换'])assert.deepEqual([...localSelection(rows,goal)],[]);
  const en=visibleRows([turn(user('darkMode toggle'),agent('done')),turn(user('DARK background')),turn(user('Add pagination'))]);
  assert.deepEqual([...localSelection(en,'dark mode, Pagination')],[0,1,3]);
  assert.deepEqual([...localSelection(en,'age')],[]);
});

test('strict text projection omits attachment paths, hidden messages, tools, active turns and IDs',()=>{
  const log=visibleRows([turn({type:'commandExecution',text:'private'},{type:'reasoning',text:'private'},
    {...user('text\nAttached file: "/private"'),content:[...user('text\nAttached file: "/private"').content,{type:'localImage',path:'private'}]},
    {...user('review'),clientId:supervisorMessageId()},agent('answer')),
    {status:'inProgress',items:[user('private')]}]);
  assert.deepEqual(log,[{group:0,role:'user',text:'text\n'},{group:0,role:'supervisor',text:'review'},
    {group:0,role:'assistant',text:'answer'}]);
});

test('large batches preserve Unicode and indices, including escaped text',()=>{
  const input=Array.from({length:211},(_,group)=>({role:'user',group,text:group===104?'a'+'😀'.repeat(5000)+'\0'.repeat(8000):'ordinary'}));
  const restored=input.map(()=>'');
  for(const batch of batches(input)){
    assert(batch.length<=100);
    assert(JSON.stringify(batch.map(({part})=>part)).length<31000);
    for(const {part,index} of batch){
      assert(part.text.isWellFormed());
      restored[index]+=part.text;
    }
  }
  assert.deepEqual(restored,input.map(r=>r.text));
});

test('semantic selection accepts only indices in the submitted batch and retires each temporary thread',async()=>{
  for(const text of ['{"indices":[0,1,1]}','{"indices":[-1]}','{"indices":["0"]}','{"indices":[8]}','invalid']){
    const actions=[];
    const temp={change:async(p,settings)=>{
      actions.push(p.action);
      if(p.action==='open'){assert(settings.disableMcp&&settings.requireFinal);return {key:'demo'}}
      if(p.action==='send'){assert.equal(p.key,'demo');return {text}}
    }};
    const result=rankMessages({goal:'message filtering',rows},temp);
    if(text.includes('1,1'))assert.deepEqual(await result,{indices:[0,1]});
    else await assert.rejects(result);
    assert.deepEqual(actions,['open','send','close']);
  }
});

test('gateway combines authorized prior turns, validates both revisions and strips foreign private fields',async()=>{
  const viewer={id:'a',shared:true},writer={id:'b',shared:true};
  const profiles=new Map([['a',viewer],['b',writer]]);
  const calls=[],thread={id:'second',originator:'codex-webui',cwd:'/workspace/demo'};
  const service=new Conversations(profiles,async(profile,method,p)=>{
    assert.equal(profile,writer);
    if(method==='thread/read')return {thread};
    assert.equal(method,'host/thread/extract');
    if(p.action==='preview')return {rows:rows.slice(0,2),revision:'native',nonce:'token'};
    calls.push(p);
    return {thread:{id:'copy',cwd:thread.cwd,path:'private'}};
  },':memory:');
  try{
    service.db.query('INSERT INTO links VALUES(?,?,?,?,?,?,?,0)').run('first','second','first','a','b','',JSON.stringify([turn(user('prior'),agent('old reply'))]));
    const run=p=>service.dispatch(viewer,{method:'host/thread/extract',params:{threadId:'second',owner:'b',...p}});
    const {result}=await run({action:'preview'});
    assert.deepEqual(result.rows.map(r=>r.group),[0,0,1,1]);
    const create={action:'create',priorRevision:result.priorRevision,revision:result.revision,selected:[1,2]};
    assert.deepEqual((await run(create)).result.thread,{id:'copy',cwd:thread.cwd,cageOwner:'b',cageRoot:'copy'});
    assert.deepEqual(calls[0].selected,[0]);
    assert.deepEqual(calls[0].prior,[{group:0,role:'assistant',text:'old reply'}]);
    for(const patch of [{prior:[]},{priorRevision:'bad'},{selected:[1,1]},{selected:[2,0]}])
      assert.equal((await run({...create,...patch})).type,'rpc/error');
    profiles.delete('a');
    assert.equal((await run(create)).type,'rpc/error');
    assert.equal(calls.length,1);
  }finally{service.db.close()}
});

test('multiple Chinese features allow natural conjunctions and partial overlaps',()=>{
  const rows=visibleRows(['头像颜色','独立部署','订单导出','头像颜色与订单导出'].map(t=>turn(user(t))));
  for(const separator of ['、',' 和 ','和','及','以及','，'])
    assert.deepEqual([...localSelection(rows,'订单导出'+separator+'头像颜色')],[0,2,3]);
});

test('losing access after the worker commits returns no private fields and no retry advice',async()=>{
  const viewer={id:'a',shared:true},writer={id:'b',shared:true};
  const profiles=new Map([['a',viewer],['b',writer]]);
  let writes=0;
  const service=new Conversations(profiles,async(profile,method,p)=>{
    if(method==='thread/read')return {thread:{id:'source',originator:'codex-webui',cwd:'/workspace/demo'}};
    if(p.action==='preview')return {rows:rows.slice(0,2),revision:'native',nonce:'token'};
    writes++;
    profiles.delete('a');
    return {thread:{id:'copy',cwd:'/workspace/private'}};
  },':memory:');
  try{
    const run=p=>service.dispatch(viewer,{method:'host/thread/extract',params:{threadId:'source',owner:'b',...p}});
    const {result}=await run({action:'preview'});
    const outcome=await run({action:'create',priorRevision:result.priorRevision,revision:result.revision,selected:[0]});
    assert.match(outcome.error,/unconfirmed/);
    assert(!JSON.stringify(outcome).includes('private'));
    assert.equal(writes,1);
  }finally{service.db.close()}
});

import {nativeShape} from '../redaction-fields.js';
test('protected selection permits only disabled image capabilities',()=>{
  for(const key of ['features.view_image','features.image_generation']){
    for(const enabled of ['false',true,0,null])assert.throws(()=>nativeShape('thread/start',{config:{[key]:enabled}}));
    assert.equal(nativeShape('thread/start',{config:{[key]:false}}),true);
  }
});
