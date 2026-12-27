import {preferenceKey} from './memory-dedup.js';

// The undo log contains only replaced rows. Forget it when a result is
// edited or deleted, including by another workstation or an older client.
export function setupOrganization(db){
  if(db.query("SELECT 1 FROM sqlite_master WHERE name='organization_state'").get())return;
  db.transaction(()=>{
    db.exec(`CREATE TABLE IF NOT EXISTS organization_state(
      id INTEGER PRIMARY KEY, enabled INTEGER DEFAULT 0, dirty INTEGER DEFAULT 1,
      serial INTEGER DEFAULT 0, conflicts INTEGER DEFAULT 0, backup TEXT);
      INSERT OR IGNORE INTO organization_state(id) VALUES(1);
      CREATE TABLE IF NOT EXISTS organization_results(note INTEGER PRIMARY KEY,created INTEGER);
      CREATE TRIGGER IF NOT EXISTS organization_insert AFTER INSERT ON notes BEGIN
        UPDATE organization_state SET dirty=1 WHERE dirty=0;
      END;`);
    for(const op of ['UPDATE','DELETE'])db.exec(`CREATE TRIGGER IF NOT EXISTS organization_${op} AFTER ${op} ON notes BEGIN
      UPDATE organization_state SET dirty=1,backup=CASE WHEN old.id IN (SELECT note FROM organization_results)
        THEN NULL ELSE backup END;
      DELETE FROM organization_results WHERE note=old.id;
    END;`);
  }).immediate();
}
export function organization(db){
  const {enabled,undoId,conflicts}=db.query(`SELECT enabled, CASE WHEN backup IS NULL THEN 0 ELSE serial END undoId,
    conflicts FROM organization_state WHERE id=1`).get();
  return {enabled:!!enabled,undoId,conflicts};
}

const canonical={'detail:short':'回答保持简洁。','detail:long':'回答保持详细。','order:first':'回答先给结论。'};
function parse(text){
  const parts=text.split(/[，、。；;！!\r\n]+|,|\.\s+|并且|同时|并|以及|\band\b/i).map(s=>s.trim()).filter(Boolean);
  return parts.map(part=>{
    const qualified=/只|始终|一律|一直|尽量|一点|些|交流|沟通|\b(always|only|write)\b/i.test(part);
    const key=preferenceKey(part);
    if(!key)return;
    const [topic,value]=key.split(':');
    const phrase=qualified?undefined:topic==='language'?'默认用'+value+'回答。':canonical[key];
    return {topic:topic==='exclude'?'language':topic,key,phrase};
  });
}

function plan(items){
  const groups=new Map(),remove=[],add=[],retained=[];
  let conflicts=0;
  for(const row of items){
    const key=JSON.stringify([row.scope,row.target]);
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(row);
  }
  for(const rows of groups.values()){
    const topics=new Map(),blocked=new Set(),eligible=[];
    for(const row of rows){
      const parts=parse(row.text);
      const safe=row.enabled&&!row.automatic&&!row.learned&&!row.priorityWhen&&parts.length&&parts.every(p=>p?.phrase);
      if(safe)eligible.push({row,parts});
      for(const part of parts){
        if(!part)continue;
        if(!safe)blocked.add(part.key);
        if(!row.enabled)continue;
        if(!topics.has(part.topic))topics.set(part.topic,new Set());
        topics.get(part.topic).add(part.key);
      }
    }
    for(const keys of topics.values())if(keys.size>1){
      conflicts++;
      for(const key of keys)blocked.add(key);
    }
    // A skipped compound also protects its other clauses from duplication.
    let size;
    do{
      size=blocked.size;
      for(const {parts} of eligible)if(parts.some(p=>blocked.has(p.key)))
        for(const p of parts)blocked.add(p.key);
    }while(size!==blocked.size);
    const outputs=new Map(),inputs=[];
    for(const {row,parts} of eligible){
      if(parts.some(p=>blocked.has(p.key)))continue;
      inputs.push(row);
      for(const {phrase} of parts){
        const prior=outputs.get(phrase);
        outputs.set(phrase,{scope:row.scope,target:row.target,text:phrase,pinned:row.pinned||!!prior?.pinned});
      }
    }
    const dependencies=new Set();
    for(const row of inputs)if(outputs.get(row.text)?.pinned!==row.pinned)
      for(const part of parse(row.text))dependencies.add(part.phrase);
    for(const row of inputs){
      if(dependencies.has(row.text)&&outputs.get(row.text)?.pinned===row.pinned)retained.push(row.id);
      if(outputs.get(row.text)?.pinned===row.pinned)outputs.delete(row.text);
      else remove.push(row);
    }
    add.push(...outputs.values());
  }
  return {remove,add,retained,conflicts};
}

function erase(db,id){
  db.query('DELETE FROM pins WHERE note=?').run(id);
  db.query('DELETE FROM notes WHERE id=?').run(id);
}
function insert(db,{scope,target,text,pinned}){
  const id=db.query('INSERT INTO notes(scope,target,text) VALUES(?,?,?)').run(scope,target,text).lastInsertRowid;
  if(pinned)db.query('INSERT INTO pins VALUES(?)').run(id);
  return id;
}
export function organize(learn){
  const db=learn.db;
  const ready=()=>db.query('SELECT 1 FROM organization_state WHERE enabled AND dirty').get()&&learn.active()!==undefined;
  if(!ready())return;
  db.transaction(()=>{
    if(!ready())return;
    const learned=new Set(db.query('SELECT note FROM memory_candidates WHERE note IS NOT NULL').all().map(r=>r.note));
    const items=learn.store.change({action:'list'}).items;
    for(const row of items)row.learned=learned.has(row.id);
    const {remove,add,retained,conflicts}=plan(items);
    if(remove.length){
      db.exec('DELETE FROM organization_results');
      for(const row of remove)erase(db,row.id);
      const record=db.query('INSERT INTO organization_results VALUES(?,?)');
      for(const id of retained)record.run(id,0);
      for(const row of add)record.run(insert(db,row),1);
      learn.store.change({action:'list'}); // enforce count and byte limits before commit
      db.query('UPDATE organization_state SET serial=serial+1,backup=?').run(JSON.stringify(remove));
    }
    db.query('UPDATE organization_state SET dirty=0,conflicts=?').run(conflicts);
  }).immediate();
}
export function manageOrganization(db,p){
  if(p.action==='organizationSwitch'&&typeof p.enabled==='boolean'){
    db.query('UPDATE organization_state SET enabled=?').run(+p.enabled);
    return;
  }
  const row=db.query('SELECT backup FROM organization_state WHERE serial=?').get(p.id??null);
  if(p.action!=='organizationUndo'||!row?.backup||!Number.isSafeInteger(p.id))throw Error('整理记录已变化，请刷新。');
  for(const {note} of db.query('SELECT note FROM organization_results WHERE created=1').all())erase(db,note);
  for(const original of JSON.parse(row.backup))insert(db,original);
  db.exec('DELETE FROM organization_results; UPDATE organization_state SET backup=NULL,enabled=0,dirty=1,conflicts=0');
}
