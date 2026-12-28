import {accounts,remoteHost,preferenceKey} from './account-routing.js';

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

export function openNewChatTab(project){
  const url=new URL('/',location.origin);
  if(remoteHost)url.searchParams.set('remote',remoteHost.id);
  else if(accounts)url.searchParams.set('account',accounts.current.id);
  const tab=window.open('about:blank','_blank');
  if(!tab)return false;
  try{
    tab.opener=null;
    // about:blank inherits a copy of the opener's session, including pending handoffs.
    const session=tab.sessionStorage;
    session.clear();
    session.setItem(preferenceKey(isolated),'1');
    if(project)session.setItem(preferenceKey('codex-webui-project'),project);
    tab.location.replace(url.href);
    return true;
  }catch{
    tab.close();
    return false;
  }
}
