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

export function threadHistory({rpc,shared,apply,render,toast}){
  let cursor=null,extended=false,loading=false,unavailable=[];
  let timer,search=null;
  async function request(position,query='',searchKey){
    const params={limit:50,sortKey:'recency_at',sortDirection:'desc',cursor:position};
    if(query)params.searchTerm=query;
    if(searchKey)params.searchKey=searchKey;
    const page=await rpc(shared?'cage/list':searchKey?'thread/search/stream':query?'thread/search':'thread/list',params);
    if(query&&!shared)return {...page,data:page.data.map(({thread,snippet})=>({...thread,searchSnippet:snippet}))};
    if(!shared&&page.readStates)return {...page,data:page.data.map(thread=>({...thread,readState:page.readStates[thread.id]??null}))};
    return page;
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
    loading=true;render();
    try{
      const page=await request(cursor);
      extended=true;
      cursor=page.nextCursor;
      unavailable=page.unavailable||[];
      apply(mergeThreads(current(),page.data));
    }catch(error){toast(error.message)}
    finally{loading=false;render()}
  }
  async function lookup(session){
    session.busy=true;session.error=false;render();
    try{
      session.key=crypto.randomUUID?.()||Array.from(crypto.getRandomValues(new Uint8Array(18)),b=>b.toString(16).padStart(2,'0')).join('');
      const page=await request(session.cursor,session.query,session.key);
      session.rows=mergeThreads(session.rows,page.data);
      session.cursor=page.nextCursor;
      session.unavailable=page.unavailable||[];
    }catch{session.error=true}
    finally{session.key=null;session.busy=false;if(search===session)render()}
  }
  function partial({requestId,data}){
    if(!search?.key||requestId!==search.key||!Array.isArray(data))return;
    search.rows=mergeThreads(search.rows,shared?data:data.map(({thread,snippet})=>({...thread,searchSnippet:snippet})));
    render();
  }
  function change(value){
    if(search?.key)void rpc(shared?'cage/search/cancel':'thread/search/stream/cancel',{requestId:search.key}).catch(()=>{});
    clearTimeout(timer);
    const query=value.trim();
    search=query?{query,rows:[],cursor:null,busy:true,unavailable:[]}:null;
    if(search)timer=setTimeout(lookup,300,search);
    render();
  }
  function rows(current){
    if(!search)return current;
    const q=search.query.toLowerCase();
    return mergeThreads(search.rows,current.filter(t=>matchesThread(t,q)));
  }
  function controls(list,current){
    function add(label,action){
      const item=action?createControl('button'):document.createElement('div');
      if(action){item.type='button';item.onclick=event=>{event.stopPropagation();action()}}
      item.className=action?'cage-action history-more':'list-state';
      if(action)item.textContent=label;
      else item.append(skeleton(label,'inline'));
      list.append(item);
    }
    if(search?.busy)add('正在搜索正文…');
    else if(search?.error)add('正文搜索失败，点击重试',()=>lookup(search));
    else if(search?.cursor)add(search.unavailable.length?'部分账号离线，重试搜索':'更多搜索结果',()=>lookup(search));
    if(cursor)add(loading?'正在加载…':unavailable.length?'部分账号离线，重试加载':search?'加载更早的项目和分支':'加载更早的会话',
      loading?null:()=>more(current));
  }
  function remove(thread){
    if(search)search.rows=search.rows.filter(item=>identity(item)!==identity(thread));
  }
  return {request,accept,change,rows,controls,remove,partial};
}
