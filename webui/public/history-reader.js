import {isSupervisorMessage,supervisorLabel} from './message-source.js';
import {translate} from './i18n.js';
import {ui} from './ui-values.js';
export const hasEarlier=thread=>!!(thread.olderCursor||thread.cageWriterCursor||thread.cagePriorPending);

// Return an older page without touching the live thread until its owner
// has checked that the user is still looking at the same conversation.
export async function olderPage(rpc,thread){
  const cursor=thread.olderCursor;
  if(thread.cageWriterCursor){
    const {thread:page}=await rpc('cage/read',{threadId:thread.id,owner:thread.cageOwner,
      cageRecent:true,cageWindow:true,includeActivity:true,writerBefore:thread.cageWriterCursor});
    if(page.id!==thread.id||page.cageOwner!==thread.cageOwner||page.cageRoot!==thread.cageRoot||
      page.cageDigest!==thread.cageDigest||page.cageActivityRevision!==thread.cageActivityRevision||
      !Object.hasOwn(page,'cageWriterCursor')||!page.turns.length||page.cagePriorTurns!==0||
      page.cageWriterCursor&&page.cageWriterCursor!==page.turns[0].id)
      throw Error('交接记录已变化，请重新打开会话');
    const ids=new Set(thread.turns.map(turn=>turn.id));
    for(const turn of page.turns){
      if(ids.has(turn.id))throw Error('分页游标重复');
      ids.add(turn.id);
    }
    return {older:page.turns,changes:{cageWriterCursor:page.cageWriterCursor}};
  }
  if(!cursor){
    if(!thread.cagePriorPending)throw Error('已经到达会话开头');
    const {thread:prior}=await rpc('cage/read',{
      threadId:thread.id,owner:thread.cageOwner,cageRecent:true,loadPrior:true,includeActivity:true,
      ...(thread.cagePriorCursor!=null?{cageWindow:true,priorSkip:thread.cagePriorCursor}:{})
    });
    if(prior.id!==thread.id||prior.cageOwner!==thread.cageOwner||prior.cageRoot!==thread.cageRoot||
      !Number.isSafeInteger(prior.cagePriorTurns)||prior.cagePriorTurns<0||prior.cagePriorTurns>prior.turns.length)
      throw Error('交接记录已变化，请重新打开会话');
    if(prior.cagePriorPending&&(!Number.isSafeInteger(prior.cagePriorCursor)||prior.cagePriorCursor<=thread.cagePriorCursor))
      throw Error('分页游标重复');
    let older=prior.turns.slice(0,prior.cagePriorTurns);
    // A gateway rollback can return the whole prefix mid-pagination.
    // Only discard an exact overlap with the already displayed suffix.
    if(thread.cagePriorCursor>0&&!Object.hasOwn(prior,'cagePriorCursor')){
      const loaded=thread.turns.slice(0,thread.cagePriorTurns);
      const start=older.length-loaded.length;
      if(start<0||loaded.some((turn,i)=>turn.id!==older[start+i].id))
        throw Error('交接记录已变化，请重新打开会话');
      older=older.slice(0,start);
    }
    return {older,changes:{
      cagePriorPending:!!prior.cagePriorPending,cagePriorCursor:prior.cagePriorCursor,
      cageActivityMissing:!!(thread.cageActivityMissing||prior.cageActivityMissing),
      cagePriorTurns:(thread.cagePriorTurns||0)+older.length
    }};
  }
  const result=await rpc('thread/turns/list',{threadId:thread.id,cursor,limit:20,sortDirection:'desc',itemsView:'full'});
  const seen=new Set(thread.visitedCursors);
  seen.add(cursor);
  if(result.nextCursor&&seen.has(result.nextCursor))throw Error('分页游标重复');
  const ids=new Set(thread.turns.map(t=>t.id));
  const older=result.data.slice().reverse().filter(t=>!ids.has(t.id)&&ids.add(t.id));
  return {older,changes:{olderCursor:result.nextCursor,visitedCursors:seen}};
}

