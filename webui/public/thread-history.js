import {skeleton,createControl} from './standard-controls.js';
const identity=t=>t.cageRoot||t.id;
export function renderSummaryThreadId(node,thread){
  const id=thread&&identity(thread);
  node.textContent=id||'';
  node.parentElement.hidden=!id;
}
const time=t=>Number(t.recencyAt||t.updatedAt)||0;
// Activity ordering can differ from the last persisted update.
export function threadUpdatedAt(thread){
  for(const seconds of [thread.updatedAt,thread.recencyAt]){
    if(!Number.isFinite(seconds)||seconds<=0)continue;
    const date=new Date(seconds*1000);
    if(!Number.isFinite(date.getTime()))continue;
    const pad=n=>String(n).padStart(2,'0');
    const label=`${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
    return {date,label};
  }
  return null;
}

export function mergeThreads(first,older){
  const rows=new Map();
  for(const t of [...first,...older])if(!rows.has(identity(t)))rows.set(identity(t),t);
  return [...rows.values()].sort((a,b)=>time(b)-time(a));
}

export function matchesThread(thread,query){
  return [thread.name,thread.preview,thread.cwd,thread.gitInfo?.branch].some(value=>
    typeof value==='string'&&value.toLowerCase().includes(query));
}

const requestKey=()=>crypto.randomUUID?.()||Array.from(crypto.getRandomValues(new Uint8Array(18)),b=>b.toString(16).padStart(2,'0')).join('');

export function threadHistory({rpc,shared,apply,render,toast}){
  let cursor=null,extended=false,loading=false,unavailable=[];
  let timer,search=null,initial=null;
  async function request(position,query='',searchKey,listKey){
    const params={limit:50,sortKey:'recency_at',sortDirection:'desc',cursor:position};
    if(query)params.searchTerm=query;
    if(searchKey)params.searchKey=searchKey;
    if(listKey)params.listKey=listKey;
    const page=await rpc(shared?'cage/list':searchKey?'thread/search/stream':query?'thread/search':'thread/list',params);
    if(query&&!shared)return {...page,data:page.data.map(({thread,snippet})=>({...thread,searchSnippet:snippet}))};
    if(!shared&&page.readStates)return {...page,data:page.data.map(thread=>({...thread,readState:page.readStates[thread.id]??null}))};
    return page;
  }
  // Only the final page changes pagination. Ignore late replies, and never
  // reintroduce a row deleted while another worker was still loading.
  async function first(preview){
    const load=initial={key:shared&&preview?requestKey():null,preview,seen:new Set(),removed:new Set()};
    try{
      const page=await request(null,'',undefined,load.key);
      if(load!==initial)throw Object.assign(Error('Superseded thread list'),{silentTransportSwitch:true});
      return load.removed.size?{...page,data:page.data.filter(t=>!removed(load,t))}:page;
    }finally{if(initial===load)initial=null}
  }
  const removed=(load,t)=>load.removed.has(t.id)||load.removed.has(identity(t));
  function listPartial({requestId,data}){
    const load=initial;
    if(!load?.key||requestId!==load.key||!Array.isArray(data))return;
    const fresh=data.filter(t=>{
      if(!t?.id||!t.cageOwner||removed(load,t)||load.seen.has(identity(t)))return false;
      load.seen.add(identity(t));
      return true;
    });
    if(fresh.length)load.preview(fresh);
  }
  async function response(res,payload){
    if(payload?.method!=='cage/list'||!payload.params?.listKey||!res.headers.get('content-type')?.startsWith('application/x-ndjson'))return res.json();
    const reader=res.body.getReader(),decoder=new TextDecoder();
    let pending='',reply;
    try{
      for(;;){
        const {value,done}=await reader.read();
        if(done)break;
        const lines=decoder.decode(value,{stream:true}).split('\n');
        lines[0]=pending+lines[0];
        pending=lines.pop();
        for(const line of lines){
          const message=JSON.parse(line);
          if(reply)throw Error('Unexpected data after list');
          if(message.type==='cage/list/partial'&&message.params?.requestId===payload.params.listKey)listPartial(message.params);
          else if(message.id===payload.id&&['rpc/result','rpc/error'].includes(message.type))reply=message;
          else throw Error('Invalid list response');
        }
      }
      if(!reply||pending||decoder.decode())throw Error('Incomplete list response');
      return reply;
    }finally{reader.cancel().catch(()=>{})}
  }
  function accept(page,current){
    const previous=Boolean(cursor),offline=unavailable.length;
    if(!extended){
      cursor=page.nextCursor;
      unavailable=page.unavailable||[];
    }
    apply(mergeThreads(page.data,extended?current:[]));
    if(previous!==Boolean(cursor)||offline!==unavailable.length)render();
  }
  async function more(current){
    if(!cursor||loading)return;
    const load=loading={removed:new Set()};render();
    try{
      const page=await request(cursor);
      if(load!==loading)return;
      extended=true;
      cursor=page.nextCursor;
      unavailable=page.unavailable||[];
      apply(mergeThreads(current(),page.data.filter(t=>!removed(loading,t))));
    }catch(error){if(load===loading)toast(error.message)}
    finally{if(load===loading){loading=false;render()}}
  }
  async function lookup(session){
    session.busy=true;session.error=false;render();
    try{
      session.key=requestKey();
      const page=await request(session.cursor,session.query,session.key);
      session.rows=mergeThreads(session.rows,page.data.filter(t=>!removed(session,t)));
      session.cursor=page.nextCursor;
      session.unavailable=page.unavailable||[];
    }catch{session.error=true}
    finally{session.key=null;session.busy=false;if(search===session)render()}
  }
  function partial({requestId,data}){
    if(!search?.key||requestId!==search.key||!Array.isArray(data))return;
    const incoming=shared?data:data.map(({thread,snippet})=>({...thread,searchSnippet:snippet}));
    search.rows=mergeThreads(search.rows,incoming.filter(t=>!removed(search,t)));
    render();
  }
  function change(value){
    if(search?.key)void rpc(shared?'cage/search/cancel':'thread/search/stream/cancel',{requestId:search.key}).catch(()=>{});
    clearTimeout(timer);
    const query=value.trim();
    search=query?{query,removed:new Set(),rows:[],cursor:null,busy:true,unavailable:[]}:null;
    if(search)timer=setTimeout(lookup,300,search);
    render();
  }
  function rows(current){
    if(!search)return current;
    const q=search.query.toLowerCase();
    return mergeThreads(search.rows,current.filter(t=>matchesThread(t,q)));
  }
  function controls(list,current,includeSearch=true){
    const visibleSearch=includeSearch&&search;
    function add(label,action){
      const item=action?createControl('button'):document.createElement('div');
      if(action){item.type='button';item.onclick=event=>{event.stopPropagation();action()}}
      item.className=action?'cage-action history-more':'list-state';
      if(action)item.textContent=label;
      else item.append(skeleton(label,'inline'));
      list.append(item);
    }
    if(visibleSearch?.busy)add('正在搜索正文…');
    else if(visibleSearch?.error)add('正文搜索失败，点击重试',()=>lookup(search));
    else if(visibleSearch?.cursor)add(search.unavailable.length?'部分账号离线，重试搜索':'更多搜索结果',()=>lookup(search));
    if(cursor)add(loading?'正在加载…':unavailable.length?'部分账号离线，重试加载':visibleSearch?'加载更早的项目和分支':'加载更早的会话',
      loading?null:()=>more(current));
  }
  function remove(thread){
    for(const load of [initial,loading,search]){
      if(!load)continue;
      load.removed.add(thread.id);
      load.removed.add(identity(thread));
    }
    if(search)search.rows=search.rows.filter(item=>!removed(search,item));
  }
  // The shared cursor is keyed by worker. Retain pagination, but retire
  // in-flight reads and viewer-specific search results.
  function switchViewer(){
    clearTimeout(timer);
    initial=search=null;
    loading=false;
  }
  return {switchViewer,request,first,listPartial,response,accept,change,rows,controls,remove,partial};
}
