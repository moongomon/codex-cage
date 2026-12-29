import {uploadedPath} from './attachments.js';

export const threadDraftKey=thread=>'draft:thread:'+(thread.cageRoot||thread.id);
export const projectDraftKey=path=>'draft:project:'+path;

export function normalizedDraft(raw){
  const text=typeof raw?.text==='string'?raw.text:'';
  const attachments=Array.isArray(raw?.attachments)?raw.attachments.filter(uploadedPath):[];
  const images=Array.isArray(raw?.images)?raw.images.filter(pair=>Array.isArray(pair)
    && /^\[标注截图 \d{1,8}\]$/.test(pair[0]) && attachments.includes(pair[1])):[];
  // A page reload loses the browser's File handle. Persist only a marker,
  // so the remaining text and successful uploads cannot be sent by mistake.
  const unfinished=Array.isArray(raw?.unfinished)?raw.unfinished
    .filter(item=>typeof item?.name==='string'&&Number.isSafeInteger(item.index)&&item.index>=0)
    .map(({name,index})=>({name,index})):[];
  return {text,attachments,images,unfinished};
}

export function draftStore(storage,warn){
  let warned=false;
  function unavailable(){
    if(!warned)warn('无法访问本地草稿，请在离开前复制未发送的内容。');
    warned=true;
  }
  return {
    read(key){
      try{return normalizedDraft(JSON.parse(storage.getItem(key)))}
      catch{unavailable();return normalizedDraft()}
    },
    write(key,value){
      if(!key)return;
      try{
        const draft=normalizedDraft(value);
        if(!draft.text&&!draft.attachments.length&&!draft.unfinished.length)storage.removeItem(key);
        else storage.setItem(key,JSON.stringify(draft));
      }catch{unavailable()}
    },
  };
}
