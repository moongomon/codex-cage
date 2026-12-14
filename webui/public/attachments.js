import {createControl} from './standard-controls.js';
import {accountPath} from './account-routing.js';
import {codexIcon} from './codex-icons.js';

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
  return [parsed.text,...parsed.paths.map(filename)].filter(Boolean).join(' · ');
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
    const label=document.createElement('span');label.textContent=name;
    link.append(label);
    return link;
  }
  if(/\.(avif|bmp|gif|jpe?g|png|webp)$/i.test(name)){
    const button=createControl('button');
    button.type='button';button.className='attachment-thumbnail';
    button.dataset.imageSrc=url('/api/images/local');button.dataset.imageTitle=name;
    button.title=name;
    const image=document.createElement('img');
    image.alt=name;image.loading='lazy';image.decoding='async';
    image.onerror=()=>button.replaceWith(fileLink());
    image.src=button.dataset.imageSrc;
    button.append(image);card.append(button);
  }else card.append(fileLink());
  if(remove){
    const close=createControl('button');
    close.type='button';close.className='attachment-remove';
    close.setAttribute('aria-label','移除 '+name);
    close.innerHTML=codexIcon('x');
    close.onclick=remove;
    card.append(close);
  }
  return card;
}
