// Entry point for dynamic native controls, including the pre-login screen.
export function createControl(tag,properties={},source){
  const el=document.createElement(tag);
  if(tag==='button')el.type='button';
  Object.assign(el,properties);
  return prepareControl(el,source);
}

// A value is missing only if it is absent. Zero and false are valid results.
export function valueState(value){
  return value==null||value===''||Array.isArray(value)&&!value.length?'empty':'ready';
}

export function model(initial){
  let value=initial;
  const listeners=new Set();
  return {
    get value(){return value},
    set value(next){
      if(Object.is(value,next))return;
      value=next;
      for(const listener of listeners)listener(next);
    },
    subscribe(listener){
      listeners.add(listener);
      listener(value);
      return ()=>listeners.delete(listener);
    }
  };
}

// Bind a native control without replacing the node, its selection, or its event handlers.
const bindings=new WeakMap();
export function bindControl(el,source,options={}){
  bindings.get(el)?.dispose();
  const check=el.type==='checkbox',radio=el.type==='radio';
  const read=()=>check?el.checked:el.value;
  source??=model(radio?(el.checked?el.value:null):read());
  let editing=false,composing=false;
  const update=event=>{
    if(event.type==='compositionstart'){composing=true;return}
    if(event.type==='compositionend')composing=false;
    if(composing||event.isComposing||radio&&!el.checked)return;
    editing=true;
    try{source.value=options.parse?options.parse(read()):read()}finally{editing=false}
  };
  const unsubscribe=source.subscribe(value=>{
    if(editing||composing)return;
    if(radio)el.checked=value!=null&&String(value)===el.value;
    else if(check)el.checked=Boolean(value);
    else{
      const text=String(value??'');
      if(el.value!==text)el.value=text;
    }
  });
  const events=['input','change','compositionstart','compositionend'];
  for(const name of events)el.addEventListener(name,update);
  const dispose=()=>{
    if(bindings.get(el)?.dispose!==dispose)return;
    for(const name of events)el.removeEventListener(name,update);
    unsubscribe();bindings.delete(el);
  };
  bindings.set(el,{source,dispose});
  return dispose;
}
export function controlModel(el){
  if(!bindings.has(el))bindControl(el);
  return bindings.get(el).source;
}

// One cache per view, never persisted to disk. Only the latest request may publish.
export function resource(limit=12){
  const cache=new Map(),state=model({phase:'idle',hasValue:false});
  let version=0;
  function publish(key,value){
    version++;
    cache.delete(key);
    cache.set(key,value);
    if(cache.size>limit)cache.delete(cache.keys().next().value);
    state.value={key,phase:valueState(value),value,hasValue:true};
  }
  async function load(key,read){
    const ticket=++version,hasValue=cache.has(key),value=cache.get(key);
    state.value={key,phase:hasValue?'refreshing':'loading',value,hasValue};
    let next;
    try{next=await read()}catch(error){
      if(ticket===version)state.value={key,phase:hasValue?'stale':'error',value,hasValue,error};
      return;
    }
    if(ticket===version)publish(key,next);
  }
  function reset(clear=false){
    version++;
    if(clear)cache.clear();
    state.value={phase:'idle',hasValue:false};
  }
  return {state,load,publish,reset};
}

export function showState(el,{phase,error},empty='暂无数据',shape='inline'){
  const text={idle:'',loading:'加载中…',refreshing:'更新中…',ready:'',empty,
    error:'加载失败',stale:'更新失败，显示上次结果'}[phase];
  el.dataset.state=phase;
  el.setAttribute('role','status');
  el.setAttribute('aria-busy',String(phase==='loading'||phase==='refreshing'));
  if(phase==='loading'){el.replaceChildren(skeleton(text,shape));return}
  el.replaceChildren(text);
  // Login loads this module before the authenticated UI bundle.
  if(error?.message){
    const detail=el.ownerDocument.createElement('bdi');
    detail.className='ui-value';
    detail.dataset.i18nIgnore='';
    detail.textContent=error.message;
    el.append(' ',detail);
  }
}

