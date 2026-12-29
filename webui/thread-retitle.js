import {createHash} from 'node:crypto';
import {turnPage} from './turn-pages.js';
import {finalText} from './temporary-threads.js';
import {isSupervisorMessage} from './public/message-source.js';
import {parseTitle,titleSource} from './thread-titles.js';

// Only the writer reads the native transcript. Keep recent requests and final
// answers in chronological order, with space for the latest request in long chats.
export function recentDialogue(turns){
  const messages=[];
  for(const turn of turns.slice(0,8).reverse()){
    if(turn.status==='inProgress')continue;
    const items=turn.items||[];
    const users=items.filter(i=>i.type==='userMessage'&&!isSupervisorMessage(i));
    const question=users.map(i=>titleSource(i.content)).filter(Boolean).join(' ');
    if(!question)continue;
    const answer=finalText(items.findLast(i=>finalText(i)));
    messages.push({user:question.slice(0,1000).toWellFormed(),
      ...(answer?{assistant:answer.slice(0,500).toWellFormed()}:{})});
  }
  return messages.length?JSON.stringify(messages):'';
}

const changed={reason:'changed'};
export async function retitle({threadId,action,expectedName,name,revision},{request,generate,signal,current}){
  if(typeof threadId!=='string'||!threadId||!(expectedName===null||typeof expectedName==='string')||
    !['preview','apply'].includes(action))throw Error('Invalid title request');
  const read=async()=>{
    const {thread}=await request('thread/read',{threadId,includeTurns:false});
    if(current()&&!signal.aborted&&thread?.id===threadId&&!thread.ephemeral&&!thread.archived&&
      !thread.path?.includes('/archived_sessions/')&&(thread.name||null)===expectedName&&
      ['idle','notLoaded','systemError'].includes(thread.status?.type))return thread;
  };
  const thread=await read();
  if(!thread)return changed;
  const page=await turnPage(request,{threadId,limit:8,sortDirection:'desc',itemsView:'full'});
  if(!current()||signal.aborted||page.data.some(t=>t.status==='inProgress'))return changed;
  const source=recentDialogue(page.data);
  if(!source)return {reason:'empty'};
  // Reconstruct the same version at confirmation, without storing any proposals.
  const version=title=>createHash('sha256').update(JSON.stringify([threadId,expectedName,thread.cwd,
    page.data.map(t=>t.id),source,title])).digest('hex');
  if(action==='preview'){
    if(source.length>32000)return {reason:'failed'};
    const title=await generate(source,thread.model,signal);
    if(!current()||signal.aborted||!title)return {reason:'failed'};
    return title===expectedName?{reason:'unchanged'}:{name:title,revision:version(title)};
  }
  if(!name||typeof name!=='string'||name.length>72||version(name)!==revision||parseTitle(JSON.stringify({title:name}))!==name||
     name===expectedName||!await read())return changed;
  await request('thread/name/set',{threadId,name},()=>{
    if(!current()||signal.aborted)throw Error('Chat changed');
  });
  return {name};
}
