import {fc,check,generated,rules,fault,matrix} from './support.js';
import {queryHistory} from '../../history-tools.js';
const msg=text=>({role:'user',text});
function collect(messages,limit){
  let cursor={start:1};
  const texts=[];
  while(cursor){
    const {items,next}=queryHistory(messages,'history_read',{...cursor,limit});
    for(const row of items)texts[row.id-1]=(texts[row.id-1]??'')+row.text;
    if(next)check.ok(next.start>cursor.start||next.start===cursor.start&&next.offset>(cursor.offset??0));
    cursor=next;
  }
  return texts;
}
generated('paged reconstruction across UTF-16 and UTF-8 boundaries',fc.tuple(fc.array(fc.constantFrom('中文','😀','\n','ab','"'),{minLength:1,maxLength:25}),fc.integer({min:1,max:20})),([values,limit])=>{
  const texts=values.map(x=>x.repeat(360));
  check.deepEqual(collect(texts.map(msg),limit),texts);
});
rules('around clips both ends of history',()=>{
  const rows=Array.from({length:15},(_,i)=>msg(String(i)));
  for(const [id,radius] of matrix([1,2,8,14,15],[0,1,3,9])){
    const result=queryHistory(rows,'history_around',{id,radius});
    check.deepEqual(result.items.map(x=>x.text),rows.filter((_,i)=>Math.abs(i+1-id)<=radius).map(x=>x.text));
  }
});
fault('lost page and invalid continuation offset allow exact retry',()=>{
  const rows=[msg('😀'.repeat(40000)),msg('end')];
  const next=queryHistory(rows,'history_read',{}).next;
  check.ok(next);
  const read=()=>queryHistory(rows,'history_read',next);
  const first=read();
  check.throws(()=>queryHistory(rows,'history_read',{start:1,offset:1}));
  check.deepEqual(read(),first);
  check.deepEqual(collect(rows,2),rows.map(m=>m.text));
});
