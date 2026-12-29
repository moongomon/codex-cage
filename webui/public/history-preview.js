import {isSupervisorMessage,markSupervisor} from './message-source.js';
import {agentMessageText,previewMarkdown} from './message-markdown.js';
import {normalizedDraft,threadDraftKey} from './drafts.js';
import {uiValue} from './ui-values.js';
import {conversationCache} from './conversation-cache.js';
import {conversationScroll} from './conversation-scroll.js';
import {tabPreferences,requestedProject} from './new-chat.js';
import {preferenceKey,sharedDirectory} from './account-routing.js';
import {DEFAULT_TURN_PAGE_SIZE} from './ui-core.js';
import {createControl} from './standard-controls.js';

// The preview is display-only. Never hydrate RPC targets, file links, approvals,
// tools, drafts or read receipts from a cached message.
const rootOf=row=>row.cageRoot||row.id;
const string=value=>typeof value==='string'?value:'';
const withoutUploads=text=>text.replace(/^Attached file: .*$/gm,'');
export function previewPolicy(scope,accounts){
  const viewer=accounts?.current.id||'';
  const group=accounts?.current.shared?accounts.profiles.filter(p=>p.shared).map(p=>p.id).sort():[];
  const member=owner=>group.includes(owner);
  function shared(row){
    return row.cageShared===true&&member(row.cageOwner)&&sharedDirectory(row.cwd)&&
      !row.ephemeral&&!row.parentThreadId&&!row.attachedToThreadId;
  }
  function allowed(row){
    return Boolean(row&&string(row.id)&&string(rootOf(row))&&!row.ephemeral&&
      ((row.cageOwner||viewer)===viewer||shared(row)));
  }
  function summary(row){
    if(!allowed(row))return null;
    return {id:row.id,cageRoot:rootOf(row),cageOwner:row.cageOwner||viewer,cageShared:shared(row),
      cwd:shared(row)?row.cwd:'',recency:Number(row.recencyAt||row.updatedAt)||0,name:(string(row.name)||withoutUploads(string(row.preview))).slice(0,180)};
  }
  return {scope:JSON.stringify(['preview-v1',scope,group.length?{shared:group}:{private:viewer}]),
    viewer,shared,allowed,summary,group};
}

export function textPreview(thread,policy){
  const row=policy.summary(thread);
  if(!row||!Array.isArray(thread.turns))return null;
  const turns=[];
  let remaining=750000;
  for(const turn of thread.turns.slice(-DEFAULT_TURN_PAGE_SIZE).reverse()){
    const items=[];
    for(const item of [...(turn.items||[])].reverse()){
      const user=item.type==='userMessage';
      if(!user&&item.type!=='agentMessage')continue;
      const text=user?withoutUploads((item.content||[]).filter(x=>x.type==='text')
        .map(x=>string(x.text)).join('\n')):agentMessageText(item);
      if(!text.trim()||!remaining)continue;
      const visible=text.length>remaining?'…'+text.slice(-remaining):text;
      items.unshift({id:string(item.id),user,text:visible,...(isSupervisorMessage(item)?{supervisor:true}:{})});
      remaining=Math.max(0,remaining-visible.length);
    }
    if(items.length)turns.unshift({items});
    if(!remaining)break;
  }
  return {...row,turns};
}

// The authenticated bootstrap and the app share the same reader, requests
// and viewport. The app takes over navigation when its controls are ready.
export function startHistoryPreview(scope,accounts,t){
  const root=document.getElementById('conversation'),list=document.getElementById('threadList');
  const viewport=conversationScroll(root,document.getElementById('backToLatest'));
  const composer=document.getElementById('composer');
  composer.inert=true;
  let render=()=>{list.replaceChildren();reader.append([])};
  const reader=historyPreview({root,list,composer,scope,accounts,t,viewport,
    invalidate:id=>{if(!id)location.reload()},open:()=>{}});
  const params=new URLSearchParams(location.search);
  const saved=tabPreferences(accounts?.current.id).getItem;
  const id=requestedProject(accounts)?null:params.get('thread')||saved('codex-webui-active-thread');
  let ready,edited;
  const early=new AbortController();
  const footer=composer.querySelector('.composer-footer');
  if(id&&location.hash!=='#choose-project'){
    document.documentElement.classList.add('opening-thread');
    // The workbench may still be downloading. Bind only the viewer's own
    // local text, with no delivery handler until the app takes over.
    const key=preferenceKey(threadDraftKey({id}),accounts?.current.id);
    const prompt=document.getElementById('prompt');
    let draft;
    try{draft=normalizedDraft(JSON.parse(localStorage.getItem(key)))}catch{}
    if(draft){
      prompt.value=draft.text;
      prompt.addEventListener('input',()=>{
        edited={id,text:prompt.value};
        try{localStorage.setItem(key,JSON.stringify({...draft,text:prompt.value}))}catch{}
      },{signal:early.signal});
      composer.addEventListener('submit',event=>event.preventDefault(),{signal:early.signal});
      footer.inert=true;
      composer.inert=false;
    }
    ready=reader.show(id,params.get('threadOwner')||saved('owner:'+id));
  }
  void reader.warm(()=>render());
  return {viewport,ready,edited:()=>edited,attach(options,refresh){
    early.abort();
    footer.inert=false;
    render=refresh;
    reader.bind(options);
    return reader;
  }};
}

