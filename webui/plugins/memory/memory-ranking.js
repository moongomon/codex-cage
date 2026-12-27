import {defaultRecallLimits} from './ui/memory-limits.js';

// Technical synonyms supplement short queries that lack sentence context.
const aliases=new Map();
for(const group of [['部署','上线','deploy','deployment'],['测试','用例','tests','testing'],['备份','backup'],['重启','restart'],['简短','简洁','brief','concise']]){
  for(const term of group)aliases.set(term,group[0]);
}
function tokens(text){
  const terms=text.match(/[a-z0-9_]{2,}/g)??[];
  for(const m of text.matchAll(/(?=(\p{Script=Han}{2}))/gu))terms.push(m[1]);
  return terms.map(t=>aliases.get(t)??t);
}
export function identifiers(text){
  return text.match(/[a-z0-9_]+(?:[.:-][a-z0-9_]+)*/g)??[];
}
export function cosine(a,b){
  if(!a||!b||a.length!==b.length)return 0;
  let dot=0;
  for(let i=0;i<a.length;i++)dot+=a[i]*b[i];
  return Number.isFinite(dot)&&dot<=1.001?dot:0;
}

// Rows are scoped to a single SQLite snapshot. Discard parsed terms with
// that snapshot; never keep query strings or a second copy of the database.
const parsed=new WeakMap();
function parse(row){
  const text=row.text.toLowerCase();
  let entry=parsed.get(row);
  if(entry?.text!==text){
    entry={text,words:tokens(text),names:identifiers(text)};
    parsed.set(row,entry);
  }
  return entry;
}

// Literal phrases only. Keep ASCII identifiers whole, including when the
// adjacent prose is Chinese, and never interpret user text as a pattern.
function containsKeyword(text,keyword){
  const word=c=>!!c&&/[a-z0-9_]/.test(c);
  const term=keyword.toLowerCase();
  for(let i=text.indexOf(term);i!==-1;i=text.indexOf(term,i+1)){
    if(word(term[0])&&word(text[i-1]))continue;
    if(word(term.at(-1))&&word(text[i+term.length]))continue;
    return true;
  }
  return false;
}

function triggered(when,project,phrase){
  return !!when&&(!!project&&when.projects.some(path=>project===path||project.startsWith(path+'/'))||
    when.keywords.some(keyword=>containsKeyword(phrase,keyword)));
}

export function rank(rows,query,vector,includePins,recall=88.5,project=null,priorityText,limits=defaultRecallLimits){
  const totalLimit=includePins?limits.total:8;
  if(!rows.length||!totalLimit)return [];
  const phrase=query.trim().toLowerCase();
  const message=priorityText?.toLowerCase()??phrase;
  const terms=new Set(tokens(phrase));
  const english=!/\p{Script=Han}/u.test(phrase)&&terms.size>=3;
  const literal=includePins&&/^[a-z0-9_]+$/.test(phrase)?new RegExp('\\b'+phrase+'\\b'):null;
  const ids=identifiers(phrase).filter(t=>/\d|[._:-]/.test(t));
  const df=new Map();
  let total=0;
  const candidates=rows.map(row=>{
    const {text,words,names}=parse(row);
    const tf=new Map();
    for(const t of words)if(terms.has(t))tf.set(t,(tf.get(t)||0)+1);
    for(const t of tf.keys())df.set(t,(df.get(t)||0)+1);
    total+=words.length;
    const exact=ids.some(id=>names.includes(id))?2:phrase&&(literal?literal.test(text):text.includes(phrase))?1:0;
    const similarity=cosine(vector,row.vector);
    const priority=includePins&&triggered(row.priorityWhen,project,message);
    return {row,tf,length:words.length,exact,similarity,priority,score:0};
  });
  // BM25 length normalization keeps a long note from winning by repetition.
  const avg=total/rows.length||1;
  for(const c of candidates){
    c.lexical=0;
    for(const [term,freq] of c.tf){
      const idf=Math.log(1+(rows.length-df.get(term)+0.5)/(df.get(term)+0.5));
      c.lexical+=idf*freq*2.2/(freq+1.2*(0.25+0.75*c.length/avg));
    }
  }
  // Tie-aware reciprocal rank fusion. Raw BM25 and cosine have different scales.
  function fuse(key,min){
    let previous,rank;
    const hits=candidates.filter(c=>c[key]>min).sort((a,b)=>b[key]-a[key]);
    hits.forEach((c,i)=>{
      if(c[key]!==previous)rank=i+1;
      previous=c[key];
      c.score+=1/(4+rank);
    });
  }
  fuse('lexical',0);
  // Admit a lower-confidence cross-language hit only for a clear winner.
  const [best,second]=candidates.slice().sort((a,b)=>b.similarity-a.similarity);
  const distinct=english&&second&&best.similarity-second.similarity>0.025&&/\p{Script=Han}/u.test(best.row.text);
  const threshold=distinct?Math.max((recall-6)/100,second.similarity):Math.max(recall/100,best.similarity-0.04);
  fuse('similarity',threshold);
  for(const c of candidates)if(c.similarity<=threshold)c.similarity=0;
  const seen=new Set(),result=[];
  const used={priority:0,conditional:0,onDemand:0};
  candidates.sort((a,b)=>Number(b.priority)-Number(a.priority)||b.exact-a.exact||b.score-a.score||
    Number(b.lexical>0)-Number(a.lexical>0)||b.similarity-a.similarity||
    b.lexical-a.lexical||b.row.pinned-a.row.pinned||b.row.id-a.row.id);
  for(const {row,score,exact,priority} of candidates){
    if(!priority&&!exact&&!score&&!(includePins&&row.pinned))continue;
    if(seen.has(row.text))continue;
    if(includePins){
      // A condition that didn't match grants no priority. That note can still
      // qualify on demand. Charge each accepted text to exactly one class.
      const kind=priority?'conditional':row.pinned?'priority':'onDemand';
      if(used[kind]>=limits[kind])continue;
      used[kind]++;
    }
    seen.add(row.text);
    result.push({scope:row.scope,text:row.text});
    if(result.length===totalLimit)break;
  }
  return result;
}
