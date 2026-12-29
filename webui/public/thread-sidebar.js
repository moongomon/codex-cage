// View preferences are per browser. Only live Codex rows can authorize a write.
export const layouts={
  group:['workspace','tree','flat'],
  sort:['manual','recent'],
  filter:['active','all','archived','trash']
};
export const rootOf=t=>t.cageRoot||t.id;
const revision=t=>JSON.stringify([rootOf(t),t.cageOwner||'',t.id]);
const limit=8000;
export function readView(raw){
  let saved;
  try{saved=JSON.parse(raw)}catch{}
  const result={};
  for(const [name,values] of Object.entries(layouts)){
    result[name]=values.includes(saved?.[name])?saved[name]:values[0];
  }
  for(const name of ['folders','chats']){
    const ids=saved?.[name];
    result[name]=Array.isArray(ids)?[...new Set(ids.slice(0,limit).filter(id=>typeof id==='string'))]:[];
  }
  return result;
}

export function moveItem(saved,visible,index,delta){
  const next=index+delta;
  if(!Number.isInteger(index)||!Number.isInteger(delta)||!delta||index<0||index>=visible.length||next<0||next>=visible.length)return saved;
  const order=visible.slice(),changed=new Set(order);
  order.splice(index,1);
  order.splice(next,0,visible[index]);
  let pos=0;
  const ids=saved.map(id=>changed.has(id)?order[pos++]:id);
  return [...ids,...order.slice(pos)].slice(0,limit);
}

const ranks=ids=>new Map(ids.map((id,index)=>[id,index]));
const rank=(map,key)=>map.get(key)??map.size;
const date=t=>Number(t.recencyAt||t.updatedAt)||0;
function projectPath(key){
  if(/^([a-z]:[\\/]|[\\/]{2})/i.test(key))return key.replaceAll('\\','/').toLowerCase().replace(/\/+$/,'');
  return key.startsWith('/')?key:'';
}
export function orderedGroups(input,view,{pins,groups,project,current,active}={}){
  const manual=view.sort==='manual',folders=ranks(view.folders),chats=ranks(view.chats);
  const byKey=new Map(),seen=new Set();
  for(const t of input){
    if(!t?.id||seen.has(rootOf(t)))continue;
    seen.add(rootOf(t));
    const key=view.group==='flat'?'flat':groups?.group?.(t)?.id||project(t);
    if(!byKey.has(key))byKey.set(key,{key,threads:[],children:[],recent:0,current:key===current});
    const item=byKey.get(key);
    item.threads.push(t);
    item.recent=Math.max(item.recent,date(t));
    item.current||=active===t.id;
  }
  const pinned=t=>Number(!!pins?.has(rootOf(t)));
  const compareThreads=(a,b)=>pinned(b)-pinned(a)||
    (manual&&(rank(chats,rootOf(a))-rank(chats,rootOf(b))||
      (groups?.position?.(a)??0)-(groups?.position?.(b)??0)))||date(b)-date(a);
  const roots=[],paths=new Map();
  if(view.group==='tree')for(const item of byKey.values()){
    const path=projectPath(item.key);
    if(path)paths.set(path,item);
  }
  for(const item of byKey.values()){
    item.threads.sort(compareThreads);
    // Group only projects returned by the server. Never enumerate parent folders.
    let parent;
    if(paths.size){
      let path=projectPath(item.key);
      while(!parent&&path.length>1&&path.includes('/')){
        path=path.slice(0,path.lastIndexOf('/'))||'/';
        parent=paths.get(path);
      }
    }
    (parent?.children||roots).push(item);
  }
  function sort(level){
    for(const item of level){
      if(!item.children.length)continue;
      sort(item.children);
      for(const child of item.children){
        item.recent=Math.max(item.recent,child.recent);
        item.current||=child.current;
      }
    }
    level.sort((a,b)=>(manual&&(rank(folders,a.key)-rank(folders,b.key)||
      (groups?.rank?.(a.key)??0)-(groups?.rank?.(b.key)??0)))||
      Number(b.current)-Number(a.current)||b.recent-a.recent);
  }
  sort(roots);
  return roots;
}

