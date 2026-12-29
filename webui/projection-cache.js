import {createHash} from 'node:crypto';
import {statSync} from 'node:fs';
import {relative,resolve} from 'node:path';
import {resolveSafeRegularFile} from './server-security.js';

// An opaque validator for immutable-at-read-time rollout files. Never use
// list timestamps alone, and never expose paths or inode numbers to peers.
export function projectionRevision(root,thread,epoch){
  if(!thread?.path||!epoch||!['idle','notLoaded'].includes(thread.status?.type))return;
  try{
    const child=relative(root,resolve(thread.path));
    const file=child&&!child.startsWith('..')&&resolveSafeRegularFile(root,child);
    if(!file)return;
    const info=statSync(file,{bigint:true});
    if(!info.isFile()||!info.size)return;
    return createHash('sha256').update([epoch,thread.id,file,info.dev,info.ino,
      info.size,info.mtimeNs,info.ctimeNs].join('\0')).digest('hex');
  }catch{return}
}

// Retain only the allowlisted display projection. Every hit still requires
// a live worker read, current membership and the same writer. Never consulted
// by compose, delivery, explicit expansion or uncertain-write recovery.
export class ProjectionCache {
  entries=new Map();
  bytes=0;
  get(key,viewer,source){
    const entry=this.entries.get(key);
    if(!entry)return;
    this.entries.delete(key);
    if(entry.viewer!==viewer||entry.source!==source||performance.now()-entry.time>60000){
      this.bytes-=entry.bytes;
      return;
    }
    this.entries.set(key,entry);
    return JSON.parse(entry.data);
  }
  put(key,viewer,source,value){
    const data=JSON.stringify(value),bytes=Buffer.byteLength(data);
    if(bytes>8*1024*1024)return;
    this.bytes-=this.entries.get(key)?.bytes||0;
    this.entries.delete(key);
    while(this.entries.size>=16||this.bytes+bytes>32*1024*1024){
      const oldest=this.entries.keys().next().value;
      this.bytes-=this.entries.get(oldest).bytes;
      this.entries.delete(oldest);
    }
    this.entries.set(key,{viewer,source,data,bytes,time:performance.now()});
    this.bytes+=bytes;
  }
}
