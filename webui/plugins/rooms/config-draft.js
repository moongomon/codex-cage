import {limits,ordered,ancestors} from './graph.js';

const same=(a,b)=>a===b||!!(a&&b&&typeof a==='object'&&typeof b==='object'&&
  Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>same(a[k],b[k])));
const byId=tasks=>Object.fromEntries(tasks.map(task=>[task.id,task]));

// A single choice must never attach a task to a different participant or
// leave an invisible reference to a deleted task. Review incompatible team
// changes together, keeping unrelated settings from both windows.
function compatible(members,tasks){
  const rows=Object.values(members),sorted=ordered(tasks);
  return rows.length<=limits.members&&tasks.length<=limits.tasks&&
    new Set(rows.map(m=>m.avatar)).size===rows.length&&sorted&&sorted.every(task=>
      (!task.member||Object.hasOwn(members,task.member))&&
      (task.reworkTo===task.id||ancestors(sorted,task.id).some(t=>t.id===task.reworkTo)));
}

export function mergeConfiguration(base,draft,saved,preferSaved=false){
  const conflicts=[];
  function choose(key,before,local,remote,subject){
    if(same(local,before))return remote;
    if(same(remote,before)||same(local,remote))return local;
    conflicts.push({key,subject,local,remote});
    return preferSaved?remote:local;
  }
  const merged={};
  for(const key of ['mode','budget','parallelism','project'])
    merged[key]=choose(key,base[key],draft[key],saved[key]);
  if('executionAccess' in base||'executionAccess' in draft||'executionAccess' in saved)
    merged.executionAccess=choose('executionAccess',base.executionAccess,draft.executionAccess,saved.executionAccess);
  const settings=conflicts.length;
  let incompatible=false;
  function rows(original,local,remote){
    const result={};
    for(const id of new Set([...Object.keys(local),...Object.keys(remote)])){
      const before=original[id],mine=local[id],latest=remote[id];
      if(!before||!mine||!latest){
        // Concurrent additions sharing an ID and edits to a deleted row
        // cannot safely be combined with the other window's references.
        if(same(mine,before)){if(latest)result[id]=latest}
        else if(same(latest,before)||same(mine,latest)){if(mine)result[id]=mine}
        else incompatible=true;
        continue;
      }
      const row=result[id]={};
      // The effort belongs to one account/model pair. Merging these
      // independently can manufacture a choice neither editor made.
      const keys=Object.keys({...mine,...latest});
      const routing=keys.filter(key=>['account','model','effort'].includes(key));
      const changed=value=>routing.some(key=>!same(value[key],before[key]));
      const conflict=changed(mine)&&changed(latest);
      for(const key of keys){
        if(conflict&&routing.includes(key)&&!same(mine[key],latest[key])){
          conflicts.push({key,subject:before.name,local:mine[key],remote:latest[key]});
          row[key]=preferSaved?latest[key]:mine[key];
        }else row[key]=choose(key,before[key],mine[key],latest[key],before.name||before.title);
      }
    }
    return result;
  }
  const unchanged=room=>same(room.members,base.members)&&same(room.tasks,base.tasks);
  let team;
  if(unchanged(draft))team=saved;
  else if(unchanged(saved))team=draft;
  else{
    const members=rows(base.members,draft.members,saved.members);
    const tasks=Object.values(rows(byId(base.tasks),byId(draft.tasks),byId(saved.tasks)));
    if(incompatible||!compatible(members,tasks)){
      conflicts.length=settings;
      conflicts.push({key:'team'});
      team=preferSaved?saved:draft;
    }else team={members,tasks};
  }
  return {config:{...merged,members:team.members,tasks:team.tasks},conflicts};
}
