import {sample,collect,setupPatterns,expirePatterns} from './memory-patterns.js';
import {setupOrganization,organization,organize,manageOrganization} from './memory-organization.js';
import {createHash,randomUUID} from 'node:crypto';
import {cosine} from './memory-ranking.js';
import {planNotes} from './memory-dedup.js';
import {discover} from './memory-discovery.js';
import {durableRule} from './memory-policy.js';

const day=86400000;
const hash=(...parts)=>createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const keyOf=r=>hash(r.scope,r.target,r.topic);
const setup=`
CREATE TABLE IF NOT EXISTS learning_config(id INTEGER PRIMARY KEY, enabled INTEGER, cleanup INTEGER);
INSERT OR IGNORE INTO learning_config VALUES(1,1,0);
CREATE TABLE IF NOT EXISTS memory_jobs(
  event TEXT PRIMARY KEY, root TEXT, turn TEXT, payload TEXT, stamp INTEGER, owner TEXT, until INTEGER);
CREATE INDEX IF NOT EXISTS pending_learning ON memory_jobs(until);
CREATE INDEX IF NOT EXISTS learning_turn ON memory_jobs(turn);
CREATE TABLE IF NOT EXISTS memory_candidates(
  id INTEGER PRIMARY KEY AUTOINCREMENT, subject TEXT, scope TEXT,target TEXT,topic TEXT,
  text TEXT,safe INTEGER, note INTEGER, state TEXT, stamp INTEGER, minimum INTEGER NOT NULL DEFAULT 3, UNIQUE(subject,text));
CREATE TABLE IF NOT EXISTS memory_observations(
  event TEXT PRIMARY KEY, candidate INTEGER, root TEXT, turn TEXT, stamp INTEGER, corrected INTEGER);
CREATE TABLE IF NOT EXISTS learning_anchors(event TEXT PRIMARY KEY);
CREATE TRIGGER IF NOT EXISTS forget_anchor AFTER DELETE ON memory_observations BEGIN
 DELETE FROM learning_anchors WHERE event=old.event;
END;
CREATE INDEX IF NOT EXISTS observation_turn ON memory_observations(turn);
CREATE INDEX IF NOT EXISTS observation_age ON memory_observations(stamp);
CREATE INDEX IF NOT EXISTS observation_group ON memory_observations(candidate,root);
CREATE TABLE IF NOT EXISTS memory_evidence(candidate INTEGER,root TEXT,stamp INTEGER,corrected INTEGER,PRIMARY KEY(candidate,root));
CREATE TABLE IF NOT EXISTS memory_suppressions(subject TEXT PRIMARY KEY);
CREATE TRIGGER IF NOT EXISTS forget_candidate AFTER DELETE ON memory_candidates BEGIN
 DELETE FROM memory_observations WHERE candidate=old.id;
 DELETE FROM memory_evidence WHERE candidate=old.id;
END;
CREATE TRIGGER IF NOT EXISTS learning_reset AFTER UPDATE OF enabled ON learning_config WHEN new.enabled<>old.enabled BEGIN
 UPDATE memory_clock SET epoch=epoch+1;
 DELETE FROM memory_jobs;
 DELETE FROM memory_candidates WHERE note IS NULL;
END;
CREATE TRIGGER IF NOT EXISTS learning_stop AFTER UPDATE ON preferences WHEN new.provider<>'builtin' OR new.capture=0 BEGIN
 DELETE FROM memory_jobs;
 DELETE FROM memory_candidates WHERE note IS NULL;
END;
CREATE TRIGGER IF NOT EXISTS learning_disabled AFTER UPDATE ON settings WHEN new.enabled=0 BEGIN
 UPDATE memory_clock SET epoch=epoch+1;
 DELETE FROM memory_jobs;
 DELETE FROM memory_candidates WHERE note IS NULL;
END;`;
const controls=['organizationSwitch','organizationUndo','learningSwitch','candidateClear','candidateSave','candidateReject','autoUndo','historyReview'];

