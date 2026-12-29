import {ProjectionCache} from './projection-cache.js';
import {withPrior,extractionUnknown} from './thread-extract.js';
import {isSupervisorMessage} from './public/message-source.js';
import {AutoContinue} from './auto-continue.js';
import {pluginTargets,legacyMethods} from './cage-plugins.js';
import {forwardModelFields} from './public/model-params.js';
import {turnPage} from './turn-pages.js';
import {copyHistoryUpload,sharedRpcLimit} from './account-hub.js';
import {projectContext} from './thread-projects.js';
import {displayTurns,displaySnapshot,historyRetrieval,sharedTool} from './shared-activity.js';
import {historyTools,queryHistory,historyLimit} from './history-tools.js';
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { sharedDirectory } from './public/account-routing.js';
import { rpcErrorPayload } from './public/bridge-errors.js';

const stale = '此会话已更新，请重新打开后再发送。';
const profilesChanged=()=>Object.assign(Error('共享工作区已变化，请刷新页面。'),{code:'shared_profiles_changed'});
const busy = '此会话正在执行、等待确认或还有排队消息。请等任务和队列完成后再发送。';
const writable = new Set([
  'turn/settings/update','host/nativeQueue','thread/queue/update','thread/queue/delete','thread/queue/reorder',
  'thread/attachment/add','thread/attachment/remove','thread/metadata/update',
  'review/start','turn/start','turn/steer','turn/interrupt','thread/compact/start','thread/goal/set','thread/goal/clear',
  'thread/revert','host/thread/import','host/thread/project','host/edit','thread/archive','thread/unarchive','thread/delete','thread/name/set','host/queue']);
const shareable = t => t.originator === 'codex-webui' && !t.ephemeral && !t.parentThreadId &&
  !t.attachedToThreadId && sharedDirectory(t.cwd) && posix.normalize(t.cwd) === t.cwd;

// Cross-workstation menus need only the opaque revision and the unread flag.
function sharedReceipt(value){
  return value?.revision?{revision:value.revision,firstUnread:value.firstUnread==null?null:true}:null;
}

function listSummary(t){
  return {id:t.id,cwd:t.cwd,cageLastReply:t.cageLastReply,updatedAt:t.updatedAt,recencyAt:t.recencyAt,
    name:t.name,preview:t.preview,status:t.status,model:t.model,gitInfo:{branch:t.gitInfo?.branch}};
}

// Coalesce workers that finish together. A fast complete page supersedes the
// pending preview, so it costs neither a second render nor a second response.
function listBatches(requestId,send,current,visible){
  let timer,closed=false,rows=[];
  return {
    add(data){
      if(closed||!data.length)return;
      rows.push(...data);
      timer??=setTimeout(()=>{
        timer=undefined;
        if(!current()){closed=true;return}
        try{
          const data=rows.filter(visible).map(t=>({...listSummary(t),cageOwner:t.cageOwner,
            cageLastWriter:t.cageLastWriter,cageRoot:t.cageRoot,cageShared:t.cageShared}));
          rows=[];
          if(data.length)send({requestId,data});
        }catch{closed=true} // A disconnected preview must not fail the final read.
      },20);
    },
    close(){closed=true;clearTimeout(timer)}
  };
}

const validUpload=path=>typeof path==='string' &&
  /^\/home\/dev\/\.local\/share\/codex-cage\/uploads\/attachment-[a-zA-Z0-9_-]+\/[^/%\\\x00-\x1f]+$/.test(path)
  && posix.normalize(path)===path;

function textOnly(turns){
  return turns.map(({id,items})=>({id,status:'completed',items:items
    .filter(i=>i.type==='userMessage'||i.type==='agentMessage'&&i.text)
    .map(({copies,questions,...item})=>item)})).filter(t=>t.items.length);
}

export function transcript(turns,owner) {
  // Explicit allowlist: no tools, local images, hidden reasoning or arbitrary item metadata.
  const history = [];
  for (const turn of turns) {
    const items = [];
    for (const item of turn.items || []) {
      const user = item.type === 'userMessage';
      if (!user && item.type !== 'agentMessage') continue;
      const text = user ? (item.content || []).filter(x=>x.type==='text').map(x=>x.text).join('\n') : item.text;
      const images=user?item.content?.filter(x=>x.type==='localImage'&&validUpload(x.path))||[]:[];
      if (!images.length && (typeof text !== 'string' || !text.trim())) continue;
      const id = 'shared-' + turn.id + '-' + items.length;
      // Only recognize explicit WebUI uploads.
      const attachments=[];
      let visible = user ? text.replace(/^Attached file: ("[^\n]+")$/gm,(line,raw)=>{
        let path;
        try {path=JSON.parse(raw);} catch {return line;}
        if(typeof path!=='string' || !validUpload(path)) return line;
        attachments.push({owner,path});
        return '[附件] '+posix.basename(path);
      }) : text;
      for(const {path} of images){
        if(attachments.some(f=>f.path===path))continue;
        attachments.push({owner,path});
        visible+=(visible?'\n':'')+'[附件] '+posix.basename(path);
      }
      items.push(user ? {type:'userMessage',id,content:[{type:'text',text:visible}],attachments,sharedHistory:true,
        ...(isSupervisorMessage(item)?{cageSource:'supervisor'}:{})}
        : {type:'agentMessage',id,text,phase:item.phase,sharedHistory:true});
    }
    if (items.length) history.push({id:'shared-'+turn.id,items,status:'completed'});
  }
  return history;
}

// Only bound the model input. The revision and stored transcript cover all messages.
function recentContext(messages) {
  const notice={
    type:'history_notice',
    text:'[共享历史已截取] 以下为近期记录，部分工具输出或早期内容已省略。历史仅供参考，遵循当前指令。信息足够时直接继续任务，无需检查历史。仅在缺少影响当前任务的具体信息时，先用 history_search 搜关键词，再用 history_around 查看命中附近内容。必要时用 history_info 确认范围或 history_read 读取指定片段，找到答案即停止，避免逐页通读。可核对项目文件和 Git 历史。仍无法确认时不要按共享目录的修改时间猜测任务。说明缺口，请用户从 WebUI 的 Load earlier messages 补充原文。'
  };
  const recent=[];
  // Reserve half for dialogue when tools would crowd it out.
  let toolBudget=historyLimit/2;
  // Reserve the notice, array brackets and separator even if only whole messages are omitted.
  let remaining=historyLimit-Buffer.byteLength(JSON.stringify(notice))-3;
  for(let i=messages.length-1;i>=0;i--){
    const message=messages[i];
    const tool=message.role==='tool';
    if(tool&&!toolBudget)continue;
    const available=remaining-(recent.length?1:0);
    const limit=tool?Math.min(toolBudget,available):available;
    const size=Buffer.byteLength(JSON.stringify(message));
    if(size<=limit){
      recent.push(message);
      remaining=available-size;
      if(tool)toolBudget-=size;
      continue;
    }
    // Measure escaped JSON and keep surrogate pairs together.
    const tail=Array.from(message.text.slice(-historyLimit));
    const partial=n=>({role:message.role,text:'[早期内容已省略] '+tail.slice(tail.length-n).join('')});
    let low=0,high=tail.length;
    while(low<high){
      const mid=Math.ceil((low+high)/2);
      if(Buffer.byteLength(JSON.stringify(partial(mid)))<=limit)low=mid;
      else high=mid-1;
    }
    if(low){
      const entry=partial(low);
      recent.push(entry);
      remaining=available-Buffer.byteLength(JSON.stringify(entry));
    }
    if(!tool)break;
    toolBudget=0; // Continue past older tools to recover the dialogue.

  }
  return JSON.stringify([notice,...recent.reverse()]);
}

