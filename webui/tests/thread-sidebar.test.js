import {test,expect} from 'bun:test';
import {readView,orderedGroups,moveItem,recycleBin,threadBatch,archivePages} from '../public/thread-sidebar.js';
import {storage} from './resilience/support.js';

test('invalid saved values degrade separately and missing storage does not block rendering',()=>{
  expect(readView('{')).toEqual(readView(null));
  expect(readView('{"group":"tree","sort":0,"filter":"future","folders":["A",2,"A"]}'))
    .toEqual({...readView(null),group:'tree',folders:['A']});
  expect(readView(null).filter).toBe('active');
});

test('groups include real ancestors only, respecting directory boundaries and private groups',()=>{
  const input=[
    {id:'child',cwd:'/a/skipped/child',updatedAt:40},
    {id:'x',cwd:'/ab',updatedAt:20},
    {id:'custom',cwd:'/a/skipped'},
    {id:'root',cwd:'/a',updatedAt:1},
    {id:'task',projectless:true}
  ];
  const ctx={project:t=>t.cwd||'__tasks__',groups:{group:t=>t.id==='custom'?{id:'group:mine'}:null}};
  const tree=orderedGroups(input,{...readView(null),sort:'recent',group:'tree'},ctx);
  expect(tree.map(g=>g.key)).toEqual(['/a','/ab','group:mine','__tasks__']);
  expect(tree[0].children.map(g=>g.key)).toEqual(['/a/skipped/child']);
  expect(tree[0].threads.map(t=>t.id)).toEqual(['root']);
  expect(input[0].id).toBe('child');
});

test('moving inside a filtered subset preserves invisible ranks, boundaries, and pin priority',()=>{
  const saved=['a','hidden','b','c'];
  expect(moveItem(saved,['a','b'],1,-1)).toEqual(['b','hidden','a','c']);
  expect(moveItem(saved,['a','b'],0,-1)).toEqual(saved);
  expect(moveItem(saved,['a','b'],1,1)).toEqual(saved);
  expect(saved[0]).toBe('a');
  const visible=['a','b','c','d'];
  expect(moveItem(saved,visible,0,3)).toEqual(['b','hidden','c','d','a']);
  expect(moveItem(saved,visible,3,-2)).toEqual(['a','hidden','d','b','c']);
  for(const delta of [0,4,1.5,NaN])expect(moveItem(saved,visible,0,delta)).toBe(saved);
  const input=[{id:'a',updatedAt:100},{id:'copy',cageRoot:'b'},{id:'c',updatedAt:2}];
  const groups=orderedGroups(input,{...readView(null),group:'flat',sort:'manual',chats:['c','a']},
    {pins:new Set(['b'])});
  expect(groups[0].threads.map(t=>t.id)).toEqual(['copy','c','a']);
});

test('recycle marks belong to the authorized workspace and exact worker revision',()=>{
  const data=storage(),a=recycleBin(data,'a'),b=recycleBin(data,'b');
  const row={id:'head',cageRoot:'old',cageOwner:'writer'};
  a.set(row,true);
  expect(recycleBin(data,'a').has({...row})).toBe(true);
  expect(b.has(row)).toBe(false);
  expect(a.has({...row,cageOwner:'other'})).toBe(false);
  expect(a.has({...row,id:'new'})).toBe(false);
  a.set(row,false);
  expect(a.has(row)).toBe(false);
});

test('active and ephemeral threads cannot be bulk archived or trashed, no duplicate roots',async()=>{
  const rows=[{id:'a',status:{type:'active'}},{id:'b',ephemeral:true},{id:'c',cageRoot:'old'},{id:'d',cageRoot:'old'}];
  const calls=[],bin=recycleBin(storage(),'a');
  const batch=threadBatch({bin,perform:async(t,m)=>calls.push([t.id,m])});
  await batch.run('delete',rows);
  expect(calls).toEqual([['c','thread/archive']]);
  expect(rows.map(bin.has)).toEqual([false,false,true,false]);
  await batch.run('restore',[{...rows[2],archived:true}]);
  expect(calls.at(-1)).toEqual(['c','thread/unarchive']);
  expect(bin.has(rows[2])).toBe(false);
});

test('archive pagination deduplicates shared roots, reports unavailable workers, expires on refresh',async()=>{
  const pages=archivePages(async cursor=>cursor?{data:[{id:'a'},{id:'b'}]}:
    {data:[{id:'a'}],nextCursor:{offline:null},unavailable:['offline']});
  await pages.load();
  expect(pages.current.unavailable).toBe(true);
  await pages.load();
  expect(pages.current.rows.map(t=>t.id)).toEqual(['a','b']);
  expect(pages.current.rows.every(t=>t.archived)).toBe(true);
  pages.reset();
  expect(pages.current.rows).toEqual([]);
});
