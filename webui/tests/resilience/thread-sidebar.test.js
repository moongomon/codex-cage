import {test} from 'bun:test';
import {fc,check,generated,rules,fault,matrix,storage} from './support.js';
import {traverse} from '../state-graph.js';
import {archivePages,filteredThreads,moveItem,orderedGroups,readView,recycleBin,threadBatch} from '../../public/thread-sidebar.js';

const worker={id:'current',cageRoot:'stable',cageOwner:'worker'};
const archived={...worker,archived:true};
const operations=['archive','restore','delete','unsupported','restart'];
const transitions={
  active:{archive:'archived',delete:'trash'},
  archived:{delete:'trash',restore:'active'},
  trash:{restore:'active'}
};

test('graph: active, archived and recycled server rows, rejects, reopen and pairs',async()=>{
  // A permanently deleted row cannot be selected. Only the trash UI may
  // request permanent deletion and the batch API must never send that RPC.
  await traverse('active',Object.keys(transitions),operations,async(trace,step)=>{
    const data=storage(),second=recycleBin(data,'other');
    let state='active',persisted=false,bin,batch;
    const writes=[];
    function reopen(){
      bin=recycleBin(data,'mine');
      batch=threadBatch({bin,perform:async(row,method)=>{
        check.equal(row.cageOwner,worker.cageOwner);
        check.equal(row.id,worker.id);
        writes.push(method);
        persisted=method==='thread/archive';
      }});
    }
    reopen();
    for(const action of trace){
      const from=state;
      state=transitions[state][action]||state;
      const n=writes.length;
      if(action==='restart')reopen();
      else await batch.run(action,[persisted?archived:worker]);
      const expected=from===state||from==='archived'&&state==='trash'?[]:
        [state==='active'?'thread/unarchive':'thread/archive'];
      check.deepEqual(writes.slice(n),expected);
      check.equal(bin.has(worker),state==='trash');
      check.equal(second.has(worker),false);
      check.equal(persisted,state!=='active');
      step({from,action,to:state});
    }
  },{pairs:true});
});

rules('3 groupings x 2 priorities x 4 filters x pinned and unpinned with duplicate query rows',()=>{
  const first={id:'a',cwd:'/w',updatedAt:1},next={id:'b',cwd:'/w',updatedAt:2};
  const old={id:'archived',cwd:'/w/sub',archived:true},removed={id:'trash',cwd:'/w/sub',archived:true};
  const bin=recycleBin(storage(),'mine');
  bin.set(removed,true);
  const expected={active:['a','b'],all:['a','b','archived'],archived:['archived'],trash:['trash']};
  let seen=0;
  for(const [group,sort,filter,pin] of matrix(['workspace','tree','flat'],['manual','recent'],Object.keys(expected),[true,false])){
    const rows=filteredThreads([first,next,first],[old,removed,old],filter,bin);
    const groups=orderedGroups(rows,{...readView(null),group,sort,filter,chats:['a','b']},
      {project:t=>t.cwd,pins:new Set(pin?['a']:[])});
    const flat=g=>g.flatMap(item=>[...item.threads,...flat(item.children)]);
    const ids=flat(groups).map(t=>t.id);
    check.deepEqual(ids.slice().sort(),expected[filter].slice().sort());
    if(ids.includes('a'))check.equal(ids[0],pin||sort==='manual'?'a':'b');
    if(filter==='all'){
      check.equal(groups.length,group==='workspace'?2:1);
      check.equal(groups[0].children.length,group==='tree'?1:0);
    }
    seen++;
  }
  check.equal(seen,48);
});

