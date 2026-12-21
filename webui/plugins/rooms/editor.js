import {accessLabels,executionAccess} from './execution-access.js';
import {roomModels,memberModel} from './models.js';
import {reasoningLabels} from '../../public/reasoning-labels.js';
import {assignAvatars} from './identity.js';
import {avatarPicker} from './avatars.js';
import {node,button,field,choice} from '../../public/panel-kit.js';
import {uiValue} from '../../public/ui-values.js';
import {canRepairProject,limits,presets,ancestors,ordered} from './graph.js';
import {modes} from './manifest.js';
import {mergeConfiguration} from './config-draft.js';

const layouts={blank:'Blank room',delivery:'Four-stage delivery',parallel:'Parallel features',discussion:'Open discussion'};
const permissions={read:'Read only',write:'Edit files',append:'Add files only'};
const workflows={auto:'Automatic handoff',approval:'Approve each stage',discussion:'Discussion'};
const fields={executionAccess:'Room permissions',mode:'Collaboration',budget:'Execution budget',parallelism:'Concurrent tasks',project:'Git project root',
  name:'Member name',avatar:'Avatar',model:'Default model',effort:'Default effort',account:'Use account',
  title:'Task title',member:'Assigned member',access:'File access',reworkTo:'Return on rework',dependsOn:'Prerequisites',
  evidence:'Require command evidence',team:'Team and tasks'};
const row=(...items)=>group('room-line',...items);
const grid=(...items)=>group('room-grid',...items);
function group(cls,...items){const el=node('div',null,cls);el.append(...items);return el}
function label(title,input){const el=node('label');el.append(node('span',title),input);return el}
function rawChoice(name,entries,value){
  const el=choice(name,entries,value);
  for(const opt of el.options)opt.dataset.i18nIgnore='';
  return el;
}
function bounded(title,value,min,max){
  const el=field(title,value,'number');el.min=min;el.max=max;el.required=true;return el;
}
function checkbox(title,checked,onChange){
  const el=field(title,checked,'checkbox');
  el.onchange=()=>onChange(el.checked);
  const wrap=node('label',null,'room-check');
  wrap.append(el,typeof title==='string'?node('span',title):title);
  return wrap;
}
function edited(title,data,key,max,update,type='text'){
  const el=field(title,data[key]??'',type);
  el.maxLength=max;el.oninput=()=>{data[key]=el.value;update?.()};
  return label(title,el);
}

