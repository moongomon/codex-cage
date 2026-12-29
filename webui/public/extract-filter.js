// Local matching is deterministic and never sends the target to a provider.
// Match English words and overlapping CJK pairs, ignoring common task verbs.
const normalized=text=>text.normalize('NFKC').replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase();
const filler=/请帮我|帮我|请把|我想要|我想|我要|支持|增加|添加|新增|实现|做一个|一个|功能|相关|部分|关于|修改|完善|优化|的|\b(?:please|add|implement|support|the|a|an|for|to|feature|functionality|fix)\b/gu;
const wordsOf=text=>text.replace(/\p{Script=Han}/gu,' ').match(/[\p{L}\p{N}]+/gu)||[];
function tokens(text){
  const terms=new Set(wordsOf(text));
  for(const word of text.match(/\p{Script=Han}+/gu)||[]){
    const chars=Array.from(word);
    if(chars.length===1)terms.add(word);
    for(let i=1;i<chars.length;i++)terms.add(chars[i-1]+chars[i]);
  }
  return [...terms];
}
export function localSelection(rows,goal){
  const targets=normalized(goal).split(/[,、;\n]|\band\b|(?<=\S{2})\s*(?:以及|和|及)\s*(?=\S{2})/u).map(s=>s.trim()).filter(Boolean).map(s=>{
    const words=tokens(s.replace(filler,' '));
    return words.length?words:tokens(s);
  }).filter(words=>words.length);
  const selected=new Set();
  if(!targets.length)return selected;
  let follow=false;
  for(let start=0,end;start<rows.length;start=end){
    end=start+1;
    while(end<rows.length&&rows[end].group===rows[start].group&&rows[end].role!=='user')end++;
    const text=normalized(rows.slice(start,end).map(r=>r.text).join('\n'));
    const words=new Set(wordsOf(text));
    const hit=targets.some(terms=>{
      const count=terms.filter(t=>/\p{Script=Han}/u.test(t)?text.includes(t):words.has(t)).length;
      return count>=Math.ceil(terms.length*0.65);
    });
    const reply=follow&&rows[start].role==='user'&&/^(?:继续|再试一次|测试一下|验证一下|还是不行|继续完善|go on|continue|try again|test it)[.!。！\s]*$/iu.test(rows[start].text.trim());
    follow=hit||reply;
    if(follow)for(let i=start;i<end;i++)selected.add(i);
  }
  return selected;
}

// Keep the full originals for the final copy, even when a long message has
// to span several model requests. Only accept indices for the current batch.
export function* batches(rows){
  let batch=[],size=0;
  for(const [index,row] of rows.entries()){
    for(let start=0;start<row.text.length;){
      let end=Math.min(start+4500,row.text.length);
      if(end<row.text.length&&/[\uD800-\uDBFF]/.test(row.text[end-1]))end--;
      const part={...row,text:row.text.slice(start,end)},length=JSON.stringify(part).length+20;
      if(size+length>30000||batch.length===100){yield batch;batch=[];size=0}
      batch.push({index,part});
      size+=length;
      start=end;
    }
  }
  if(batch.length)yield batch;
}
