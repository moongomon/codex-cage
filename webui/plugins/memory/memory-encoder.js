import {existsSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {join} from 'node:path';

const root=process.env.CAGE_MEMORY_MODEL_DIR??'/opt/cage-memory';
export const dimensions=384;
let worker,backoff=0;

// The local process reads ordered batches from a private pipe. No account
// environment, prompts on the command line, network client or disk logs.
function start(){
  const child=spawn('/usr/bin/python3',['-IS',join(import.meta.dir,'assets/memory-encoder.py'),root],{
    env:{OPENBLAS_NUM_THREADS:'1',TOKENIZERS_PARALLELISM:'false'},stdio:['pipe','pipe','ignore']
  });
  const pending=new Map();
  let idle,closed=false;
  function stop(){
    if(closed)return;
    closed=true;
    clearTimeout(idle);
    worker=null;
    if(pending.size)backoff=Date.now()+30000;
    for(const job of pending.values()){
      clearTimeout(job.timer);
      job.resolve(null);
    }
    if(pending.size)child.kill('SIGKILL');
    else child.stdin.end();
    pending.clear();
  }
  child.once('error',stop);
  child.stdin.on('error',stop);
  child.once('exit',stop);
  createInterface({input:child.stdout}).on('line',line=>{
    const key=pending.keys().next().value;
    const job=pending.get(key);
    if(!job)return stop();
    try{
      const rows=JSON.parse(line);
      if(!Array.isArray(rows)||rows.length!==job.count)return stop();
      const vectors=rows.map(s=>{
        const bytes=Buffer.from(s,'base64');
        if(bytes.length!==4*dimensions)throw Error();
        return new Float32Array(bytes.buffer,bytes.byteOffset,dimensions);
      });
      clearTimeout(job.timer);
      pending.delete(key);
      job.resolve(vectors);
      if(!pending.size)idle=setTimeout(stop,120000);
    }catch{stop()}
  });
  function request(texts,timeout){
    const key=JSON.stringify(texts);
    if(pending.has(key))return pending.get(key).promise;
    if(pending.size>=4)return null;
    clearTimeout(idle);
    const job=Promise.withResolvers();
    pending.set(key,{...job,count:texts.length,timer:setTimeout(stop,timeout)});
    child.stdin.write(key+'\n');
    return job.promise;
  }
  return {request,stop};
}

export function closeEncoder(){
  worker?.stop();
}

export function encode(texts,timeout=3000){
  if(!root||backoff>Date.now()||!existsSync(join(root,'model_quantized.onnx')))return null;
  worker??=start();
  return worker.request(texts,timeout);
}
