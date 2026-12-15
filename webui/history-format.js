import {Database} from 'bun:sqlite';
import {Conversations} from './shared-conversations.js';

// Offline only. Process children before parents when expanding, the reverse
// when compacting. Any inconsistent record aborts the entire conversion.
export function convertHistory(path,mode){
  if(!['expand','compact'].includes(mode))throw Error('Expected expand or compact');
  const db=new Database(path,{readwrite:true,create:false});
  try{
    const reader=Object.create(Conversations.prototype);
    reader.db=db;
    return db.transaction(()=>{
      if(db.query('SELECT 1 FROM links WHERE pending<>0').get())throw Error('Unresolved delivery');
      const rows=db.query('SELECT target FROM links ORDER BY rowid '+(mode==='expand'?'DESC':'ASC')).all();
      let changed=0;
      for(const {target} of rows){
        const link=db.query('SELECT * FROM links WHERE target=?').get(target);
        const full=reader.expandHistory(link);
        const parent=mode==='compact'&&db.query('SELECT * FROM links WHERE target=? AND root=?').get(link.source,link.root);
        if(parent)parent.history=reader.expandHistory(parent);
        const encoded=mode==='compact'&&parent?.root===link.root
          ?reader.encodeHistory(parent,JSON.parse(full)):full;
        if(encoded===link.history)continue;
        db.query('UPDATE links SET history=? WHERE target=?').run(encoded,target);
        if(reader.previous(target).history!==full)throw Error('History mismatch');
        changed++;
      }
      return changed;
    }).immediate();
  }finally{db.close()}
}

if(import.meta.main){
  const [mode,path]=process.argv.slice(2);
  if(!path)throw Error('Usage: bun history-format.js compact|expand DATABASE');
  console.log(convertHistory(path,mode));
}
