import {encode,dimensions} from './memory-encoder.js';
import {rank,identifiers} from './memory-ranking.js';

import {Database} from 'bun:sqlite';
import {mkdirSync,chmodSync} from 'node:fs';
import {join,normalize,isAbsolute} from 'node:path';

const sensitive=/密码|口令|私钥|密钥|令牌|password|passwd|secret|token|api[ _-]?key|bearer\s|BEGIN .*PRIVATE KEY|(?:sk-|gh[pousr]_|github_pat_|AKIA)[\w-]{10,}|:\/\/[^/\s]+:[^/\s]+@|[a-zA-Z0-9/+_=-]{40,}/i;
export function validate(text){
  if(typeof text!=='string'||!text.trim()||text.length>600)throw Error('记忆内容需为 1–600 字。');
  if(sensitive.test(text))throw Error('内容可能含敏感信息，未保存。');
  return text.trim();
}
const model='multilingual-e5-small:761b726d:query128:v1';
function vector(bytes){
  if(bytes?.byteLength===dimensions*4)return bytes.byteOffset%4===0?new Float32Array(bytes.buffer,bytes.byteOffset,dimensions):new Float32Array(Uint8Array.from(bytes).buffer);
}

const fields=`n.id,n.scope,n.text,n.version,
  (n.id IN (SELECT note FROM pins) OR n.id IN (SELECT note FROM rules WHERE note IS NOT NULL)) AS pinned`;
const visible=`n.enabled=1 AND (SELECT enabled FROM settings WHERE id=1)=1 AND
  (n.scope='global' OR (n.scope='project' AND n.target=?) OR (n.scope='session' AND n.target=?))`;

