import {Database} from 'bun:sqlite';
import {mkdirSync,chmodSync} from 'node:fs';
import {join,normalize,isAbsolute} from 'node:path';

const sensitive=/密码|口令|私钥|密钥|令牌|password|passwd|secret|token|api[ _-]?key|bearer\s|BEGIN .*PRIVATE KEY|(?:sk-|gh[pousr]_|github_pat_|AKIA)[\w-]{10,}|:\/\/[^/\s]+:[^/\s]+@|[a-zA-Z0-9/+_=-]{40,}/i;
export function validate(text){
  if(typeof text!=='string'||!text.trim()||text.length>600)throw Error('记忆内容需为 1–600 字。');
  if(sensitive.test(text))throw Error('内容可能含敏感信息，未保存。');
  return text.trim();
}
function terms(text){
  const result=new Set(text.toLowerCase().match(/[a-z0-9_]{2,}/g)??[]);
  for(const m of text.matchAll(/(?=(\p{Script=Han}{2}))/gu))result.add(m[1]);
  return result;
}

export class LocalMemory {
  constructor(home){
    const dir=join(home,'.cage-memory');
    mkdirSync(dir,{recursive:true,mode:0o700});
    const file=join(dir,'memory.sqlite');
    const db=this.db=new Database(file);
    chmodSync(file,0o600);
    db.exec(`PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS notes(id INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT, target TEXT,
        text TEXT, enabled INTEGER DEFAULT 1, version INTEGER DEFAULT 1, UNIQUE(scope,target,text));
      CREATE TABLE IF NOT EXISTS rules(scope TEXT,target TEXT,topic TEXT,note INTEGER,observed INTEGER,
        PRIMARY KEY(scope,target,topic));
      CREATE TABLE IF NOT EXISTS pins(note INTEGER PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS roots(thread TEXT PRIMARY KEY, root TEXT);
      CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY, enabled INTEGER);
      INSERT OR IGNORE INTO settings VALUES(1,1)`);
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
  root(threadId,cageMemoryRoot){
    const db=this.db;
    if(typeof cageMemoryRoot==='string'&&cageMemoryRoot)
      db.query('INSERT OR REPLACE INTO roots VALUES(?,?)').run(threadId,cageMemoryRoot);
    return db.query('SELECT root FROM roots WHERE thread=?').get(threadId)?.root||threadId;
  }
  recall({threadId,cwd,query:text}){
    const db=this.db;
    if(!db.query('SELECT enabled FROM settings').get().enabled)return [];
    const rows=db.query(`SELECT scope,text,(id IN (SELECT note FROM pins) OR id IN (SELECT note FROM rules WHERE note IS NOT NULL)) AS pinned
      FROM notes WHERE enabled=1 AND
      (scope='global' OR (scope='project' AND target=?) OR (scope='session' AND target=?)) ORDER BY id DESC`)
      .all(cwd?normalize(cwd):'',threadId);
    if(!rows.length)return [];
    const query=terms(text);
    const score=r=>[...terms(r.text)].reduce((n,w)=>n+Number(query.has(w)),0);
    // Skip unrelated notes even when there is room in the context.
    const ranked=rows.map(r=>({...r,score:score(r)})).filter(r=>r.pinned||r.score>0)
      .sort((a,b)=>b.score-a.score||b.pinned-a.pinned);
    const selected=ranked.slice(0,8);
    return selected.map(({scope,text})=>({scope,text}));
  }
}
