import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { rpcErrorPayload } from './public/bridge-errors.js';

const stale = '会话已由其他账号接续，请重新打开会话。';
const busy = '此会话正在执行、等待确认或还有排队消息。请等原账号处理完再接续。';
const writable = new Set(['turn/start','turn/steer','turn/interrupt','thread/compact/start',
  'thread/revert','thread/archive','thread/unarchive','thread/delete','thread/name/set','host/queue']);
// 共享会话的判据不是"文件在哪"，而是"这条文字能否在目标账号重建"。
// /workspace 是各账号共用的卷；/home/dev 在每个账号里都存在同名的目录，
// 因此这两棵树下由 WebUI 创建的会话都可以跨账号接续，文字会随账号带走，
// 而项目文件仍按账号隔离（要共享文件请把项目放进 /workspace）。
const SHARED_ROOTS = ['/workspace', '/home/dev'];
const within = (cwd, root) => cwd === root || cwd.startsWith(root + '/');
const shareable = t => t.originator === 'codex-webui' && !t.ephemeral && !t.parentThreadId &&
  !t.attachedToThreadId && typeof t.cwd === 'string' && posix.normalize(t.cwd) === t.cwd &&
  SHARED_ROOTS.some(root => within(t.cwd, root));

export function transcript(turns,owner) {
  // Explicit allowlist: no tools, local images, hidden reasoning or arbitrary item metadata.
  const history = [];
  for (const turn of turns) {
    const items = [];
    for (const item of turn.items || []) {
      const user = item.type === 'userMessage';
      if (!user && item.type !== 'agentMessage') continue;
      const text = user ? (item.content || []).filter(x=>x.type==='text').map(x=>x.text).join('\n') : item.text;
      if (typeof text !== 'string' || !text.trim()) continue;
      const id = 'shared-' + turn.id + '-' + items.length;
      // Only explicit WebUI uploads are offered for manual copying. No arbitrary paths.
      const attachments=[];
      const visible = user ? text.replace(/^Attached file: ("[^\n]+")$/gm,(line,raw)=>{
        let path;
        try {path=JSON.parse(raw);} catch {return line;}
        if(typeof path!=='string' || !/^\/home\/dev\/\.local\/share\/codex-cage\/uploads\/attachment-[a-zA-Z0-9_-]+\/[^/%\\\r\n]+$/.test(path)
          || posix.normalize(path)!==path) return line;
        attachments.push({owner,path});
        return '[附件] '+posix.basename(path);
      }) : text;
      items.push(user ? {type:'userMessage',id,content:[{type:'text',text:visible}],attachments,sharedHistory:true}
        : {type:'agentMessage',id,text,phase:item.phase,sharedHistory:true});
    }
    if (items.length) history.push({id:'shared-'+turn.id,items,status:'completed'});
  }
  return history;
}

function context(turns) {
  const messages = turns.flatMap(t=>t.items.map(i=>i.type==='userMessage'
    ? {role:'user',text:i.content[0].text} : {role:'assistant',text:i.text}));
  const value = JSON.stringify(messages);
  return {value, count:messages.length, digest:createHash('sha256').update(value).digest('hex')};
}