export class LocalMemory {
  constructor(home,embed=encode,openTimeout=3000){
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
  }
  change(p){
    const db=this.db;
    const apply=db.transaction(()=>{
      const {action,id,version}=p;
      const add=({scope,target='',text,enabled=true,pinned=false})=>{
        if(scope==='global')target='';
        else if(scope==='project'&&typeof target==='string'&&isAbsolute(target))target=normalize(target);
        else if(scope!=='session'||typeof target!=='string'||!target.trim())throw Error('请先选择项目或会话。');
        if(target.length>1024||typeof enabled!=='boolean')throw Error('无效的记忆数据。');
        const result=db.query('INSERT OR IGNORE INTO notes(scope,target,text,enabled) VALUES(?,?,?,?)').run(scope,target,validate(text),Number(enabled));
        if(result.changes&&pinned===true)db.query('INSERT INTO pins VALUES(?)').run(result.lastInsertRowid);
      };
      if(action==='add'&&p.topic){
        const {scope,target,topic,observed}=p;
        const key=[scope,target,topic];
        const previous=db.query('SELECT * FROM rules WHERE scope=? AND target=? AND topic=?').get(...key);
        // A null note marks a user override. No deleted text is kept.
        if(!previous||(previous.note&&previous.observed<=observed)){
          const text=validate(p.text);
          if(previous){
            db.query('UPDATE OR IGNORE notes SET text=?,version=version+1 WHERE id=? AND text<>? AND enabled=1')
              .run(text,previous.note,text);
            db.query('UPDATE rules SET observed=? WHERE scope=? AND target=? AND topic=?').run(observed,...key);
          }else if(db.query('SELECT COUNT(*) n FROM rules WHERE note IS NOT NULL').get().n<64){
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
        const result=action==='delete'?db.query('DELETE FROM notes WHERE id=? AND version=?').run(id,version):
          db.query('UPDATE notes SET text=?,enabled=?,version=version+1 WHERE id=? AND version=?')
            .run(validate(p.text),Number(p.enabled===true),id,version);
        if(!result.changes)throw Error('记忆已变化，请刷新后重试。');
        if(db.query("SELECT 1 FROM sqlite_master WHERE name='memory_candidates'").get()){
          db.query('INSERT OR IGNORE INTO memory_suppressions SELECT subject FROM memory_candidates WHERE note=?').run(id);
          db.query('DELETE FROM memory_candidates WHERE subject IN (SELECT subject FROM memory_candidates WHERE note=?)').run(id);
        }
        const wasAuto=db.query('UPDATE rules SET note=NULL WHERE note=?').run(id).changes;
        if(action==='delete'||p.pinned===false)db.query('DELETE FROM pins WHERE note=?').run(id);
        else if(p.pinned===true||wasAuto)db.query('INSERT OR IGNORE INTO pins VALUES(?)').run(id);
      }else if(action!=='list')throw Error('无效操作。');
      const items=db.query(`SELECT n.*,r.topic AS automatic,(p.note IS NOT NULL OR r.note IS NOT NULL) AS pinned
        FROM notes n LEFT JOIN rules r ON r.note=n.id LEFT JOIN pins p ON p.note=n.id ORDER BY n.id DESC`).all();
      if(Buffer.byteLength(JSON.stringify(items))>240000)throw Error('记忆库已达 240 KB，请先清理旧条目。');
      if(items.length>1000)throw Error('最多保存 1000 条记忆。');
      return {enabled:!!db.query('SELECT enabled FROM settings').get().enabled,
        items:items.map(r=>({...r,enabled:!!r.enabled,pinned:!!r.pinned}))};
    });
    // Readers can still see the last commit while another worker holds RESERVED.
    return p.action==='list'?apply.deferred():apply.immediate();
  }
  // Keep first handoffs associated with their logical conversation during
  // transient writer contention. Retry only this binding, never the turn.
  pendingRoots=new Map();
  root(threadId,cageMemoryRoot){
    const db=this.db;
    const stored=db.query('SELECT root FROM roots WHERE thread=?').get(threadId)?.root;
    const explicit=typeof cageMemoryRoot==='string'&&cageMemoryRoot;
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
    db.exec('PRAGMA busy_timeout='+Math.min(before,20));
    try{return fn()}finally{db.exec('PRAGMA busy_timeout='+before)}
  }
  scope({cwd,threadId,search}){
    return [search||!cwd?null:normalize(cwd),search?null:threadId??null];
  }
  // Never read vector blobs on the fallback path. For oversized imported
  // databases, look for identifiers across the entire scope, even old rows.
  fallback(request){
    const args=this.scope(request),text=request.query;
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
        ORDER BY n.id DESC LIMIT 8`).all(...args,before);
      const matched=new Set(extra.map(r=>r.id));
      rows.push(...extra,...pinned.filter(r=>!matched.has(r.id)));
    }
    return rank(rows,text,null,true);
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
    const select=db.query(`SELECT ${fields},v.embedding FROM notes n
      LEFT JOIN note_vectors v ON v.note=n.id AND v.version=n.version AND v.model=?
      WHERE ${visible} ORDER BY n.id DESC`);
    // A committed revision tracks just the tables used for recall.
    // Keep only one scoped snapshot and never reuse uncommitted state.
    const read=()=>this.quick(()=>{
      const scopes=db.query(`SELECT (SELECT tick FROM note_clock WHERE id=1) AS version,
        EXISTS(SELECT 1 FROM notes WHERE enabled=1 AND scope='project') AS project,
        EXISTS(SELECT 1 FROM notes WHERE enabled=1 AND scope='session') AS session`).get();
      const key=JSON.stringify([scopes.project?args[0]:null,scopes.session?args[1]:null,scopes.version]);
      if(!db.inTransaction&&this.snapshot?.key===key)return this.snapshot.rows;
      this.snapshot=null;
      const rows=select.all(model,...args);
      for(const r of rows){
        r.vector=vector(r.embedding);
        r.embedding=null;
      }
      if(!db.inTransaction&&rows.length<=50000&&db.query('SELECT tick FROM note_clock WHERE id=1').get().tick===scopes.version)
        this.snapshot={key,rows};
      return rows;
    });
    let rows=read();
    if(!rows.length)return [];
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
        deliver(rank(rows,text,batch[0],!search));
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
          if(deliver)deliver(rank(rows,text,query,!search));
          this.saveVectors(missing,batch.slice(1),current);
          if(deliver)return [];
        }
      }
    }
    return rank(rows,text,query,!search);
  }
}
