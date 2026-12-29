import {createControl} from './standard-controls.js';
import {accountPath} from './account-routing.js';
import {codexIcon} from './codex-icons.js';

import {uiValue} from './ui-values.js';
import uploadStyles from './attachments.css' with {type:'text'};

export const uploadLimit=25*1024*1024;
export const uploadedPath=path=>typeof path==='string' && /^\/(?:[^/]+\/)*(?:attachment-[\w-]+|codex-webui-upload)\/[^/\0\r\n]+$/.test(path)
  && !path.split('/').some(part=>part==='.'||part==='..');
const filename=path=>path.split('/').at(-1);

export function splitAttachments(text){
  const paths=[];
  const lines=text.split('\n').filter(line=>{
    if(!line.startsWith('Attached file: '))return true;
    let path;
    try{path=JSON.parse(line.slice('Attached file: '.length));}catch{return true;}
    if(!uploadedPath(path))return true;
    paths.push(path);
    return false;
  });
  return {text:lines.join('\n'),paths};
}

export function attachedText(text,paths){
  return [text,...paths.map(path=>'Attached file: '+JSON.stringify(path))].filter(Boolean).join('\n');
}

export function attachmentSummary(text){
  const parsed=splitAttachments(text);
  return [parsed.text,...parsed.paths.map(filename)].filter(Boolean).join(' ');
}

export function attachmentCard(path,{owner,remove}={}){
  const name=filename(path);
  const card=document.createElement('span');
  card.className='attachment-card';
  const url=endpoint=>accountPath(endpoint+'?'+new URLSearchParams({path}),owner);
  function fileLink(){
    const link=document.createElement('a');
    link.href=url('/api/files/download');link.download=name;
    link.className='attachment-file';link.title=name;
    link.innerHTML=codexIcon('file');
    const label=uiValue(name);
    link.dataset.i18nIgnore='';link.append(label);
    return link;
  }
  if(/\.(avif|bmp|gif|jpe?g|png|webp)$/i.test(name)){
    const button=createControl('button');
    button.type='button';button.className='attachment-thumbnail';
    button.dataset.imageSrc=url('/api/images/local');button.dataset.imageTitle=name;
    button.title=name;
    button.dataset.i18nIgnore='';
    const image=document.createElement('img');
    image.alt=name;image.loading='lazy';image.decoding='async';
    image.onerror=()=>button.replaceWith(fileLink());
    image.src=button.dataset.imageSrc;
    button.append(image);card.append(button);
  }else card.append(fileLink());
  if(remove)card.append(removeButton(name,remove));
  return card;
}

function removeButton(name,remove){
  const close=createControl('button',{className:'attachment-remove'});
  close.setAttribute('aria-label','Remove '+name);
  close.innerHTML=codexIcon('x');
  close.onclick=remove;
  return close;
}

function bytes(n){
  const unit=n>=1048576?'MB':n>=1024?'KB':'B';
  const label=unit==='MB'?(n/1048576).toFixed(2):unit==='KB'?Math.round(n/1024):n;
  return uiValue(n,label+' '+unit);
}

export function uploadCard(row,uploads,remove,t){
  if(!document.getElementById('attachmentStyles')){
    const style=document.createElement('style');
    style.id='attachmentStyles';style.textContent=uploadStyles;document.head.append(style);
  }
  const {name,status,original,file,small}=row;
  const card=row.path?attachmentCard(row.path):document.createElement('span');
  if(!row.path)card.className='attachment-transfer';
  card.dataset.upload=status;
  if(small||status!=='ready'){
    const info=document.createElement('span'),label=uiValue(name),note=document.createElement('span');
    info.className='attachment-info';
    label.title=name;
    info.append(label,note);
    const action=(title,run,disabled=false)=>{
      const button=createControl('button',{textContent:t(title),disabled,onclick:run});
      button.setAttribute('aria-label',t(title)+' '+name);
      info.append(button);
    };
    if(status==='pending')note.textContent=t('Uploading');
    else if(status==='failed'){
      note.setAttribute('role','alert');
      note.textContent=t(file?'Upload failed':'Select this file again');
      if(row.error)note.title=t(row.error);
      if(row.error==='Files must be 25 MB or smaller')note.textContent=t(row.error);
      action(file?'Retry':'Select this file again',()=>{
        if(file)return uploads.retry(row);
        const input=createControl('input',{type:'file'});
        input.onchange=()=>{if(input.files.length)uploads.retry(row,input.files[0])};
        input.click();
      });
    }else if(original)note.append(t('Original'),' ',bytes(file.size));
    else note.append(bytes(file.size),' → ',bytes(small.bytes));
    if(small&&status!=='pending'){
      const over=!original&&file.size>uploadLimit;
      action(over?'Original exceeds 25 MB':original?'Use smaller image':'Use original',()=>uploads.switchVersion(row),over);
    }
    card.append(info);
  }
  card.append(removeButton(name,remove));
  return card;
}