export function itemReader(threadId,rpc){
  return {
    async page(turnId,cursor){
      const params={threadId,limit:20,sortDirection:'desc',cursor};
      if(turnId)Object.assign(params,{turnId,deferOutput:{commandExecution:true,mcpToolCall:true}});
      const page=await rpc('thread/items/list',params);
      if(page.data.some(entry=>!entry.item?.id||!entry.turnId||turnId&&entry.turnId!==turnId))throw Error('消息所属回合不匹配');
      return page;
    },
    async detail(entry){
      const {turnId,item:{id}}=entry;
      const {data}=await rpc('thread/items/read',{threadId,turnId,itemIds:[id]});
      if(data.length!==1||data[0].turnId!==turnId||data[0].item?.id!==id||data[0].outputDeferred)
        throw Error('未能读取对应消息');
      return data[0].item;
    }
  };
}

function node(parent,tag,text){
  const el=document.createElement(tag);
  if(text!=null)el.append(text);
  parent.append(el);
  return el;
}

export function showItems(thread,rpc){
  const reader=itemReader(thread.id,rpc);
  const dialog=node(document.body,'dialog');
  dialog.className='item-reader';
  dialog.onclose=()=>dialog.remove();
  node(dialog,'button','关闭').onclick=()=>dialog.close();
  node(dialog,'h3','会话消息 从新到旧');
  const select=node(dialog,'select');
  select.setAttribute('aria-label','选择回合');
  for(const turn of thread.turns.slice().reverse()){
    if(!turn.id||turn.items?.some(i=>i.sharedHistory))continue;
    const prompt=turn.items?.find(i=>i.type==='userMessage');
    const label=prompt?.content?.find(i=>i.type==='text')?.text||turn.id;
    const source=isSupervisorMessage(prompt)?translate('Supervisor',document.documentElement.lang)+' ':'';
    const option=new Option(source+label.slice(0,70),turn.id);
    option.dataset.i18nIgnore='';
    select.add(option);
  }
  select.add(new Option('当前账号的全部回合',''));
  const list=node(dialog,'div');
  const controls=node(dialog,'footer');
  let generation=0,stack=[];
  async function load(path){
    const version=++generation;
    const cursor=path.at(-1);
    list.replaceChildren('读取中…');
    controls.replaceChildren();
    try{
      const page=await reader.page(select.value,cursor);
      if(version!==generation||!dialog.open)return;
      stack=path;
      list.replaceChildren();
      if(!page.data.length)node(list,'p','没有消息');
      for(const entry of page.data){
        const row=node(list,'details');
        const item=entry.item;
        const label=item.command||item.text||item.tool||item.content?.[0]?.text||item.id;
        node(row,'summary',ui`${isSupervisorMessage(item)?supervisorLabel():item.type} ${String(label).slice(0,90)}${entry.outputDeferred?' 展开读取输出':null}`);
        const output=node(row,'pre');
        let busy=false,done=false;
        async function read(){
          if(busy||done||!row.open)return;
          busy=true;
          output.textContent='读取中…';
          try{
            const value=entry.outputDeferred?await reader.detail(entry):item;
            if(version!==generation||!dialog.open)return;
            output.textContent=JSON.stringify(value,null,2);
            done=true;
          }catch(e){
            if(version!==generation||!dialog.open)return;
            output.replaceChildren(ui`${e.message} `);
            node(output,'button','重试').onclick=read;
          }finally{busy=false}
        }
        row.ontoggle=read;
      }
      if(stack.length)node(controls,'button','较新消息').onclick=()=>load(stack.slice(0,-1));
      node(controls,'span',ui`第 ${stack.length+1} 页`);
      if(page.nextCursor){
        if(stack.includes(page.nextCursor))node(controls,'span','分页游标重复');
        else node(controls,'button','较早消息').onclick=()=>load([...stack,page.nextCursor]);
      }
    }catch(e){
      if(version!==generation||!dialog.open)return;
      list.replaceChildren(e.message);
      node(controls,'button','重试').onclick=()=>load(path);
      if(stack.length||path.length)node(controls,'button','返回首页').onclick=()=>load([]);
    }
  }
  select.onchange=()=>load([]);
  dialog.showModal();
  load([]);
}
