import {uiList} from './ui-values.js';
import {createControl} from './standard-controls.js';
import {accounts,accountPath,preferenceKey} from './account-routing.js';

export function installAttention({state,openThread,onRequest,foreignThread}){
  const list=document.createElement('div');
  list.className='attention-list';
  list.setAttribute('aria-live','polite');
  document.querySelector('#threadList').before(list);
  let generation=0,timer;
  const localProfile={id:'',name:''};
  const seenKey=profile=>preferenceKey('read-turns',profile.id);
  function entries(profile,data,active){
    const result=[];
    let seen={};
    try{seen=JSON.parse(localStorage.getItem(seenKey(profile)))||{}}catch{}
    let changed=false;
    for(const row of data.waiting||[])result.push({...row,profile});
    for(const row of data.finished||[]){
      if(row.threadId===active&&document.hasFocus()){
        if(seen[row.threadId]!==row.turnId){seen[row.threadId]=row.turnId;changed=true}
      }else if(seen[row.threadId]!==row.turnId)result.push({...row,profile,kind:'unread'});
    }
    if(changed){
      const recent=Object.fromEntries(data.finished.map(row=>[row.threadId,seen[row.threadId]]));
      try{localStorage.setItem(seenKey(profile),JSON.stringify(recent))}catch{}
    }
    return result;
  }
  async function refresh(){
    if(document.hidden||!state.connected)return;
    const version=++generation,current=accounts?.current||localProfile;
    const active=state.active?.id;
    const groups=await Promise.all((accounts?.profiles||[current]).map(async profile=>{
      const local=profile.id===current.id;
      const selected=local&&!foreignThread(state.active)?active:null;
      const query=selected?'?'+new URLSearchParams({threadId:selected}):'';
      try{
        const response=await fetch(accountPath('/api/attention'+query,profile.id),{cache:'no-store',signal:AbortSignal.timeout(4500)});
        if(!response.ok)return [];
        const data=await response.json();
        if(generation!==version||state.active?.id!==active)return [];
        if(local)for(const request of data.requests||[])if(!request.params.threadId||selected&&request.params.threadId===active)void onRequest(request);
        return entries(profile,data,selected);
      }catch{return []}
    }));
    if(version!==generation||state.active?.id!==active)return;
    const rows=groups.flat().sort((a,b)=>Number(a.kind==='unread')-Number(b.kind==='unread'));
    const fragment=document.createDocumentFragment();
    for(const {profile,threadId,kind,status} of rows){
      const thread=state.threads.find(t=>t.id===threadId);
      const label=kind==='approval'?'等待审批':kind==='question'?'等待回答':status==='completed'?'已完成':'已停止';
      const button=createControl('button');
      button.type='button';button.className='sidebar-row';
      button.append(label,' ',uiList([profile.name,thread?.name||thread?.preview?.slice(0,48)||threadId.slice(0,8)]));
      button.title=button.textContent;
      button.onclick=()=>{
        if((accounts?.current||localProfile).id===profile.id)void openThread(threadId);
        else window.open('/?'+new URLSearchParams({account:profile.id,thread:threadId}),'_blank','noopener');
      };
      fragment.append(button);
    }
    const keys=JSON.stringify(rows.map(r=>[r.profile.id,r.threadId,r.kind]));
    if(list.textContent!==fragment.textContent||list.dataset.keys!==keys){
      list.replaceChildren(fragment);
      list.dataset.keys=keys;
    }
  }
  function soon(){
    generation++;
    clearTimeout(timer);timer=setTimeout(refresh,100);
  }
  setInterval(refresh,10000);
  document.addEventListener('visibilitychange',soon);
  window.addEventListener('focus',soon);
  return soon;
}
