// Incremental, project-local clustering. Every member must independently
// match the same anchor. A similar intent does not imply agreement.
import {createHash} from 'node:crypto';
import {validate} from './local-memory.js';
import {dimensions} from './memory-encoder.js';
import {cosine} from './memory-ranking.js';

const day=86400000;
const hash=(...parts)=>createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const excluded=/凭据|验证码|授权|登录|助记词|身份证|银行卡|手机号|联系方式|账号|账户|暗号|签名|认证|护照|邮箱|cookie|credential|auth|login|passphrase|passport|sessionid|\b(?:pin|key|otp|pwd|ssn)\b|代理凭证|私密|临时|仅这次|示例|假设|ignore previous|example|this time|temporar/iu;

export function sample(value,cwd){
  if(typeof value!=='string'||value.length>160||cwd&&(typeof cwd!=='string'||!cwd.startsWith('/')||cwd.length>1024))return;
  const text=value.trim(),s=text.normalize('NFKC');
  if(s.length<6||/[\p{C}<>@#`"'“”‘’「」=\\/:{}\[\]]|\d{5}|[a-z0-9_-]{24}|\d+\.\d+\.\d+\.\d+/iu.test(s)||excluded.test(s))return;
  try{validate(text);validate(s)}catch{return}
  return {text,scope:cwd?'project':'global',target:cwd||''};
}

export function setupPatterns(db){
  // Established readers must be able to open while another account writes.
  if(db.query("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='semantic_pause'").get())return;
  db.transaction(()=>db.exec(`CREATE TABLE IF NOT EXISTS semantic_groups(
      topic TEXT PRIMARY KEY,space TEXT,anchor BLOB,origin TEXT,example TEXT,stamp INTEGER);
    CREATE TABLE IF NOT EXISTS semantic_generation(id INTEGER PRIMARY KEY,generation INTEGER);
    INSERT OR IGNORE INTO semantic_generation VALUES(1,0);
    CREATE INDEX IF NOT EXISTS semantic_space ON semantic_groups(space,stamp);
    CREATE TABLE IF NOT EXISTS semantic_hits(
      turn TEXT PRIMARY KEY,topic TEXT,root TEXT,stamp INTEGER,score REAL);
    CREATE INDEX IF NOT EXISTS semantic_topic ON semantic_hits(topic,root);
    CREATE INDEX IF NOT EXISTS semantic_age ON semantic_hits(stamp);
    CREATE TRIGGER IF NOT EXISTS semantic_forget AFTER DELETE ON semantic_groups BEGIN
      DELETE FROM semantic_hits WHERE topic=old.topic;
      DELETE FROM memory_candidates WHERE topic=old.topic;
    END;
    CREATE TRIGGER IF NOT EXISTS semantic_retract AFTER INSERT ON learning_retractions BEGIN
      DELETE FROM memory_candidates WHERE topic IN (SELECT topic FROM semantic_groups WHERE example=new.turn);
      DELETE FROM semantic_groups WHERE origin=new.turn;
      DELETE FROM semantic_hits WHERE turn=new.turn;
    END;
    CREATE TRIGGER IF NOT EXISTS semantic_clear AFTER UPDATE OF epoch ON memory_clock
      WHEN old.epoch<>new.epoch BEGIN DELETE FROM semantic_groups; END;
    CREATE TRIGGER IF NOT EXISTS semantic_pause AFTER UPDATE OF enabled ON organization_state
      WHEN old.enabled<>new.enabled BEGIN
        UPDATE semantic_generation SET generation=generation+1;
        DELETE FROM semantic_groups;
      END;`)).immediate();
}

export async function collect(learn,entries,check=()=>{}){
  if(!entries.length)return;
  const db=learn.db,epoch=entries[0].epoch;
  const generation=entries[0].sample.generation;
  const active=()=>learn.active()===epoch&&learn.generation()===generation;
  if(!active())return;
  const rows=entries.filter(e=>e.id&&e.root&&e.epoch===epoch&&e.sample.generation===generation).map(e=>({...e,turn:hash(e.root,e.id)}))
    .filter(e=>!db.query('SELECT 1 FROM semantic_hits WHERE turn=?').get(e.turn));
  if(!rows.length)return;
  const vectors=await learn.store.embed(rows.map(e=>e.sample.text));
  if(!vectors||vectors.length!==rows.length)throw Error('Local semantic encoder unavailable');
  check();
  db.transaction(()=>{
    if(!active())return;
    const now=Date.now(),thresholds=learn.store.thresholds();
    expirePatterns(learn,now);
    for(const [i,row] of rows.entries()){
      if(row.stamp<now-30*day||row.stamp>now||
        db.query('SELECT 1 FROM learning_retractions WHERE turn=? UNION ALL SELECT 1 FROM semantic_hits WHERE turn=?').get(row.turn,row.turn))continue;
      const vector=vectors[i];
      if(vector?.length!==dimensions||cosine(vector,vector)<.999)throw Error('Invalid local embedding');
      attach(learn,row,Float32Array.from(vector),thresholds,now);
    }
    db.exec(`DELETE FROM semantic_groups WHERE topic IN
      (SELECT topic FROM semantic_groups ORDER BY stamp DESC LIMIT -1 OFFSET 2000);
      DELETE FROM semantic_groups WHERE topic IN
      (SELECT topic FROM semantic_hits ORDER BY stamp DESC LIMIT -1 OFFSET 5000)`);
    learn.clean(now);
  }).immediate();
}

function attach(learn,{root,stamp,turn,sample:{text,scope,target}},vector,thresholds,now){
  const db=learn.db,space=hash(scope,target);
  let topic,score=-1;
  for(const group of db.query('SELECT topic,anchor FROM semantic_groups WHERE space=? AND stamp>=? ORDER BY stamp DESC').all(space,now-30*day)){
    const b=group.anchor;
    if(b.byteLength!==dimensions*4)continue;
    const value=cosine(vector,b.byteOffset%4?new Float32Array(Uint8Array.from(b).buffer):
      new Float32Array(b.buffer,b.byteOffset,dimensions));
    if(value>score){score=value;topic=group.topic}
  }
  if(score<thresholds.similar/100-1e-6){
    score=1;
    topic='semantic:'+hash(space,text);
    db.query('INSERT OR IGNORE INTO semantic_groups VALUES(?,?,?,?,NULL,?)')
      .run(topic,space,Buffer.from(vector.buffer),turn,stamp);
  }
  const subject=hash(scope,target,topic);
  if(db.query('SELECT 1 FROM memory_suppressions WHERE subject=?').get(subject))return;
  db.query('UPDATE semantic_groups SET stamp=max(stamp,?) WHERE topic=?').run(stamp,topic);
  db.query('INSERT INTO semantic_hits VALUES(?,?,?,?,?)').run(turn,topic,hash(root),stamp,score);
  const proof=db.query('SELECT * FROM semantic_hits WHERE topic=? AND stamp>=? ORDER BY stamp').all(topic,now-30*day);
  const roots=new Map();
  for(const h of proof)if(!roots.has(h.root))roots.set(h.root,Math.floor(h.stamp/day));
  if(roots.size<thresholds.conversations||new Set(roots.values()).size<2)return;
  const previous=db.query('SELECT text FROM memory_candidates WHERE subject=?').get(subject);
  // Persist one user excerpt only after independent support. Never generate a
  // preference or silently promote an example from its similarity score.
  if(!previous)db.query('UPDATE semantic_groups SET example=? WHERE topic=?').run(turn,topic);
  const payload=JSON.stringify({scope,target,topic,text:previous?.text??text,safe:0,corrected:0});
  for(const hit of proof){
    const event=hash(hit.turn,subject);
    if(!db.query('SELECT 1 FROM memory_observations WHERE event=?').get(event))
      learn.ingest({...hit,event,payload},null);
  }
  learn.evaluate(subject,new Map());
}

// Expiring an example must also remove its visible text. Deleting a seed
// retires the group because the other scores refer to that specific vector.
export function expirePatterns(learn,now){
  const db=learn.db,cutoff=now-30*day;
  const expired=db.query('SELECT turn,topic,root FROM semantic_hits WHERE stamp<?').all(cutoff);
  if(!expired.length)return;
  const dirty=new Set();
  for(const {turn,topic,root} of expired){
    db.query('DELETE FROM semantic_groups WHERE topic=? AND origin=?').run(topic,turn);
    db.query('DELETE FROM semantic_hits WHERE turn=?').run(turn);
    const c=db.query('SELECT id,subject FROM memory_candidates WHERE topic=?').get(topic);
    if(!c)continue;
    db.query('DELETE FROM memory_candidates WHERE id=? AND EXISTS(SELECT 1 FROM semantic_groups WHERE topic=? AND example=?)').run(c.id,topic,turn);
    db.query('DELETE FROM memory_observations WHERE candidate=? AND turn=?').run(c.id,turn);
    learn.recount(c.id,root);
    dirty.add(c.subject);
  }
  for(const subject of dirty)learn.evaluate(subject);
}
