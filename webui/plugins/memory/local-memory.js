import {encode,dimensions} from './memory-encoder.js';
import {preferenceKey,planNotes,comparable,nearest} from './memory-dedup.js';
import {rank,identifiers} from './memory-ranking.js';
import {defaultRecallLimits,validRecallLimits} from './ui/memory-limits.js';

import {Database} from 'bun:sqlite';
import {mkdirSync,chmodSync,readFileSync} from 'node:fs';
import {join,normalize,isAbsolute} from 'node:path';

// Only these fixed reasons may be sent to a plugin client. They never
// include note text, provider messages, database errors or local paths.
const problems={
  conditions:'请填写有效的项目绝对路径或关键词。',
  length:'记忆内容需为 1–600 字。',
  sensitive:'内容可能含敏感信息，未保存。',
  duplicate:'存在重复或不可用的记忆。',
  conflict:'修改内容与其他偏好冲突，原记忆未更改。',
  changed:'记忆已变化，请刷新后重试。',
  bytes:'记忆库已达 240 KB，请先清理旧条目。',
  count:'最多保存 1000 条记忆。'
};
export class MemoryInputError extends Error{
  constructor(kind){
    super(problems[kind]);
    this.kind=kind;
  }
}

const sensitive=/密码|口令|私钥|密钥|令牌|password|passwd|secret|token|api[ _-]?key|bearer\s|BEGIN .*PRIVATE KEY|(?:sk-|gh[pousr]_|github_pat_|AKIA)[\w-]{10,}|:\/\/[^/\s]+:[^/\s]+@/i;
// An absolute path can span several short components, including an option
// such as --socket=/run/… . Never strip or truncate a possible credential.
function opaqueValue(text){
  for(const [value] of text.matchAll(/[a-zA-Z0-9/+_=-]{40,}/g)){
    if(!/^(?:--[a-z][a-z0-9-]{0,23}=)?\/(?:etc|home|mnt|opt|run|srv|tmp|usr|var|workspace)\/(?:[a-z][a-z0-9_-]{0,23}\/)+[a-z][a-z0-9_-]{0,23}\/?$/.test(value))return true;
  }
  return false;
}
export function validate(text){
  if(typeof text!=='string'||!text.trim()||text.length>600)throw new MemoryInputError('length');
  if(sensitive.test(text)||opaqueValue(text))throw new MemoryInputError('sensitive');
  return text.trim();
}
// A condition grants priority only. It never selects a storage scope or
// opens a path. Persist canonical literals so readers need no filesystem I/O.
export function priorityConditions({priorityWhen:when,pinned}){
  if(when===undefined)return;
  const invalid=()=>{throw new MemoryInputError('conditions')};
  if(pinned||!when||typeof when!=='object'||Array.isArray(when)||
    Object.keys(when).some(k=>k!=='projects'&&k!=='keywords'))invalid();
  function values(input=[],project){
    if(!Array.isArray(input)||input.length>(project?8:16))invalid();
    const result=new Map();
    for(const entry of input){
      if(typeof entry!=='string'||!entry.trim()||entry.length>(project?1024:80)||/[\x00-\x1f\x7f]/.test(entry))invalid();
      let value=entry.trim();
      if(sensitive.test(value)||opaqueValue(value))throw new MemoryInputError('sensitive');
      if(project){
        if(!isAbsolute(value))invalid();
        value=normalize(value).replace(/\/$/,'');
        if(!value||value.trim()!==value)invalid();
        // Removing "/./" or "/../" may join otherwise short path components.
        if(sensitive.test(value)||opaqueValue(value))throw new MemoryInputError('sensitive');
      }
      const key=project?value:value.toLowerCase();
      if(!result.has(key))result.set(key,value);
    }
    return [...result.values()];
  }
  const projects=values(when.projects,true),keywords=values(when.keywords,false);
  if(!projects.length&&!keywords.length)invalid();
  return {projects,keywords};
}
function decodeConditions(row){
  const raw=row.conditions;
  delete row.conditions;
  if(raw!=null){
    try{row.priorityWhen=priorityConditions({priorityWhen:JSON.parse(raw)})}
    catch{/* A malformed condition cannot grant priority or break other notes. */}
  }
  return row;
}
function destination(scope,target=''){
  if(scope==='global')target='';
  else if(scope==='project'&&typeof target==='string'&&isAbsolute(target))target=normalize(target);
  else if(scope!=='session'||typeof target!=='string'||!target.trim())throw Error('请先选择项目或会话。');
  if(target.length>1024)throw Error('无效的记忆数据。');
  return target;
}
const model='multilingual-e5-small:761b726d:query128:v1';
function vector(bytes){
  if(bytes?.byteLength===dimensions*4)return bytes.byteOffset%4===0?new Float32Array(bytes.buffer,bytes.byteOffset,dimensions):new Float32Array(Uint8Array.from(bytes).buffer);
}

