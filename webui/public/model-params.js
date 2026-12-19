// Only these fields follow a request through local queueing, edits and handoff.
// Never copy permission overrides or arbitrary application context from the queue.
export function forwardModelFields(settings={}){
  const result={};
  for(const key of ['serviceTier','serviceTierForTurn','summary','outputSchema']){
    if(Object.hasOwn(settings,key))result[key]=settings[key];
  }
  const value=settings.additionalContext?.responsePreferences?.value;
  if(typeof value==='string'&&value.length<=16000)
    result.additionalContext={responsePreferences:{kind:'application',value}};
  return result;
}

const styles={friendly:'语气友好自然',pragmatic:'以简洁、务实的语气回复',formal:'用正式、精确的书面语回复'};
const collaboration={solo:'本轮请独立完成，不调用子 Agent',explicit:'仅在用户明确要求时才调用子 Agent'};
export function serviceTiers(model){
  const tiers=new Map([['default','标准速度']]);
  for(const entry of model?.serviceTiers||[]){
    if(entry.id)tiers.set(entry.id,entry.name||entry.id);
  }
  for(const id of model?.additionalSpeedTiers||[])if(id&&!tiers.has(id))tiers.set(id,id);
  return [...tiers];
}

export function parseOutputSchema(text){
  if(!text?.trim())return;
  if(new TextEncoder().encode(text).length>32768)throw Error('JSON Schema 不能超过 32 KiB');
  let schema;
  try{schema=JSON.parse(text)}catch{throw Error('请检查 JSON Schema 的 JSON 格式')}
  const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
  if(!object(schema)||schema.type!=='object'||!object(schema.properties))throw Error('顶层必须为 object，并包含 properties');
  function check(s,depth){
    if(depth>24||!object(s))throw Error('请检查嵌套的 Schema 和层级');
    if(s.$ref!=null&&(typeof s.$ref!=='string'||!(s.$ref==='#'||s.$ref.startsWith('#/'))))throw Error('仅允许引用当前 Schema 内的定义');
    if(s.required!=null&&(!Array.isArray(s.required)||s.required.some(key=>typeof key!=='string'||!Object.hasOwn(s.properties||{},key))))throw Error('required 只能包含已声明的字段名');
    for(const k of ['properties','$defs','definitions']){
      if(s[k]==null)continue;
      if(!object(s[k]))throw Error(k+' 必须为对象');
      for(const item of Object.values(s[k]))check(item,depth+1);
    }
    if(s.items!=null)check(s.items,depth+1);
    for(const k of ['anyOf','allOf','oneOf']){
      if(s[k]==null)continue;
      if(!Array.isArray(s[k]))throw Error(k+' 必须是数组');
      for(const item of s[k])check(item,depth+1);
    }
  }
  check(schema,0);
  return schema;
}

export function modelFields(model,saved={},next={}){
  const settings={};
  const valid=new Set(serviceTiers(model).map(([id])=>id));
  if(valid.has(saved.tier))settings.serviceTier=saved.tier==='default'?null:saved.tier;
  if(valid.has(next.tier))settings.serviceTierForTurn=next.tier;
  if(['auto','concise','detailed','none'].includes(saved.summary))settings.summary=saved.summary;
  if(next.schema)settings.outputSchema=next.schema;
  const lines=[];
  if(Object.hasOwn(styles,saved.tone))lines.push(styles[saved.tone]);
  if(Object.hasOwn(collaboration,saved.agents))lines.push(collaboration[saved.agents]);
  if(next.skip?.length)lines.push('请勿使用以下插件（按 ID 列出） '+JSON.stringify(next.skip));
  if(lines.length)settings.additionalContext={responsePreferences:{kind:'application',value:'用户仅为当前回合选择的回复偏好，后续回合不继承。\n'+lines.join('。\n')}};
  return settings;
}

export function modelPreferences({preferences,scope,selected,changed}){
  const key=model=>'model-options:'+model;
  let pending;
  function read(model){
    try{
      const saved=JSON.parse(preferences.getItem(key(model)));
      return saved&&typeof saved==='object'?saved:{};
    }catch{return {}}
  }
  function current(){
    return pending?.scope===scope()&&pending.model===selected()?.model?pending:null;
  }
  function save(saved,next){
    const model=selected()?.model;
    if(!model)throw Error('请先选择模型');
    if(pending?.sending)throw Error('正在提交消息，请稍后修改');
    preferences.setItem(key(model),JSON.stringify(saved));
    pending=next?.tier||next?.schema||next?.skip?.length?{scope:scope(),model,next}:null;
    changed();
  }
  // Capture the options before thread creation or recovery. A successful
  // steer never dispatches this callback and leaves one-shot options intact.
  function prepare(params,consume=true){
    const model=selected();
    if(!model||model.model!==params.model)return send=>send(params);
    const lease=consume?current():null;
    const settings={...params,...modelFields(model,read(model.model),lease?.next)};
    return async send=>{
      if(lease?.sending||lease?.consumed)throw Error('下一轮参数正在提交中');
      if(lease)lease.sending=true;
      try{
        const result=await send(settings);
        if(lease){
          lease.consumed=true;
          if(lease===pending){pending=null;changed()}
        }
        return result;
      }finally{if(lease)lease.sending=false}
    };
  }
  async function submit(params,send,consume=true){
    return prepare(params,consume)(send);
  }
  return {prepare,submit,save,read,current,clear(){pending=null;changed()}};
}
