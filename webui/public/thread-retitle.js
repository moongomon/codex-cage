import {node,field,button} from './panel-kit.js';
import {uiValue} from './ui-values.js';
import {threadWriter} from './account-routing.js';

export const titleMessages={
  'Regenerate titles':'重新生成标题','Apply titles':'应用新标题','Stop generating':'停止生成',
  'Each preview uses a model request on the chat’s workstation.':'每个标题预览会消耗会话所属工作站的一次模型请求额度。',
  'Review the suggestions. Only checked titles will be saved.':'请对照原名检查建议，只会保存勾选的新标题。',
  'Generating titles':'正在生成标题','Saving titles':'正在保存标题','Saved':'已保存','Unconfirmed':'未确认',
  'Waiting':'等待中','Generating…':'正在生成…','Saving…':'正在保存…',
  'No text to summarize':'没有可用于生成标题的文字','Title unchanged':'标题未变',
  'Generation failed':'生成失败','Chat changed. Skipped.':'会话已变化，已跳过',
  'Save unconfirmed. Check the chat list before retrying.':'未确认保存结果，请先核对会话列表再重试。'
};
const reasons={changed:'Chat changed. Skipped.',empty:'No text to summarize',failed:'Generation failed',unchanged:'Title unchanged'};

export function previewTitles(dialog,rows,{t,titleOf,rpc,isCurrent,settled,refresh}){
  const close=dialog.querySelector('header button');
  const list=node('div',null,'menu-items'),footer=node('div',null,'thread-batch-actions');
  const progress=node('div',null,'thread-batch-count');
  progress.setAttribute('role','status');
  let phase='preview',completed=0,saved=0,unconfirmed=0,stopped=false;
  const stop=node('button',t('Stop generating'),'cage-action');
  stop.onclick=()=>{stopped=true;stop.disabled=true};
  const apply=button(t('Apply titles'),save);
  const done=button(t('Done'),()=>dialog.close());
  const entries=rows.map(row=>{
    const title=titleOf(row),check=field(title,false,'checkbox');
    check.dataset.id=row.id;check.disabled=true;check.onchange=update;
    const line=node('label',null,'thread-batch-line'),copy=node('span'),meta=node('small');
    meta.title=row.name||title;
    meta.append(uiValue(title));
    for(const value of [threadWriter(row),row.cwd])if(value)meta.append(uiValue(value));
    const output=node('span',t('Waiting'));
    copy.append(meta,output);line.append(check,copy);list.append(line);
    return {row,check,output,expectedName:row.name||null};
  });
  const selected=()=>entries.filter(e=>e.proposal&&e.check.checked);
  function update(){
    const generating=phase==='preview',saving=phase==='apply',finished=phase==='done';
    close.disabled=list.inert=saving;
    stop.hidden=!generating;
    apply.hidden=saving||finished;
    done.hidden=generating||saving;
    apply.disabled=generating||!selected().length;
    if(generating||saving){
      progress.replaceChildren(t(generating?'Generating titles':'Saving titles'),uiValue(completed),'/',uiValue(generating?entries.length:selected().length));
    }else if(finished){
      progress.replaceChildren(t('Saved'),uiValue(saved),t('Skipped'),uiValue(entries.length-saved-unconfirmed));
      if(unconfirmed)progress.append(t('Unconfirmed'),uiValue(unconfirmed));
    }else progress.replaceChildren(t('Selected'),uiValue(selected().length));
  }
  async function request(entry,action){
    const {row,expectedName}=entry;
    if(!isCurrent(row))return {reason:'changed'};
    return rpc('host/thread/retitle',{threadId:row.id,owner:row.cageOwner,expectedName,action,...entry.proposal},AbortSignal.timeout(40000));
  }
  async function generate(){
    for(const entry of entries){
      if(!dialog.open)return;
      const {output,check}=entry;
      if(stopped){output.textContent=t('Skipped');continue}
      output.textContent=t('Generating…');
      const result=await request(entry,'preview').catch(()=>null);
      if(!dialog.open)return;
      if(result?.name&&result.revision){
        entry.proposal={name:result.name,revision:result.revision};
        output.replaceChildren(uiValue(result.name));
        check.setAttribute('aria-label',result.name);
        check.disabled=false;check.checked=true;
      }else output.textContent=t(reasons[result?.reason]||'Generation failed');
      completed++;update();
    }
    phase='review';update();
  }
  async function save(){
    if(phase!=='review'||!selected().length)return;
    phase='apply';completed=0;update();
    for(const entry of selected()){
      const {row,output,proposal}=entry;
      const status=entry.status=node('small',t('Saving…'));output.append(status);
      const result=await request(entry,'apply').catch(()=>null);
      if(result?.name===proposal.name){
        saved++;status.textContent=t('Saved');
        settled(row,result.name);
      }else if(result?.reason)status.textContent=t('Chat changed. Skipped.');
      else{
        unconfirmed++;
        status.textContent=t('Save unconfirmed. Check the chat list before retrying.');
        settled(row,null);
        break;
      }
      completed++;update();
    }
    for(const entry of entries){
      entry.check.disabled=true;
      if(entry.proposal&&!entry.status)entry.output.append(node('small',t('Skipped')));
    }
    phase='done';update();
    await refresh();
  }
  dialog.oncancel=event=>{if(phase==='apply')event.preventDefault()};
  footer.append(progress,stop,apply,done);
  dialog.append(node('small',t('Review the suggestions. Only checked titles will be saved.')),list,footer);
  update();dialog.showModal();void generate();
}
