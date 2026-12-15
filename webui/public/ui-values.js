// Interpolated values are text, never markup or translation keys.
export function uiValue(value,label){
  const date=value instanceof Date;
  const el=document.createElement(date?'time':typeof value==='number'?'data':'bdi');
  if(date&&Number.isFinite(value.getTime())){
    el.dateTime=value.toISOString();
  }
  if(el.localName==='data')el.value=String(value);
  el.className='ui-value';
  el.dataset.i18nIgnore='';
  el.textContent=label??(date?value.toLocaleString():String(value));
  return el;
}

export function ui(strings,...values){
  const fragment=document.createDocumentFragment();
  strings.forEach((text,i)=>{
    if(text)fragment.append(text);
    const value=values[i];
    if(value!=null)fragment.append(value instanceof document.defaultView.Node?value:uiValue(value));
  });
  return fragment;
}

export function uiList(values){
  const fragment=document.createDocumentFragment();
  for(const value of values){
    if(value==null||value==='')continue;
    if(fragment.hasChildNodes())fragment.append(' ');
    fragment.append(value instanceof document.defaultView.Node?value:uiValue(value));
  }
  return fragment;
}

// Text-only consumers use the same templates without constructing DOM nodes.
export const plain=(strings,...values)=>strings.reduce((s,text,i)=>s+text+(values[i]??''),'');
