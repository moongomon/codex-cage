import {skeleton,createControl} from './standard-controls.js';
const identity=t=>t.cageRoot||t.id;
const time=t=>Number(t.recencyAt||t.updatedAt)||0;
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
  async function request(position,query=''){
    const params={limit:50,sortKey:'recency_at',sortDirection:'desc',cursor:position};
    if(query)params.searchTerm=query;
    const page=await rpc(shared?'cage/list':query?'thread/search':'thread/list',params);
    if(query&&!shared)return {...page,data:page.data.map(({thread,snippet})=>({...thread,searchSnippet:snippet}))};
    return page;
  }
  function accept(page,current){
    const previous=Boolean(cursor),offline=unavailable.length;
    if(!extended){
      cursor=page.nextCursor;
      unavailable=page.unavailable||[];
    }
    apply(extended?mergeThreads(page.data,current):page.data);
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
      const page=await request(session.cursor,session.query);
      session.rows=mergeThreads(session.rows,page.data);
      session.cursor=page.nextCursor;
      session.unavailable=page.unavailable||[];
    }catch{session.error=true}
    finally{session.busy=false;if(search===session)render()}
  }
  function change(value){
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
  return {request,accept,change,rows,controls,remove};
}