const conditions='(SELECT conditions FROM note_priority WHERE note=n.id) AS conditions';
const fields=`n.id,n.scope,n.text,n.version,${conditions},
  (n.id IN (SELECT note FROM pins) OR n.id IN (SELECT note FROM rules WHERE note IS NOT NULL)) AS pinned`;
const visible=`n.enabled=1 AND (SELECT enabled FROM settings WHERE id=1)=1 AND
  (n.scope='global' OR (n.scope='project' AND n.target=?) OR (n.scope='session' AND n.target=?))`;

export class LocalMemory {
  constructor(home,embed=encode,openTimeout=3000){
    if(process.env.CAGE_SHARED_HOME==='true'&&
      !readFileSync('/proc/self/mountinfo','utf8').split('\n').some(line=>line.split(' ')[4]===home))
      throw Error('共享家目录未挂载，已暂停记忆。');
    this.embed=embed;
    const dir=join(home,'.cage-memory');
    mkdirSync(dir,{recursive:true,mode:0o700});
    const file=join(dir,'memory.sqlite');
    const db=this.db=new Database(file);
    try{this.initialize(file,openTimeout)}
    catch(error){db.close();throw error}
  }
  initialize(file,openTimeout){
    const db=this.db;
    chmodSync(file,0o600);
    db.exec(`PRAGMA busy_timeout=${Number(openTimeout)}`);
    // Local workstations share one host. WAL keeps committed notes readable
    // while a background vector transaction is waiting for disk sync.
    if(db.query('PRAGMA journal_mode').get().journal_mode!=='wal')
      db.exec('PRAGMA journal_mode=WAL');
    db.exec(`PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS notes(id INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT, target TEXT,
        text TEXT, enabled INTEGER DEFAULT 1, version INTEGER DEFAULT 1, UNIQUE(scope,target,text));
      CREATE TABLE IF NOT EXISTS note_vectors(note INTEGER PRIMARY KEY,model TEXT,version INTEGER,embedding BLOB);
      CREATE TRIGGER IF NOT EXISTS invalidate_vector AFTER UPDATE ON notes
        BEGIN DELETE FROM note_vectors WHERE note=OLD.id; END;
      CREATE TRIGGER IF NOT EXISTS delete_vector AFTER DELETE ON notes
        BEGIN DELETE FROM note_vectors WHERE note=OLD.id; END;
      CREATE TABLE IF NOT EXISTS rules(scope TEXT,target TEXT,topic TEXT,note INTEGER,observed INTEGER,
        PRIMARY KEY(scope,target,topic));
      CREATE TABLE IF NOT EXISTS pins(note INTEGER PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS roots(thread TEXT PRIMARY KEY, root TEXT);
      CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY, enabled INTEGER);
      CREATE TABLE IF NOT EXISTS memory_thresholds(id INTEGER PRIMARY KEY, version INTEGER NOT NULL,
        recall REAL NOT NULL, similar REAL NOT NULL, conversations INTEGER NOT NULL, related REAL NOT NULL);
      CREATE TABLE IF NOT EXISTS memory_recall_limits(id INTEGER PRIMARY KEY,
        total INTEGER NOT NULL, priority INTEGER NOT NULL, conditional INTEGER NOT NULL, onDemand INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS live_rules ON rules(note) WHERE note IS NOT NULL`);
    // Learning writes are frequent but never invalidate a visible-note snapshot.
    if(!db.query("SELECT name FROM sqlite_master WHERE name='note_clock'").get()){
      db.transaction(()=>{
        db.exec('CREATE TABLE IF NOT EXISTS note_clock(id INTEGER PRIMARY KEY,tick INTEGER); INSERT OR IGNORE INTO note_clock VALUES(1,0)');
        for(const table of ['notes','settings','rules','pins','note_vectors']){
          for(const op of ['INSERT','UPDATE','DELETE'])
            db.exec(`CREATE TRIGGER IF NOT EXISTS tick_${table}_${op} AFTER ${op} ON ${table}
              BEGIN UPDATE note_clock SET tick=tick+1 WHERE id=1; END`);
        }
      }).immediate();
    }
    if(!db.query('SELECT 1 FROM settings WHERE id=1').get())
      db.exec('INSERT OR IGNORE INTO settings VALUES(1,1)');
    // Keep conditional notes out of pins. Old clients see them as on-demand.
    // A separate revision ignores vector fills during a background lookup.
    if(!db.query("SELECT 1 FROM sqlite_master WHERE name='note_priority'").get()){
      db.transaction(()=>{
        db.exec(`CREATE TABLE IF NOT EXISTS note_priority(note INTEGER PRIMARY KEY,conditions TEXT NOT NULL);
          INSERT OR IGNORE INTO note_clock VALUES(2,0);
          CREATE TRIGGER IF NOT EXISTS forget_priority AFTER DELETE ON notes BEGIN
            DELETE FROM note_priority WHERE note=old.id; END;
          CREATE TRIGGER IF NOT EXISTS unconditional_pin AFTER INSERT ON pins BEGIN
            DELETE FROM note_priority WHERE note=new.note; END;`);
        for(const table of ['pins','note_priority','rules'])for(const op of ['INSERT','UPDATE','DELETE'])
          db.exec(`CREATE TRIGGER IF NOT EXISTS priority_${table}_${op} AFTER ${op} ON ${table}
            BEGIN UPDATE note_clock SET tick=tick+1 WHERE id=2; END`);
      }).immediate();
    }
    if(!db.query('SELECT 1 FROM memory_thresholds WHERE id=1').get())
      db.exec('INSERT OR IGNORE INTO memory_thresholds VALUES(1,1,88.5,93.5,3,90)');
    if(!db.query('SELECT 1 FROM memory_recall_limits WHERE id=1').get()){
      const {total,priority,conditional,onDemand}=defaultRecallLimits;
      db.query('INSERT OR IGNORE INTO memory_recall_limits VALUES(1,?,?,?,?)').run(total,priority,conditional,onDemand);
    }
  }
  thresholds(){
    return this.db.query('SELECT version,recall,similar,conversations,related FROM memory_thresholds WHERE id=1').get();
  }
  recallLimits(){
    const limits=this.db.query('SELECT total,priority,conditional,onDemand FROM memory_recall_limits WHERE id=1').get();
    if(!validRecallLimits(limits))throw Error('无效的记忆阈值。');
    return limits;
  }
  // Semantic inference must never hold the SQLite writer lock. Use cached
  // vectors plus a bounded batch of missing notes, never a different scope.
  async similar({scope,target,text,exclude,enabled=true}){
    if(!enabled)return;
    target=destination(scope,target);
    text=validate(text);
    if(text.length<6)return;
    const rows=this.db.query(`SELECT n.id,n.version,n.enabled,n.text,v.embedding FROM notes n
      LEFT JOIN note_vectors v ON v.note=n.id AND v.version=n.version AND v.model=?
      WHERE n.scope=? AND n.target=? AND n.enabled=1 AND n.id<>? ORDER BY n.id DESC`)
      .all(model,scope,target,exclude??0);
    if(!rows.length)return;
    const queries=planNotes(text,rows).filter(part=>part.status==='new'&&part.text.length>=6);
    if(!queries.length)return;
    const missing=[];
    for(const q of queries){
      q.candidates=[];
      const known=preferenceKey(q.text);
      for(const r of rows){
        if(!comparable(q.text,r.text)||known&&preferenceKey(r.text))continue;
        if(r.vector===undefined){
          r.vector=vector(r.embedding)??null;
          if(!r.vector&&missing.length<32)missing.push(r);
        }
        if(r.vector||missing.includes(r))q.candidates.push(r);
      }
    }
    const checks=queries.filter(q=>q.candidates.length);
    if(!checks.length)return;
    let batch;
    try{batch=await this.embed([...checks,...missing].map(r=>r.text))}catch{return}
    if(batch?.length!==missing.length+checks.length)return;
    missing.forEach((r,i)=>{r.vector=batch[i+checks.length]});
    const matches=[];
    for(const [i,q] of checks.entries()){
      const match=nearest(batch[i],q.candidates);
      if(match)matches.push({...match,part:q.text});
    }
    return matches;
  }
  change(p,similar){
    const db=this.db;
    const apply=db.transaction(()=>{
      const {action,id,version}=p;
      const status={};
      // Recheck equivalence inside BEGIN IMMEDIATE, including notes saved by
      // another account while the encoder was working.
      const scoped=(scope,target,exclude=0)=>db.query(
        'SELECT id,text,version,enabled FROM notes WHERE scope=? AND target=? AND id<>? ORDER BY id DESC'
      ).all(scope,target,exclude);
      const manual=(scope,target,text,exclude=0)=>{
        const rows=scoped(scope,target,exclude);
        const parts=planNotes(text,rows);
        const fresh=parts.filter(part=>part.status==='new');
        // A disabled duplicate cannot stand in for part of a live preference.
        if(parts.length>1&&parts.some(part=>part.id&&rows.some(r=>r.id===part.id&&!r.enabled)))
          throw new MemoryInputError('duplicate');
        if(exclude){
          // An edit must not erase the original on a partial conflict.
          if(parts.some(part=>part.status==='conflict'))throw new MemoryInputError('conflict');
          if(!fresh.length)throw new MemoryInputError('duplicate');
        }
        if(fresh.length){
          const valid=({id,version})=>rows.some(r=>r.enabled&&r.id===id&&r.version===version);
          const approved=p.keepBothId===undefined?[]:[{id:p.keepBothId,version:p.keepBothVersion},...p.alsoKeep??[]];
          if(!approved.every(valid))throw new MemoryInputError('changed');
          // Another workstation can change the cutoff while encoding. Only
          // compare scores against the setting visible under the write lock.
          const cutoff=this.thresholds().similar/100;
          const candidates=(similar??[]).filter(m=>m.score>=cutoff&&valid(m)&&fresh.some(r=>r.text===m.part));
          if(candidates.some(m=>!approved.some(r=>r.id===m.id))){
            const [first,...rest]=new Set(candidates.map(m=>m.id));
            status.similarId=first;
            if(rest.length)status.additionalIds=rest;
            return [];
          }
        }
        if(parts.length===1&&parts[0].status==='duplicate')status.duplicateId=parts[0].id;
        else if(parts.length>1||!fresh.length)status.parts=parts;
        return fresh;
      };
      const setConditions=(id,when)=>db.query('INSERT OR REPLACE INTO note_priority VALUES(?,?)').run(id,JSON.stringify(when));
      const insert=(scope,target,part,enabled,pinned,when)=>{
        const result=db.query('INSERT OR IGNORE INTO notes(scope,target,text,enabled) VALUES(?,?,?,?)')
          .run(scope,target,validate(part.text),Number(enabled));
        if(!result.changes)return;
        if(pinned===true)db.query('INSERT INTO pins VALUES(?)').run(result.lastInsertRowid);
        if(when)setConditions(result.lastInsertRowid,when);
        part.id=result.lastInsertRowid;
        part.status='saved';
      };
      const add=({scope,target='',text,enabled=true,pinned=false,priorityWhen})=>{
        target=destination(scope,target);
        if(typeof enabled!=='boolean'||typeof pinned!=='boolean')throw Error('无效的记忆数据。');
        const when=priorityConditions({priorityWhen,pinned});
        text=validate(text);
        const parts=action==='add'&&enabled?manual(scope,target,text):[{text}];
        for(const part of parts)insert(scope,target,part,enabled,pinned,when);
      };
      if(action==='add'&&p.topic){
        const {scope,target,topic,observed}=p;
        const key=[scope,target,topic];
        const previous=db.query('SELECT * FROM rules WHERE scope=? AND target=? AND topic=?').get(...key);
        // A null note marks a user override. No deleted text is kept.
        if(!previous||(previous.note&&previous.observed<=observed)){
          const text=validate(p.text);
          const available=planNotes(text,scoped(scope,target,previous?.note))[0].status==='new';
          if(previous){
            if(available)db.query('UPDATE OR IGNORE notes SET text=?,version=version+1 WHERE id=? AND text<>? AND enabled=1')
              .run(text,previous.note,text);
            db.query('UPDATE rules SET observed=? WHERE scope=? AND target=? AND topic=?').run(observed,...key);
          }else if(available&&db.query('SELECT COUNT(*) n FROM rules WHERE note IS NOT NULL').get().n<64){
            const result=db.query('INSERT OR IGNORE INTO notes(scope,target,text) VALUES(?,?,?)').run(scope,target,text);
            if(result.changes)db.query('INSERT INTO rules VALUES(?,?,?,?,?)').run(...key,result.lastInsertRowid,observed);
          }
        }
      }else if(action==='add')add(p);
      else if(action==='import'){
        if(!Array.isArray(p.items)||p.items.length>1000)throw Error('请导入最多 1000 条记忆。');
        p.items.forEach(add);
      }else if(action==='switch'&&typeof p.enabled==='boolean'){
        db.query('UPDATE settings SET enabled=?').run(Number(p.enabled));
      }else if(action==='delete'||action==='edit'){
        let text,extra=[],row,when;
        if(action==='edit'){
          when=priorityConditions(p);
          text=validate(p.text);
          row=db.query('SELECT scope,target,text,enabled FROM notes WHERE id=? AND version=?').get(id,version);
          // Disabled edits skip semantic planning but still share the exact
          // uniqueness constraint. Check it under the same write lock.
          if(row&&p.enabled===false&&row.text!==text&&db.query(
            'SELECT 1 FROM notes WHERE scope=? AND target=? AND text=? AND id<>?'
          ).get(row.scope,row.target,text,id))throw new MemoryInputError('duplicate');
          if(row&&!row.enabled&&p.enabled===true&&row.text===text){
            // Resuming a legacy note should neither rewrite it nor activate a conflict.
            const parts=planNotes(text,scoped(row.scope,row.target,id));
            if(parts.some(part=>part.status==='conflict'))throw new MemoryInputError('conflict');
            if(parts.some(part=>part.status==='duplicate'&&part.id))throw new MemoryInputError('duplicate');
          }
          if(row&&p.enabled===true&&row.text!==text){
            const [first,...rest]=manual(row.scope,row.target,text,id);
            if(!first)return {...this.change({action:'list'}),...status};
            text=first.text;
            first.id=id;
            first.status='saved';
            extra=rest;
          }
        }
        const result=action==='delete'?db.query('DELETE FROM notes WHERE id=? AND version=?').run(id,version):
          db.query('UPDATE notes SET text=?,enabled=?,version=version+1 WHERE id=? AND version=?')
            .run(text,Number(p.enabled===true),id,version);
        if(!result.changes)throw new MemoryInputError('changed');
        if(db.query("SELECT 1 FROM sqlite_master WHERE name='memory_candidates'").get()){
          db.query('INSERT OR IGNORE INTO memory_suppressions SELECT subject FROM memory_candidates WHERE note=?').run(id);
          db.query('DELETE FROM memory_candidates WHERE subject IN (SELECT subject FROM memory_candidates WHERE note=?)').run(id);
        }
        const wasAuto=db.query('UPDATE rules SET note=NULL WHERE note=?').run(id).changes;
        if(action==='delete'||p.pinned===false||when)db.query('DELETE FROM pins WHERE note=?').run(id);
        else if(p.pinned===true||wasAuto)db.query('INSERT OR IGNORE INTO pins VALUES(?)').run(id);
        if(when)setConditions(id,when);
        else if(p.pinned===false)db.query('DELETE FROM note_priority WHERE note=?').run(id);
        if(extra.length){
          const pinned=!!db.query('SELECT 1 FROM pins WHERE note=?').get(id);
          const saved=db.query('SELECT conditions FROM note_priority WHERE note=?').get(id);
          const inherited=saved&&decodeConditions(saved).priorityWhen;
          for(const part of extra)insert(row.scope,row.target,part,true,pinned,inherited);
        }
      }else if(action!=='list')throw Error('无效操作。');
      // A repeated clause may reference a row created earlier in this transaction.
      for(const part of status.parts??[]){
        if(part.source){
          part.id=part.source.id;
          delete part.source;
        }
      }
      const items=db.query(`SELECT n.*,${conditions},r.topic AS automatic,(p.note IS NOT NULL OR r.note IS NOT NULL) AS pinned
        FROM notes n LEFT JOIN rules r ON r.note=n.id LEFT JOIN pins p ON p.note=n.id ORDER BY n.id DESC`).all().map(decodeConditions);
      if(Buffer.byteLength(JSON.stringify(items))>240000)throw new MemoryInputError('bytes');
      if(items.length>1000)throw new MemoryInputError('count');
      return {...status,enabled:!!db.query('SELECT enabled FROM settings').get().enabled,
        items:items.map(r=>({...r,enabled:!!r.enabled,pinned:!!r.pinned}))};
    });
    // Readers can still see the last commit while another worker holds RESERVED.
    return p.action==='list'?apply.deferred():apply.immediate();
  }
  // Keep first handoffs associated with their logical conversation during
  // transient writer contention. Retry only this binding, never the turn.
  pendingRoots=new Map();
  root(threadId,cageThreadRoot){
    const db=this.db;
    const stored=db.query('SELECT root FROM roots WHERE thread=?').get(threadId)?.root;
    const explicit=typeof cageThreadRoot==='string'&&cageThreadRoot;
    const pending=this.pendingRoots.get(threadId);
    const desired=explicit||pending?.root;
    if(!desired)return stored||threadId;
    if(stored===desired||(!explicit&&stored!==pending.stored)){
      this.pendingRoots.delete(threadId);
      return stored||threadId;
    }
    if(db.inTransaction&&!explicit)return desired;
    try{
      db.query('INSERT OR REPLACE INTO roots VALUES(?,?)').run(threadId,desired);
      this.pendingRoots.delete(threadId);
    }catch(error){
      if(error.code!=='SQLITE_BUSY')throw error;
      if(pending?.root!==desired){
        const entry={root:desired,stored};
        this.pendingRoots.set(threadId,entry);
        const retry=delay=>{
          if(this.pendingRoots.get(threadId)!==entry)return;
          try{this.quick(()=>this.root(threadId))}
          catch{this.pendingRoots.delete(threadId);return}
          if(this.pendingRoots.get(threadId)===entry)
            setTimeout(retry,delay,Math.min(5000,delay*2)).unref();
        };
        setTimeout(retry,25,50).unref();
      }
    }
    return desired;
  }
  // Only synchronous work may run here. Restore the caller's write budget
  // before yielding to inference, another request, or an exception handler.
  quick(fn){
    const db=this.db;
    const before=db.query('PRAGMA busy_timeout').get().timeout;
    if(before<=20)return fn();
    db.exec('PRAGMA busy_timeout=20');
    try{return fn()}finally{db.exec('PRAGMA busy_timeout='+before)}
  }
  scope({cwd,threadId,search}){
    return [search||!cwd?null:normalize(cwd),search?null:threadId??null];
  }
  // Never read vector blobs on the fallback path. For oversized imported
  // databases, look for identifiers across the entire scope, even old rows.
  fallback(request){
    const args=this.scope(request),text=request.query;
    const limits=request.search?undefined:this.recallLimits();
    if(limits?.total===0)return [];
    const rows=this.db.query(`SELECT ${fields} FROM notes n WHERE ${visible}
      ORDER BY n.id DESC LIMIT 1001`).all(...args);
    if(rows.length>1000){
      const terms=identifiers(text.toLowerCase());
      const ids=terms.filter(t=>/[0-9._:-]/.test(t));
      const keys=[...new Set(ids.length?ids:[text.trim().toLowerCase(),...terms,...(text.match(/\p{Script=Han}{2}/gu)??[])])].filter(Boolean).slice(0,4);
      const match=keys.map(()=> 'instr(lower(n.text),?)').join(' OR ')||'0';
      const before=rows.at(-1).id;
      const matches=this.db.query(`SELECT ${fields} FROM notes n WHERE ${visible}
        AND n.id<? AND (${match}) ORDER BY n.id DESC`).iterate(...args,before,...keys);
      const extra=[];
      // A substring such as SKU_98760 must not exhaust the candidate
      // budget for SKU_9876. Use the same identifier boundaries as rank().
      for(const r of matches){
        if(ids.length&&!identifiers(r.text.toLowerCase()).some(t=>keys.includes(t)))continue;
        extra.push(r);
        if(extra.length===1000)break;
      }
      const pinned=this.db.query(`SELECT ${fields} FROM notes n WHERE ${visible}
        AND n.id<? AND n.id IN (SELECT note FROM pins UNION SELECT note FROM rules WHERE note IS NOT NULL)
        ORDER BY n.id DESC LIMIT ?`).all(...args,before,limits?Math.min(limits.total,limits.priority):8);
      const conditional=this.db.query(`SELECT ${fields} FROM notes n WHERE ${visible}
        AND n.id<? AND n.id IN (SELECT note FROM note_priority) ORDER BY n.id DESC LIMIT 1000`).all(...args,before);
      const matched=new Set(extra.map(r=>r.id));
      rows.push(...extra,...[...pinned,...conditional].filter(r=>!matched.has(r.id)));
    }
    return rank(rows.map(decodeConditions),text,null,!request.search,undefined,args[0],request.priorityText,limits);
  }
  // A worker reply may have crossed an edit, deletion or switch. Validate
  // against the current scope in a single short SQLite snapshot.
  confirmed(request,items){
    const [project,session]=this.scope(request);
    const get=this.db.query(`SELECT 1 FROM notes n WHERE ${visible}
      AND n.scope=? AND n.target=? AND n.text=?`);
    return items.filter(({scope,text})=>get.get(project,session,scope,
      scope==='global'?'':scope==='project'?project:session,text));
  }
  saveVectors(notes,vectors,current){
    const db=this.db;
    try{
      this.quick(()=>db.transaction(()=>{
        if(!current()||!db.query('SELECT enabled FROM settings WHERE id=1').get().enabled)return;
        const save=db.query(`INSERT OR REPLACE INTO note_vectors(note,model,version,embedding)
          SELECT id,?,version,? FROM notes WHERE id=? AND version=? AND enabled=1 AND text=?`);
        notes.forEach(({id,version,text},i)=>{
          const v=vectors[i];
          save.run(model,new Uint8Array(v.buffer,v.byteOffset,v.byteLength),id,version,text);
        });
      }).immediate());
    }catch{/* Derived data can be regenerated on the next request. */}
  }
  async fill(notes,current){
    if(this.filling||!this.quick(current))return;
    this.filling=true;
    try{
      // Give an interactive burst priority. Cap the grace period so a
      // continuous stream cannot starve indexing indefinitely.
      const deadline=performance.now()+1000;
      while(performance.now()<deadline&&performance.now()-this.lastTurn<250)
        await Bun.sleep(50);
      // Let new queries enter the encoder between short batches.
      const vectors=[];
      for(let i=0;i<notes.length;i+=8){
        if(!this.quick(current))return;
        const batch=await this.embed(notes.slice(i,i+8).map(r=>r.text));
        if(!batch)return;
        vectors.push(...batch);
      }
      this.saveVectors(notes,vectors,current);
    }finally{this.filling=false}
  }
  async recall(request,current=()=>true,deliver){
    if(deliver)this.lastTurn=performance.now();
    const {query:text,search=false}=request,db=this.db;
    const args=this.scope(request);
    // Keep the two hot statements per connection. Learning and management
    // queries can otherwise evict them between turns. Rebind scope on every read.
    const select=this.visibleNotes??=db.prepare(`SELECT ${fields},v.embedding FROM notes n
      LEFT JOIN note_vectors v ON v.note=n.id AND v.version=n.version AND v.model=?
      WHERE ${visible} ORDER BY n.id DESC`);
    // A committed revision tracks just the tables used for recall.
    // Keep only one scoped snapshot and never reuse uncommitted state.
    const read=()=>this.quick(()=>{
      const scopes=(this.visibleScopes??=db.prepare(`SELECT (SELECT tick FROM note_clock WHERE id=1) AS version,
        EXISTS(SELECT 1 FROM notes WHERE enabled=1 AND scope='project') AS project,
        EXISTS(SELECT 1 FROM notes WHERE enabled=1 AND scope='session') AS session`)).get();
      const key=JSON.stringify([scopes.project?args[0]:null,scopes.session?args[1]:null,scopes.version]);
      if(!db.inTransaction&&this.snapshot?.key===key)return this.snapshot.rows;
      this.snapshot=null;
      const rows=select.all(model,...args);
      for(const r of rows){
        decodeConditions(r);
        r.vector=vector(r.embedding);
        r.embedding=null;
      }
      if(!db.inTransaction&&rows.length<=50000&&db.query('SELECT tick FROM note_clock WHERE id=1').get().tick===scopes.version)
        this.snapshot={key,rows};
      return rows;
    });
    let rows=read();
    if(!rows.length)return [];
    const ranked=query=>rank(rows,text,query,!search,this.quick(()=>this.thresholds().recall),args[0],request.priorityText,
      search?undefined:this.quick(()=>this.recallLimits()));
    if(search&&!text.trim())return rows.slice(0,8).map(({scope,text})=>({scope,text}));
    let query;
    if(text.trim().length>1&&!/^[\d.:_-]+$/.test(text.trim())){
      const missing=[];
      for(const r of rows)if(!r.vector&&missing.push(r)===32)break;
      const label=text.trim();
      const prompt=/^\p{Script=Han}{4,6}$/u.test(label)?label+'的注意事项':text;
      // Interactive turns can use already indexed notes immediately. Keep
      // small edits in the foreground so a new preference is visible now.
      const later=deliver&&missing.length>8&&rows.some(r=>r.vector);
      let batch;
      try{batch=await this.embed(later?[prompt]:[prompt,...missing.map(r=>r.text)])}catch{}
      if(!this.quick(current))return [];
      rows=read();
      if(later&&batch?.length===1){
        deliver(ranked(batch[0]));
        await this.fill(missing,current);
        return [];
      }
      if(batch?.length===missing.length+1){
        query=batch[0];
        if(missing.length){
          const fresh=new Map(missing.map((r,i)=>[r.id,{...r,vector:batch[i+1]}]));
          // Use computed vectors even when another writer owns SQLite.
          rows=rows.map(r=>{
            const hit=fresh.get(r.id);
            return hit&&hit.version===r.version&&hit.text===r.text?{...r,vector:hit.vector}:r;
          });
          if(deliver)deliver(ranked(query));
          this.saveVectors(missing,batch.slice(1),current);
          if(deliver)return [];
        }
      }
    }
    return ranked(query);
  }
}