// Temporary form state lives only in this panel. References use stable IDs,
// so renaming a participant or task cannot silently reroute an assignment.
export function roomEditor({body,alert,index,t,models,peerModels,cwd,template,editing,write,warn,cancel}){
  let members={},tasks=[],dirty=false,serial=0;
  const name=field('Room name',editing?template.title:''),goal=field('Project goal',editing?template.goal:'','textarea');
  const project=field('Git project root',template?.project??cwd);
  name.maxLength=80;goal.maxLength=8000;project.maxLength=1024;
  name.disabled=goal.disabled=!!editing;
  project.disabled=!!editing&&!canRepairProject(template);
  let inherited=!template;
  project.addEventListener('input',()=>{inherited=false});
  const mode=choice('Collaboration',modes.map(m=>[m,workflows[m]]),template?.mode);
  const permissionsSelect=choice('Room permissions',Object.entries(accessLabels),executionAccess(template?.executionAccess));
  const budget=bounded('Execution budget',template?.budget??12,Math.max(1,editing?template.attempts:0),limits.budget);
  const parallel=bounded('Concurrent tasks',template?.parallelism??2,1,limits.parallelism);
  const layout=choice('Room preset',[['','Choose a preset'],...Object.entries(layouts)],template?'':'delivery');
  const team=node('details'),cards=grid(),taskList=grid(),taskPanel=node('details');
  const memberCount=uiValue(0),taskCount=uiValue(0);
  const header=(title,count)=>{const el=node('summary');el.append(node('span',title),' ',count);return el};
  const newID=prefix=>{let id;do{id=prefix+(++serial)}while(Object.hasOwn(members,id)||tasks.some(x=>x.id===id));return id};
  const addMember=button('Add member',()=>{
    if(Object.keys(members).length>=limits.members)return;
    members[newID('m')]={name:'',account:''};dirty=true;draw();cards.lastChild.querySelector('input').focus();
  },warn);
  const addTask=button('Add task',()=>{
    if(tasks.length>=limits.tasks)return;
    const id=newID('t');
    tasks.push({id,title:'',member:Object.keys(members)[0]??'',dependsOn:[],access:'read',reworkTo:id});
    dirty=true;draw();taskList.lastChild.querySelector('input').focus();
  },warn);
  team.append(header('Team settings',memberCount),cards,addMember);
  taskPanel.append(header('Task flow',taskCount),
    node('small','Tasks without prerequisites can run together. Leave the list empty for a conversation.'),taskList,addTask);
  const memberLabel=id=>members[id].name?.trim()||t('Unnamed member');
  const taskLabel=task=>task.title?.trim()||t('Untitled task');
  const references=new Map();
  function reference(key,get,el){
    if(!references.has(key))references.set(key,[]);
    references.get(key).push(()=>{el.textContent=get()});
  }
  function rename(key){for(const update of references.get(key)??[])update()}
  function updateReworkOptions(){
    const sorted=ordered(tasks);
    for(const [i,select] of [...taskList.querySelectorAll('.room-rework')].entries()){
      const task=tasks[i];
      const allowed=new Set([task.id,...(sorted?ancestors(sorted,task.id).map(t=>t.id):[])]);
      for(const option of select.options)option.disabled=!allowed.has(option.value);
      select.setAttribute('aria-invalid',String(!allowed.has(task.reworkTo)));
    }
  }
  const modelChoices=[];
  const peers=new Map(),pendingAccounts=new Map();
  let catalog,localModels;
  function available(account){
    if(!account||account===index.owner)return localModels;
    if(!index.accounts.some(a=>a.id===account))return [];
    if(!peers.has(account)){
      const pending={};
      peers.set(account,pending);
      peerModels(account).catch(()=>[]).then(data=>{
        if(peers.get(account)!==pending)return;
        pending.data=data;
        for(const update of modelChoices)update(account);
      });
    }
    return peers.get(account).data;
  }
  function refreshModels(force=false){
    if(force)peers.clear();
    if(!force&&catalog===models())return;
    catalog=models();
    localModels=roomModels(catalog);
    for(const update of modelChoices)update();
  }
  function draw(){
    modelChoices.length=0;catalog=null;
    assignAvatars(members);
    references.clear();cards.replaceChildren();taskList.replaceChildren();
    const ids=Object.keys(members);
    for(const [el,n] of [[memberCount,ids.length],[taskCount,tasks.length]]){el.value=String(n);el.textContent=String(n)}
    addMember.hidden=ids.length>=limits.members;addTask.hidden=tasks.length>=limits.tasks;
    for(const id of ids){
      const m=members[id],card=node('section');
      const accounts=[['','Automatic by quota'],...index.accounts.map(a=>[a.id,a.name||'Current account'])];
      if(m.account&&!index.accounts.some(a=>a.id===m.account))accounts.push([m.account,'Account unavailable or changed.']);
      const account=rawChoice('Use account',accounts,m.account);
      for(const option of account.options)if(!index.accounts.find(a=>a.id===option.value)?.name)delete option.dataset.i18nIgnore;
      const model=choice('Default model',[],null);
      const effort=choice('Default effort',[],null);
      // Pending account changes survive redraws and configuration merges.
      if(pendingAccounts.get(id)!==m.account||!m.effort)pendingAccounts.delete(id);
      function updateEffort(items,changed){
        const values=memberModel(items??[],m.model)?.efforts??[];
        const unavailable=m.effort&&!values.includes(m.effort);
        if(unavailable&&changed)m.effort='';
        effort.replaceChildren(new Option('Default effort',''));
        for(const value of values){
          const known=Object.hasOwn(reasoningLabels,value);
          const option=new Option(known?reasoningLabels[value]:value,value);
          if(!known)option.dataset.i18nIgnore='';
          effort.add(option);
        }
        // Keep saved choices visible through failed or incomplete refreshes.
        // An unavailable value cannot be selected for a new assignment.
        if(unavailable&&m.effort){
          const saved=new Option(m.effort,m.effort);
          saved.dataset.i18nIgnore='';
          saved.disabled=true;
          effort.add(saved);
        }
        effort.value=m.effort??'';
        effort.disabled=!values.length&&!m.effort;
      }
      function updateModels(loaded){
        if(loaded&&loaded!==m.account)return;
        const items=available(m.account);
        const choices=new Map([['','Default model']]);
        for(const item of items??[]){
          choices.set(item.model,item.displayName&&item.displayName!==item.model?item.displayName+' ('+item.model+')':item.model);
        }
        if(m.model&&!choices.has(m.model))choices.set(m.model,m.model);
        model.replaceChildren(...Array.from(choices,([value,title])=>{
          const option=new Option(title,value);
          if(value)option.dataset.i18nIgnore='';
          return option;
        }));
        model.value=m.model??'';
        model.disabled=!items;
        const ready=items?.length&&pendingAccounts.delete(id);
        updateEffort(items,ready);
      }
      modelChoices.push(updateModels);
      model.onchange=()=>{
        pendingAccounts.delete(id);
        m.model=model.value;updateEffort(available(m.account),true);
      };
      account.onchange=()=>{
        m.account=account.value;
        if(m.effort)pendingAccounts.set(id,m.account);
        updateModels();
      };
      effort.onchange=()=>{pendingAccounts.delete(id);m.effort=effort.value};
      card.append(avatarPicker(m,members,()=>{dirty=true}),grid(edited('Member name',m,'name',48,()=>rename('m'+id)),label('Use account',account),
        label('Default model',model),label('Default effort',effort)),
        edited('Role instructions',m,'instructions',1500,null,'textarea'),
        row(button('Remove member',()=>{
          pendingAccounts.delete(id);delete members[id];
          for(const task of tasks)if(task.member===id)task.member='';
          dirty=true;draw();
        },warn)));
      cards.append(card);
    }
    for(const task of tasks){
      const card=node('section'),id=task.id;
      const member=rawChoice('Assigned member',[['',t('Choose a member')],...ids.map(k=>[k,memberLabel(k)])],task.member);
      for(const opt of member.options)if(opt.value)reference('m'+opt.value,()=>memberLabel(opt.value),opt);
      member.onchange=()=>{task.member=member.value};
      const access=choice('File access',Object.entries(permissions),task.access);
      access.onchange=()=>{task.access=access.value};
      const back=rawChoice('Return on rework',tasks.map(x=>[x.id,taskLabel(x)]),task.reworkTo);
      back.className='room-rework';
      for(const opt of back.options){
        const item=tasks.find(x=>x.id===opt.value);
        reference('t'+item.id,()=>taskLabel(item),opt);
      }
      back.onchange=()=>{task.reworkTo=back.value};
      const deps=group('room-deps',node('small','Prerequisites'));
      for(const other of tasks){
        if(other===task)continue;
        const text=uiValue(taskLabel(other));
        reference('t'+other.id,()=>taskLabel(other),text);
        const check=checkbox('Prerequisite',task.dependsOn.includes(other.id),on=>{
          task.dependsOn=on?[...task.dependsOn,other.id]:task.dependsOn.filter(k=>k!==other.id);
          updateReworkOptions();
        });
        check.lastChild.replaceWith(text);check.firstChild.removeAttribute('aria-label');deps.append(check);
      }
      card.append(grid(edited('Task title',task,'title',80,()=>rename('t'+id)),label('Assigned member',member),
        label('File access',access),label('Return on rework',back)),edited('Task instructions',task,'instructions',2000,null,'textarea'),
        checkbox('Require command evidence',task.evidence??false,v=>{task.evidence=v}),
        deps,row(button('Remove task',()=>{
          tasks=tasks.filter(x=>x!==task);
          for(const item of tasks){
            item.dependsOn=item.dependsOn.filter(k=>k!==id);
            if(item.reworkTo===id)item.reworkTo=item.id;
          }
          dirty=true;draw();
        },warn)));
      taskList.append(card);
    }
    refreshModels();
    updateReworkOptions();
  }
  function asTeam(source,preset){
    const translated=!!preset;
    const members=Object.fromEntries(Object.entries(source.members).map(([id,m])=>[id,
      translated?{name:t(m),account:''}:{...m,name:m.name||t(presets.delivery.members[id]??id)}]));
    const tasks=source.tasks.map(task=>({...task,title:translated?t(task.title):task.title,
      instructions:translated?t(task.instructions??''):task.instructions,dependsOn:[...task.dependsOn??[]],
      reworkTo:task.reworkTo??task.id,evidence:task.evidence??false,access:task.access??'read'}));
    return {members,tasks};
  }
  function load(source,preset){
    pendingAccounts.clear();
    ({members,tasks}=asTeam(source,preset));
    if(preset){
      if(inherited)project.value=source.tasks.length?cwd??'':'';
      mode.value=preset==='discussion'?'discussion':'auto';
      parallel.value=preset==='delivery'?1:2;
    }
    team.open=taskPanel.open=preset!=='delivery';
    dirty=false;draw();
  }
  for(const container of [team,taskPanel,mode,parallel])container.addEventListener('input',()=>{dirty=true});
  const apply=button('Apply preset',()=>{
    if(!layout.value){layout.focus();return}
    if((dirty||template)&&!confirm(t('Replace the members and tasks in this draft?')))return;
    load(presets[layout.value],layout.value);
  },warn);
  const submit=button(editing?'Save configuration':'Create room',()=>{
    if(submit.hidden)return;
    alert.replaceChildren();
    function invalid(message){alert.textContent=message;taskPanel.open=true}
    for(const el of [name,goal,budget,parallel])if(!el.value.trim()||!el.reportValidity()){el.focus();return}
    const people=Object.values(members);
    if(Object.keys(members).some(id=>pendingAccounts.has(id))){
      team.open=true;
      alert.textContent='The new account’s model list is unavailable. Refresh or choose default effort.';
      return;
    }
    if(!people.length||people.some(m=>!m.name?.trim()||['all','所有人','全体成员'].includes(m.name.trim().normalize('NFKC').toLowerCase())||m.account&&!index.accounts.some(a=>a.id===m.account))||
      new Set(people.map(m=>m.name.trim().normalize('NFKC').toLowerCase())).size!==people.length){
      team.open=true;return invalid('Give each member a unique name and check any fixed accounts.');
    }
    if(tasks.some(x=>!x.title.trim()||!members[x.member]))return invalid('Give each task a title and a member.');
    if(!project.value.trim()&&tasks.some(x=>x.access!=='read'||x.evidence))return invalid('Attach a Git project for writes or command evidence.');
    const order=ordered(tasks);
    if(!order)return invalid('Circular prerequisites. Remove a dependency to continue.');
    if(order.some(x=>x.reworkTo!==x.id&&!ancestors(order,x.id).some(a=>a.id===x.reworkTo)))
      return invalid('Rework must return to the same task or a prerequisite.');
    if(Number(budget.value)<tasks.length)return invalid('Allow at least one run per task.');
    const config={members,tasks,executionAccess:permissionsSelect.value,mode:mode.value,budget:Number(budget.value),parallelism:Number(parallel.value)};
    if(editing){
      if(!confirm(t('Replace the team and tasks? Previous approvals will expire. The history stays visible but is excluded from new assignments.')))return;
      if(canRepairProject(template)&&project.value.trim()!==template.project)config.project=project.value.trim();
      return write('configure',{id:template.id,version:template.version,...config});
    }
    return write('create',{title:name.value,goal:goal.value,project:project.value.trim(),...config});
  },warn);
  submit.classList.add('primary');
  const review=group('room-review');
  review.hidden=true;
  load(template??presets.delivery,template?null:'delivery');
  body.replaceChildren(review,grid(label('Room name',name),label('Git project root',project)),label('Project goal',goal),
    group('room-presets',label('Room preset',layout),apply),
    group('room-settings',label('Collaboration',mode),label('Execution budget',budget),label('Concurrent tasks',parallel)),
    label('Room permissions',permissionsSelect),
    node('small','Full access lets all members use the network and files outside the checkout without approval. Task file rules still apply.'),team,taskPanel,
    node('small','Automatic routing balances work across shared accounts and switches on quota exhaustion. Choose a fixed account to opt out.'),
    node('small','Each run uses Codex quota. A shared team needs the same Git project and parent directory on all selected accounts.'),
    node('small','Leave the project empty for text-only work. Git changes stay in separate checkouts.'),
    group('room-line room-save',submit,...(cancel?[button('Cancel',cancel,warn)]:[])));
  body.scrollTop=0;
  if(!editing){
    name.focus();
    return {refreshModels,refreshAccounts(list){
      if(index.owner!==list.owner||JSON.stringify(index.accounts)===JSON.stringify(list.accounts))return;
      index=list;draw();
    }};
  }

  function lock(message){
    submit.hidden=review.hidden=true;
    review.replaceChildren();
    alert.textContent=message;
  }
  const settings=room=>({...asTeam(room),executionAccess:executionAccess(room.executionAccess),project:room.project,mode:room.mode,
    budget:String(room.budget),parallelism:String(room.parallelism)});
  function refresh(room,list,preferSaved){
    if(room.id!==template.id||room.version<template.version||index.owner!==list.owner)throw Error();
    const locked=!canRepairProject(room);
    const pathChanged=locked&&project.value!==template.project&&project.value!==room.project;
    // Read controls after the request settles, including unfinished numeric
    // input and changes made while the response was in flight.
    const draft={members,tasks,executionAccess:permissionsSelect.value,project:locked?room.project:project.value,mode:mode.value,
      budget:budget.value,parallelism:parallel.value};
    const {config,conflicts}=mergeConfiguration(settings(template),draft,settings(room),preferSaved);
    if(conflicts.length&&preferSaved===undefined){
      lock('Another window changed the same settings. Choose which changes to keep.');
      review.hidden=false;
      for(const {key,subject,local,remote} of conflicts){
        if(key==='team'){
          review.append(node('strong','Choose the entire team and task flow together to keep assignments intact.'));
          continue;
        }
        const title=row(node('strong',fields[key]??'Instructions'));
        if(subject)title.append(uiValue(subject));
        const show=v=>uiValue(Array.isArray(v)?v.join(', '):key==='avatar'?v+1:v||v===false?v:'—');
        review.append(title,grid(label('Your draft',show(local)),label('Saved value',show(remote))));
      }
      review.append(row(button('Keep my changes',()=>refresh(room,list,false),warn),
        button('Use saved changes',()=>refresh(room,list,true),warn)));
      body.scrollTop=0;
      return;
    }
    index=list;template=room;
    ({members,tasks}=structuredClone(config));
    project.value=config.project;project.disabled=locked;
    budget.min=Math.max(1,room.attempts);budget.value=config.budget;
    permissionsSelect.value=config.executionAccess;
    mode.value=config.mode;parallel.value=config.parallelism;
    review.hidden=true;review.replaceChildren();
    submit.hidden=false;
    alert.textContent=pathChanged?'The project is now locked. Check the saved path before continuing.':
      'Latest configuration loaded. Review your draft before saving.';
    draw();
  }
  return {id:template.id,lock,refresh,refreshModels};
}
