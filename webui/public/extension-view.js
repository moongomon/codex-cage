import {node,button} from './panel-kit.js';
import {uiValue} from './ui-values.js';
import {codexIcon} from './codex-icons.js';
import {setIconLabel} from './standard-controls.js';
import styles from './extension-view.css' with {type:'text'};

export function prepareExtensions(list){
  if(!document.getElementById('extension-styles')){
    const style=node('style',styles);
    style.id='extension-styles';
    document.head.append(style);
  }
  list.classList.add('extension-view');
}

export const tr=(zh,en)=>globalThis.__codexWebuiI18n?.locale==='en'?en:zh;

export function action(label,handler,icon,kind='',report){
  const el=button(kind==='icon'?'':label,handler,report);
  if(kind)el.classList.add('ext-'+kind);
  if(kind==='icon')setIconLabel(el,label);
  if(icon)el.insertAdjacentHTML('afterbegin',codexIcon(icon));
  return el;
}

export function bar(kind,...children){
  const el=node('div',null,'ext-'+kind);
  el.append(...children);
  return el;
}

export function searchBar(input,...actions){
  const box=bar('search',input);
  box.insertAdjacentHTML('afterbegin',codexIcon('search'));
  return bar('tools',box,...actions);
}

export function stateLabel(label,active){
  const el=node('span',label,'ext-state');
  if(typeof active==='boolean')el.dataset.enabled=String(active);
  return el;
}

export function countLabel(count,more=false){
  const el=document.createDocumentFragment();
  el.append(tr('显示 ','Showing '),uiValue(count),tr(' 项',count===1?' item':' items'));
  if(more)el.append(tr(' 还有更多',' More available'));
  return el;
}

// Use only bundled symbols. Never fetch artwork from a marketplace.
function mark(kind,name){
  const icon=kind==='server'?'monitor':[
    [/git|branch/i,'gitBranch'],[/web|search|browser/i,'globe'],[/image|canvas|design/i,'image'],
    [/terminal|shell|code/i,'terminal'],[/pdf|document|file/i,'file'],[/note|book/i,'bookMarked'],
    [/calendar|report|task/i,'list'],[/security|privacy/i,'shield']
  ].find(([pattern])=>pattern.test(name))?.[1]||{skill:'bookMarked',plugin:'wrench',app:'command'}[kind];
  const el=node('span',null,'ext-mark');
  el.innerHTML=codexIcon(icon);
  el.dataset.iconType=icon;
  return el;
}

export function entry(kind,name,description,meta,actions,detail){
  const article=node('article',null,'ext-entry');
  article.dataset.kind=kind;
  const title=node('strong');
  title.append(uiValue(name));
  const copy=bar('copy',title);
  if(description){
    const text=node('p');
    const value=uiValue(description);
    text.append(value);
    if(description.length>150){
      // Keep the exact text selectable and searchable even in the collapsed view.
      const more=button('',()=>show(more.getAttribute('aria-expanded')!=='true'));
      more.classList.add('ext-more');
      function show(expanded){
        value.classList.toggle('ext-clamp',!expanded);
        more.setAttribute('aria-expanded',String(expanded));
        more.textContent=expanded?tr('收起简介','Show less'):tr('展开简介','Show more');
      }
      show(false);
      text.append(more);
    }
    copy.append(text);
  }
  if(meta.length)copy.append(bar('meta',...meta));
  article.append(bar('line',mark(kind,name),copy,bar('actions',...actions)));
  if(detail){detail.classList.add('ext-detail');article.append(detail)}
  return article;
}

export function detailsButton(detail,read,report){
  const el=action(tr('详情','Details'),async()=>{
    if(el.getAttribute('aria-expanded')==='true'){
      detail.hidden=true;el.setAttribute('aria-expanded','false');return;
    }
    if(!detail.childNodes.length)await read();
    detail.hidden=false;el.setAttribute('aria-expanded','true');
  },'chevronDown','quiet',report);
  el.setAttribute('aria-expanded','false');
  return el;
}
