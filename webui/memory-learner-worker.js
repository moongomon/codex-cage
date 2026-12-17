import {existsSync,statfsSync} from 'node:fs';
import {join} from 'node:path';
import {availableParallelism,freemem,loadavg} from 'node:os';
import {MemoryService} from './memory-mcp.js';

let api,running=false;
self.onmessage=async({data:{home}})=>{
  if(running)return;
  running=true;
  try{
    const file=join(home,'.cage-memory','memory.sqlite');
    if(!existsSync(file))throw Error();
    const fs=statfsSync(file);
    if(fs.bavail*fs.bsize<32*1024**2||freemem()<96*1024**2||loadavg()[0]>2*availableParallelism())
      return postMessage('pressure');
    api??=new MemoryService(home);
    const n=await api.learn.drain();
    postMessage(n);
  }catch{postMessage('unavailable')}
  finally{running=false}
};
