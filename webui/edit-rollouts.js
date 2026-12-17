import {readFile,writeFile,rename,unlink,mkdir} from 'node:fs/promises';
import {renameSync} from 'node:fs';
import {Database} from 'bun:sqlite';
import {join,relative,dirname,basename} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {resolveSafeRegularFile} from './server-security.js';

const changed='会话已变化，未覆盖新记录。请重新打开核对。';
const signature=thread=>thread.turns.map(t=>[t.id,t.items.filter(i=>i.type==='userMessage').map(i=>i.content)]);

// Upgrade only a self-contained legacy recording. Preserve the serialized body
// (including numbers outside the JS safe range) and its original byte copy.
export function upgradeRecording(raw,id){
  const [head,...lines]=raw.trimEnd().split('\n');
  const first=JSON.parse(head);
  if(first.type!=='session_meta'||first.payload?.id!==id||first.payload.history_base||
    ![undefined,null,'legacy'].includes(first.payload.history_mode))throw Error(changed);
  first.payload.history_mode='paginated';
  first.ordinal=0;
  let turnId;
  return [JSON.stringify(first),...lines.map((line,index)=>{
    const row=JSON.parse(line);
    if(!line.startsWith('{')||row.type==='session_meta'||Object.hasOwn(row,'ordinal'))throw Error(changed);
    const p=row.payload;
    if(row.type==='event_msg'&&p.type==='task_started')turnId=p.turn_id;
    if(row.type==='event_msg'&&['user_message','agent_message'].includes(p.type)){
      const user=p.type==='user_message';
      const time=Date.parse(row.timestamp);
      if(!turnId||!Number.isFinite(time)||typeof p.message!=='string'||
         p.images?.length||p.local_images?.length)throw Error('旧版消息无法完整转换，已保留原会话。');
      const content=user?[{type:'text',text:p.message,text_elements:p.text_elements||[]}]:
        [{type:'Text',text:p.message}];
      row.payload={type:'item_completed',thread_id:id,turn_id:turnId,
        started_at_ms:time,completed_at_ms:time,
        item:{type:user?'UserMessage':'AgentMessage',id:crypto.randomUUID(),content}};
      line=JSON.stringify(row);
    }
    return '{"ordinal":'+(index+1)+','+line.slice(1);
  })].join('\n')+'\n';
}

export function editRollouts(request,root){
  const busy=new Set();
  async function recording(thread){
    const dir=root();
    const path=thread.path&&resolveSafeRegularFile(dir,relative(dir,thread.path));
    if(!path||path!==thread.path||!/^[a-f0-9-]{36}$/i.test(thread.id))throw Error(changed);
    const raw=new TextDecoder('utf-8',{fatal:true}).decode(await readFile(path));
    const head=JSON.parse(raw.split('\n',1)[0]);
    if(head.type!=='session_meta'||head.payload?.id!==thread.id)throw Error(changed);
    return {path,raw};
  }
  async function read(threadId){
    const {thread}=await request('thread/read',{threadId,includeTurns:true});
    if(thread.id!==threadId||!['idle','notLoaded','systemError'].includes(thread.status.type)||
       thread.turns.some(t=>t.status==='inProgress'))throw Error(changed);
    return thread;
  }
  // Unsubscribe alone leaves the native writer loaded. A native archive/restore
  // round trip releases it. Never replace an active or changed recording.
  async function replace(thread,contents,restore=false){
    const threadId=thread.id;
    const before=await recording(thread);
    if(thread.status.type!=='notLoaded'){
      await request('thread/archive',{threadId});
      await request('thread/unarchive',{threadId});
    }
    const current=await read(threadId);
    if(current.status.type!=='notLoaded'||!isDeepStrictEqual(signature(current),signature(thread)))throw Error(changed);
    const {path,raw}=await recording(current);
    if(before.raw!==raw)throw Error(changed);
    if(restore){
      // Native revert gives the retained prefix a new recording key. Its
      // cached byte offset does not index the restored file. Invalidate only
      // that cursor while unloaded; Codex rebuilds it on resume.
      const key=basename(path).split(threadId+'_')[1]?.replace(/[.]jsonl$/,'');
      if(!key||!/^[0-9a-f-]{36}$/i.test(key)||key===threadId)throw Error(changed);
      const db=new Database(join(dirname(root()),'thread_history_1.sqlite'),{create:false});
      try{
        db.exec('PRAGMA busy_timeout=2000');
        db.query('DELETE FROM thread_history_projection_state WHERE thread_id=?').run(key);
      }finally{db.close()}
    }
    const tmp=path+'.'+crypto.randomUUID()+'.tmp';
    await writeFile(tmp,contents,{flag:'wx',mode:0o600});
    try{
      if((await readFile(path,'utf8'))!==raw)throw Error(changed);
      if(restore)await rename(tmp,path);
      else{
        // The native reader chooses its projection from the state index even
        // when the recording header already specifies paginated history.
        const db=new Database(join(dirname(root()),'state_5.sqlite'),{create:false});
        try{
          db.transaction(()=>{
            const update=db.query("UPDATE threads SET history_mode='paginated' WHERE id=? AND rollout_path=? AND history_mode='legacy'");
            if(update.run(threadId,path).changes!==1)throw Error(changed);
            renameSync(tmp,path);
          })();
        }finally{db.close()}
      }
    }finally{await unlink(tmp).catch(()=>{})}
  }
  async function prepare(thread,turn){
    const threadId=thread.id;
    const queued=await request('thread/queue/list',{threadId,limit:1});
    if(queued.data.length)throw Error('请先处理原生待发队列。');
    const original=await recording(thread);
    let raw=original.raw;
    if(thread.historyMode==='legacy'){
      raw=upgradeRecording(raw,threadId);
      const turns=new Map(thread.turns.map(t=>[t.id,[]]));
      for(const line of raw.trimEnd().split('\n')){
        const {payload:p}=JSON.parse(line);
        if(p.type==='item_completed'&&p.item.type==='UserMessage')
          turns.get(p.turn_id)?.push(p.item.content);
      }
      const texts=content=>content.map(c=>{
        if(c.type!=='text')throw Error(changed);
        return c.text;
      });
      const normalize=rows=>rows.map(([id,messages])=>[id,messages.map(texts)]);
      if(!isDeepStrictEqual(normalize([...turns]),normalize(signature(thread))))throw Error(changed);
      const dir=join(dirname(root()),'codex-cage','edit-backups');
      await mkdir(dir,{recursive:true,mode:0o700});
      await writeFile(join(dir,threadId+'-'+crypto.randomUUID()+'.jsonl'),original.raw,{flag:'wx',mode:0o600});
      await replace(thread,raw);
      await request('thread/resume',{threadId,excludeTurns:true});
      const migrated=await read(threadId);
      if(migrated.historyMode!=='paginated'||!isDeepStrictEqual(signature(migrated),signature(thread)))throw Error(changed);
    }
    const expected=signature(thread),prefix=expected.slice(0,thread.turns.indexOf(turn));
    return {async restore(){
      const current=await read(threadId);
      if(isDeepStrictEqual(signature(current),expected))return;
      if(!isDeepStrictEqual(signature(current),prefix))throw Error(changed);
      await replace(current,raw,true);
      await request('thread/resume',{threadId,excludeTurns:true});
      if(!isDeepStrictEqual(signature(await read(threadId)),expected))throw Error(changed);
    }};
  }
  return {busy,prepare};
}

