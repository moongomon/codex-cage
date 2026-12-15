import {node,dialogHeader} from './panel-kit.js';

const events=new EventTarget();
export function liveEvent(method,params){
  events.dispatchEvent(new CustomEvent(method,{detail:params}));
}
export function livePanel(title,method,receive,release){
  const dialog=node('dialog',null,'item-reader aside-dialog live-panel');
  const abort=new AbortController(),options={signal:abort.signal};
  dialog.append(dialogHeader(dialog,title));
  document.body.append(dialog);
  dialog.showModal();
  if(receive)events.addEventListener(method,e=>{if(dialog.open)receive(e.detail)},options);
  const close=()=>dialog.close();
  events.addEventListener('offline',close,options);
  window.addEventListener('pagehide',close,options);
  dialog.addEventListener('close',()=>{
    abort.abort();
    release?.();
    dialog.remove();
  },{once:true});
  return dialog;
}

export function liveKey(){
  const bytes=crypto.getRandomValues(new Uint8Array(18));
  return Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
}
export function liveListener(method,receive){
  const handler=e=>receive(e.detail);
  events.addEventListener(method,handler);
  return ()=>events.removeEventListener(method,handler);
}
