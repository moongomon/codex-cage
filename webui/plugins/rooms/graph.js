// Shared by the editor and the coordinator. Member identifiers, task
// identifiers and execution tokens have independent lifetimes.
export const limits={members:12,tasks:24,parallelism:4,budget:40};
// Only these codes prove the model never started. Older 'project' failures
// can also come from Git checks after a model response.
export const preparationFailed=error=>['project_path','project_parent','project_root','project_head','project_checkout'].includes(error);
export const canRepairProject=r=>r.status==='blocked'&&!r.base&&!r.run&&(r.error==='project'||preparationFailed(r.error));
export const accessModes=['read','write','append'];
export const presets={
  delivery:{
    members:{plan:'Planner',develop:'Developer',test:'Tester',verify:'Verifier'},
    tasks:[
      {id:'plan',member:'plan',title:'Plan',instructions:'Inspect the project. Define numbered acceptance criteria and flag unresolved requirements.'},
      {id:'develop',member:'develop',title:'Implement',instructions:'Implement the plan. Report changes and checks.',access:'write',dependsOn:['plan'],reworkTo:'plan'},
      {id:'test',member:'test',title:'Test',instructions:'Run regression and negative tests. Add test files if needed. Remove build output.',access:'append',evidence:true,dependsOn:['develop'],reworkTo:'develop'},
      {id:'verify',member:'verify',title:'Verify',instructions:'Review the diff against the acceptance criteria and test evidence. Reject missing coverage or incorrect implementation.',evidence:true,dependsOn:['test'],reworkTo:'develop'}
    ]
  },
  parallel:{
    members:{first:'Developer A',second:'Developer B',review:'Reviewer'},
    tasks:[
      {id:'one',member:'first',title:'Feature A',access:'write',instructions:'Implement the first independent feature.'},
      {id:'two',member:'second',title:'Feature B',access:'write',instructions:'Implement the second independent feature.'},
      {id:'check',member:'review',title:'Integration review',dependsOn:['one','two'],evidence:true,instructions:'Test both features together and report integration risks.'}
    ]
  },
  discussion:{members:{one:'Participant A',two:'Participant B'},tasks:[]},
  blank:{members:{},tasks:[]}
};

export function ordered(tasks){
  const result=[],seen=new Set();
  while(result.length<tasks.length){
    const next=tasks.find(t=>!seen.has(t.id)&&t.dependsOn.every(id=>seen.has(id)));
    if(!next)return null;
    result.push(next);seen.add(next.id);
  }
  return result;
}
export function ancestors(tasks,id){
  if(id==null)return tasks;
  const wanted=new Set([id]);
  for(let i=tasks.length-1;i>=0;i--){
    const task=tasks[i];
    if(wanted.has(task.id))for(const dep of task.dependsOn)wanted.add(dep);
  }
  return tasks.filter(t=>t.id!==id&&wanted.has(t.id));
}
export const uncertain=error=>['interrupted','unknown','timeout'].includes(error);
export function lostTasks(r,failed){
  return failed.filter(id=>uncertain(r.history.findLast(e=>e.token&&e.task===id)?.error));
}
export function canReviseTask(r,id){
  if(id===undefined)return true;
  if(!r.tasks.some(t=>t.id===id))return false;
  // Revising cancels a discussion or an integration. Neither can cause
  // an unconfirmed member task to be sent again.
  if(r.status!=='unknown'||r.pending.length||r.join)return true;
  // Older snapshots only stored the retry queue (or a single stage).
  const lost=r.unconfirmedTasks??lostTasks(r,r.retryTasks??[r.stage]);
  return lost.length>0&&lost.every(task=>task===id||ancestors(r.tasks,task).some(t=>t.id===id));
}
export function ready(r){
  // A retry authorizes unfinished work from that batch. A successful
  // sibling may unlock new tasks, which still need their own approval.
  const pending=r.retryTasks?.filter(id=>!r.results[id]);
  const allowed=pending?.length?new Set(pending.flatMap(id=>[id,...ancestors(r.tasks,id).map(t=>t.id)])):null;
  return r.tasks.filter(t=>(!allowed||allowed.has(t.id))&&!r.results[t.id]&&t.dependsOn.every(id=>r.results[id]));
}
export const runs=r=>r.run?.tasks??(r.run?[r.run]:[]);
export const joining=r=>!!r.join&&!r.pending.length;
export function deliveries(r,id){
  return ancestors(r.tasks,id).map(t=>r.history.find(e=>e.token&&e.token===r.results[t.id])).filter(e=>e?.artifact);
}
export function needsJoin(r){
  // A linear patch chain has already been applied in order. Independent
  // outputs need a deterministic merge even if no reviewer was configured.
  const changes=deliveries(r).map(e=>e.task??e.role);
  return changes.some((id,i)=>i&&!ancestors(r.tasks,id).some(t=>t.id===changes[i-1]));
}
