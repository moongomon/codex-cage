import {uploadedPath} from './attachments.js';

export const threadDraftKey=thread=>'draft:thread:'+(thread.cageRoot||thread.id);
export const projectDraftKey=path=>'draft:project:'+path;

export function normalizedDraft(raw){
  const text=typeof raw?.text==='string'?raw.text:'';
  const attachments=Array.isArray(raw?.attachments)?raw.attachments.filter(uploadedPath):[];
  const images=Array.isArray(raw?.images)?raw.images.filter(pair=>Array.isArray(pair)
    && /^\[标注截图 \d{1,8}\]$/.test(pair[0]) && attachments.includes(pair[1])):[];
  return {text,attachments,images};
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
        if(!draft.text&&!draft.attachments.length)storage.removeItem(key);
        else storage.setItem(key,JSON.stringify(draft));
      }catch{unavailable()}
    },
  };
}
