import {join} from 'node:path';
import {existsSync} from 'node:fs';
import {MemoryService,searchServer} from './memory-mcp.js';
import {BackgroundRecall} from './memory-background.js';
import {reviewHistory} from './memory-review.js';
import {activatePlugin} from '../../plugin-runtime.js';
import manifest from './ui/cage-memory.manifest.json' with {type:'json'};

import {memoryGrant as grant} from '../../bundled-grants.js';

export function memoryModule(ports){
  return {activate(host){
    const {hooks,operations,jobs,mcp}=manifest.contributes;
    if(![...grant.permissions].every(p=>manifest.permissions.includes(p)))throw Error('Missing memory grant');
    host.provideContext(ports.context);
    for(const type of hooks)if(type!=='context.provide')host.on(type,ports.events[type]);
    for(const op of operations)if(op.effect!=='job')host.operation(op.id,(args,call)=>ports.manage(op.id,args,call));
    for(const id of jobs)host.job(id,ports.jobs[id]);
    host.mcp(mcp.name,ports.mcp);
    return ports.close;
  }};
}

// Both the stdio process and workstation use the bundled module. Tool lists
// are advisory; each call still rechecks the live provider inside storage.
export function pluginMcp(home){
  const service=new MemoryService(home);
  const plugin=activatePlugin(manifest,grant,memoryModule(memoryPorts({memory:()=>service})),crypto.randomUUID());
  return plugin.invoke('mcp',manifest.contributes.mcp.name);
}

export function memoryPorts({memory,home,appRoot,request,exclude=()=>false,manage}){
  const recall=home&&new BackgroundRecall(home,join(appRoot,'plugins/memory/memory-worker.js'));
  const exists=()=>home&&existsSync(join(home,'.cage-memory','memory.sqlite'));
  let learner,busy=false,closed=false,service;
  const db=()=>service??=memory();
  function stop(){
    learner?.terminate();
    learner=null;
    busy=false;
    recall?.close();
  }
  function learning(){
    if(closed||!exists()||busy||recall.pending.size)return;
    try{
      if(db().learn.active()===undefined){
        if(learner){learner.terminate();learner=null}
        return;
      }
      if(!learner){
        const worker=learner=new Worker(join(appRoot,'plugins/memory/memory-learner-worker.js'));
        worker.unref();
        worker.onmessage=({data})=>{
          if(learner!==worker)return;
          busy=false;
          db().learn.error=typeof data==='string'?data:'';
          if(data===16)setTimeout(learning,25).unref();
        };
        worker.onerror=()=>{if(learner===worker){worker.terminate();learner=null;busy=false}};
      }
      busy=true;
      learner.postMessage({home});
    }catch{busy=false}
  }
  return {
    manage,stop,
    mcp:()=>searchServer(db(),manifest.contributes.mcp.tools),
    warm(){
      if(!exists()||recall.worker)return;
      try{
        const {config}=db().pluginSettings();
        if(config.mode==='builtin'&&config.settings.recall)void recall.run(null,null);
      }catch{/* Optional preheat. */}
    },
    context:async({params},call)=>{
      const {cageThreadRoot,cageReplacedTurns,...clean}=params;
      const out=await db().attach(params,recall);
      return call.signal.aborted?clean:out;
    },
    events:{
      'submission.resolved':({id,params,epoch})=>{
        if(db().prefs().epoch===epoch)db().submitted(id,params);
      },
      'turn.finished':async event=>{
        if(!service)return;
        await service.completed(event,()=>!closed);
        learning();
      },
      'history.invalidated':({threadId,ids})=>db().invalidate(threadId,ids)
    },
    jobs:{
      learning,
      'history-review':async({epoch,valid},call)=>{
        const check=()=>{
          if(call.signal.aborted||db().learn.active()!==epoch||valid&&!valid())throw Error('设置已变化，回顾已停止。');
        };
        check();
        await reviewHistory(db(),async(method,p)=>{
          check();
          const value=await request(method,p);
          check();
          return value;
        },exclude,check);
        check();
        learning();
      }
    },
    close(){
      closed=true;
      stop();
      service?.pending.clear();
      for(const job of service?.writing||[])job.cancelled=true;
    }
  };
}
