export function node(tag,text,cls){
  const el=document.createElement(tag);
  if(text!=null)el.textContent=text;
  if(cls)el.className=cls;
  return el;
}
export function field(label,value='',type='text'){
  const input=node(type==='textarea'?'textarea':'input');
  if(type!=='textarea')input.type=type;
  input.setAttribute('aria-label',label);
  input.placeholder=label;
  input.value=value;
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
  return select;
}
export function row(...items){
  const el=node('div',null,'tool-row');
  el.append(...items);
  return el;
}
export function button(title,action,onError=error=>alert(error.message)){
  const el=node('button',title,'cage-action');
  el.type='button';
  el.onclick=async event=>{
    if(el.disabled)return;
    el.disabled=true;
    try{await action(event)}catch(error){onError(error)}finally{el.disabled=false}
  };
  return el;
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
