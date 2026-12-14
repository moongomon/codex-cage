import {existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';

export function saveState(file,data){
  mkdirSync(dirname(file),{recursive:true,mode:0o700});
  const tmp=file+'.'+crypto.randomUUID();
  try{
    writeFileSync(tmp,JSON.stringify(data),{flag:'wx',mode:0o600});
    renameSync(tmp,file);
  }catch(error){
    if(error.code!=='EEXIST')try{unlinkSync(tmp)}catch{}
    throw error;
  }
}

export function accountState(home,codexHome,worker){
  const legacy=join(home,'.config','codex-webui','daily.json');
  const dir=join(codexHome,'codex-cage');
  const daily=worker?join(dir,'daily.json'):legacy;
  // Old shared files contain no account ID. Never guess which worker should run them.
  if(worker && !existsSync(daily) && existsSync(legacy)){
    const jobs=JSON.parse(readFileSync(legacy,'utf8'));
    saveState(daily,jobs.map(job=>({...job,enabled:false,needsOwner:true})));
  }
  return {daily,queue:join(dir,'queue.json')};
}