generated('manual reordering preserves hidden entries and never mutates caller data',
  fc.tuple(fc.uniqueArray(fc.string({minLength:1,maxLength:60}),{minLength:3,maxLength:60}),
    fc.array(fc.tuple(fc.nat(),fc.integer({min:-20,max:20})),{minLength:1,maxLength:25})),([rows,moves])=>{
    let order=rows.slice();
    const hidden=rows[1];
    for(const [slot,delta] of moves){
      const visible=order.filter(id=>id!==hidden),index=slot%visible.length;
      const previous=order.slice();
      const moved=moveItem(order,visible,index,delta);
      const next=index+delta;
      if(next>=0&&next<visible.length){
        const id=visible[index];
        visible.splice(index,1);
        visible.splice(next,0,id);
      }
      check.deepEqual(order,previous);
      check.equal(moved[1],hidden);
      check.deepEqual(moved.filter(id=>id!==hidden),visible);
      order=moved;
    }
  });

generated('one write per eligible root despite aliases, duplicate rows and long or missing paths',
  fc.array(fc.record({root:fc.integer({min:0,max:8}),blocked:fc.boolean(),owner:fc.boolean(),
    path:fc.constantFrom(undefined,'/','/workspace/x','/workspace/x/y','/workspace/'+'名'.repeat(1000))}),{maxLength:80}),
  async values=>{
    const data=storage(),bin=recycleBin(data,'mine'),calls=[];
    const rows=values.map(({root,blocked,owner,path},index)=>({id:String(index),cageRoot:String(root),cwd:path,
      cageOwner:owner?'other':'local',status:{type:blocked?'active':'idle'}}));
    const expected=new Map();
    for(const t of rows)if(t.status.type==='idle'&&!expected.has(t.cageRoot))expected.set(t.cageRoot,t);
    const batch=threadBatch({bin,perform:async(t,method)=>calls.push([t.id,t.cageOwner,method])});
    const result=await batch.run('delete',rows);
    check.equal(result.done,expected.size);
    check.deepEqual(calls,[...expected.values()].map(t=>[t.id,t.cageOwner,'thread/archive']));
    for(const row of rows)check.equal(bin.has(row),expected.get(row.cageRoot)===row);
  });

fault('before dispatch, lost receipt, storage failure after confirmation and repeated reopen',async()=>{
  for(const [action,failure] of matrix(['archive','delete','restore'],['before','lost','write','after'])){
    const data=storage();
    let stored=action==='restore',attempts=0,affected=0;
    const second={id:'other'};
    if(stored)recycleBin(data,'mine').set(worker,true);
    const intercept=op=>(...args)=>{
      if(failure==='write')throw Error('quota');
      data[op](...args);
      if(failure==='after')throw Error('storage unavailable');
    };
    const bin=recycleBin({...data,setItem:intercept('setItem'),removeItem:intercept('removeItem')},'mine');
    const batch=threadBatch({bin,perform:async(row,method)=>{
      attempts++;
      if(failure==='before')throw Error('not delivered');
      affected++;
      stored=method==='thread/archive';
      if(failure==='lost')throw Error('receipt lost');
    }});
    const result=await batch.run(action,[stored?archived:worker,...(['lost','before'].includes(failure)?[second]:[])]);
    check.equal(attempts,1);
    check.equal(affected,failure==='before'?0:1);
    check.equal(stored,failure==='before'?action==='restore':action!=='restore');
    check.equal(result.done,['lost','before'].includes(failure)?0:1);
    check.equal(!!result.error,['lost','before'].includes(failure));
    check.equal(!!result.markFailed,['write','after'].includes(failure));
    for(let attempt=0;attempt<2;attempt++){
      const recovered=recycleBin(data,'mine');
      check.equal(recovered.has(second),false);
      check.equal(recovered.has(worker),failure==='after'?action==='delete':action==='restore');
      check.equal(attempts,1);
    }
    if(stored){
      const recovered=recycleBin(data,'mine');
      await threadBatch({bin:recovered,perform:async(_,method)=>{
        check.equal(method,'thread/unarchive');stored=false;
      }}).run('restore',[archived]);
      check.equal(recovered.has(worker),false);
      check.equal(stored,false);
    }
  }
});