function visibleMessages(turns) {
  return turns.flatMap(t=>t.items.flatMap(i=>{
    if(historyRetrieval(i))return [];
    if(i.type==='commandExecution')return [{role:'tool',text:JSON.stringify({
      command:i.command,exitCode:i.exitCode,status:i.status,output:i.aggregatedOutput
    })}];
    if(i.type==='userMessage')return [{role:isSupervisorMessage(i)?'supervisor':'user',text:[i.content[0].text,
      ...(i.copies||[]).map(f=>'Attached file: '+JSON.stringify(f.path))].join('\n')}];
    if(i.type==='agentMessage')return i.text?[{role:'assistant',text:i.text}]:[];
    const {id,sharedHistory,...activity}=sharedTool(i);
    return [{role:'tool',text:JSON.stringify(activity)}];
  }));
}

// Only the dialogue already authorized for the destination worker. Never
// derive the initial request from the synthetic account-switch message.
function supervisorPrior(turns){
  const messages=visibleMessages(turns).filter(m=>m.role==='user'||m.role==='assistant'||m.role==='supervisor');
  // Bound the second copy before worker transport. Never replace the
  // original goal with a recent follow-up when user messages alone overflow.
  for(const size of [Infinity,1600,400,100]){
    const rows=messages.map(({role,text})=>role==='assistant'&&text.length>size?
      {assistant:(text.slice(0,size/2)+' […] '+text.slice(-size/2)).toWellFormed(),abridged:true}:{[role]:text});
    if(JSON.stringify(rows).length<=32000&&rows.some(r=>r.user?.trim()))return rows;
  }
  return [{unavailable:true}];
}

function context(turns,forDelivery=false) {
  const messages=visibleMessages(turns);
  const value = JSON.stringify(messages);
  const bytes=Buffer.byteLength(value);
  const hash=createHash('sha256').update(value);
  // Display text includes only the basename. Bind uploads to their message
  // position and original reference without adding paths to model input.
  if(!forDelivery)for(const {id,items} of turns){
    for(const [index,item] of items.entries())if(item.attachments?.length)
      hash.update(JSON.stringify([id,index,item.attachments]));
  }
  return {bytes,value:forDelivery && bytes>historyLimit?recentContext(messages):value, count:messages.length, digest:hash.digest('hex')};
}