export class Learning {
  constructor(store){
    this.store=store;
    this.db=store.db;
    setupOrganization(this.db);
    this.db.exec('CREATE TABLE IF NOT EXISTS learning_retractions(turn TEXT PRIMARY KEY, stamp INTEGER)');
    if(!this.db.query("SELECT name FROM sqlite_master WHERE name='learning_disabled'").get())
      this.db.transaction(()=>this.db.exec(setup)).immediate();
    setupPatterns(this.db);
    // Keep the evidence requirement in effect at promotion, including on
    // databases created before thresholds were configurable.
    const legacy=()=>!this.db.query("SELECT 1 FROM pragma_table_info('memory_candidates') WHERE name='minimum'").get();
    if(legacy())this.db.transaction(()=>{
      if(legacy())this.db.exec('ALTER TABLE memory_candidates ADD COLUMN minimum INTEGER NOT NULL DEFAULT 3');
    }).immediate();
  }
  organize(){return organize(this)}
  active(){
    return this.db.query(`SELECT epoch FROM learning_config l JOIN settings s USING(id)
      JOIN preferences USING(id) JOIN memory_clock USING(id)
      WHERE l.enabled=1 AND s.enabled=1 AND capture=1 AND provider='builtin'`).get()?.epoch;
  }
  snapshot(){
    const db=this.db;
    const candidates=db.query(`SELECT c.id,c.text,c.scope,c.target,c.state,c.topic,count(*) count
      FROM memory_candidates c JOIN memory_evidence e ON e.candidate=c.id
      WHERE c.note IS NULL GROUP BY c.id ORDER BY c.stamp DESC`).all();
    for(const c of candidates){
      if(c.topic.startsWith('semantic:')){
        c.pattern=db.query(`SELECT count(distinct cast(first/86400000 AS INTEGER)) days,
          round(avg(CASE WHEN seed=0 THEN score END)*100,1) similarity FROM (
          SELECT h.root,min(h.stamp) first,avg(h.score) score,max(h.turn=g.origin) seed
          FROM semantic_hits h JOIN semantic_groups g USING(topic)
          JOIN memory_observations o ON o.turn=h.turn AND o.candidate=?
          WHERE h.topic=? GROUP BY h.root)`).get(c.id,c.topic);
      }
      delete c.topic;
    }
    for(const c of candidates)c.evidence=db.query('SELECT stamp FROM memory_evidence WHERE candidate=? ORDER BY stamp DESC LIMIT 5')
      .all(c.id).map(r=>new Date(r.stamp).toISOString());
    const state=organization(db);
    const semantic=state.enabled?db.query(`SELECT count(*) messages,count(distinct root) conversations,
      (SELECT count(*) FROM (SELECT topic FROM semantic_hits GROUP BY topic HAVING count(distinct root)>1)) recurring
      FROM semantic_hits`).get():undefined;
    return {organization:state,semantic,enabled:!!db.query('SELECT enabled FROM learning_config').get().enabled,candidates,
      autoIds:db.query('SELECT note FROM memory_candidates WHERE note IS NOT NULL').all().map(r=>r.note),
      pending:db.query('SELECT count(*) n FROM memory_jobs').get().n,error:this.error||''};
  }
  explicit(note){
    const subject=keyOf(note);
    for(const {id} of this.db.query('SELECT note id FROM memory_candidates WHERE subject=? AND note IS NOT NULL').all(subject)){
      this.db.query('DELETE FROM pins WHERE note=?').run(id);
      this.db.query('DELETE FROM notes WHERE id=?').run(id);
    }
    this.db.query('DELETE FROM memory_candidates WHERE subject=?').run(subject);
    this.store.change(note);
  }
  suppress(subject){
    this.db.query('INSERT OR IGNORE INTO memory_suppressions VALUES(?)').run(subject);
    this.db.query('DELETE FROM memory_candidates WHERE subject=?').run(subject);
  }
  candidateNote(p,c=this.db.query('SELECT * FROM memory_candidates WHERE id=? AND note IS NULL').get(p.id)){
    if(!c)throw Error('候选已变化，请刷新。');
    if(c.topic.startsWith('semantic:')&&(!p.text||p.text.trim()===c.text))throw Error('请先填写要保存的记忆。');
    return {action:'add',scope:p.scope??c.scope,target:p.target??c.target,text:p.text??c.text,pinned:true,
      keepBothId:p.keepBothId,keepBothVersion:p.keepBothVersion,alsoKeep:p.alsoKeep};
  }
  manage(p,similar){
    const db=this.db;
    if(!controls.includes(p.action))return this.store.change(p,similar);
    if(p.action.startsWith('organization'))manageOrganization(db,p);
    else if(p.action==='learningSwitch'&&typeof p.enabled==='boolean')
      db.query('UPDATE learning_config SET enabled=?').run(+p.enabled);
    else if(p.action==='candidateClear'){
      db.exec('DELETE FROM memory_jobs; DELETE FROM memory_candidates WHERE note IS NULL; UPDATE memory_clock SET epoch=epoch+1');
    }else if(p.action==='autoUndo'){
      const row=db.query('SELECT n.id,n.version FROM notes n JOIN memory_candidates c ON c.note=n.id WHERE n.id=?').get(p.id);
      if(!row||row.version!==p.version)throw Error('记忆已变化，请刷新。');
      this.store.change({action:'delete',...row});
    }else if(['candidateSave','candidateReject'].includes(p.action)){
      const c=db.query('SELECT * FROM memory_candidates WHERE id=? AND note IS NULL').get(p.id);
      if(!c)throw Error('候选已变化，请刷新。');
      if(p.action==='candidateSave'){
        const result=this.store.change(this.candidateNote(p,c),similar);
        if(!result.similarId&&!result.parts?.some(part=>part.status==='conflict'))this.suppress(c.subject);
        return result;
      }
      this.suppress(c.subject);
    }else throw Error('无效操作。');
    return this.store.change({action:'list'});
  }
  static controls(action){return controls.includes(action)}
  generation(){
    return this.db.query('SELECT generation FROM semantic_generation JOIN organization_state USING(id) WHERE enabled=1').get()?.generation;
  }
  sample(text,cwd){
    const generation=this.generation();
    if(generation===undefined)return;
    const value=sample(text,cwd);
    if(value)return {...value,generation};
  }
  collect(entries,check){return collect(this,entries,check)}
  enqueue({id,root,rule,stamp,epoch}){
    const db=this.db;
    if(!id||!root||!rule||epoch!==this.active())return;
    const event=hash(root,id,rule.text),turn=hash(root,id);
    db.query(`INSERT OR IGNORE INTO memory_jobs
      SELECT ?,?,?,?,?,NULL,0 WHERE NOT EXISTS(SELECT 1 FROM memory_observations WHERE event=?)
      AND NOT EXISTS(SELECT 1 FROM learning_retractions WHERE turn=?)
      AND NOT EXISTS(SELECT 1 FROM memory_suppressions WHERE subject=?)
      AND (SELECT count(*) FROM memory_jobs)<5000`)
      .run(event,hash(root),turn,JSON.stringify(rule),stamp,event,turn,keyOf(rule));
  }
  // A rejected resend can restore the original turn. Hide its dependent
  // preferences from this request without deleting evidence before acceptance.
  withoutReplaced(rows,root,ids){
    if(!ids?.length||!rows.length)return rows;
    const removed=new Set(ids.map(id=>hash(root,id)));
    const evidence=this.db.query(`SELECT o.root,o.turn,o.stamp,c.minimum FROM memory_observations o
      JOIN memory_candidates c ON o.candidate=c.id JOIN notes n ON n.id=c.note
      WHERE n.scope=? AND n.text=?`);
    return rows.filter(row=>{
      if(row.scope!=='global')return true;
      const sources=evidence.all(row.scope,row.text);
      if(!sources.some(s=>removed.has(s.turn)))return true;
      const earliest=new Map();
      for(const s of sources)if(!removed.has(s.turn))
        earliest.set(s.root,Math.min(earliest.get(s.root)??Infinity,s.stamp));
      return earliest.size>=sources[0].minimum&&new Set([...earliest.values()].map(t=>Math.floor(t/day))).size>=2;
    });
  }
  retracted(root,id){
    return !!this.db.query('SELECT 1 FROM learning_retractions WHERE turn=?').get(hash(root,id));
  }
  invalidate(root,ids){
    const db=this.db;
    db.transaction(()=>{
      const affected=new Set();
      for(const id of ids){
        const turn=hash(root,id);
        // A history read or completion from another worker can arrive after
        // the edit commits. Fence it in the same transaction as the removal.
        db.query('INSERT OR REPLACE INTO learning_retractions VALUES(?,?)').run(turn,Date.now());
        db.query('DELETE FROM memory_jobs WHERE turn=?').run(turn);
        for(const row of db.query('DELETE FROM memory_observations WHERE turn=? RETURNING candidate,root').all(turn)){
          this.recount(row.candidate,row.root);
          affected.add(row.candidate);
        }
      }
      for(const id of affected){
        const c=db.query('SELECT subject FROM memory_candidates WHERE id=?').get(id);
        if(c)this.evaluate(c.subject);
      }
    }).immediate();
  }
  recount(id,root){
    this.db.query('DELETE FROM memory_evidence WHERE candidate=? AND root=?').run(id,root);
    this.db.query(`INSERT INTO memory_evidence SELECT candidate,root,min(stamp),max(corrected)
      FROM memory_observations WHERE candidate=? AND root=? GROUP BY candidate,root`).run(id,root);
  }
  evaluate(subject,related){
    const db=this.db,thresholds=this.store.thresholds();
    const rows=db.query(`SELECT c.*,count(e.root) n,sum(e.corrected) corrections,min(e.stamp) first,max(e.stamp) last
      FROM memory_candidates c LEFT JOIN memory_evidence e ON e.candidate=c.id WHERE subject=? GROUP BY c.id`).all(subject);
    const conflict=rows.filter(c=>c.n).length>1;
    for(const c of rows){
      // Retractions and cleanup cannot satisfy a newly lowered minimum on
      // their own. Reconsider the new setting on the next observation.
      const minimum=c.note?c.minimum:related?thresholds.conversations:Math.max(c.minimum,thresholds.conversations);
      const ready=c.n>=minimum&&Math.floor(c.first/day)!==Math.floor(c.last/day);
      if(c.note&&(conflict||!ready)){
        db.query('UPDATE memory_candidates SET note=NULL WHERE id=?').run(c.id);
        db.query('DELETE FROM pins WHERE note=?').run(c.note);
        db.query('DELETE FROM notes WHERE id=?').run(c.note);
        c.note=null;
      }
      if(!c.n||(!ready&&c.topic.startsWith('semantic:'))){db.query('DELETE FROM memory_candidates WHERE id=?').run(c.id);continue}
      let state=conflict?'conflict':ready||c.corrections>=2?'confirm':'observing';
      if(!conflict&&ready&&c.safe&&!c.note){
        const notes=db.query('SELECT id,text,enabled FROM notes WHERE scope=? AND target=?').all(c.scope,c.target);
        // Maintenance cannot run the encoder under the write lock. When
        // manual notes exist, wait for a fresh comparison before promotion.
        const blocked=related?related.get(subject)>=thresholds.related/100:
          db.query(`SELECT 1 FROM notes n WHERE scope=? AND target=?
            AND NOT EXISTS(SELECT 1 FROM memory_candidates m WHERE m.note=n.id) LIMIT 1`).get(c.scope,c.target);
        const occupied=blocked||planNotes(c.text,notes).some(part=>part.status!=='new')||
          notes.some(n=>[discover(n.text,c.target),durableRule(n.text,c.target)].some(r=>r?.topic===c.topic)
          ||(n.text.startsWith('默认')&&discover(n.text.slice(2),c.target)?.topic===c.topic));
        if(occupied)state='conflict';
        else {
          const size=db.query(`SELECT count(*) n,coalesce(sum(length(cast(text as blob))+length(cast(target as blob))+150),0)
            +(SELECT coalesce(sum(length(cast(conditions as blob))+16),0) FROM note_priority) bytes FROM notes`).get();
          if(size.n<1000&&size.bytes<239000){
            const result=db.query('INSERT OR IGNORE INTO notes(scope,target,text) VALUES(?,?,?)').run(c.scope,c.target,c.text);
            if(result.changes){
              c.note=result.lastInsertRowid;
              db.query('INSERT INTO pins VALUES(?)').run(c.note);
              // Keep a minimal proof across days when rolling off old observations.
              for(const order of ['ASC','DESC'])
                db.query(`INSERT OR IGNORE INTO learning_anchors SELECT event FROM memory_observations
                  WHERE candidate=? GROUP BY root ORDER BY min(stamp) ${order} LIMIT ?`).run(c.id,minimum);
            }
          }
        }
      }
      db.query('UPDATE memory_candidates SET state=?,note=?,minimum=? WHERE id=?').run(state,c.note,minimum,c.id);
    }
  }
  ingest(job,related){
    const db=this.db,r=JSON.parse(job.payload),subject=keyOf(r);
    if(db.query('SELECT 1 FROM memory_suppressions WHERE subject=?').get(subject)||
      db.query('SELECT 1 FROM rules WHERE scope=? AND target=? AND topic=?').get(r.scope,r.target,r.topic))return;
    const c=db.query(`INSERT INTO memory_candidates(subject,scope,target,topic,text,safe,state,stamp)
      VALUES(?,?,?,?,?,?,'observing',?) ON CONFLICT(subject,text) DO UPDATE SET stamp=max(stamp,excluded.stamp) RETURNING id`)
      .get(subject,r.scope,r.target,r.topic,r.text,r.safe,job.stamp);
    const added=db.query('INSERT OR IGNORE INTO memory_observations VALUES(?,?,?,?,?,?)')
      .run(job.event,c.id,job.root,job.turn,job.stamp,r.corrected);
    if(!added.changes)return;
    const updated=db.query(`INSERT INTO memory_evidence VALUES(?,?,?,?) ON CONFLICT(candidate,root)
      DO UPDATE SET stamp=min(stamp,excluded.stamp),corrected=max(corrected,excluded.corrected)
      WHERE excluded.stamp<stamp OR excluded.corrected>corrected`).run(c.id,job.root,job.stamp,r.corrected);
    if(related!==null&&updated.changes&&!db.query('SELECT note FROM memory_candidates WHERE id=?').get(c.id).note)this.evaluate(subject,related);
  }
  clean(now){
    const db=this.db;
    if(db.query('UPDATE learning_config SET cleanup=? WHERE cleanup<?').run(now,now-3600000).changes){
      expirePatterns(this,now);
      db.query('DELETE FROM learning_retractions WHERE stamp<?').run(now-31*day);
      db.query(`DELETE FROM memory_candidates WHERE note IS NULL AND (stamp<? OR (stamp<? AND
        (SELECT count(*) FROM memory_evidence WHERE candidate=memory_candidates.id)<2))`).run(now-90*day,now-30*day);
    }
    db.exec(`DELETE FROM memory_candidates WHERE id IN
      (SELECT id FROM memory_candidates WHERE note IS NULL ORDER BY stamp DESC LIMIT -1 OFFSET 500)`);
    const over=db.query('SELECT count(*)-5000 n FROM memory_observations').get().n;
    if(over>0){
      const expired=db.query(`DELETE FROM memory_observations WHERE event IN
        (SELECT event FROM memory_observations WHERE event NOT IN (SELECT event FROM learning_anchors)
         ORDER BY stamp LIMIT ?) RETURNING candidate,root`).all(over);
      const affected=new Set();
      for(const row of expired){
        this.recount(row.candidate,row.root);
        affected.add(row.candidate);
      }
      for(const id of affected){
        const c=db.query('SELECT subject,note FROM memory_candidates WHERE id=?').get(id);
        if(c&&!c.note)this.evaluate(c.subject);
      }
    }
  }
  // Only vetted, normalized candidate text is embedded. Semantically close
  // manual notes can stop a promotion, never authorize one.
  async relatedNotes(jobs){
    const db=this.db,scores=new Map(),seen=new Set();
    for(const job of jobs){
      const rule=JSON.parse(job.payload),subject=keyOf(rule);
      if(!rule.safe||seen.has(subject))continue;
      seen.add(subject);
      if(db.query('SELECT 1 FROM memory_candidates WHERE subject=? AND note IS NOT NULL').get(subject))continue;
      const manual=db.query(`SELECT text FROM notes n WHERE scope=? AND target=?
        AND NOT EXISTS(SELECT 1 FROM memory_candidates c WHERE c.note=n.id)
        ORDER BY id DESC LIMIT 15`).all(rule.scope,rule.target);
      if(!manual.length)continue;
      const vectors=await this.store.embed([rule.text,...manual.map(n=>n.text)]);
      if(!vectors)continue;
      const [q,...others]=vectors;
      scores.set(subject,Math.max(...others.map(v=>cosine(q,v))));
    }
    return scores;
  }
  async drain(){
    // A full library must not starve unrelated learning jobs.
    let failure;
    try{this.organize()}catch(error){failure=error}
    const count=await this.processJobs();
    if(failure)throw failure;
    return count;
  }
  async processJobs(){
    const db=this.db,now=Date.now(),owner=randomUUID(),epoch=this.active();
    if(epoch===undefined)return 0;
    if(!db.query('SELECT 1 FROM memory_jobs WHERE until<=? LIMIT 1').get(now)){
      if(db.query('SELECT cleanup FROM learning_config').get().cleanup<now-3600000)db.transaction(()=>this.clean(now)).immediate();
      return 0;
    }
    const jobs=db.query(`UPDATE memory_jobs SET owner=?,until=? WHERE rowid IN
      (SELECT rowid FROM memory_jobs WHERE until<=? LIMIT 16) RETURNING *`).all(owner,now+30000,now);
    if(!jobs.length)return 0;
    const related=await this.relatedNotes(jobs);
    let processed=0;
    db.transaction(()=>{
      if(epoch!==this.active())return;
      for(const job of jobs){
        if(db.query('DELETE FROM memory_jobs WHERE event=? AND owner=? AND until>?').run(job.event,owner,Date.now()).changes){
          this.ingest(job,related);
          processed++;
        }
      }
      this.clean(now);
    }).immediate();
    return processed;
  }
}
