import {codexIcon} from './codex-icons.js';
import {controlModel,createControl,setIconLabel} from './standard-controls.js';
export {skeleton,createControl,autoRefresh,bindControl,controlModel,model,resource,showState,valueState} from './standard-controls.js';
export function node(tag,text,cls){
  const el=['button','input','select','textarea'].includes(tag)?createControl(tag):document.createElement(tag);
  if(text?.nodeType===11)el.append(text);
  else if(text!=null)el.textContent=text;
  if(cls)el.className=cls;
  return el;
}
export function field(label,value='',type='text'){
  const input=node(type==='textarea'?'textarea':'input');
  if(type!=='textarea')input.type=type;
  input.setAttribute('aria-label',label);
  input.placeholder=label;
  if(type==='checkbox')input.checked=Boolean(value);
  else input.value=value??'';
  if(type!=='password'&&type!=='file')controlModel(input);
  return input;
}
export function choice(label,values,current){
  const select=node('select');
  select.setAttribute('aria-label',label);
  for(const entry of values){
    const [value,title]=Array.isArray(entry)?entry:[entry,entry];
    select.add(new Option(title,value));
  }
  if(current!=null)select.value=current;
  controlModel(select);
  return select;
}
export function row(...items){
  const el=node('div',null,'tool-row');
  el.append(...items);
  return el;
}
export function button(title,action,onError=error=>alert(error.message)){
  const el=node('button',title,'cage-action');
  if(!action)return el;
  el.onclick=async event=>{
    if(el.disabled)return;
    el.disabled=true;
    el.setAttribute('aria-busy','true');
    try{await action(event)}catch(error){onError(error)}finally{el.disabled=false;el.removeAttribute('aria-busy')}
  };
  return el;
}
export function iconButton(icon,label,action){
  const el=button('',action);
  el.className='icon-button small';
  setIconLabel(el,label);
  el.innerHTML=codexIcon(icon);
  return el;
}

export function dialogHeader(dialog,title,...actions){
  const header=node('header',null,'dialog-header');
  dialog.setAttribute('aria-label',title);
  header.append(node('strong',title),...actions,iconButton('x','关闭',()=>dialog.close()));
  return header;
}

export function group(title,...items){
  const box=node('details');
  box.append(node('summary',title),...items);
  return box;
}
export function link(title,url){
  const el=node('a',title,'cage-action');
  el.href=url;el.target='_blank';el.rel='noopener noreferrer';
  return el;
}

// Keep the field name visible once a value has replaced the placeholder.
export function labeled(control){
  const label=node('label',null,'tool-field');
  label.append(node('small',control.getAttribute('aria-label')),control);
  return label;
}