// Each mark has its own key so tabs managing unrelated chats never overwrite
// each other. Marks contain no titles or content, and grant no visibility.
export function recycleBin(storage,prefix){
  const key=t=>prefix+':'+revision(t);
  function has(t){
    try{return storage.getItem(key(t))==='1'}catch{return false}
  }
  function set(t,trash){
    if(trash)storage.setItem(key(t),'1');
    else storage.removeItem(key(t));
  }
  return {has,set};
}

export function archivePages(request){
  const empty=()=>({rows:[],cursor:null,ready:false,loading:false,error:null,unavailable:false});
  let current=empty();
  async function load(){
    const page=current;
    if(page.loading||page.ready&&!page.cursor)return;
    page.loading=true;page.error=null;
    try{
      const result=await request(page.cursor);
      if(current!==page)return;
      const rows=new Map(page.rows.map(t=>[rootOf(t),t]));
      for(const t of result.data)if(t?.id)rows.set(rootOf(t),{...t,archived:true});
      page.rows=[...rows.values()];
      page.cursor=result.nextCursor;
      page.unavailable=!!result.unavailable?.length;
      page.ready=true;
    }catch(error){page.error=error}
    finally{page.loading=false}
  }
  return {load,reset(){current=empty()},get current(){return current}};
}

export function eligible(t,operation){
  if(!t?.id||t.ephemeral||t.status?.type==='active')return false;
  if(operation==='archive')return !t.archived;
  if(operation==='restore')return !!t.archived;
  return operation==='delete';
}

// One confirmed row at a time. A missing receipt stops the sequence. A future
// action requires another explicit selection from the refreshed list.
export function threadBatch({bin,perform,confirmed,isCurrent=()=>true}){
  let busy=false;
  async function run(operation,rows){
    const result={done:0,skipped:0};
    if(busy)return {...result,busy:true};
    busy=true;
    const seen=new Set();
    try{
      for(const row of rows){
        if(!eligible(row,operation)||seen.has(rootOf(row))||!isCurrent(row)||
          (operation==='delete'&&row.archived&&bin.has(row))){
          result.skipped++;continue;
        }
        seen.add(rootOf(row));
        const restore=operation==='restore';
        if(!row.archived||restore)await perform(row,restore?'thread/unarchive':'thread/archive');
        try{bin.set(row,operation==='delete')}
        catch(error){
          // A successful archive remains recoverable in the native archive.
          if(row.archived&&!restore)throw error;
          result.markFailed=true;
        }
        result.done++;
        confirmed?.(row,operation);
      }
    }catch(error){result.error=error}
    finally{busy=false}
    return result;
  }
  return {run,get busy(){return busy}};
}

export function filteredThreads(active,archived,filter,bin){
  const rows=new Map();
  if(filter==='active'||filter==='all'){
    for(const t of active)if(t?.id&&!t.archived&&!rows.has(rootOf(t)))rows.set(rootOf(t),t);
  }
  if(filter!=='active'){
    for(const t of archived){
      if(!t?.id||!t.archived||rows.has(rootOf(t)))continue;
      if(filter==='trash'?bin.has(t):(filter==='archived'||filter==='all')&&!bin.has(t))rows.set(rootOf(t),t);
    }
  }
  return [...rows.values()];
}

// Lists can be paginated. Report only relationships known to this browser.
export function loadedDescendants(thread,rows){
  const children=new Map();
  for(const row of rows){
    if(!row.id||row.cageOwner!==thread.cageOwner)continue;
    for(const parent of [row.forkedFromId,row.attachedToThreadId,row.parentThreadId]){
      if(!parent)continue;
      if(!children.has(parent))children.set(parent,[]);
      children.get(parent).push(row.id);
    }
  }
  const seen=new Set([thread.id]);
  for(const id of seen)for(const child of children.get(id)||[])seen.add(child);
  return seen.size-1;
}
