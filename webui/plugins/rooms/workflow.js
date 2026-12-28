import {executionAccess} from './execution-access.js';
import {assignAvatars} from './identity.js';
import {randomUUID} from 'node:crypto';
import {requireRoom,fields,clean,configuration} from './validation.js';
import {preparationFailed,canRepairProject,canReviseTask,uncertain,lostTasks,limits,ancestors,ready,runs,joining,needsJoin,deliveries} from './graph.js';
export {requireRoom,fields,clean,team} from './validation.js';
export {runs} from './graph.js';

const settings=['executionAccess','members','tasks','mode','budget','parallelism'];
const idle=['paused','blocked','review','accepted','unknown'];
const first=r=>ready(r)[0]?.id??null;

export function createRoom(input,accounts,owner){
  fields(input,['title','goal','project',...settings]);
  const project=input.tasks!==undefined&&(input.project===undefined||input.project==='')?'':clean(input.project,1024);
  const config=configuration(input,accounts,owner,project);
  return {id:randomUUID(),title:clean(input.title,80),goal:clean(input.goal,8000),project,...config,
    status:'paused',stage:config.tasks[0]?.id??null,version:0,attempts:0,cycle:1,pending:[],history:[],results:{},base:null};
}
// Translate previously stored four-role records in memory. Keep all receipts,
// attempts, pinned commits and active leases until the next normal write.
export function upgrade(r){
  r.executionAccess=executionAccess(r.executionAccess);
  if(r.tasks!==undefined){requireRoom(assignAvatars(r.members));return r}
  const accounts=Object.values(r.members).map(m=>m.account);
  Object.assign(r,configuration(r,accounts,accounts[0],r.project));
  if(r.run&&!r.run.discussion)r.run.task=r.run.role;
  if(r.previous)r.prior={develop:r.previous};
  for(const e of r.history)if(e.token&&!e.discussion)e.task=e.role;
  return r;
}
export function configure(r,input,accounts,owner){
  fields(input,['id','version',...settings,'project']);
  requireRoom(input.id===r.id&&input.version===r.version,'plugin_stale');
  requireRoom(idle.includes(r.status)&&!r.run&&r.history.length<160,'plugin_busy');
  requireRoom(Array.isArray(input.tasks));
  let project=r.project;
  if(Object.hasOwn(input,'project')){
    requireRoom(canRepairProject(r));
    project=input.project===''?'':clean(input.project,1024);
  }
  const config=configuration({executionAccess:executionAccess(r.executionAccess),...input},accounts,owner,project);
  requireRoom(config.budget>=r.attempts);
  // Keep old display names when an identifier is reused for another person.
  for(const e of r.history){
    if(e.author===undefined){
      e.author=r.members[e.role]?.name||e.role;
      if(r.members[e.role])e.avatar=r.members[e.role].avatar;
    }
    if(e.target&&!e.recipient)e.recipient=r.members[e.target]?.name||e.target;
    if(e.task&&!e.taskTitle)e.taskTitle=r.tasks.find(t=>t.id===e.task)?.title;
  }
  Object.assign(r,config,{project,stage:config.tasks[0]?.id??null,results:{},pending:[],status:'paused',prior:{}});
  delete r.join;delete r.error;delete r.previous;delete r.combined;delete r.retryTasks;delete r.unconfirmedTasks;
  r.cycle++;event(r,{role:'system',configured:true});
  r.since=r.history.length;
}
export function event(r,data){
  r.history.push({at:Date.now(),cycle:r.cycle,...data});
}
function invalidate(r,id,retain){
  const prior={...r.prior};
  for(const task of r.tasks){
    if(id&&task.id!==id&&!ancestors(r.tasks,task.id).some(t=>t.id===id))continue;
    if(retain&&(!id||task.id===id)&&r.results[task.id]&&task.access==='write'&&
        (id||!task.dependsOn.length||r.legacy)){
      prior[task.id]=r.results[task.id];
    }else delete prior[task.id];
    delete r.results[task.id];
  }
  r.prior=prior;
  if(r.legacy)r.previous=prior.develop;
  delete r.join;delete r.combined;
  r.stage=first(r);
}
export function change(r,action,input){
  fields(input,['id','version',...(action==='message'?['text','target']:action==='revise'?['text','task']:[])]);
  requireRoom(input.id===r.id&&input.version===r.version,'plugin_stale');
  const state=r.status;
  const allow=(...states)=>requireRoom(states.includes(state),'plugin_busy');
  if(action==='start'||action==='retry')requireRoom(r.attempts<r.budget||joining(r));
  switch(action){
    case 'message': {
      allow('paused','blocked','review','queued','running');
      const target=input.target??'note',ids=Object.keys(r.members);
      requireRoom(['note','all',...ids].includes(target)&&r.history.length<160);
      const text=clean(input.text,4000);
      if(target!=='note'){
        allow('paused','review');
        requireRoom(!r.pending.length&&r.attempts+(target==='all'?ids.length:1)<=r.budget);
        r.pending=target==='all'?ids:[target];
        r.status='queued';
      }
      event(r,{role:'user',text,target});
      break;
    }
    case 'start':allow('paused');requireRoom(r.stage||r.join||r.pending.length);r.status='queued';break;
    case 'pause':allow('queued','running');r.status=state==='running'?'pausing':'paused';break;
    case 'stop':allow('running','pausing','queued');r.status=state==='queued'?'paused':'stopping';break;
    case 'retry':allow('blocked','unknown');r.status='queued';delete r.error;delete r.unconfirmedTasks;break;
    case 'revise':{
      allow(...idle);
      requireRoom(r.history.length<160&&r.attempts<r.budget&&r.tasks.length);
      const text=clean(input.text,4000);
      requireRoom(canReviseTask(r,input.task));
      delete r.retryTasks;delete r.unconfirmedTasks;
      invalidate(r,input.task,r.error!=='artifact'&&r.error!=='conflict');
      r.cycle++;r.pending=[];r.status='paused';delete r.error;
      event(r,{role:'user',text,target:'revision',task:input.task});break;
    }
    case 'accept':allow('review');r.status='accepted';break;
    case 'archive':allow(...idle);r.beforeArchive=state;r.status='archived';break;
    case 'extend':
      allow(...idle);requireRoom(r.budget===r.attempts&&r.budget<limits.budget);
      r.budget=Math.min(r.budget+4,limits.budget);break;
    case 'remove':allow('archived');delete r.beforeArchive;r.status='removed';break;
    case 'restore':allow('archived');r.status=r.beforeArchive;delete r.beforeArchive;break;
    default:requireRoom(false);
  }
}