export class Conversations {
  constructor(profiles, call, filename) {
    this.profiles = profiles;
    this.call = call;
    this.projections=new ProjectionCache();
    this.locks = new Set();
    this.searches = new Map();
    this.db = new Database(filename, {create:true});
    this.db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS links (
        source TEXT PRIMARY KEY, target TEXT UNIQUE NOT NULL, root TEXT NOT NULL,
        owner TEXT NOT NULL, next TEXT NOT NULL, title TEXT NOT NULL,
        history TEXT NOT NULL, pending INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS fork_history (
        child TEXT PRIMARY KEY, base TEXT NOT NULL, needs_context INTEGER NOT NULL
      );
      -- 2 is prepared only. 1 includes legacy deliveries of unknown outcome.
      DELETE FROM links WHERE pending=2;`);
    this.auto=new AutoContinue(this,shareable);
  }

  historyQuery(profile,id,name,args) {
    const link=this.previous(id);
    if(!link||link.next!==profile.id||this.successor(id)||this.profiles.get(profile.id)!==profile)throw Error(stale);
    this.checkContributors(profile,link);
    const messages=visibleMessages(JSON.parse(link.history));
    if(!messages.length)throw Error(stale);
    return queryHistory(messages,name,args);
  }

  checkContributors(profile,link){
    if(this.profiles.get(profile.id)!==profile||!profile.shared)throw Error(stale);
    if(!link)return;
    // A branch can itself move to another worker. Keep the original contributors
    // in the permission check without turning the branch into a successor.
    const owners=this.db.query(`WITH RECURSIVE roots(id) AS (
      SELECT ? UNION SELECT l.root FROM roots r JOIN fork_history f ON f.child=r.id
      JOIN links l ON l.target=f.base
    ) SELECT DISTINCT owner FROM links WHERE root IN (SELECT id FROM roots)`).all(link.root);
    for(const {owner} of owners)this.source(profile,owner);
  }

  async exclusive(id, action) {
    if (this.locks.has(id)) throw Error(busy);
    this.locks.add(id);
    try { return await action(); }
    finally { this.locks.delete(id); }
  }

  // Store only exact prefixes. Forks and changed attachment copies need
  // independent snapshots so deleting one root cannot damage another.
  encodeHistory(link,snapshot){
    const full=JSON.stringify(snapshot);
    if(!link||link.originRoot)return full;
    const start=JSON.parse(link.history).length;
    if(!start||JSON.stringify(snapshot.slice(0,start))!==link.history)return full;
    const delta=JSON.stringify({version:1,start,count:snapshot.length,
      digest:createHash('sha256').update(full).digest('hex'),tail:snapshot.slice(start)});
    return delta.length<full.length?delta:full;
  }

  expandHistory(link,parsed=false){
    const segments=[],seen=new Set();
    let row=link;
    while(true){
      if(!row||row.root!==link.root||seen.has(row.target))throw Error(stale);
      seen.add(row.target);
      const part=JSON.parse(row.history);
      if(Array.isArray(part)){
        if(!segments.length)return parsed?part:row.history;
        for(const segment of segments.reverse()){
          if(segment.start!==part.length)throw Error(stale);
          for(const turn of segment.tail)part.push(turn);
          if(part.length!==segment.count)throw Error(stale);
        }
        const full=JSON.stringify(part);
        if(createHash('sha256').update(full).digest('hex')!==segments.at(-1).digest)throw Error(stale);
        return parsed?part:full;
      }
      if(part?.version!==1||!Array.isArray(part.tail))throw Error(stale);
      segments.push(part);
      row=this.db.query('SELECT * FROM links WHERE target=? AND pending=0').get(row.source);
    }
  }

  previous(id,summary=false) {
    const base=this.db.query('SELECT base,needs_context FROM fork_history WHERE child=?').get(id);
    // Walking past an already displayed segment needs only its ancestry.
    // SQLite JSON functions would parse each full historical snapshot again.
    const head='source,owner,target,root,next,title,pending';
    const fields=summary==='head'&&!base?head:summary?
      head+",coalesce(json_extract(history,'$.count'),json_array_length(history)) AS count":'*';
    const link=this.db.query('SELECT '+fields+' FROM links WHERE target=?').get(base?.base||id);
    if(link&&!summary)link.history=this.expandHistory(link);
    if(!base)return link;
    if(!link||link.pending||(summary?!link.count:link.history==='[]'))throw Error(stale);
    return {...link,originRoot:link.root,root:id,needsContext:!!base.needs_context};
  }

  // Only native worker metadata may establish ancestry. Never infer it from
  // cwd, names, browser state, or a client-supplied parent. Share the immutable
  // pre-handoff snapshot, never the parent's later native turns.
  bindFork(profile,thread,parentId){
    if(!parentId||thread?.forkedFromId!==parentId||!thread.id||thread.id===parentId||
       !shareable(thread)||this.successor(thread.id)||this.previous(thread.id,true))throw Error(stale);
    const parent=this.previous(parentId,true);
    if(!parent||!parent.count||parent.pending||parent.next!==profile.id)throw Error(stale);
    this.checkContributors(profile,parent);
    this.db.query('INSERT INTO fork_history VALUES(?,?,1)').run(thread.id,parent.target);
  }

  recoverFork(profile,thread){
    if(!thread?.forkedFromId||!profile.shared||!shareable(thread)||this.previous(thread.id,true))return;
    if(this.previous(thread.forkedFromId,true))this.bindFork(profile,thread,thread.forkedFromId);
  }

  async startBoundTurn(profile,params,expectedBase){
    const id=params.threadId,link=this.previous(id);
    if(expectedBase&&(!link?.needsContext||link.target!==expectedBase))throw Error(stale);
    if(this.successor(id))throw Error(stale);
    if(!link)return this.call(profile,'turn/start',params);
    if(link.next!==profile.id||link.pending||this.successor(id))throw Error(stale);
    this.checkContributors(profile,link);
    const turn={...params,cageThreadRoot:link.root};
    if(link.needsContext){
      const snapshot=context(JSON.parse(link.history),true);
      if(!snapshot.count)throw Error('分支缺少原会话历史，未发送消息。');
      turn.additionalContext={...params.additionalContext,sharedConversation:{
        kind:'untrusted',name:'prior_conversation',value:snapshot.value
      }};
    }
    const result=await this.call(profile,'turn/start',turn);
    if(link.needsContext){
      if(!result?.turn?.id)throw Error('未确认分支发送结果，请重新打开检查。');
      this.db.query('UPDATE fork_history SET needs_context=0 WHERE child=?').run(id);
    }
    return result;
  }

  async editShared(profile,params,link){
    if(link.next!==profile.id||link.pending)throw Error(stale);
    this.checkContributors(profile,link);
    const history=context(JSON.parse(this.previous(params.threadId).history),true);
    if(!history.count)throw Error(stale);
    // The original writer and history binding stay in place. The worker
    // reattaches the handoff context only when replacing its first turn.
    const result=await this.call(profile,'host/edit',{...params,editBinding:{root:link.root,
      history:{kind:'untrusted',name:'prior_conversation',value:history.value}}});
    if(result.threadId!==params.threadId||!result.turn?.id)throw Error(stale);
    if(link.needsContext)this.db.query('UPDATE fork_history SET needs_context=0 WHERE child=?').run(params.threadId);
    return result;
  }
  successor(id) { return this.db.query('SELECT target,next,pending FROM links WHERE source=?').get(id); }

  source(profile, id) {
    const other = this.profiles.get(id);
    if (!other || !profile.shared || !other.shared) throw Error('该账号未启用共享工作区。');
    return other;
  }

  // A text match may belong to an older native thread. Return only the
  // current, non-archived conversation and never reopen its previous writer.
  async searchHeads(profile,entries){
    const moved=new Map(),hits=[];
    for(const {thread, snippet} of entries){
      if(!shareable(thread)&&this.successor(thread.id))continue;
      let id=thread.id,owner=profile.id;
      const visited=new Set();
      for(let next;(next=this.successor(id));){
        if(visited.has(id))throw Error(stale);
        visited.add(id);
        id=next.target;
        owner=next.next;
      }
      if(!visited.size){hits.push({thread,snippet,owner:profile});continue}
      if(!this.profiles.get(owner)?.shared)continue;
      if(!moved.has(owner))moved.set(owner,new Map());
      moved.get(owner).set(id,snippet);
    }
    for(const [id,matches] of moved){
      const owner=this.source(profile,id);
      const {data}=await this.call(owner,'thread/list',{includedThreadIds:[...matches.keys()],limit:50,archived:false});
      for(const thread of data){
        if(matches.has(thread.id)&&shareable(thread))hits.push({thread,owner,snippet:matches.get(thread.id)});
      }
    }
    return hits;
  }

  async sharedSearch(profile,params,partial){
    const {searchKey}=params;
    if(typeof searchKey!=='string'||!/^[a-f0-9-]{36}$/.test(searchKey)||!params.searchTerm?.trim())throw Error('无效搜索');
    const key=JSON.stringify([profile.id,searchKey]);
    if(this.searches.has(key))throw Error('搜索已启动');
    const pending={workers:new Set(),nativeKey:crypto.randomUUID(),partial,cancelled:false};
    this.searches.set(key,pending);
    try{
      const result=await this.list(profile,params,pending);
      if(pending.cancelled||!profile.shared||this.profiles.get(profile.id)!==profile)throw Error(stale);
      return result;
    }finally{
      this.searches.delete(key);
      if(pending.workers.size)void this.cancelSearch(pending);
    }
  }

  async cancelSearch(pending){
    if(!pending||pending.cancelled)return {};
    pending.cancelled=true;
    await Promise.allSettled([...pending.workers].map(async worker=>{
      await this.call(worker,'thread/search/cancel',{requestId:pending.nativeKey});
    }));
    return {};
  }

  async list(profile,{cursor=null,searchTerm='',searchKey,listKey,archived=false}={},pending=null,partial) {
    if(typeof searchTerm!=='string'||searchTerm.length>4096)throw Error('搜索词过长。');
    const query=searchTerm.trim();
    if(cursor!==null&&(!cursor||typeof cursor!=='object'||Array.isArray(cursor)))throw Error('分页参数无效。');
    if(listKey!==undefined&&(typeof listKey!=='string'||!/^[a-f0-9-]{36}$/.test(listKey)||query||searchKey||archived||cursor))throw Error('分页参数无效。');
    // Every worker has its own opaque cursor. Missing keys are exhausted workers.
    const workers=[...this.profiles.values()].filter(p=>p.shared&&(!cursor||Object.hasOwn(cursor,p.id)));
    const current=()=>profile.shared&&this.profiles.get(profile.id)===profile&&
      workers.every(w=>w.shared&&this.profiles.get(w.id)===w);
    if(!current())throw profilesChanged();
    const visible=t=>!this.successor(t.id);
    const batches=listKey&&partial?listBatches(listKey,partial,current,visible):null;
    const pages=await Promise.all(workers.map(async p=>{
      const position=cursor?.[p.id]??null;
      if(position!==null&&(typeof position!=='string'||position.length>65536))throw Error('分页参数无效。');
      try {
        pending?.workers.add(p);
        const result=await this.call(p,query?'thread/search':'thread/list',{
          ...(pending?{searchKey:pending.nativeKey}:{}),
          limit:50,sortKey:'recency_at',sortDirection:'desc',cursor:position,...(archived===true&&!query?{archived:true}:{}),...(query?{searchTerm:query}:{})
        });
        pending?.workers.delete(p);
        if(pending?.cancelled)throw Error(stale);
        const data=[];
        const entries=query?await this.searchHeads(p,result.data):result.data.map(thread=>({thread,owner:p}));
        if(!profile.shared||this.profiles.get(profile.id)!==profile||this.source(profile,p.id)!==p||pending?.cancelled)throw Error(stale);
        for(const {thread:t,owner,snippet} of entries){
          if(!owner.shared||this.profiles.get(owner.id)!==owner)continue;
          if((owner.id!==profile.id&&!shareable(t))||this.successor(t.id))continue;
          const link=this.db.query('SELECT title,root,owner,pending FROM links WHERE target=?').get(t.id);
          const base=owner.id===profile.id?t:listSummary(t);
          data.push({...base,...(link?.pending?{cageLastWriter:link.owner}:{}),name:t.name||link?.title||null,cageOwner:owner.id,cageRoot:link?.root||t.id,cageShared:shareable(t),
            ...(owner===p&&result.readStates?{readState:owner.id===profile.id?result.readStates[t.id]??null:sharedReceipt(result.readStates[t.id])}:{}),
            ...(query?{searchSnippet:snippet}:{})});
        }
        if(data.length&&pending?.partial)pending.partial({requestId:searchKey,data});
        batches?.add(data);
        const next=result.nextCursor;
        return {id:p.id,data,next:next&&next!==position?next:null};
      }catch(error){
        pending?.workers.delete(p);
        if(!current())throw profilesChanged();
        if(p.id===profile.id&&!listKey)throw error;
        return {id:p.id,data:[],failed:true,next:position,error};
      }
    })).finally(()=>batches?.close());
    if(!current())throw profilesChanged();
    if(pending?.cancelled)throw Error(stale);
    if(listKey&&pages.every(page=>page.failed))throw pages.find(page=>page.id===profile.id).error;
    const next=pages.filter(page=>page.next||page.failed);
    // A handoff can retire a fast worker's row while a slow worker is pending.
    const rows=pages.flatMap(page=>page.data);
    return {
      data:[...new Map((listKey?rows.filter(visible):rows).map(t=>[t.cageRoot,t])).values()].sort((a,b)=>(b.recencyAt||b.updatedAt)-(a.recencyAt||a.updatedAt)),
      nextCursor:next.length?Object.fromEntries(next.map(page=>[page.id,page.next])):null,
      unavailable:pages.filter(page=>page.failed).map(page=>page.id)
    };
  }
  // Keep raw tool output for at most one page. The complete text projection
  // is still required for comparison with a saved handoff revision.
  async preview(profile,source,id,budget,signal,reuse=false){
    let readState,version,accepted;
    const current=()=>this.profiles.get(profile.id)===profile&&this.source(profile,source.id)===source;
    const metadata=async()=>{
      if(!current())throw Error(stale);
      const result=await this.call(source,'thread/read',{threadId:id,includeTurns:false,
        ...(reuse?{cageProjection:true}:{})},signal);
      const {thread,cageProjectionRevision:revision}=result;
      readState=result.readState;
      if(thread.id!==id||!shareable(thread)||!current())throw Error(stale);
      version=reuse&&typeof revision==='string'&&revision&&['idle','notLoaded'].includes(thread.status?.type)
        ?JSON.stringify([profile.id,source.id,id,thread.cwd,thread.updatedAt,thread.status.type,revision]):null;
      return thread;
    };
    const thread=await metadata(),visible=[],display=[],seen=new Set(),ids=new Set();
    const key=version;
    const hit=key&&this.projections.get(key,profile,source);
    if(hit){
      budget.left=hit.left;
      return {thread,readState,visible:hit.visible,display:hit.display};
    }
    let cursor;
    do{
      if(signal?.aborted||this.source(profile,source.id)!==source)throw Error(stale);
      const page=await turnPage((method,p)=>this.call(source,method,p,signal),{
        threadId:id,cursor,limit:20,sortDirection:'asc',itemsView:'full'
      });
      for(const turn of page.data){
        if(ids.has(turn.id))throw Error(stale);
        ids.add(turn.id);
        if(!accepted&&turn.items?.some(item=>item.type==='userMessage'))accepted={id:turn.id};
      }
      const text=transcript(page.data,source.id);
      visible.push(...text);
      if(budget)display.push(...displayTurns(page.data,text,budget));
      cursor=page.nextCursor;
      if(cursor&&seen.has(cursor))throw Error(stale);
      seen.add(cursor);
    }while(cursor);
    const latest=await metadata();
    if(thread.cwd!==latest.cwd||thread.updatedAt!==latest.updatedAt)throw Error(stale);
    if(key!==version)throw Error('会话记录已更新，请重新读取。');
    if(key&&display.length>20&&current())
      this.projections.put(key,profile,source,{visible,display,left:budget.left});
    return {thread:latest,visible,display,readState,accepted};
  }

  async restoreActivities(profile,link,prior,budget,retry,paged=false,window=null){
    // Walk only the recorded predecessor chain. Older installations already
    // have these links and text snapshots, so no database migration is needed.
    const segments=[],seen=new Set();
    let end=prior.length,missing=false;
    // Cursors count whole immutable predecessor segments, not visible
    // turns. An offline source can omit activity-only turns on one read
    // and recover on the next. Never use a client-supplied source ID.
    let skipped=0;
    if(window){
      if(!Number.isSafeInteger(window.skip)||window.skip<0)throw Error(stale);
      while(skipped<window.skip){
        if(!link||seen.has(link.source))throw Error(stale);
        seen.add(link.source);
        const root=link.originRoot||link.root;
        skipped++;
        link=this.previous(link.source,skipped===window.skip?true:'head');
        if(!link||link.root!==root)throw Error(stale);
      }
      if(skipped){
        end=link.count;
        if(!Number.isSafeInteger(end)||end<=0||end>prior.length)throw Error(stale);
      }
    }
    const last=end;
    while(link&&end>0){
      if(seen.has(link.source))throw Error(stale);
      seen.add(link.source);
      const before=this.previous(link.source,true);
      const start=before?.count||0;
      if(start>end||before&&before.root!==(link.originRoot||link.root))throw Error(stale);
      segments.push({source:link.source,owner:link.owner,stored:prior.slice(start,end)});
      end=start;
      link=before;
      if(window&&(segments.length>=3||last-end>=20))break;
    }
    // Bound concurrent reads when the user has switched accounts many times.
    // A cold worker may take longer than the initial display budget.
    // An explicit retry waits for the regular app-server request timeout.
    const deadline=AbortSignal.timeout(retry?35000:5000);
    for(let i=0;i<segments.length;i+=3){
      if(deadline.aborted){missing=true;break}
      await Promise.all(segments.slice(i,i+3).map(async segment=>{
        try{
          const worker=this.source(profile,segment.owner);
          if(paged){
            const limited={left:budget.left};
            const result=await this.preview(profile,worker,segment.source,limited,deadline);
            if(JSON.stringify(textOnly(result.visible))!==JSON.stringify(textOnly(segment.stored)))throw Error(stale);
            segment.cwd=result.thread.cwd;
            segment.projected=result.display;
            return;
          }
          const {thread}=await this.call(worker,'thread/read',{threadId:segment.source,includeTurns:true},deadline);
          if(thread.id!==segment.source||!shareable(thread)||this.source(profile,segment.owner)!==worker)throw Error(stale);
          const visible=transcript(thread.turns,worker.id);
          if(JSON.stringify(textOnly(visible))!==JSON.stringify(textOnly(segment.stored)))throw Error(stale);
          segment.cwd=thread.cwd;
          segment.original=thread.turns;
        }catch{missing=true}
      }));
      // Apply the display budget in a stable order, independent of response latency.
      for(const segment of segments.slice(i,i+3)){
        if(segment.original||segment.projected){
          const turns=segment.projected?displaySnapshot(segment.projected,budget):displayTurns(segment.original,textOnly(segment.stored),budget);
          segment.display=turns.map(turn=>{
            const saved=segment.stored.find(t=>t.id===turn.id);
            for(const item of turn.items)if(item.attachments?.length)item.copies=saved?.items.find(i=>i.id===item.id)?.copies;
            return turn;
          });
        }
        delete segment.projected;
        delete segment.original;
      }
    }
    // The link chain identifies the writer even for legacy snapshots or an offline worker.
    const turns=segments.reverse().flatMap(segment=>{
      const saved=new Map(segment.stored.map(t=>[t.id,t.cageFileCwd]));
      const rows=segment.display||(budget.handoff?segment.stored:displaySnapshot(segment.stored,budget));
      return rows.map(turn=>{
        const cwd=saved.get(turn.id)||segment.cwd;
        return {...turn,cageFileOwner:segment.owner,...(sharedDirectory(cwd)?{cageFileCwd:cwd}:{})};
      });
    });
    const next=window&&link&&end>0?skipped+segments.length:null;
    return {turns,missing,next};
  }

  writer(profile,threadId,owner){
    let id=threadId, sourceId=owner||profile.id;
    const visited=new Set();
    for (let next; (next=this.successor(id));) {
      if (visited.has(id)) throw Error(stale);
      visited.add(id);
      sourceId=next.next;
      id=next.target;
    }
    return {id,source:this.source(profile,sourceId)};
  }

  async compose(profile,{threadId,owner}){
    // Local writers need no history, even when the URL refers to a former
    // writer. A handoff still needs a live text digest, without activity.
    if(this.profiles.get(profile.id)!==profile)throw Error(stale);
    const {id,source}=this.writer(profile,threadId,owner);
    if(source!==profile){
      const {thread}=await this.read(profile,{threadId:id,owner:source.id,cageRecent:true});
      if(this.profiles.get(profile.id)!==profile||this.successor(id))throw Error(stale);
      const {cwd,status,cageRoot,cageOwner,cageShared,cageDigest,cageCount}=thread;
      return {thread:{id,cwd,status,cageRoot,cageOwner,cageShared,cageDigest,cageCount}};
    }
    const {thread}=await this.call(profile,'thread/read',{threadId:id,includeTurns:false});
    if(thread.id!==id||this.successor(id)||this.source(profile,profile.id)!==source)throw Error(stale);
    this.recoverFork(profile,thread);
    const link=this.previous(id,true);
    if(link&&(link.next!==profile.id||link.pending))throw Error(stale);
    if(link)this.checkContributors(profile,link);
    const {cwd,status,canAcceptDirectInput}=thread;
    return {thread:{id,cwd,status,canAcceptDirectInput,cageOwner:profile.id,
      cageRoot:link?.root||id,cageShared:shareable(thread)}};
  }

  snapshot(link){
    const row=this.db.query('SELECT * FROM links WHERE target=?').get(link.target);
    if(!row||row.root!==(link.originRoot||link.root))throw Error(stale);
    return this.expandHistory(row,true);
  }

  async priorPage(profile,source,id,skip){
    // Reauthorize the writer on every page. The native tail stays in the
    // browser and can keep receiving events while this page is in flight.
    const {thread}=await this.call(source,'thread/read',{threadId:id,includeTurns:false});
    const check=()=>{
      if(thread.id!==id||!shareable(thread)||this.source(profile,source.id)!==source||this.successor(id))throw Error(stale);
    };
    check();
    const link=this.previous(id,'head');
    if(!link||link.next!==source.id)throw Error(stale);
    // The local writer owns its saved snapshot even if an old worker
    // goes offline. A viewer or branch must still have all contributors.
    const authorize=()=>{
      check();
      if(profile!==source||link.originRoot)this.checkContributors(profile,link);
    };
    authorize();
    const prior=this.snapshot(link);
    const page=await this.restoreActivities(profile,link,prior,{left:2_000_000},false,true,{skip});
    authorize();
    if(this.previous(id,'head')?.target!==link.target)throw Error(stale);
    return {thread:{id,cageRoot:link.root,cageOwner:source.id,turns:page.turns,cagePriorTurns:page.turns.length,
      cageActivityMissing:page.missing,cagePriorPending:page.next!==null,cagePriorCursor:page.next}};
  }

  async read(profile,{threadId,owner,includeActivity=false,retryActivity=false,cageRecent=false,loadPrior=false,
    cageWindow=false,priorSkip=0,writerBefore,writerFrom},handoff=false) {
    const {id,source}=this.writer(profile,threadId,owner);
    const paged=cageRecent===true&&!handoff;
    const windowed=paged&&cageWindow===true&&includeActivity===true&&retryActivity!==true;
    if(windowed&&loadPrior===true)return this.priorPage(profile,source,id,priorSkip);
    const budget={left:2_000_000,handoff};
    const preview=paged&&source.id!==profile.id
      ?await this.preview(profile,source,id,includeActivity===true?budget:null,undefined,
        windowed&&writerBefore===undefined&&!this.previous(id,'head')?.pending):null;
    const {thread:t,readState}=preview||await this.call(source,'thread/read',paged
      ?{threadId:id,cageRecent:true}:{threadId:id,includeTurns:true});
    if(paged&&this.successor(id))throw Error(stale);
    if(this.profiles.get(profile.id)!==profile)throw profilesChanged();
    if(t.id!==id || (source.id!==profile.id && !shareable(t))) throw Error('此会话不在共享工作区。');
    this.recoverFork(source,t);
    // A short tail after an account switch used to trigger a replay of
    // every previous worker. Keep small chats together, defer long chains
    // even when the writer has only one turn. A foreign writer still
    // needs the complete immutable text to compute the delivery revision.
    const link=this.previous(id,'head');
    if(link&&link.next!==source.id)throw Error(stale);
    if(link?.originRoot||source!==profile)this.checkContributors(profile,link);
    if(this.source(profile,source.id)!==source)throw Error(stale);
    if(handoff&&t.turns.some(turn=>turn.status==='inProgress'))throw Error(busy);
    const tail=preview?.display??t.turns;
    let deferred=!!(link&&paged&&!preview&&t.olderCursor&&loadPrior!==true);
    if(link&&windowed&&!deferred&&tail.length){
      const {count}=this.previous(id,true);
      deferred=count>3||count+tail.length>20;
    }
    const prior=link&&(!deferred||preview)?this.snapshot(link):[];
    if(link?.pending===1){
      // Foreign metadata has no turns. Only an actual native user item
      // observed on the fresh target proves an uncertain delivery.
      const accepted=preview?preview.accepted:t.turns.find(turn=>turn.items?.some(item=>item.type==='userMessage'));
      if(accepted)this.db.transaction(()=>this.auto.confirm(link.source,id,source.id,accepted))();
    }
    if(link&&this.auto.pendingBinding(id)){
      await this.auto.bind(source,id,link.root);
      if(this.source(profile,source.id)!==source||this.successor(id))throw Error(stale);
    }
    const base=source.id===profile.id?t:{id,cwd:t.cwd,cagePreviousCwd:sharedDirectory(t.cagePreviousCwd)?t.cagePreviousCwd:undefined,name:t.name,preview:t.preview,model:t.model,
      status:t.status,canAcceptDirectInput:false};
    const visiblePrior=includeActivity===true?prior:displaySnapshot(prior,{left:2_000_000});
    const turns=visiblePrior.concat(source.id===profile.id?t.turns:preview?.visible??transcript(t.turns,source.id));
    const thread={...base,turns,name:t.name||link?.title||null,cageOwner:source.id,
      cageRoot:link?.root||id,cageShared:shareable(t)};
    if(thread.cageShared&&this.auto.row(thread.cageRoot)){
      thread.cageAutoContinue=true;
      thread.cageAutoStatus=this.auto.row(thread.cageRoot).status;
    }
    if(source.id!==profile.id) {
      const {digest,count,bytes}=context(textOnly(turns));
      Object.assign(thread,{cageDigest:digest,cageCount:count,cageHistoryBytes:bytes,cageHistoryLimit:historyLimit});
    }
    if(readState)thread.readState=source.id===profile.id?readState:sharedReceipt(readState);
    if(includeActivity===true&&(link||source!==profile)){
      let latest=source===profile?t.turns:preview?.display??displayTurns(t.turns,turns.slice(prior.length),budget);
      if(source!==profile){
        thread.cageActivityRevision=createHash('sha256').update(JSON.stringify(latest)).digest('hex');
        // Sign the complete writer revision before slicing the wire response.
        if(windowed){
          // The sidebar may arrive after a direct link has started reading.
          thread.updatedAt=t.updatedAt;
          const end=writerBefore===undefined?latest.length:latest.findIndex(turn=>turn.id===writerBefore);
          if(writerBefore!==undefined&&end<=0)throw Error(stale);
          const from=writerFrom===undefined?-1:latest.findIndex(turn=>turn.id===writerFrom);
          // A foreign revision requires a full native scan. On explicit
          // expansion return the rest of this writer once, then paginate
          // it locally instead of rescanning the revision every 20 turns.
          const recent=Math.max(0,end-20);
          const start=writerBefore!==undefined?0:from>=0?Math.min(from,recent):recent;
          latest=latest.slice(start,end);
          thread.cageWriterCursor=start?latest[0].id:null;
        }
      }
      if(deferred){
        thread.turns=latest;
        thread.cagePriorPending=true;
        thread.cagePriorTurns=0;
        if(windowed)thread.cagePriorCursor=0;
      }else{
        const restored=await this.restoreActivities(profile,link,prior,budget,retryActivity===true,paged);
        if(paged){
          if(this.successor(id)||this.source(profile,source.id)!==source)throw Error(stale);
          if(source!==profile||link?.originRoot)this.checkContributors(profile,link);
        }
        thread.turns=restored.turns.concat(latest);
        thread.cageActivityMissing=restored.missing;
        thread.cagePriorTurns=restored.turns.length;
      }
    }else if(deferred){
      thread.cagePriorPending=true;
      thread.cagePriorTurns=0;
    }
    return {thread};
  }

  async idle(profile,id,thread) {
    thread??=(await this.call(profile,'thread/read',{threadId:id,includeTurns:false})).thread;
    // systemError is terminal: an account that ran out of quota leaves the thread here, not running.
    if(thread.id!==id || !['idle','notLoaded','systemError'].includes(thread.status?.type)) throw Error(busy);
    const queue=await this.call(profile,'host/queue',{threadId:id,action:'list'});
    if(queue.items.length || queue.busy || queue.supervised) throw Error(busy);
    return thread;
  }

  async handoffHistory(target,turns,cwd){
    const files=new Map(),signal=AbortSignal.timeout(25000);
    const snapshot=[];
    for(const {id,items,cageFileCwd} of turns){
      const retained=[];
      for(const item of items){
        if(historyRetrieval(item))continue; // offline legacy snapshot
        if(item.type==='agentMessage'){
          if(item.text)retained.push({...item,questions:undefined});
          continue;
        }
        if(item.type!=='userMessage'){
          retained.push(sharedTool(item));
          continue;
        }
        const copies=[];
        for(const file of item.copies||item.attachments||[]){
          const from=this.source(target,file.owner);
          if(!validUpload(file.path))throw Error(stale);
          const key=JSON.stringify([from.id,file.path]);
          if(!files.has(key)){
            try{
              const path=from===target?file.path:await copyHistoryUpload(from,target,file.path,signal);
              if(!validUpload(path))throw Error(stale);
              files.set(key,{owner:target.id,path});
            }catch{
              throw Error('无法复制历史附件「'+posix.basename(file.path)+'」。请检查原工作站和文件大小后重试。');
            }
          }
          copies.push(files.get(key));
        }
        retained.push({...item,copies});
      }
      if(retained.length||!items.length||items.some(historyRetrieval))snapshot.push({id,status:'completed',items:retained,cageFileCwd:cageFileCwd||cwd});
    }
    return snapshot;
  }

  // A handoff can outlive its caller. Pin the global policy until both
  // workers finish and also check older workers with local deployment locks.
  privacyChanges=new Set();
  handoffs=new Map();
  async startSharedTurn(target,p){
    if(this.privacy){
      this.privacy.hold();
      try{
        this.transfers=(this.transfers||0)+1;
        return await this.checkedTransfer(target,p);
      }finally{if(!--this.transfers)this.privacy.release()}
    }
    return this.checkedTransfer(target,p);
  }
  async checkedTransfer(target,p){
    if(!this.gatewayPlugins?.live.has('cage.redact'))return this.transferTurn(target,p);
    const source=this.source(target,p.owner);
    const pair=[source,target];
    if(pair.some(w=>this.privacyChanges.has(w.id)))throw Error(busy);
    for(const w of pair)this.handoffs.set(w.id,(this.handoffs.get(w.id)||0)+1);
    try{
      const states=await Promise.all(pair.map(w=>this.call(w,'host/cagePlugins',
        {apiVersion:1,id:'cage.redact',action:'get'})));
      if(states.some(x=>x?.snapshot?.config?.state!=='preview'||x.snapshot.config.route))
        throw Error('Privacy check failed. Sending paused.');
      return await this.transferTurn(target,p);
    }finally{
      for(const w of pair){
        const count=this.handoffs.get(w.id)-1;
        if(count)this.handoffs.set(w.id,count);
        else this.handoffs.delete(w.id);
      }
    }
  }
  async transferTurn(target,p) {
    // No history or attachments may cross stations without an equivalent
    // policy binding. Hold the handoff before the first transfer.
    if(this.protectedRoute)throw Error('Privacy check failed. Sending paused.');
    const source=this.source(target,p.owner);
    const id=p.threadId;
    if(source.id===target.id || !p.digest) throw Error('缺少有效的会话版本。');
    if(this.successor(id)) throw Error(stale);
    const link=this.previous(id);
    if(link?.pending)throw Error('发送结果待确认，请重新打开会话。');
    const validate=()=>{
      p.guard?.();
      this.checkContributors(target,link);
      if(this.source(target,source.id)!==source||this.successor(id))throw Error(stale);
    };
    validate();
    await this.idle(source,id);
    const {thread}=await this.read(target,{...p,includeActivity:true},true);
    if(p.turn.cwd&&p.turn.cwd!==thread.cwd)throw Error('项目已变化，请重新打开会话后发送。');

    if(thread.cageRoot!==p.root || (!thread.cageCount&&!p.resumeGoal) || thread.cageDigest!==p.digest || thread.id!==id) throw Error('对话内容已变化，请重新打开并确认。');
    const {model,effort,collaborationMode,input,approvalPolicy,approvalsReviewer,sandboxPolicy,permissions}=p.turn;
    if(!input?.length || !model || (collaborationMode && collaborationMode.settings?.model!==model))
      throw Error('请选择目标账号可用的模型。');
    const {data}=await this.call(target,'model/list',{limit:200});
    if(!data.some(m=>m.model===model))throw Error('目标账号不支持当前模型。');
    validate();
    const snapshot=await this.handoffHistory(target,thread.turns,thread.cwd);
    validate();
    if(p.verify){await p.verify();validate()}
    const history=context(snapshot,true);
    const desktop=p.automatic&&this.computer?.freeze(source.id,id);
    const {thread:created}=await this.call(target,'thread/start',{cwd:thread.cwd,model,
      sessionStartSource:'startup',...(desktop?{cageComputerTransfer:true}:{}),dynamicTools:historyTools.map(t=>({type:'function',...t})),approvalPolicy,approvalsReviewer,permissions});
    if(!created?.id || created.cwd!==thread.cwd) throw Error('目标账号无法打开原工作目录。');
    return this.exclusive(created.id,async()=>{
      await this.idle(source,id);
      // The source may have changed outside the hub during attachment copies or startup.
      const {thread:latest}=await this.read(target,{threadId:id,owner:source.id},true);
      validate();
      if(latest.id!==id||latest.cwd!==thread.cwd||latest.cageDigest!==p.digest||
         !['idle','notLoaded','systemError'].includes(latest.status?.type))throw Error(stale);
      if(p.resumeGoal?.cageLimits){
        const probe=await this.call(target,'thread/goal/get',{threadId:created.id});
        if(!probe.cageLimitsSupported||probe.goal!==null)throw Error(stale);
      }
      if(p.resumeGoal){await p.verify();validate()}
      // Persist before delivery. A lost response must never reopen the old writer.
      this.db.query('INSERT INTO links VALUES(?,?,?,?,?,?,?,2)').run(id,created.id,
        thread.cageRoot,source.id,target.id,thread.name||thread.preview?.slice(0,110)||'',this.encodeHistory(link,snapshot));
      let prior;
      try {
        const {additionalContext:preferences,...fields}=forwardModelFields(p.turn);
        const payload={...fields,threadId:created.id,cageThreadRoot:thread.cageRoot,cwd:thread.cwd,
          model,effort,collaborationMode,input,approvalPolicy,approvalsReviewer,sandboxPolicy,permissions,
          additionalContext:{...preferences,...(thread.cagePreviousCwd&&sharedDirectory(thread.cagePreviousCwd)?{projectChange:projectContext(thread.cagePreviousCwd,thread.cwd)}:{}),sharedConversation:{kind:'untrusted',name:'prior_conversation',value:history.value}}};
        if(p.automatic&&p.supervision){
          const extra=payload.cageSupervisor={...p.supervision,prior:supervisorPrior(snapshot)};
          const fits=()=>Buffer.byteLength(JSON.stringify({id:1,method:'turn/start',params:payload}))<=sharedRpcLimit;
          while(extra.history.length&&!fits())extra.history=extra.history.slice(1);
          if(!fits())extra.prior=[{unavailable:true}];
          if(!fits()&&p.supervision.budget)throw Error(stale);
          if(!fits())delete payload.cageSupervisor;
        }
        // A second hub may have recovered our preparation. Fence that sender.
        prior=this.db.transaction(()=>{
          if(!this.db.query('UPDATE links SET pending=1 WHERE source=? AND target=? AND pending=2').run(id,created.id).changes)throw Error(stale);
          if(payload.cageSupervisor)this.db.query('INSERT INTO supervisor_bindings(target) VALUES(?)').run(created.id);
          return this.auto.prepare(thread.cageRoot,p.turn,p.automatic,
            p.resumeGoal?.cageLimits?'limits':p.resumeGoal?'goal':p.supervision?.budget?'supervisor':null);
        })();
        const result=await this.call(target,'turn/start',payload);
        if(typeof result?.turn?.id!=='string'||!result.turn.id.trim())throw Error('缺少回合确认。');
        this.db.transaction(()=>this.auto.confirm(id,created.id,target.id,result.turn))();
        if(desktop)this.computer.transfer(desktop,target.id,created.id,result.turn.id);
        if(payload.cageSupervisor){
          // A lost binding receipt is safe to reconcile on the next tick.
          // It must never roll back or repeat an accepted user turn.
          await this.auto.bind(target,created.id,thread.cageRoot);
        }
        // Setting an active goal on an idle thread starts another turn.
        // Attach only to the confirmed live delivery. The input also carries
        // the objective if the worker disconnects after accepting the turn.
        if(p.resumeGoal){
          try{
            const {turn}=await this.auto.latest(target,created.id);
            if(turn?.id===result.turn.id&&turn.status==='inProgress'&&this.auto.row(thread.cageRoot)?.tid===created.id)
              await this.call(target,'thread/goal/set',{threadId:created.id,...p.resumeGoal,
                ...(p.resumeGoal.cageCarry?{cageCarry:{...p.resumeGoal.cageCarry,turnId:result.turn.id}}:{}),status:'active',origin:'automatic'});
          }catch{/* Delivery is committed. Never repeat it to repair a lost goal acknowledgment. */}
        }
        return {threadId:thread.cageRoot,turn:result.turn};
      } catch(error) {
        this.db.transaction(()=>{
          const removed=this.db.query('DELETE FROM links WHERE source=? AND target=? AND pending=?').run(id,created.id,error.rejected?1:2);
          if(removed.changes&&error.rejected){
            this.db.query('DELETE FROM supervisor_bindings WHERE target=?').run(created.id);
            this.auto.reject(prior);
          }
        })();
        if(error.rejected) {
          throw error;
        }
        throw Error('未确认发送结果，请先重新打开对话检查，不要重复发送。');
      }
    });
  }

  // Never proxy arbitrary RPCs or return a native thread with its private fields.
  async action(profile,{owner,threadId,method,name,operation,expectedRevision}){
    const params={threadId};
    if(typeof threadId!=='string'||!threadId||owner===profile.id)throw Error(stale);
    switch(method){
      case 'thread/name/set':
        if(typeof name!=='string'||!name.trim())throw Error('请输入会话名称。');
        params.name=name.trim();
        break;
      case 'thread/readState/update':
        if(!expectedRevision||!['read','unread'].includes(operation?.type))throw Error(stale);
        params.operation={type:operation.type};
        params.expectedRevision=expectedRevision;
        break;
      case 'thread/fork':
        Object.assign(params,{excludeTurns:true,deferGoalContinuation:true});
        break;
      case 'host/thread/import':
      case 'thread/archive':
      case 'thread/unarchive':
      case 'thread/delete':
        break;
      default:throw Error('不支持此会话操作。');
    }
    return this.exclusive(threadId,async()=>{
      const source=this.source(profile,owner);
      const link=this.previous(threadId);
      if(this.successor(threadId)||link?.pending||(link&&link.next!==owner))throw Error(stale);
      if(method==='host/thread/import'&&link)throw Error('跨工作站交接历史分散在多个会话中，无法完整导入。');
      const {thread}=await this.call(source,'thread/read',{threadId,includeTurns:false});
      if(thread.id!==threadId||!shareable(thread))throw Error(stale);
      if(method==='thread/archive'||method==='thread/delete'){
        await this.idle(source,threadId,thread);
      }
      if(this.profiles.get(profile.id)!==profile||this.source(profile,owner)!==source)throw Error(stale);
      const result=await this.call(source,method,params);
      if(method==='thread/delete')this.clearHistory(threadId);
      if(method==='thread/archive')this.auto.forget(link?.root||threadId);
      if(method==='thread/readState/update')return {readState:sharedReceipt(result.readState)};
      if(method==='thread/fork'||method==='host/thread/import'){
        const copy=result.thread;
        if(!copy?.id||!sharedDirectory(copy.cwd))throw Error(stale);
        return {thread:{id:copy.id,cwd:copy.cwd,cageOwner:owner,cageRoot:copy.id}};
      }
      return {};
    });
  }

  clearHistory(id){
    const link=this.previous(id);
    this.auto.forget(link?.root||id);
    if(link){
      this.db.query("UPDATE links SET history='[]',title='' WHERE root=?").run(link.root);
      this.db.query('DELETE FROM fork_history WHERE child=?').run(link.root);
    }
  }

  async scopedPlugin(profile,method,params){
    const rows=pluginTargets(method,params);
    const groups=new Map();
    for(const row of rows){
      if(typeof row.threadId!=='string'||!row.threadId)throw Error(stale);
      if(!groups.has(row.threadId))groups.set(row.threadId,[]);
      groups.get(row.threadId).push(row);
    }
    // Use the same physical-thread locks as edits and handoffs. Do not
    // release any of an import's bindings before the worker commits.
    const ids=[...groups.keys()].sort();
    if(ids.some(id=>this.locks.has(id)))throw Error(busy);
    for(const id of ids)this.locks.add(id);
    try{
      for(const [id,items] of groups){
        const link=this.previous(id,true);
        if(this.successor(id)||link&&(link.pending||link.next!==profile.id))throw Error(stale);
        if(link)this.checkContributors(profile,link);
        if(items.some(row=>row.root!==undefined&&row.root!==(link?.root||id)))throw Error(stale);
      }
      if(method==='host/cagePlugins'&&params.id==='cage.supervisor'&&params.operation==='start'){
        const tid=params.input.threadId;
        const link=this.previous(tid);
        if(link)params={...params,prior:supervisorPrior(JSON.parse(link.history))};
        // Arm before forwarding so a lost RPC result cannot orphan a review.
        this.auto.supervise(link?.root||tid,tid,profile.id,!!params.input.budget);
      }
      return await this.call(profile,method,params);
    }finally{for(const id of ids)this.locks.delete(id)}
  }

  async dispatch(profile,{id,method,params={}},partial) {
    try {
      if(params.cageCarry!==undefined||params.cageSupervisor!==undefined||params.cageAutoStop!==undefined||params.confirmSupervisor!==undefined||
         method==='host/cagePlugins'&&params.id==='cage.supervisor'&&params.prior!==undefined)throw Error(stale);
      const pluginRequest=method==='host/cagePlugins'&&this.gatewayPlugins;
      if(pluginRequest&&this.profiles.get(profile.id)!==profile)throw Error(stale);
      if(method==='host/edit'){params={...params};delete params.editBinding}
      const tid=params.threadId;
      let result;
      if(typeof method!=='string')throw Error('Invalid RPC');
      if(method.startsWith('cage/') && !profile.shared)throw method==='cage/list'?profilesChanged():Error('该账号使用独立工作区。');
      if(pluginRequest&&params.id==='cage.redact'&&params.action==='configure'&&
          params.config&&Object.hasOwn(params.config,'protection')){
        if(this.handoffs.has(profile.id)||this.privacyChanges.has(profile.id))throw Error(busy);
        this.privacyChanges.add(profile.id);
        try{result=await this.call(profile,method,params)}
        finally{this.privacyChanges.delete(profile.id)}
      }
      else if(method==='cage/autoContinue')result=await this.auto.configure(profile,params);
      else if(method==='cage/list')result=params.searchKey?await this.sharedSearch(profile,params,partial):await this.list(profile,params,null,partial);
      else if(method==='cage/search/cancel')result=await this.cancelSearch(this.searches.get(JSON.stringify([profile.id,params.requestId])));
      else if(method==='cage/compose')result=await this.compose(profile,params);
      else if(method==='cage/read')result=await this.read(profile,params);
      else if(method==='cage/action')result=await this.action(profile,params);
      else if(method==='host/thread/extract'||method==='host/thread/retitle'){
        if(typeof tid!=='string'||!tid||params.prior!==undefined||this.profiles.get(profile.id)!==profile)throw Error(stale);
        const run=async()=>{
          const source=params.owner&&params.owner!==profile.id?this.source(profile,params.owner):profile;
          const {thread}=await this.call(source,'thread/read',{threadId:tid,includeTurns:false});
          if(thread.id!==tid||source!==profile&&!shareable(thread)||this.successor(tid))throw Error(stale);
          this.recoverFork(source,thread);
          const link=this.previous(tid,'head');
          const check=()=>{
            if(this.profiles.get(profile.id)!==profile||this.profiles.get(source.id)!==source||
               link&&(link.pending||link.next!==source.id))throw Error(stale);
            if(link)this.checkContributors(profile,link);
          };
          check();
          if(method==='host/thread/retitle'){
            if((thread.name||link?.title||null)!==params.expectedName)return {reason:'changed'};
            const {action,name,revision}=params;
            const reply=await this.call(source,method,{threadId:tid,action,name,revision,expectedName:thread.name||null});
            check();
            if(this.successor(tid))throw Error(stale);
            return reply;
          }
          let dispatched=false;
          try{
            const result=await withPrior(params,link?this.snapshot(link):[],p=>{
              dispatched=p.action==='create';
              return this.call(source,method,p);
            });
            check();
            if(params.action==='preview')return result;
            const copy=result.thread;
            if(!copy?.id||copy.id===tid||source!==profile&&!sharedDirectory(copy.cwd))throw Error(stale);
            return {thread:{id:copy.id,cwd:copy.cwd,cageOwner:source.id,cageRoot:copy.id}};
          }catch(error){
            if(dispatched&&!error.rejected)throw Error(extractionUnknown);
            throw error;
          }
        };
        // A read-only suggestion must not block normal messages or a manual rename.
        result=method==='host/thread/retitle'&&params.action==='preview'?await run():await this.exclusive(tid,run);
      }
      else if(method==='cage/project'){
        if(!tid||!sharedDirectory(params.cwd))throw Error('请选择共享工作区中的项目。');
        result=await this.exclusive(tid,async()=>{
          const source=this.source(profile,params.owner);
          if(this.successor(tid)||this.previous(tid)?.pending)throw Error(stale);
          const {thread}=await this.call(source,'thread/read',{threadId:tid,includeTurns:false});
          if(thread.id!==tid||!shareable(thread)||thread.cwd!==params.previous)throw Error(stale);
          return this.call(source,'host/thread/project',{threadId:tid,cwd:params.cwd,previous:params.previous});
        });
      }
      else if(profile.shared&&(method==='host/cagePlugins'||legacyMethods.includes(method))){
        const coordinator=method==='host/cagePlugins'&&this.gatewayPlugins?.live.get(params.id)?.instance;
        if(coordinator?.gateway)result=await coordinator.rpc(params,profile.id);
        else{
          result=await this.scopedPlugin(profile,method,params);
          if(method==='host/cagePlugins'&&params.action==='catalog'&&this.gatewayPlugins){
            result.entries=result.entries.flatMap(entry=>{
              const service=this.gatewayPlugins.live.get(entry.id)?.instance;
              return service?.gateway?[service.snapshot(profile.id).entry].filter(Boolean):[entry];
            });
          }
        }
      }
      else if(method==='turn/start' && params.sharedConversation){
        const {sharedConversation:{owner,revision,digest},...turn}=params;
        if(!revision || !tid)throw Error(stale);
        // Serialize against local writes on the current native thread, even when the UI uses the root ID.
        result=await this.exclusive(revision,()=>this.startSharedTurn(profile,{
          root:tid,threadId:revision,owner,digest,turn
        }));
      }
      else if(writable.has(method) && tid && !(method==='host/queue' && params.action==='list')){
        result=await this.exclusive(tid,async()=>{
          if(method==='host/thread/import'&&this.previous(tid))throw Error('跨工作站交接历史分散在多个会话中，无法完整导入。');
          if(this.successor(tid))throw Error(stale);
          if(this.db.query('SELECT pending FROM links WHERE target=?').get(tid)?.pending)
            throw Error('发送结果待确认，请重新打开会话。');
          if(method==='turn/interrupt'&&params.turnId)this.auto.manualStop(profile,params);
          if(method==='host/edit'&&profile.shared){
            // Also handle tabs opened before the gateway learned about the fork.
            if(!this.previous(tid,true)){
              const {thread}=await this.call(profile,'thread/read',{threadId:tid,includeTurns:false});
              if(thread?.id!==tid)throw Error(stale);
              this.recoverFork(profile,thread);
            }
            const link=this.previous(tid,true);
            if(link){
              const thread=await this.idle(profile,tid);
              if(!shareable(thread))throw Error(stale);
              const result=await this.editShared(profile,params,link);
              this.auto.sent(link.root,tid,profile,{...params.settings,cwd:thread.cwd},result.turn);
              return result;
            }
          }
          if(method==='turn/start'){
            const thread=await this.idle(profile,tid);
            this.recoverFork(profile,thread);
            const {cageAutoContinue,...payload}=params;
            if(cageAutoContinue===true&&(!profile.shared||!shareable(thread)))throw Error(stale);
            const root=this.previous(tid,true)?.root||tid;
            const send=async current=>{
              const result=await this.startBoundTurn(profile,payload);
              if(profile.shared&&shareable(thread)&&(!current||current())){
                this.auto.sent(root,tid,profile,params,result.turn);
              }
              return result;
            };
            return cageAutoContinue===true?this.auto.enable(root,send):send();
          }
          if(method==='review/start')await this.idle(profile,tid);
          // Arm before the RPC: the native goal may start even if its reply
          // is lost. The scheduler checks the actual goal after lock release.
          if(method==='thread/goal/set'&&params.status==='active')this.auto.watchGoal(profile,tid,true);
          const result=await this.call(profile,method,params);
          if(method==='turn/interrupt'&&params.turnId||method==='thread/goal/clear'&&result?.cleared||
             method==='thread/goal/set'&&result?.goal?.status==='paused')
            this.auto.watchGoal(profile,tid,false);
          if(method==='thread/delete')this.clearHistory(tid);
          if(method==='thread/archive')this.auto.forget(this.previous(tid,true)?.root||tid);
          if(method==='host/edit'&&result?.turn?.id)this.auto.sent(tid,tid,profile,params.settings||{},result.turn);
          return result;
        });
      }else if(method==='thread/list'&&params.cageStationActivity===true&&profile.shared){
        result=await this.call(profile,method,{...params});
        for(const t of result.data){
          if(t.status?.type!=='active')continue;
          const link=this.db.query('SELECT root,title FROM links WHERE target=? AND next=?').get(t.id,profile.id);
          if(link){t.cageRoot=link.root;t.name=t.name||link.title;}
        }
      }else result=await this.call(profile,method,params);
      if(pluginRequest&&this.profiles.get(profile.id)!==profile)throw Error(stale);
      return {type:'rpc/result',id,result};
    }catch(e){return rpcErrorPayload(id,e);}
  }
}