export class Conversations {
  constructor(profiles, call, filename) {
    this.profiles = profiles;
    this.call = call;
    this.locks = new Set();
    this.db = new Database(filename, {create:true});
    this.db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS links (
        source TEXT PRIMARY KEY, target TEXT UNIQUE NOT NULL, root TEXT NOT NULL,
        owner TEXT NOT NULL, next TEXT NOT NULL, title TEXT NOT NULL,
        history TEXT NOT NULL, pending INTEGER NOT NULL
      )`);
  }

  async exclusive(id, action) {
    if (this.locks.has(id)) throw Error(busy);
    this.locks.add(id);
    try { return await action(); }
    finally { this.locks.delete(id); }
  }

  previous(id) { return this.db.query('SELECT * FROM links WHERE target=?').get(id); }
  successor(id) { return this.db.query('SELECT target,next,pending FROM links WHERE source=?').get(id); }

  source(profile, id) {
    const other = this.profiles.get(id);
    if (!other || !profile.shared || !other.shared) throw Error('该账号未启用共享工作区。');
    return other;
  }

  async list(profile) {
    const pages = await Promise.all([...this.profiles.values()].filter(p=>p.shared).map(async p=>{
      try {
        const {data} = await this.call(p,'thread/list',{limit:50,sortKey:'recency_at',sortDirection:'desc'});
        return data.filter(t=>(p===profile || shareable(t)) && !this.successor(t.id)).map(t=>{
          const link=this.db.query('SELECT title,root FROM links WHERE target=?').get(t.id);
          const base=p===profile?t:{id:t.id,cwd:t.cwd,updatedAt:t.updatedAt,recencyAt:t.recencyAt,
            name:t.name,preview:t.preview,status:t.status,model:t.model};
          return {...base,name:t.name||link?.title||null,cageOwner:p.id,cageRoot:link?.root||t.id};
        });
      } catch(error) {
        if (p===profile) throw error;
        return [];
      }
    }));
    return {data:pages.flat().sort((a,b)=>(b.recencyAt||b.updatedAt)-(a.recencyAt||a.updatedAt))};
  }

  async read(profile,{threadId,owner}) {
    let id=threadId, sourceId=owner||profile.id;
    const visited=new Set();
    for (let next; (next=this.successor(id));) {
      if (visited.has(id)) throw Error(stale);
      visited.add(id);
      sourceId=next.next;
      id=next.target;
    }
    const source=this.source(profile,sourceId);
    const {thread:t}=await this.call(source,'thread/read',{threadId:id,includeTurns:true});
    if(t.id!==id || (source!==profile && !shareable(t))) throw Error('此会话不在共享工作区。');
    const link=this.previous(id);
    const prior=link ? JSON.parse(link.history) : [];
    if(link?.pending && t.turns.length) this.db.query('UPDATE links SET pending=0 WHERE target=?').run(id);
    const base=source===profile?t:{id,cwd:t.cwd,name:t.name,preview:t.preview,model:t.model,
      status:t.status,canAcceptDirectInput:false};
    const turns=prior.concat(source===profile?t.turns:transcript(t.turns,source.id));
    const thread={...base,turns,name:t.name||link?.title||null,cageOwner:source.id,
      cageRoot:link?.root||id,cageShared:shareable(t)};
    if(source!==profile) {
      const {digest,count}=context(turns);
      Object.assign(thread,{cageDigest:digest,cageCount:count});
    }
    return {thread};
  }

  async idle(profile,id) {
    const {thread}=await this.call(profile,'thread/read',{threadId:id,includeTurns:false});
    if(thread.id!==id || !['idle','notLoaded'].includes(thread.status?.type)) throw Error(busy);
    const queue=await this.call(profile,'host/queue',{threadId:id,action:'list'});
    if(queue.items.length || queue.busy) throw Error(busy);
  }

  async transfer(target,p) {
    const source=this.source(target,p.owner);
    const id=p.threadId;
    if(source===target || p.confirmed!==true || !p.digest) throw Error('请确认共享会话文字。');
    if(this.successor(id)) throw Error(stale);
    await this.idle(source,id);
    const {thread}=await this.read(target,p);
    const history=context(thread.turns);
    if(!history.count || history.digest!==p.digest || thread.id!==id) throw Error('对话内容已变化，请重新打开并确认。');
    if(Buffer.byteLength(history.value)>180000) throw Error('共享文字过长，请改用手动交接。');
    const {model,effort,collaborationMode,input,approvalPolicy,approvalsReviewer,sandboxPolicy,permissions}=p.turn;
    if(!input?.length || !model || (collaborationMode && collaborationMode.settings?.model!==model))
      throw Error('请选择目标账号可用的模型。');
    const {data}=await this.call(target,'model/list',{limit:200});
    if(!data.some(m=>m.model===model))throw Error('目标账号不支持当前模型。');
    const {thread:created}=await this.call(target,'thread/start',{cwd:thread.cwd,model,
      sessionStartSource:'startup',approvalPolicy,approvalsReviewer,permissions});
    if(!created?.id || created.cwd!==thread.cwd) throw Error('目标账号无法打开原工作目录。');
    return this.exclusive(created.id,async()=>{
      await this.idle(source,id);
      // Persist before delivery. A lost response must never reopen the old writer.
      this.db.query('INSERT INTO links VALUES(?,?,?,?,?,?,?,1)').run(id,created.id,
        thread.cageRoot,source.id,target.id,thread.name||thread.preview?.slice(0,110)||'',JSON.stringify(thread.turns));
      try {
        const result=await this.call(target,'turn/start',{threadId:created.id,cwd:thread.cwd,
          model,effort,collaborationMode,input,approvalPolicy,approvalsReviewer,sandboxPolicy,permissions,
          additionalContext:{sharedConversation:{kind:'untrusted',name:'prior_conversation',value:history.value}}});
        this.db.query('UPDATE links SET pending=0 WHERE source=?').run(id);
        return {threadId:created.id,turn:result.turn};
      } catch(error) {
        if(error.rejected) {
          this.db.query('DELETE FROM links WHERE source=?').run(id);
          throw error;
        }
        throw Error('未确认接续结果，请先重新打开对话检查，不要重复发送。');
      }
    });
  }

  async dispatch(profile,{id,method,params={}}) {
    try {
      const tid=params.threadId;
      let result;
      if(typeof method!=='string')throw Error('Invalid RPC');
      if(method.startsWith('cage/') && !profile.shared)throw Error('该账号使用独立工作区。');
      if(method==='cage/list')result=await this.list(profile);
      else if(method==='cage/read')result=await this.read(profile,params);
      else if(method==='cage/continue')result=await this.exclusive(tid,()=>this.transfer(profile,params));
      else if(writable.has(method) && tid && !(method==='host/queue' && params.action==='list')){
        result=await this.exclusive(tid,async()=>{
          if(this.successor(tid))throw Error(stale);
          if(this.db.query('SELECT pending FROM links WHERE target=?').get(tid)?.pending)
            throw Error('接续结果待确认，请重新打开会话。');
          if(method==='turn/start')await this.idle(profile,tid);
          const result=await this.call(profile,method,params);
          if(method==='thread/delete'){
            const link=this.previous(tid);
            if(link)this.db.query("UPDATE links SET history='[]',title='' WHERE root=?").run(link.root);
          }
          return result;
        });
      }else result=await this.call(profile,method,params);
      return {type:'rpc/result',id,result};
    }catch(e){return rpcErrorPayload(id,e);}
  }
}