export function claim(r,now,capacity=r.parallelism){
  requireRoom(r.status==='queued'&&(r.attempts<r.budget||joining(r))&&Number.isInteger(capacity)&&capacity>0);
  const attempt=(role,extra)=>({role,token:randomUUID(),started:now,discussion:false,...extra});
  if(joining(r)){
    r.run=attempt(r.tasks.at(-1).member,{integrate:true});
  }else if(r.pending.length){
    r.run=attempt(r.pending[0],{discussion:true});r.attempts++;
  }else{
    const batch=ready(r).slice(0,Math.min(r.parallelism,capacity,r.budget-r.attempts));
    requireRoom(batch.length);
    const tasks=batch.map(t=>attempt(t.member,{task:t.id}));
    r.run=tasks.length===1?tasks[0]:{started:now,token:randomUUID(),tasks};
    r.attempts+=tasks.length;
  }
  r.status='running';
}

function record(r,run,outcome){
  const {token,role,task,discussion,integrate}=run;
  const entry={role,token,task,discussion,integrate};
  if(run.account)entry.account=run.account;
  const {base,text,decision,artifact,workspace,commands,usage}=outcome;
  let error=r.status==='stopping'?'interrupted':outcome.error;
  if(!error&&(!base||r.base&&r.base!==base))error='baseline';
  const spec=r.tasks.find(t=>t.id===task);
  if(!error&&!r.legacy&&decision==='pass'){
    const write=integrate||spec?.access==='write',read=discussion||spec?.access==='read';
    if((write&&!artifact)||(read&&artifact)||artifact&&(artifact.token!==token||artifact.base!==base||
       !/^[a-f0-9]{64}$/.test(artifact.sha)||JSON.stringify(artifact.inputs)!==
       JSON.stringify(deliveries(r,task).map(e=>e.token))))error='artifact';
    if(spec?.evidence&&!commands?.some(c=>c.exit===0))error='evidence';
  }
  if(error){
    if(!integrate&&preparationFailed(error))r.attempts--;
    event(r,{...entry,error,conflict:outcome.conflict});
    return {error};
  }
  requireRoom(['pass','blocked','rework'].includes(decision));
  r.base=base;
  event(r,{...entry,text:clean(text,12000),decision,artifact,workspace,commands,usage});
  if(discussion){r.pending.shift();return {}}
  if(decision==='blocked')return {error:'blocked'};
  if(decision==='rework')return {rework:spec.reworkTo};
  if(integrate){r.combined=token;delete r.join}
  else r.results[task]=token;
  return {};
}

// Commit each reply separately. Rework is applied only after all same-wave
// replies, so a late sibling cannot resurrect an invalidated descendant.
export function finish(r,token,outcome){
  const wave=r.run,run=runs(r).find(t=>t.token===token);
  requireRoom(run,'plugin_stale');
  const {error,rework}=record(r,run,outcome);
  if(error&&run.task)(wave.failed??=[]).push(run.task);
  if(error&&(!wave.error||uncertain(error)))wave.error=error;
  if(rework)(wave.rework??=[]).push(rework);
  if(wave.tasks){
    wave.tasks=wave.tasks.filter(t=>t!==run);
    if(wave.tasks.length)return;
  }
  delete r.run;
  const paused=r.status==='pausing';
  if(wave.rework){
    r.cycle++;
    for(const task of new Set(wave.rework))invalidate(r,task,true);
  }
  if(wave.failed){
    r.retryTasks=[...new Set([...(r.retryTasks??[]),...wave.failed,...(wave.rework??[])])];
  }
  if(r.retryTasks?.every(id=>r.results[id]))delete r.retryTasks;
  r.stage=first(r);
  if(wave.error){
    r.error=wave.error;r.status=uncertain(r.error)?'unknown':'blocked';
    // The retry queue can also include earlier, already authorized tasks
    // that have not yet fit in a batch. Only this batch has lost replies.
    if(r.status==='unknown'&&wave.failed)r.unconfirmedTasks=lostTasks(r,wave.failed);
    return;
  }
  const exhausted=r.attempts>=r.budget;
  if(run.discussion){
    r.status=r.pending.length?(paused||exhausted?'paused':'queued'):r.stage||!r.tasks.length||r.join?'paused':'review';
    return;
  }
  if(!r.stage&&!run.integrate&&needsJoin(r))r.join=true;
  if(r.join)r.status=paused?'paused':'queued';
  else r.status=!r.stage?'review':paused||r.mode!=='auto'||exhausted?'paused':'queued';
}
