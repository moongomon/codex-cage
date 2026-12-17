// Run with the same pinned assets as the image. No API keys or live workstations.
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {closeEncoder} from '../memory-encoder.js';
import {BackgroundRecall} from '../memory-background.js';
import {MemoryService} from '../memory-mcp.js';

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
  const bg=new BackgroundRecall(home,join(import.meta.dir,'../memory-worker.js'),1);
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
  console.log('PASS offline semantic recall, concurrent turns and shared vector cache');
}finally{
  closeEncoder();
  service.store.db.close();
  rmSync(home,{recursive:true,force:true});
}
