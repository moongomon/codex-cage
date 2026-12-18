import {durableRule} from './memory-policy.js';
import {cosine} from './memory-ranking.js';

// Only whole sentences whose meaning is exhausted by the captured value can
// skip a write. Learning topics are broader (e.g. "design" vs "run" tests).
export function preferenceKey(text){
  if(text.length>160||/[\r\n]/.test(text))return;
  const durable=durableRule(text);
  const s=(durable?.topic==='language'||durable?.topic==='detail'?durable.text:text).trim().replace(/[。.!！]$/,'').trim().toLowerCase();
  const zh=s.replace(/^(?:我(?:一直)?(?:偏好|习惯|更喜欢)|(?:以后|今后|往后)(?:请)?(?:都|默认|始终|一律)?|请?(?:始终|默认|一直|一律)|请)\s*/,'');
  const excluded=zh.match(/^(?:不要|别|禁止)(?:使用|用|以)\s*(简体中文|繁体中文|中文|英语|英文|日语|日文)\s*(?:回答|回复|作答|答复)$/);
  if(excluded)return 'exclude:'+({英语:'英文',日文:'日语'}[excluded[1]]||excluded[1]);
  const language=zh.match(/^(?:(?:回答|回复)时?)?(?:只)?(?:使用|用|以)?\s*(简体中文|繁体中文|中文|英语|英文|日语|日文)\s*(?:回答|回复|作答|答复)$/)
    ||zh.match(/^(?:回答|回复)(?:时)?(?:请)?(?:使用|用)\s*(简体中文|繁体中文|中文|英语|英文|日语|日文)$/)
    ||zh.match(/^(?:使用|用)\s*(简体中文|繁体中文|中文|英语|英文|日语|日文)$/);
  if(language)return 'language:'+({英语:'英文',日文:'日语'}[language[1]]||language[1]);
  const en=s.replace(/^(?:please )?(?:always |by default,? |from now on,? (?:always )?)?/,'');
  const avoid=en.match(/^(?:never|do not|don't) (?:reply|respond|answer) in (chinese|english|japanese)$/);
  if(avoid)return 'exclude:'+({chinese:'中文',english:'英文',japanese:'日语'})[avoid[1]];
  const lang=en.match(/^(?:(?:reply|respond|answer|write) in (chinese|english|japanese)|(?:i prefer )?(chinese|english|japanese) (?:answers|responses|replies))$/);
  if(lang)return 'language:'+({chinese:'中文',english:'英文',japanese:'日语'})[lang[1]||lang[2]];
  const style=zh.match(/^(?:(?:回答|回复|内容)(?:要|保持|请|得|尽量)?|保持(?:回答|回复|内容)?|尽量)(简洁|精简|简短|详细|详尽)(?:一点|些)?$/)
    ||zh.match(/^(?:尽量|用)?(简洁|精简|简短|详细|详尽)(?:地|的方式|的)?(?:回答|回复|作答|说明)$/);
  if(zh==='简明扼要')return 'detail:short';
  if(style)return ['详细','详尽'].includes(style[1])?'detail:long':'detail:short';
  if(/^(?:keep (?:your )?(?:answers|responses|replies|it) (?:brief|concise|short)|(?:reply|answer) (?:briefly|concisely)|be (?:brief|concise))$/.test(en))return 'detail:short';
  if(/^(?:(?:answer|reply|respond) in detail|keep (?:your )?(?:answers|responses|replies) detailed)$/.test(en))return 'detail:long';
  if(/^(?:(?:回答|回复)时?)?(?:先(?:给出?|说|讲)结论|结论(?:放在最前面|优先|先说))$/.test(zh)||
    /^(?:start with the conclusion|give the conclusion first)$/.test(en))return 'order:first';
  const pkg=s.match(/^(?:本项目|这个项目|该项目|本仓库)(?:统一|默认|始终)?(?:使用|用|采用)\s*(bun|npm|pnpm|yarn)(?:\s*管理依赖)?$/)
    ||s.match(/^(?:this project uses |this repo uses )(bun|npm|pnpm|yarn)$/);
  if(pkg)return 'packages:'+pkg[1];
}

// Split only complete, independently understood instructions. Conditional,
// quoted and unfamiliar clauses keep the entire original sentence together.
function clauses(text){
  const key=preferenceKey(text);
  const whole=[{text,key}];
  if(key)return whole;
  const parts=text.split(/[，、。；;！!\r\n]+|(?<!by default|from now on),|\.\s+|并且|同时|并|且|以及|\band\b/i)
    .map(s=>s.trim()).filter(Boolean).map(text=>({text,key:preferenceKey(text)}));
  return parts.length>1&&parts.every(p=>p.key)?parts:whole;
}

// Excluding one language is compatible with requesting a different language
// or excluding another one. Other topics allow one value each.
function incompatible(a,b){
  if(a===b)return false;
  const [left,x]=a.split(':'),[right,y]=b.split(':');
  if(left==='exclude')return right==='language'&&y.endsWith(x);
  if(right==='exclude')return left==='language'&&x.endsWith(y);
  return left===right;
}

// The same plan is calculated before inference and under the write lock.
// Compare older compound notes by clause without rewriting their contents.
export function planNotes(text,rows){
  const exact=rows.find(r=>r.text===text);
  if(exact)return [{text,status:'duplicate',id:exact.id}];
  const parts=clauses(text);
  if(!parts[0].key)return [{text,status:'new'}];
  const existing=new Map();
  for(const row of rows){
    if(!row.enabled)continue;
    for(const {key} of clauses(row.text)){
      if(!key)continue;
      if(!existing.has(key))existing.set(key,row);
    }
  }
  const keys=[...new Set([...existing.keys(),...parts.map(p=>p.key)])];
  return parts.map(({text,key})=>{
    const same=rows.find(r=>r.text===text)??existing.get(key);
    if(same)return same.id?{text,status:'duplicate',id:same.id}:{text,status:'duplicate',source:same};
    if(keys.some(other=>incompatible(key,other)))return {text,status:'conflict'};
    const part={text,status:'new'};
    existing.set(key,part);
    return part;
  });
}

// A high score alone cannot distinguish opposite instructions. Only propose
// a comparison, and avoid predictable false alarms for different values.
export function comparable(a,b){
  if(a.length<6||b.length<6||a===b)return false;
  const negative=/(?:不|别|禁止|勿|避免|无需|\b(?:not|never|avoid|without)\b|n't\b)/i;
  const numbers=s=>s.match(/\d+(?:\.\d+)*/g)?.join(',');
  return negative.test(a)===negative.test(b)&&numbers(a)===numbers(b);
}

export function nearest(query,rows){
  let best,score=0;
  for(const row of rows){
    const value=cosine(query,row.vector);
    if(value>score){
      best=row;
      score=value;
    }
  }
  return best&&{id:best.id,version:best.version,score};
}
