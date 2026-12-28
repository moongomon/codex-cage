import {pluginClient,pluginTransport} from '../../../public/plugin-client.js';
import {uiValue} from '../../../public/ui-values.js';
import {codexIcon} from '../../../public/codex-icons.js';
import {maxRecall} from './memory-limits.js';

const labels={global:'Global',project:'Project',session:'Session'};
const identifier=value=>typeof value==='string'&&/^[a-zA-Z0-9._-]{1,128}$/.test(value);

// Keep historical text out of conversation snapshots, previews and the composer.
// Only fetch counts for rendered turns. A missing record is not a zero count.
export function injectionHistory({state,rpc,plugins}){
  const api=pluginClient(pluginTransport(rpc));
  const rootId=()=>state.active?.cageRoot||state.active?.id;
  const queue=new Set();
  let version=0,timer;
  function remove(footer){
    const actions=footer.querySelector('.user-message-actions');
    if(actions)footer.before(actions);
    footer.remove();
  }
  function schedule(el){
    const footer=el.querySelector('.memory-footer');
    if(footer){
      if(footer.dataset.turn===el.dataset.pluginTurn&&footer.dataset.root===rootId())return;
      remove(footer);
    }
    if(!plugins.entry?.operations.includes('injections')||el.closest('[data-waiting-for-history]')||
      !identifier(el.dataset.pluginTurn))return;
    queue.add(el);
    timer??=setTimeout(flush,40);
  }
  plugins.subscribe(()=>{
    version++;
    queue.clear();
    for(const footer of document.querySelectorAll('#conversation .memory-footer'))remove(footer);
    for(const el of document.querySelectorAll('#conversation [data-plugin-turn]'))schedule(el);
  });
  function flush(){
    timer=undefined;
    const root=rootId(),epoch=version,entry=plugins.entry;
    const pending=[...queue].filter(el=>el.isConnected&&identifier(el.dataset.pluginTurn)&&!el.closest('[data-waiting-for-history]'));
    queue.clear();
    if(!identifier(root)||!entry)return;
    const current=()=>epoch===version&&root===rootId();
    for(let i=0;i<pending.length;i+=64){
      const group=pending.slice(i,i+64).map(el=>({el,turn:el.dataset.pluginTurn}));
      const turns=[...new Set(group.map(row=>row.turn))];
      api.read(entry,'injections',{root,turns}).then(rows=>{
        if(!current()||!Array.isArray(rows))return;
        for(const {el,turn} of group){
          const record=rows.find(r=>r?.turn===turn);
          if(!el.isConnected||el.dataset.pluginTurn!==turn||
             !Number.isInteger(record?.count)||record.count<0||record.count>maxRecall||
             el.querySelector('.memory-injection'))continue;
          show(el,root,record.count,async()=>{
            const result=await api.read(entry,'injections',{root,turns:[turn],detail:true});
            if(!current()||el.dataset.pluginTurn!==turn||result?.[0]?.turn!==turn)return;
            return result[0].items;
          });
        }
      }).catch(()=>{/* A stale or unavailable plugin must not block the conversation. */});
    }
  }
  return schedule;
}

function show(el,root,count,load){
  const bubble=el.querySelector('.user-bubble');
  const footer=document.createElement('div');
  footer.className='memory-footer';
  footer.dataset.root=root;
  footer.dataset.turn=el.dataset.pluginTurn;
  const actions=bubble.querySelector('.user-message-actions');
  if(actions){actions.before(footer);footer.append(actions)}
  else bubble.append(footer);
  const record=document.createElement(count?'details':'small');
  record.className='memory-injection';
  record.dataset.i18nUi='';
  footer.prepend(record);
  if(!count){record.textContent='No memories injected';return}
  const summary=document.createElement('summary');
  summary.innerHTML=codexIcon('bookMarked')+'<span>Injected memories</span>';
  summary.append(uiValue(count));
  summary.insertAdjacentHTML('beforeend',codexIcon('chevronDown'));
  const list=document.createElement('div');
  list.className='memory-injection-body';
  list.setAttribute('role','status');
  record.append(summary,list);
  let request=0;
  record.ontoggle=async()=>{
    const seq=++request;
    if(!record.open){list.replaceChildren();return}
    list.textContent='Loading memories…';
    try{
      const rows=await load();
      if(seq!==request||!record.isConnected||!record.open)return;
      if(!Array.isArray(rows)||rows.length!==count||rows.some(row=>
        !Object.hasOwn(labels,row?.scope)||typeof row.text!=='string'))throw Error();
      list.replaceChildren(...rows.map(({scope,text})=>{
        const line=document.createElement('div'),tag=document.createElement('small');
        tag.textContent=labels[scope];
        line.append(tag,uiValue(text));
        return line;
      }));
    }catch{
      if(seq===request)list.textContent='Record unavailable. Close and reopen to retry.';
    }
  };
}
