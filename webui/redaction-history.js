import {Database} from 'bun:sqlite';
import {createHash} from 'node:crypto';
import {openSync,closeSync,constants,fchmodSync} from 'node:fs';
import {requireSafe} from './redaction-fields.js';

export const identifier=s=>typeof s==='string'&&/^[a-zA-Z0-9._-]{1,128}$/.test(s);
const pageSize=50;
const digest=s=>createHash('sha256').update(s).digest('hex');

// This is an audit of completed inspections, not a message or delivery log.
// Keep a strict projection: no payloads, credentials, terms or reversible tokens.
function encode(row){
  const {stage,at,ms,images,count,distinct,hits,sources,blocked,failed}=row;
  return JSON.stringify({stage,at,ms,images,count,distinct,hits,sources,blocked,failed});
}
export class RedactionHistory{
  constructor(path,route,principal){
    this.scope=digest(JSON.stringify([route,principal]));
    const fd=openSync(path,constants.O_CREAT|constants.O_RDWR|constants.O_NOFOLLOW,0o600);
    try{fchmodSync(fd,0o600)}finally{closeSync(fd)}
    const db=this.db=new Database(path,{readwrite:true,strict:true});
    try{
      db.exec(`PRAGMA busy_timeout=250;
        PRAGMA journal_mode=WAL;
        PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS checks(
          id INTEGER PRIMARY KEY, owner TEXT NOT NULL, thread TEXT NOT NULL,
          turn TEXT, client TEXT, queued TEXT, stats TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS by_account ON checks(owner,id);
        CREATE INDEX IF NOT EXISTS by_turn ON checks(owner,thread,turn,id);
        CREATE INDEX IF NOT EXISTS by_client ON checks(owner,thread,client,id) WHERE client IS NOT NULL;
        CREATE INDEX IF NOT EXISTS by_queue ON checks(owner,thread,queued,id) WHERE queued IS NOT NULL;`);
    }catch(error){db.close();throw error}
  }
  add(thread,row,client){
    requireSafe(identifier(thread)&&(!row.turn||identifier(row.turn)));
    const result=this.db.query('INSERT INTO checks(owner,thread,turn,client,stats) VALUES(?,?,?,?,?)')
      .run(this.scope,thread,row.turn??null,!row.blocked&&identifier(client)?digest(client):null,encode(row));
    return result.lastInsertRowid;
  }
  bind(id,thread,turn){
    requireSafe(identifier(turn));
    this.db.query('UPDATE checks SET turn=? WHERE id=? AND owner=? AND thread=? AND turn IS NULL')
      .run(turn,id,this.scope,thread);
  }
  queued(id,thread,key){
    if(!identifier(key))return;
    // Only an acknowledged edit supersedes the earlier queued input. The
    // native user item still carries the original submission's client ID.
    const scope=[this.scope,thread,digest(key)];
    this.db.transaction(()=>{
      this.db.query('UPDATE checks SET queued=? WHERE owner=? AND thread=? AND id=? AND queued IS NULL')
        .run(scope[2],this.scope,thread,id);
      // Auto-start may have already bound the original item. Move only
      // its association, keeping every inspection in the account log.
      const latest=this.db.query(`SELECT max(id) AS id,max(client) AS client,max(turn) AS turn
        FROM checks WHERE owner=? AND thread=? AND queued=?`).get(...scope);
      if(!latest.id)return;
      this.db.query(`UPDATE checks SET client=NULL,turn=NULL WHERE owner=? AND thread=? AND queued=?
        AND id<>? AND (client IS NOT NULL OR turn IS NOT NULL)`).run(...scope,latest.id);
      this.db.query('UPDATE checks SET client=?,turn=? WHERE id=?').run(latest.client,latest.turn,latest.id);
    }).immediate();
  }
  // Keep the latest receipt searchable even after binding. Looking only at
  // pending rows would attach a rejected prior attempt on every refresh.
  recover(thread,turn,client,queued){
    if(!identifier(thread)||!identifier(turn))return;
    const field=queued?'queued':'client',key=queued||client;
    if(!identifier(key))return;
    const hash=digest(key);
    const match=this.db.query(`SELECT id,turn FROM checks WHERE owner=? AND thread=? AND ${field}=? ORDER BY id DESC LIMIT 1`)
      .get(this.scope,thread,hash);
    if(!match||match.turn)return;
    this.db.query(`UPDATE checks SET turn=? WHERE id=? AND turn IS NULL AND ${field}=? AND NOT EXISTS (
      SELECT 1 FROM checks WHERE owner=? AND thread=? AND turn=? AND ${field}=?
    )`).run(turn,match.id,hash,this.scope,thread,turn,hash);
  }
  page({thread,turn,before=Number.MAX_SAFE_INTEGER}={}){
    requireSafe(Number.isSafeInteger(before)&&before>0);
    const filtered=turn!==undefined||thread!==undefined;
    if(filtered)requireSafe(identifier(thread)&&identifier(turn));
    const items=this.db.query(`SELECT id,turn,stats FROM checks WHERE owner=? AND id<?
      ${filtered?'AND thread=? AND turn=?':''} ORDER BY id DESC LIMIT ?`)
      .all(this.scope,before,...filtered?[thread,turn]:[],pageSize+1);
    const more=items.length>pageSize;
    if(more)items.pop();
    const rows=items.map(({id,turn,stats})=>({id,...turn?{turn}:{},...JSON.parse(stats)}));
    return {rows,next:more?rows.at(-1).id:null};
  }
  close(){this.db.close()}
}