// Native revert retains earlier rollout files with the same thread ID. Only
// the current path belongs in lists, even when versions fall on different pages.
// The original filename has no suffix. It may be the sole match for a
// search, so even a page of distinct IDs needs the current recording index.
export function indexedPaths(rows,root){
  const paths=new Map();
  if(!root||!rows.length)return paths;
  let db;
  try{
    db=new Database(join(dirname(root),'state_5.sqlite'),{readonly:true,create:false});
    const lookup=db.query('SELECT rollout_path FROM threads WHERE id=?');
    db.transaction(()=>{
      for(const row of rows){
        const t=row.thread||row;
        if(!t.path||paths.has(t.id))continue;
        const path=lookup.get(t.id)?.rollout_path;
        if(path)paths.set(t.id,path);
      }
    })();
  }catch{
    // An unavailable index must not make a stale version authoritative.
    paths.clear();
  }finally{db?.close()}
  return paths;
}

export function matchingRows(rows,paths){
  const seen=new Set();
  return rows.filter(row=>{
    const t=row.thread||row;
    if(seen.has(t.id)||t.path&&paths.get(t.id)!==t.path)return false;
    seen.add(t.id);
    return true;
  });
}

export async function currentRows(rows,read,root){
  const paths=indexedPaths(rows,root);
  const missing=new Set();
  for(const row of rows){
    const t=row.thread||row;
    if(t.path&&!paths.has(t.id))missing.add(t.id);
  }
  // Limit fallback RPCs for older workers or sessions absent from SQLite.
  const ids=[...missing];
  for(let start=0;start<ids.length;start+=6){
    await Promise.all(ids.slice(start,start+6).map(async id=>{
      const {thread}=await read(id);
      if(thread?.id!==id||!thread.path)throw Error(changed);
      paths.set(id,thread.path);
    }));
  }
  const current=matchingRows(rows,paths);
  if(!root||!current.length)return current;
  // Read only the final reply marker. No per-session app-server calls or text.
  let db;
  try{
    db=new Database(join(dirname(root),'thread_history_1.sqlite'),{readonly:true,create:false});
    const latest=db.query(`SELECT turn_id AS id, completed_at AS at FROM thread_turns
      WHERE thread_id=? AND status='completed' AND final_agent_item_id IS NOT NULL
      ORDER BY rollout_ordinal DESC LIMIT 1`);
    db.transaction(()=>{
      for(const row of current){
        const thread=row.thread||row;
        thread.cageLastReply=latest.get(thread.id);
      }
    })();
  }catch{
    // Older or unavailable indexes still allow live completion notifications.
  }finally{db?.close()}
  return current;
}
