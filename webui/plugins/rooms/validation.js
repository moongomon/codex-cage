import {validModel,validEffort} from './models.js';
import {assignAvatars} from './identity.js';
import {modes} from './manifest.js';
import {limits,accessModes,presets,ordered,ancestors} from './graph.js';

export function requireRoom(ok,code='plugin_invalid'){
  if(!ok)throw Object.assign(Error('Room request rejected'),{code});
}
export function fields(value,keys){
  requireRoom(value&&typeof value==='object'&&!Array.isArray(value)&&
    Object.keys(value).every(k=>keys.includes(k)));
}
export function clean(s,max){
  requireRoom(typeof s==='string'&&s.trim()&&s.length<=max&&!s.includes('\0'));
  return s.trim();
}
const optional=(s,max)=>s==null||s===''?'':clean(s,max);
const identifier=id=>typeof id==='string'&&/^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/.test(id)&&
  !(id in Object.prototype)&&!['user','note','all','revision','system'].includes(id);
export function team(input,accounts,owner,legacy=false){
  requireRoom(input&&typeof input==='object'&&!Array.isArray(input));
  if(legacy)fields(input,Object.keys(presets.delivery.members));
  const ids=legacy?Object.keys(presets.delivery.members):Object.keys(input);
  requireRoom(ids.length&&ids.length<=limits.members);
  const names=new Set();
  const members=Object.fromEntries(ids.map(id=>{
    requireRoom(identifier(id));
    const m=legacy?input[id]??{}:input[id];
    fields(m,['name','instructions','account','model','effort','avatar']);
    const account=m.account??'';
    requireRoom(account===''||accounts.includes(account),'plugin_forbidden');
    const model=m.model??'',effort=m.effort??'';
    requireRoom((model===''||validModel(model))&&
      (effort===''||validEffort(effort)));
    const name=legacy?optional(m.name,48):clean(m.name,48);
    const key=name.normalize('NFKC').toLowerCase();
    if(!legacy)requireRoom(!names.has(key)&&!['all','所有人','全体成员'].includes(key));
    names.add(key);
    return [id,{account,model,effort,name,avatar:m.avatar,instructions:optional(m.instructions,1500)}];
  }));
  requireRoom(assignAvatars(members));
  return members;
}
export function configuration(input,accounts,owner,project){
  const legacy=input.tasks===undefined;
  const members=team(input.members??{},accounts,owner,legacy);
  const {executionAccess='full'}=input;
  requireRoom(executionAccess==='full'||executionAccess==='sandbox');
  const {mode='auto',budget=12,parallelism=legacy?1:2,tasks=presets.delivery.tasks}=input;
  requireRoom(modes.includes(mode)&&Number.isInteger(parallelism)&&parallelism>0&&parallelism<=limits.parallelism);
  requireRoom(Array.isArray(tasks)&&tasks.length<=limits.tasks&&Number.isInteger(budget)&&
    budget>=Math.max(legacy?4:1,tasks.length)&&budget<=limits.budget);
  const nodes=Array.from(tasks,t=>{
    fields(t,['id','member','title','instructions','access','dependsOn','evidence','reworkTo']);
    const {id,member,access='read',dependsOn=[],evidence=false,reworkTo=id}=t;
    requireRoom(identifier(id)&&identifier(member)&&Object.hasOwn(members,member)&&identifier(reworkTo));
    requireRoom(Array.isArray(dependsOn)&&dependsOn.length<tasks.length&&new Set(dependsOn).size===dependsOn.length&&
      Array.from(dependsOn).every(identifier)&&accessModes.includes(access)&&typeof evidence==='boolean');
    requireRoom(project||access==='read'&&!evidence);
    return {id,member,title:clean(t.title,80),instructions:optional(t.instructions,2000),
      access,dependsOn:[...dependsOn],evidence,reworkTo};
  });
  const sorted=ordered(nodes);
  requireRoom(sorted&&sorted.every(t=>t.reworkTo===t.id||ancestors(sorted,t.id).some(a=>a.id===t.reworkTo)));
  return {members,tasks:sorted,mode,budget,parallelism,legacy,executionAccess};
}