export function historyPreview({scope,accounts,root,list,composer,viewport,t,invalidate,open}){
  const policy=previewPolicy(scope,accounts);
  let cache,rows=[],pending=true,generation=0,shown=null,requested=null,started=0,paint=null,syncMs=null;
  const local='account:'+policy.viewer;
  const key=(owner,id)=>JSON.stringify([owner,id]);
  const prefixes=policy.group.length?[local,'shared']:[local];
  function connect(){
    if(scope)cache=conversationCache({scope:policy.scope,onInvalidate:id=>{
      discard(id);
      invalidate(id);
    }});
  }
  connect();
  function discard(id){
    if(!id||requested===id||shown?.id===id||shown?.cageRoot===id)cancel();
    rows=rows.filter(row=>id&&row.id!==id&&rootOf(row)!==id);
    for(const node of list.querySelectorAll('[data-preview]')){
      if(!id||node.dataset.id===id||node.dataset.preview===id)node.remove();
    }
  }
  let noticeTimer,noticeFrame;
  function stopSyncNotice(){
    cancelAnimationFrame(noticeFrame);
    clearTimeout(noticeTimer);
    root.querySelector('.preview-status')?.remove();
  }
  function waitForSync(panel,memoryMs){
    if(memoryMs!==undefined){paint=memoryMs;syncMs=null}
    stopSyncNotice();
    // Rendering an expanded window can occupy the main thread for
    // several frames. Count only time spent waiting with content visible.
    noticeFrame=requestAnimationFrame(()=>{
      noticeTimer=setTimeout(()=>{
        if(!panel.isConnected||root.querySelector('.history-load-error'))return;
        const notice=document.createElement('div');
        notice.className='preview-status';notice.role='status';
        notice.textContent=t(memoryMs===undefined?'Cached conversation. Syncing…':'Checking for updates…');
        panel.prepend(notice);
      },memoryMs===undefined?500:750);
    });
  }
  function cancel(){
    stopSyncNotice();
    generation++;requested=null;shown=null;
    root.querySelector('.history-preview')?.remove();
  }
  function append(current){
    if(!pending||!rows.length)return;
    const seen=new Set(current.map(rootOf));
    for(const row of rows){
      if(seen.has(rootOf(row)))continue;
      seen.add(rootOf(row));
      const entry=document.createElement('div'),label=createControl('button');
      entry.className='thread-item';entry.dataset.id=row.id;entry.dataset.preview=rootOf(row);
      label.type='button';label.className='thread-name';label.append(uiValue(row.name||row.id));
      label.title=t('Cached conversation');
      entry.onclick=()=>open(rootOf(row),row.cageOwner);
      entry.append(label);list.append(entry);
    }
  }
  async function warm(render){
    if(!cache)return;
    const source=cache;
    const pages=await Promise.all(prefixes.map(p=>source.getList(p)));
    if(source!==cache||!pending)return;
    rows=pages.flatMap((page,i)=>Array.isArray(page)?page.filter(row=>policy.allowed(row)&&
      (i?policy.shared(row):!policy.shared(row))&&typeof row.name==='string'):[]).sort((a,b)=>b.recency-a.recency);
    if(rows.length)render();
  }
  function accept(data,ticket){
    pending=false;rows=[];
    for(const node of list.querySelectorAll('[data-preview]'))node.remove();
    if(!cache||!ticket)return;
    const page=data.map(policy.summary).filter(Boolean).slice(0,500);
    const personal=page.filter(row=>!policy.shared(row));
    // A private row must retire even an unopened shared body. Keep the shared
    // titles in one page so another viewer cannot revive an old local copy.
    void cache.putList(local,personal,ticket,policy.group.length?
      personal.map(row=>key(row.cageOwner,rootOf(row))):[]);
    if(policy.group.length)void cache.putList('shared',page.filter(policy.shared),ticket);
  }
  function save(thread,ticket){
    if(!cache||!ticket)return;
    const data=textPreview(thread,policy);
    if(!data)return;
    // A change of visibility or an empty result overwrites the same record.
    void cache.putThread(key(data.cageOwner,rootOf(data)),data,ticket);
  }
  let restoredTop;
  // A shared switch can show the same text immediately, even when IndexedDB
  // is unavailable. Apply the new viewer's policy before displaying it.
  function sharedSnapshot(thread){
    if(!thread||!policy.shared(thread))return null;
    return textPreview(thread,policy)||shown;
  }
  async function show(id,owner,head,top,snapshot){
    if(!id||(!cache&&!snapshot))return;
    if(requested===id&&(!owner||owner===shown?.cageOwner)&&shown&&(!head||head===shown.id))return;
    cancel();requested=id;
    const epoch=generation;
    started=performance.now();paint=null;syncMs=null;
    owner??=policy.viewer;
    if(owner!==policy.viewer&&!policy.group.includes(owner))return;
    const row=snapshot&&policy.shared(snapshot)?snapshot:await cache?.getThread(key(owner,id));
    if(generation!==epoch||!policy.allowed(row)||rootOf(row)!==id||
      owner!==row.cageOwner||(head&&head!==row.id)||!Array.isArray(row.turns))return;
    const panel=document.createElement('div');
    panel.className='history-preview';
    for(const turn of row.turns){
      if(!Array.isArray(turn?.items))return;
      for(const item of turn.items){
        if(!string(item?.text))return;
        const article=document.createElement('article'),text=document.createElement('div');
        article.dataset.previewItem=string(item.id);
        article.className='turn '+(item.user?'user-turn':'assistant-turn');
        text.className=item.user?'user-message':'message-text';
        text.dataset.i18nIgnore='';
        if(item.user)text.textContent=item.text;
        else{
          try{text.append(previewMarkdown(item.text))}
          catch{text.textContent=item.text}
        }
        if(item.user){
          const bubble=document.createElement('div');
          bubble.className='user-bubble';bubble.append(text);article.append(bubble);
          if(item.supervisor===true)markSupervisor(article);
        }else article.append(text);
        panel.append(article);
      }
    }
    if(!panel.children.length)return;
    const failure=root.querySelector('.history-load-error');
    if(failure){
      failure.firstChild.textContent=t('Sync failed. Showing cached messages.');
    }
    shown=row;root.replaceChildren(panel);
    if(failure)root.append(failure);
    else waitForSync(panel);
    if(top===undefined)viewport.latest();
    else viewport.restore(top);
    restoredTop=top===undefined?undefined:root.scrollTop;
    paint=performance.now()-started;
  }
  function anchor(){
    if(!shown||viewport.following||root.scrollTop===restoredTop)return null;
    const top=root.getBoundingClientRect().top;
    const node=[...root.querySelectorAll('[data-preview-item]')].find(n=>n.getBoundingClientRect().bottom>top);
    return {id:node?.dataset.previewItem,offset:node?.getBoundingClientRect().top-top,scroll:root.scrollTop};
  }
  function restore(point,items){
    const item=items.get(point.id);
    viewport.restore(item?.isConnected?root.scrollTop+item.getBoundingClientRect().top-root.getBoundingClientRect().top-point.offset:point.scroll);
  }
  async function stats(){
    const output=document.querySelector('#conversationCacheStats');
    const s=await cache?.stats();
    output.replaceChildren();
    if(!s?.available){output.textContent=t('Conversation cache unavailable');return}
    const metric=(title,...values)=>{
      const span=document.createElement('span');
      span.append(t(title),' ',...values);
      output.append(span);
    };
    metric('Cache hits',uiValue(s.hits),'/',uiValue(s.hits+s.misses),' (',uiValue(Math.round((s.hitRate||0)*100)),'%)');
    metric('Last read',uiValue(s.readMs===null?'—':Math.round(s.readMs)),' ms');
    metric('Preview time',uiValue(paint===null?'—':Math.round(paint)),' ms');
    metric('Sync time',uiValue(syncMs===null?'—':Math.round(syncMs)),' ms');
    metric('Stored entries',uiValue(s.entries));
    const [size,unit]=s.bytes<1024?[String(s.bytes),'B']:s.bytes<1048576?
      [(s.bytes/1024).toFixed(1),'KiB']:[(s.bytes/1048576).toFixed(2),'MiB'];
    metric('Storage used',uiValue(s.bytes,size),' '+unit+' / ',uiValue(s.maxBytes,String(s.maxBytes/1048576)),' MiB');
  }
  async function clear(restart=false){
    discard(null);paint=null;syncMs=null;
    const old=cache;cache=null;
    await old?.clear();old?.close();
    if(restart)connect();
    await stats();
  }
  return {warm,append,accept,show,save,anchor,restore,cancel,clear,stats,sharedSnapshot,waitForSync,stopSyncNotice,
    close(){discard(null);cache?.close();cache=null},
    synced(ms){syncMs=ms},
    bind(options){open=options.open;invalidate=options.invalidate},
    get visible(){return Boolean(shown)},get waiting(){return Boolean(requested)},
    begin:()=>cache?.begin(),remove(id){discard(id);void cache?.remove(id)}};
}
