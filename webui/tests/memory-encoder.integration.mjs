// Run with the same pinned assets as the image. No API keys or live workstations.
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {closeEncoder} from '../plugins/memory/memory-encoder.js';
import {BackgroundRecall} from '../plugins/memory/memory-background.js';
import {MemoryService} from '../plugins/memory/memory-mcp.js';

const home=mkdtempSync(join(tmpdir(),'encoder-'));
const service=new MemoryService(home);
try{
  const examples=[
    ['怎么避免暴露个人信息','隐私保护'],
    ['数据库查询速度太慢了','SQL 性能优化'],
    ['如何减少内存消耗','降低 RAM 占用率'],
    ['发布上线','发布前先做备份']
  ];
  for(const text of [...examples.map(x=>x[1]),'橘子果酱','发布海报'])await service.change({action:'add',scope:'global',text});
  const check=async([query,expected])=>{
    const result=await service.attach({threadId:'fixture',input:[{type:'text',text:query}]});
    const notes=JSON.parse(result.additionalContext?.localMemory.value??'[]');
    assert.equal(notes[0]?.text,expected);
    assert(!notes.some(r=>r.text==='橘子果酱'));
  };
  await Promise.all([check(examples[0]),check(examples[0]),check(examples[1])]);
  for(const example of examples)await check(example);
  assert.equal(service.store.db.query('SELECT COUNT(*) n FROM note_vectors').get().n,6);
  assert.deepEqual(await service.recall({query:'a'}),[]);
  const matches=await service.recall({query:'怎么避免暴露个人信息',search:true});
  assert.equal(matches[0].text,'隐私保护');
  closeEncoder();
  const db=service.store.db;
  db.exec('DELETE FROM note_vectors');
  await service.change({action:'import',items:Array.from({length:40},(_,i)=>({scope:'global',text:'果园产量 '+i}))});
  const bg=new BackgroundRecall(home,join(import.meta.dir,'../plugins/memory/memory-worker.js'),1);
  const send=()=>service.attach({threadId:'fixture',input:[{type:'text',text:examples[0][0]}]},bg);
  const count=()=>db.query('SELECT count(*) n FROM note_vectors').get().n;
  try{
    for(const expected of [32,46]){
      const turn=await send();
      const snapshot=JSON.stringify(turn);
      const until=Date.now()+14000;
      while(bg.pending.size&&Date.now()<until)await Bun.sleep(20);
      assert.equal(count(),expected);
      assert.equal(JSON.stringify(turn),snapshot);
    }
    bg.budget=1000;
    const warmed=await send();
    assert.equal(JSON.parse(warmed.additionalContext.localMemory.value)[0].text,examples[0][1]);
    console.log('PASS delayed fills cross the first 32 notes without modifying earlier turns');
  }finally{bg.close()}
  const add=text=>service.change({action:'add',scope:'session',target:'dedup',text});
  const first=await add('请保留原始文件名');
  const next=await add('请保留文件的原始名称');
  assert.equal(next.similarId,first.items[0].id);
  assert.deepEqual(next.items,first.items);
  const different=await add('请不要保留原始文件名');
  assert.equal(different.items.length,first.items.length+1);
  assert.equal(different.items[0].text,'请不要保留原始文件名');
  console.log('PASS real local encoder flags paraphrases for review and preserves contrary instructions');
  const scope='session',target='compound';
  const {items:before}=await service.change({action:'import',items:['始终使用中文来回答','请保持内容简洁呀'].map(text=>({scope,target,text}))});
  const batch={action:'add',scope,target,text:'始终使用中文回答，请保持内容简洁'};
  const review=await service.change(batch);
  assert.deepEqual(review.items,before);
  assert.equal(review.similarId,before[1].id);
  assert.deepEqual(review.additionalIds,[before[0].id]);
  const partial={...batch,keepBothId:before[1].id,keepBothVersion:1};
  assert.deepEqual((await service.change(partial)).items,before);
  const confirmed=await service.change({...partial,alsoKeep:[{id:before[0].id,version:1}]});
  assert.deepEqual(confirmed.items.slice(2),before);
  assert.deepEqual(confirmed.items.slice(0,2).reverse().map(r=>r.text),batch.text.split('，'));
  console.log('PASS separate semantic matches require a complete review before either clause is saved');
  console.log('PASS offline semantic recall, concurrent turns and shared vector cache');
}finally{
  closeEncoder();
  service.store.db.close();
  rmSync(home,{recursive:true,force:true});
}
