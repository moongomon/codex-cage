import {createHash, randomUUID} from 'node:crypto';
import {basename, join, resolve} from 'node:path';
import {closeSync, constants, fstatSync, fsyncSync, renameSync, rmdirSync, readdirSync, lstatSync, mkdirSync,
  openSync, readSync, realpathSync, unlinkSync, writeSync} from 'node:fs';
import {resolveLocalFile, LOCAL_FILE_MAX_BYTES} from './file-service.js';
import {imageContentType, LOCAL_IMAGE_MAX_BYTES} from './image-service.js';

function reject(code='PROTECTED_PATH'){
  throw Object.assign(new Error(code),{code});
}

// No user-provided path components in the store. A handoff retains the original turn.
function decoded(value){
  try{return decodeURIComponent(value)}catch{return value}
}
const activeParts=new Set();
function key(turn,input){
  const path=decoded(input);
  if(!/^[a-zA-Z0-9_-]{1,160}$/.test(turn||'') || !path || path.length>4096 ||
     !/^\/(?:mnt\/data|tmp|var\/tmp)\//.test(path) || resolve(path)!==path ||
     /[\x00-\x1f\x7f\\\u202a-\u202e\u2066-\u2069]/.test(path))reject();
  return createHash('sha256').update(JSON.stringify([turn,path])).digest('hex');
}

export class DeliveryArchive {
  constructor(codexHome,protectedPaths=[]){
    this.home=codexHome;
    this.protectedPaths=[codexHome,...protectedPaths];
    this.pending=new Map();
    this.recover();
  }
  recover(){
    try{
      const dir=join(realpathSync(this.home),'deliveries-v1');
      const meta=lstatSync(dir);
      if(!meta.isDirectory()||meta.uid!==process.getuid()||(meta.mode&0o077))return;
      for(const name of readdirSync(dir)){
        const match=/^([1-9][0-9]{0,8})-[a-f0-9-]{36}\.part$/.exec(name);
        const part=join(dir,name);
        if(!match||activeParts.has(part))continue;
        const pid=Number(match[1]);
        if(pid!==process.pid){
          try{process.kill(pid,0);continue}catch(e){if(e.code!=='ESRCH')continue}
        }
        try{
          if(!lstatSync(part).isDirectory())continue;
          try{unlinkSync(join(part,'file'))}catch(e){if(e.code!=='ENOENT')continue}
          rmdirSync(part);
        }catch{/* Another worker may already have removed it. */}
      }
    }catch{/* Unavailable stores must not prevent normal chat. */}
  }
  location(turn,path,create=false){
    const id=key(turn,path);
    const dir=join(realpathSync(this.home),'deliveries-v1');
    if(create){
      try{mkdirSync(dir,{mode:0o700})}catch(e){if(e.code!=='EEXIST')throw e}
    }
    const st=lstatSync(dir);
    if(!st.isDirectory()||st.uid!==process.getuid()||(st.mode&0o077))reject();
    return join(dir,id);
  }
  open(turn,path,image=false){
    let name,directory;
    try{
      name=this.location(turn,path);
      directory=lstatSync(name);
      if(image&&!imageContentType(decoded(path)))reject();
      if(!directory.isDirectory()||directory.uid!==process.getuid()||(directory.mode&0o077))reject();
      const fd=openSync(join(name,'file'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
      try{
        const st=fstatSync(fd);
        if(!st.isFile()||st.uid!==process.getuid()||st.nlink!==1)reject();
        if(st.size>(image?LOCAL_IMAGE_MAX_BYTES:LOCAL_FILE_MAX_BYTES))reject('EFBIG');
        return {fd,path:name,size:st.size,filename:basename(decoded(path)),
          contentType:image?imageContentType(decoded(path)):undefined};
      }catch(e){closeSync(fd);throw e}
    }catch(e){
      if(!directory&&e.code==='ENOENT')return null;
      throw e;
    }
  }
  async save(turn,path){
    const id=key(turn,path);
    if(this.pending.has(id))return this.pending.get(id);
    if(this.pending.size>=4)reject('EBUSY');
    const operation=this.copy(turn,path);
    this.pending.set(id,operation);
    try{return await operation}finally{this.pending.delete(id)}
  }
  async copy(turn,path){
    const existing=this.open(turn,path);
    if(existing){closeSync(existing.fd);return}
    if(decoded(path).split('/').some(part=>part.startsWith('.') ||
       /(?:^|[._-])(?:auth|passwords?|cookies?|credentials?|sessions?|tokens?|secrets?|login|private|key)(?:[._-]|$)|\.(?:p12|pfx|key|pem|kdbx|jks|sqlite3?|db)$/i.test(part)))reject();
    const source=resolveLocalFile(path,{allowedRoots:['/tmp','/var/tmp','/mnt/data'],
      artifact:{protectedPaths:this.protectedPaths}});
    let tmp,out;
    try{
      const before=fstatSync(source.fd,{bigint:true});
      if(source.path!==decoded(path)||Number(before.uid)!==process.getuid())reject();
      const dest=this.location(turn,path,true);
      const part=join(dest,'..',process.pid+'-'+randomUUID()+'.part');
      mkdirSync(part,{mode:0o700});
      tmp=part;
      activeParts.add(part);
      out=openSync(join(part,'file'),'wx',0o600);
      const buf=Buffer.allocUnsafe(Math.min(source.size,1024*1024));
      let tail='';
      for(let offset=0;offset<source.size;){
        const n=readSync(source.fd,buf,0,Math.min(buf.length,source.size-offset),offset);
        if(!n)reject('EIO');
        const text=tail+buf.toString('latin1',0,n);
        if(/-----BEGIN [A-Z ]*PRIVATE KEY-----|["']cookies["']\s*:\s*\[\s*\{|\b(?:cookie|set-cookie):\s*\S+=|\b(?:authorization:\s*bearer|sk-[a-z0-9_-]{20}|gh[pousr]_[a-z0-9]{20}|(?:password|(?:access|refresh|id)[_-]?token|api[_-]?key|client[_-]?secret)["']?\s*[:=]\s*["']?\S{6})/i.test(text))reject();
        tail=text.slice(-256);
        if(writeSync(out,buf,0,n)!==n)reject('EIO');
        offset+=n;
        await new Promise(done=>setImmediate(done));
      }
      const after=fstatSync(source.fd,{bigint:true});
      if(before.size!==BigInt(source.size)||after.ctimeNs!==before.ctimeNs||after.size!==before.size)reject('ESTALE');
      fsyncSync(out);
      // Atomic no-replace publication, including concurrent writers across processes.
      try{renameSync(tmp,dest);activeParts.delete(tmp);tmp=null}
      catch(e){if(!['ENOTEMPTY','EEXIST'].includes(e.code))throw e}
    }finally{
      closeSync(source.fd);
      if(out!==undefined)closeSync(out);
      if(tmp){
        activeParts.delete(tmp);
        if(out!==undefined)unlinkSync(join(tmp,'file'));
        rmdirSync(tmp);
      }
    }
    const saved=this.open(turn,path);
    if(!saved)reject('EIO');
    closeSync(saved.fd);
  }
}
