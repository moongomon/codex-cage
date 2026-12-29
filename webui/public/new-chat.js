import {accounts,remoteHost,preferenceKey,sharedDirectory} from './account-routing.js';

const isolated='new-chat-tab';

// A new tab owns its project, unsent project drafts and last selection.
// Once a thread exists, its draft still follows it across tabs.
export function tabPreferences(id=accounts?.current.id,local=localStorage,session=sessionStorage){
  const scoped=key=>preferenceKey(key,id);
  const separate=session.getItem(scoped(isolated))==='1';
  const store=key=>separate&&(key==='codex-webui-active-thread'||key==='codex-webui-project'||
    key.startsWith('draft:project:')||key.startsWith('previous:draft:project:'))?session:local;
  return {
    getItem:key=>store(key).getItem(scoped(key)),
    setItem:(key,value)=>store(key).setItem(scoped(key),value),
    removeItem:key=>store(key).removeItem(scoped(key)),
  };
}

// A full reload must skip the last thread in both early preview and boot.
// Keep the project out of the URL and leave other tabs' preferences alone.
const pending='cage:new-chat';
export function navigateNewChat(source,target,project,href,session=sessionStorage,route=location){
  session.setItem(pending,JSON.stringify({source,target,project}));
  try{route.assign(href+'#new-chat')}
  catch(error){session.removeItem(pending);throw error}
}

export function requestedProject(directory=accounts,session=sessionStorage,route=location){
  if(route.hash!=='#new-chat'||!directory?.current.shared)return;
  let entry;
  try{entry=JSON.parse(session.getItem(pending))}catch{return}
  if(entry?.target===directory.current.id&&directory.profiles.some(p=>p.id===entry.source&&p.shared===true)&&
     (entry.project==='~'||sharedDirectory(entry.project)))return entry.project;
}

export function finishNewChat(session=sessionStorage,route=location,nav=history){
  nav.replaceState(nav.state,'',route.pathname+route.search);
  session.removeItem(pending);
}

export function openNewChatTab(project,id=accounts?.current.id,tab=window.open('about:blank','_blank')){
  const url=new URL('/',location.origin);
  if(remoteHost)url.searchParams.set('remote',remoteHost.id);
  else if(id)url.searchParams.set('account',id);
  if(!tab)return false;
  try{
    tab.opener=null;
    // about:blank inherits a copy of the opener's session, including pending handoffs.
    const session=tab.sessionStorage;
    session.clear();
    session.setItem(preferenceKey(isolated,id),'1');
    if(project)session.setItem(preferenceKey('codex-webui-project',id),project);
    tab.location.replace(url.href);
    return true;
  }catch{
    tab.close();
    return false;
  }
}
