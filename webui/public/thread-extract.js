import {threadWriter} from './account-routing.js';
import styles from './thread-extract.css' with {type:'text'};
import {localSelection,batches} from './extract-filter.js';
import {node,field,dialogHeader,row,createControl} from './panel-kit.js';
import {uiValue} from './ui-values.js';

const role={user:'User',assistant:'Codex',supervisor:'Supervisor'};
const unknown='Creation unconfirmed. Check the conversation list before trying again.';
export function extractDialog({thread,title,rpc,state,openThread,refreshThreadList}){
  const dialog=node('dialog',null,'cage-menu extract-dialog');
  const header=dialogHeader(dialog,'Extract by feature');
  const source=row(node('span','Source conversation'),uiValue(title));
  const writer=threadWriter(thread);
  if(writer)source.append(node('span','Workstation'),uiValue(writer));
  const target=field('Target feature');
  target.maxLength=200;
  target.placeholder='For example, automatic account switching';
  const ai=node('button','Select with AI','cage-action');
  const all=node('button','Show all messages','cage-action');
  const create=node('button','Create conversation','cage-action');
  const status=node('small','Loading conversation…');
  status.setAttribute('role','status');
  const list=node('div',null,'menu-items');
  const count=node('span',null,'extract-count');
  const label=node('label','Target feature');
  label.append(target);
  const note=node('small','The target becomes the new title. Local matching is automatic. AI sends visible text to the current model in batches and uses quota.');
  const footer=row(count,create);
  footer.classList.add('dialog-actions');
  dialog.append(node('style',styles),header,source,label,note,row(ai,all),status,list,
    node('small','Only checked text is copied, in order. Files and tool activity stay in the original conversation.'),footer);
  const initial=state.active?.id,threadId=thread.id,owner=thread.cageOwner;
  const request=(params)=>rpc('host/thread/extract',{threadId,owner,...params},AbortSignal.timeout(60000));
  let snapshot,selected=new Set(),showAll=false,version=0,timer,creating=false,ranking=false;
  const live=ticket=>dialog.open&&version===ticket;
  function update(){
    count.replaceChildren(node('span','Selected messages'),uiValue(selected.size),node('span','Total'),uiValue(snapshot?.rows.length??0));
    create.disabled=creating||ranking||!selected.size||!target.value.trim();
    ai.disabled=creating||!snapshot?.rows.length||!target.value.trim();
    ai.textContent=ranking?'Stop selection':'Select with AI';
    all.disabled=creating||ranking||!snapshot?.rows.length;
    all.textContent=showAll?'Show selected only':'Show all messages';
  }
  function render(){
    update();
    list.replaceChildren();
    list.scrollTop=0;
    if(!snapshot)return;
    const {rows}=snapshot;
    const indices=showAll?rows.map((_,i)=>i):[...selected].sort((a,b)=>a-b);
    let position=0;
    function more(){
      const end=Math.min(indices.length,position+50);
      for(;position<end;position++){
        const i=indices[position],item=rows[i];
        const line=node('label',null,'extract-line');
        const check=createControl('input',{type:'checkbox',checked:selected.has(i)});
        const block=node('div');
        block.append(row(node('strong',role[item.role]),node('small','Turn'),uiValue(item.group+1)),uiValue(item.text));
        check.onchange=()=>{
          if(check.checked)selected.add(i);else selected.delete(i);
          update();
        };
        line.append(check,block);
        list.append(line);
      }
      if(position<indices.length){
        const next=node('button','Load more messages','cage-action');
        next.onclick=()=>{next.remove();more()};
        list.append(next);
      }
    }
    more();
  }
  function local(){
    if(!snapshot||creating)return;
    const goal=target.value.trim();
    selected=localSelection(snapshot.rows,goal);
    showAll=false;
    status.textContent=!snapshot.rows.length?'No saved text messages.':!goal?'Enter the feature you want to continue.':
      selected.size?'Review the matches before creating the conversation.':'No local matches. Try AI or show all messages.';
    render();
  }
  target.oninput=()=>{
    clearTimeout(timer);
    version++;
    ranking=false;selected.clear();list.replaceChildren();update();
    if(snapshot)timer=setTimeout(local,150);
  };
  all.onclick=()=>{clearTimeout(timer);showAll=!showAll;render()};
  ai.onclick=async()=>{
    clearTimeout(timer);
    const ticket=++version;
    if(ranking){ranking=false;status.textContent='Selection stopped. The current batch may still use quota.';render();return}
    const goal=target.value.trim(),model=state.selectedModel||undefined,matches=new Set();
    ranking=true;update();list.replaceChildren();
    try{
      let page=0;
      for(const batch of batches(snapshot.rows)){
        status.replaceChildren(node('span','Selecting with AI, batch'),uiValue(++page));
        const {indices}=await rpc('host/thread/rank',{goal,model,rows:batch.map(r=>r.part)},AbortSignal.timeout(35000));
        if(!live(ticket))return;
        for(const i of indices)matches.add(batch[i].index);
      }
      selected=matches;showAll=false;
      status.textContent=matches.size?'Review the matches before creating the conversation.':'AI found no matches. Try another target or show all messages.';
    }catch{
      if(live(ticket))status.textContent='AI selection failed. Your previous selection is unchanged.';
    }finally{
      if(live(ticket)){ranking=false;render()}
    }
  };
  create.onclick=async()=>{
    if(create.disabled||creating)return;
    creating=true;
    ++version;clearTimeout(timer);
    target.disabled=true;list.inert=true;header.lastElementChild.disabled=true;
    status.textContent='Creating conversation…';update();
    try{
      const {revision,priorRevision,nonce}=snapshot;
      const {thread:copy}=await request({action:'create',revision,priorRevision,nonce,goal:target.value.trim(),selected:[...selected].sort((a,b)=>a-b)});
      if(!copy?.id||copy.id===threadId)throw Error(unknown);
      const open=dialog.open&&initial===state.active?.id;
      dialog.close();
      if(open)await openThread(copy.id,copy);
    }catch(error){
      // A dropped receipt can mean there is already a durable copy. Require
      // a fresh preview and an explicit action, never replay on reconnect.
      status.textContent=error.code==='redaction_stopped'?'Privacy check failed. Sending paused.':
        ['Invalid message selection.','History changed. Reopen the extraction and check your selection.',
          'Choose a saved conversation.','Select fewer messages from previous accounts.'].includes(error.message)?error.message:unknown;
    }finally{
      header.lastElementChild.disabled=false;
      dialog.oncancel=null;
      void refreshThreadList();
    }
  };
  dialog.oncancel=e=>{if(creating)e.preventDefault()};
  dialog.onclose=()=>{version++;clearTimeout(timer);dialog.remove()};
  document.body.append(dialog);
  update();dialog.showModal();target.focus();
  request({action:'preview'}).then(result=>{
    if(!dialog.open)return;
    if(!Array.isArray(result.rows)||!result.revision||!result.nonce)throw Error();
    snapshot=result;local();
  }).catch(()=>{if(dialog.open)status.textContent='Could not read this conversation. Reopen it and try again.'});
}