// Refresh visible views only. A detached dynamic panel releases its timer and listeners.
export function autoRefresh(el,refresh,interval=30000){
  let stopped=false,busy=false,timer;
  const stop=()=>{
    stopped=true;clearTimeout(timer);
    document.removeEventListener('visibilitychange',tick);
    window.removeEventListener('online',tick);
  };
  async function tick(){
    if(stopped||busy)return;
    clearTimeout(timer);
    if(!el.isConnected){stop();return}
    if(!document.hidden&&!el.closest('[hidden],dialog:not([open])')&&el.getClientRects().length){
      busy=true;
      try{await refresh()}catch(error){console.error('Control refresh failed',error)}finally{busy=false}
    }
    if(!stopped)timer=setTimeout(tick,interval);
  }
  document.addEventListener('visibilitychange',tick);
  window.addEventListener('online',tick);
  timer=setTimeout(tick,interval);
  return stop;
}

// Keep the accessible name and tooltip in sync when an action changes.
export function setIconLabel(el,label){
  el.title=label;
  el.setAttribute('aria-label',label);
}

// Adopt pre-rendered controls in place. Keep native form submission and never
// copy file selections or password values into the view model.
export function prepareControl(el,source){
  if(el.localName==='button'){
    if(!el.hasAttribute('type')&&!el.form)el.type='button';
    if(el.classList.contains('icon-button')){
      const label=el.getAttribute('aria-label')||el.title;
      if(label&&(!el.title||!el.hasAttribute('aria-label')))setIconLabel(el,label);
    }
  }else if(el.type!=='password'&&el.type!=='file'){
    if(source)bindControl(el,source);
    else if(el.isConnected)controlModel(el);
  }
  return el;
}

export function installControls(root){
  for(const el of root.querySelectorAll('button,input,select,textarea'))prepareControl(el);
}

// String renderers (including Markdown) need HTML before a DOM exists.
// Attribute values are plain data. The body must be trusted or escaped HTML.
export function buttonHtml(attributes,bodyHtml=''){
  let attrs='';
  for(const [name,value] of Object.entries({type:'button',...attributes})){
    if(!/^(?:type|id|class|role|autofocus|(?:aria|data)-[a-z0-9-]+)$/.test(name))throw Error('Invalid button attribute '+name);
    if(value==null)continue;
    if(name==='autofocus'){if(value)attrs+=' autofocus';continue}
    const safe=String(value).replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;').replaceAll('>','&gt;');
    attrs+=' '+name+'="'+safe+'"';
  }
  return '<button'+attrs+'>'+bodyHtml+'</button>';
}

// A live activity row alternates between a status and a keyboard-operated
// disclosure. Keep the row and its children mounted when its role changes.
export function setButtonAction(el,action){
  if(action)el.setAttribute('role','button');
  else{
    el.removeAttribute('role');
    el.removeAttribute('aria-expanded');
  }
  el.tabIndex=action?0:-1;
  el.onclick=action;
  el.onkeydown=action?event=>{
    if(event.target!==el||!['Enter',' '].includes(event.key))return;
    event.preventDefault();
    el.click();
  }:null;
}

// Keep the accessible label in the same subtree as the placeholder. Replacing
// the contents on success, empty or error removes both in one operation.
export function skeleton(label,shape='list'){
  const view=document.createElement('span');
  view.className='skeleton skeleton-'+shape;
  view.setAttribute('role','status');
  const text=document.createElement('span');
  text.className='sr-only';
  text.textContent=label;
  view.append(text);
  const count={inline:1,compact:3,list:6,cards:3,document:9,conversation:5,media:1}[shape];
  for(let i=0;i<count;i++){
    const row=document.createElement('span');
    row.setAttribute('aria-hidden','true');
    view.append(row);
  }
  return view;
}