fault('concurrent requests, duplicate clicks and owner replacement stop before touching the next chat',async()=>{
  const gate=Promise.withResolvers(),calls=[],bin=recycleBin(storage(),'mine');
  let same=true;
  const second={id:'another',cageOwner:'second'};
  const batch=threadBatch({bin,isCurrent:()=>same,perform:async row=>{calls.push(row.id);await gate.promise}});
  const pending=batch.run('delete',[worker,second]);
  check.equal((await batch.run('archive',[worker])).busy,true);
  same=false;gate.resolve();
  check.deepEqual(await pending,{done:1,skipped:1});
  check.deepEqual(calls,['current']);
  check.equal(bin.has(worker),true);check.equal(bin.has(second),false);
  same=true;await batch.run('archive',[second]);
  check.deepEqual(calls,['current','another']);
});

fault('duplicate pagination, two failed loads, stale successes and late errors after invalidation',async()=>{
  const requests=[];
  const pages=archivePages(()=>{const gate=Promise.withResolvers();requests.push(gate);return gate.promise});
  const stale=pages.load();await pages.load();check.equal(requests.length,1);
  pages.reset();const late=pages.load();
  pages.reset();
  for(let i=0;i<2;i++){
    const retry=pages.load();
    requests.at(-1).reject(Error('timeout'));await retry;
    check.equal(pages.current.error.message,'timeout');
    check.equal(pages.current.loading,false);
  }
  const final=pages.load();requests.at(-1).resolve({data:[worker]});await final;
  requests[0].resolve({data:[{id:'superseded'}]});await stale;
  requests[1].reject(Error('late'));await late;
  check.equal(pages.current.error,null);
  check.deepEqual(pages.current.rows,[archived]);
  check.equal(requests.length,5);
});

import {groupStore} from '../../public/thread-groups.js';
import {loadedDescendants} from '../../public/thread-sidebar.js';
fault('group batch is atomic on storage failure and preserves order on repeated moves',()=>{
  const data=storage(),g=groupStore(data,'local'),write=data.setItem;
  const id=g.change('create',{name:'batch'}),other=g.change('create',{name:'keep'});
  g.change('move',{id:other,threadIds:['a','b','c']});
  data.setItem=()=>{throw Error('quota')};
  const move=()=>g.change('move',{id,threadIds:['b','a','b']});
  check.throws(move,/quota/);
  check.deepEqual(g.all[1].ids,['a','b','c']);
  data.setItem=write;move();move();
  check.deepEqual(groupStore(data,'local').all.map(x=>x.ids),[['b','a'],['c']]);
  check.throws(()=>g.change('move',{id:'missing',threadIds:['b']}));g.reload();
  check.deepEqual(g.all.map(x=>x.ids),[['b','a'],['c']]);
});
generated('fork counts exclude other owners and tolerate repeated edges and cycles',fc.integer({min:0,max:500}),n=>{
  const rows=Array.from({length:n},(_,i)=>({id:String(i+1),forkedFromId:String(i),parentThreadId:'0'}));
  check.equal(loadedDescendants({id:'0'},[...rows,...rows,{id:'0',parentThreadId:String(n)},
    {id:'other',parentThreadId:'0',cageOwner:'private'}]),n);
});
rules('batch move with existing or missing destination and invalid selections',()=>{
  for(const [destination,ids] of matrix(['new','old','unknown',null],[[],['a'],['a','b'],['a',null]])){
    const g=groupStore(storage(),'group');
    const old=g.change('create',{name:'first'}),next=g.change('create',{name:'second'});
    g.change('move',{id:old,threadIds:['a','b','c']});
    const id=destination==='new'?next:destination==='old'?old:destination;
    const move=()=>g.change('move',{id,threadIds:ids});
    const invalid=ids.includes(null)||id==='unknown';
    if(invalid)check.throws(move);else move();
    g.reload();
    check.deepEqual(g.all[0].ids,invalid||id===old?['a','b','c']:['a','b','c'].filter(x=>!ids.includes(x)));
    check.deepEqual(g.all[1].ids,!invalid&&id===next?ids:[]);
  }
});
