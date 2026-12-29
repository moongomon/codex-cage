import {ui,uiValue,uiList} from './ui-values.js';
import {skeleton,createControl,controlModel} from './standard-controls.js';
import {codexIcon} from './codex-icons.js';
import {accounts,accountPath} from './account-routing.js';

const labels={approval:'等待审批',question:'等待回答',running:'正在工作',completed:'已完成',failed:'失败',interrupted:'已中断',idle:'未运行'};
const groups={approval:'waiting',question:'waiting',running:'running',completed:'ended',failed:'ended',interrupted:'ended',idle:'idle'};
const priority=['waiting','running','ended','idle'];
const key=row=>row.profile.id+':'+row.id;

export function taskTree(rows,{account,project,status}={}){
  const selected=rows.filter(r=>(!account||r.profile.id===account)&&(!project||r.cwd===project)&&(!status||groups[r.status]===status));
  const nodes=new Map(selected.map(r=>[key(r),{row:r,children:[],rank:priority.indexOf(groups[r.status])}]));
  const roots=[];
  for(const node of nodes.values()){
    const {row}=node;
    const parent=row.parent&&nodes.get(row.profile.id+':'+row.parent);
    if(!parent){roots.push(node);continue}
    const seen=new Set([node]);
    let cursor=parent;
    while(cursor&&!seen.has(cursor)){
      seen.add(cursor);
      cursor=cursor.parent;
    }
    if(cursor){roots.push(node);continue}
    node.parent=parent;
    parent.children.push(node);
  }
  // A child waiting for input brings the entire branch to the top.
  for(const node of nodes.values()){
    for(let ancestor=node.parent;ancestor;ancestor=ancestor.parent)ancestor.rank=Math.min(ancestor.rank,node.rank);
  }
  const sort=(a,b)=>a.rank-b.rank||b.row.updated-a.row.updated;
  const flat=[];
  function visit(node,depth){
    flat.push({row:node.row,depth,children:node.children.length});
    for(const child of node.children.sort(sort))visit(child,depth+1);
  }
  for(const root of roots.sort(sort))visit(root,0);
  return flat;
}

export function taskTime(ms){
  const s=Math.max(0,Math.floor(ms/1000));
  return [s>=3600?Math.floor(s/3600)+'时':'',s>=60?Math.floor(s/60)%60+'分':'',s%60+'秒'].join('');
}

export function taskActivity(row,currentProfile){
  if(!row.parent||!row.id||row.profile.id!==currentProfile)return null;
  return {id:row.id,activityTitle:[row.role||'子 Agent',row.title,row.model].filter(Boolean).join(' ')};
}

export function installTaskCenter(openThread,openActivity){
  const dialog=document.querySelector('#taskCenter');
  const get=selector=>dialog.querySelector(selector);
  const account=get('[data-account]'),project=get('[data-project]'),status=get('[data-status]');
  const list=get('[data-list]'),note=get('[role=status]');
  const current=()=>accounts?.current||{id:'',name:'本机'};
  const profiles=accounts?.profiles||[current()];
  for(const p of profiles)account.add(new Option(p.name,p.id));
  account.hidden=profiles.length===1;
  let rows=[],version=0,timer,controller;
  const cache=new Map(),pending=new Set(),errors=new Map();
  const filters=[account,project,status].map(control=>controlModel(control));
  let childrenOnly=false;
  const collapsed=new Set();
  function updateTimes(){
    for(const el of list.querySelectorAll('[data-start]'))el.textContent=taskTime(Date.now()-Number(el.dataset.start)*1000);
  }
  function render(){
    const tree=taskTree(childrenOnly?rows.filter(r=>r.parent):rows,{account:account.value,project:project.value,status:status.value});
    const selected=profiles.filter(p=>!account.value||p.id===account.value);
    const issues=selected.filter(p=>errors.has(p.id)).map(p=>ui`${p.name} ${errors.get(p.id)}`);
    const loading=selected.some(p=>pending.has(p.id));
    const hasData=selected.some(p=>cache.has(p.id));
    const incomplete=loading||issues.length>0;
    const count=tree.length||!incomplete?ui`${tree.length} 个任务`:'';
    note.dataset.state=loading?(hasData?'refreshing':'loading'):issues.length?(hasData?'stale':'error'):tree.length?'ready':'empty';
    note.replaceChildren(uiList([count,loading?(hasData?'更新中…':'正在读取任务…'):'',...issues]));
    const focused=document.activeElement?.dataset.task;
    const toggleFocus=document.activeElement?.dataset.expand;
    const activityFocus=document.activeElement?.dataset.activity;
    const fragment=document.createDocumentFragment();
    let hiddenBelow=Infinity;
    for(const {row:r,depth,children} of tree){
      if(depth>hiddenBelow)continue;
      hiddenBelow=Infinity;
      const line=document.createElement('div');
      line.className='task-line';
      line.style.marginInlineStart=Math.min(depth,5)*14+'px';
      if(children){
        const toggle=createControl('button');
        const id=key(r),folded=collapsed.has(id);
        if(folded)hiddenBelow=depth;
        toggle.type='button';
        toggle.dataset.expand=id;
        toggle.innerHTML=codexIcon(folded?'chevronRight':'chevronDown');
        toggle.setAttribute('aria-expanded',String(!folded));
        toggle.setAttribute('aria-label',(folded?'展开':'收起')+r.title+' 的子任务');
        toggle.onclick=()=>{
          if(folded)collapsed.delete(id);else collapsed.add(id);
          render();
        };
        line.append(toggle);
      }
      const button=createControl('button');
      button.type='button';
      button.dataset.task=key(r);
      button.dataset.state=groups[r.status];
      button.title=r.title;
      const title=document.createElement('strong'),badge=document.createElement('span'),info=document.createElement('small');
      if(r.parent)title.innerHTML=codexIcon('childTask','inline-mark');
      title.append(r.parent?ui`${r.role||'子 Agent'} ${r.title}`:uiValue(r.title));
      badge.textContent=labels[r.status];
      info.append(uiList([r.profile.name,r.cwd,r.model]));
      const metric=content=>{
        const field=document.createElement('span');
        field.append(content);
        info.append(' ',field);
      };
      if(r.steps)metric(ui`计划 ${r.done}/${r.steps}`);
      if(Number.isFinite(r.tokens))metric(ui`${uiValue(r.tokens,r.tokens.toLocaleString())} Token`);
      if(Number.isFinite(r.duration))metric(uiValue(r.duration,taskTime(r.duration)));
      if(Number.isFinite(r.start)){
        const time=document.createElement('time');
        time.className='ui-value';
        time.dataset.i18nIgnore='';
        time.dataset.start=r.start;
        info.append(' ',time);
      }
      button.append(title,badge,info);
      button.onclick=()=>{
        if(r.profile.id!==current().id){
          window.open('/?'+new URLSearchParams({account:r.profile.id,thread:r.id}),'_blank','noopener');
          return;
        }
        dialog.close();
        void openThread(r.id,{id:r.id,cwd:r.cwd,cageOwner:current().id});
      };
      line.append(button);
      if(r.parent){
        const activity=taskActivity(r,current().id);
        if(activity&&openActivity){
          const detail=createControl('button');
          detail.type='button';
          detail.className='icon-button';
          detail.dataset.activity=key(r);
          detail.title='查看子任务活动';
          detail.setAttribute('aria-label',detail.title+' '+r.title);
          detail.innerHTML=codexIcon('list');
          detail.onclick=()=>openActivity(activity);
          line.append(detail);
        }
        const url=new URL(location.href);
        url.pathname='/';
        url.hash='';
        if(r.profile.id)url.searchParams.set('account',r.profile.id);
        url.searchParams.delete('threadOwner');
        url.searchParams.set('thread',r.id);
        const link=document.createElement('a');
        link.className='icon-button';
        link.href=url.href;
        link.target='_blank';
        link.rel='noopener';
        link.title='在新标签页打开子任务';
        link.setAttribute('aria-label',link.title+' '+r.title);
        link.innerHTML=codexIcon('externalLink');
        line.append(link);
      }
      fragment.append(line);
    }
    if(!tree.length&&loading&&!hasData)fragment.append(skeleton('正在读取任务…','list'));
    if(!tree.length&&!loading)fragment.append(issues.length?'没有可显示的任务，请刷新重试。':'没有符合条件的任务');
    list.replaceChildren(fragment);
    updateTimes();
    if(focused||toggleFocus||activityFocus){
      const target=Array.from(list.querySelectorAll('button')).find(b=>focused?b.dataset.task===focused:activityFocus?b.dataset.activity===activityFocus:b.dataset.expand===toggleFocus);
      target?.focus({preventScroll:true});
    }
  }
  function projects(){
    const previous=project.value;
    const paths=rows.filter(r=>!account.value||account.value===r.profile.id).map(r=>r.cwd).filter(Boolean);
    project.replaceChildren(new Option('全部项目',''));
    for(const path of [...new Set(paths)].sort())project.add(new Option(path,path));
    project.value=paths.includes(previous)?previous:'';
    filters[1].value=project.value;
  }
  async function refresh(){
    clearTimeout(timer);
    controller?.abort();
    controller=new AbortController();
    const ticket=++version;
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(8000)]);
    list.setAttribute('aria-busy','true');
    pending.clear();errors.clear();
    for(const profile of profiles)pending.add(profile.id);
    const publish=()=>{
      rows=profiles.flatMap(profile=>cache.get(profile.id)??[]);
      if(!pending.size)projects();
      render();
    };
    publish();
    await Promise.all(profiles.map(async profile=>{
      try{
        const response=await fetch(accountPath('/api/tasks',profile.id),{cache:'no-store',signal});
        if(!response.ok)throw Error();
        const data=await response.json();
        if(ticket!==version)return;
        if(!Array.isArray(data.rows))throw Error();
        cache.set(profile.id,data.rows.map(r=>({...r,profile})));
        if(data.partial)errors.set(profile.id,'部分任务不可用');
      }catch{
        if(ticket!==version)return;
        errors.set(profile.id,cache.has(profile.id)?'连接失败，显示上次结果':'连接失败');
      }
      pending.delete(profile.id);
      publish();
    }));
    if(ticket!==version)return;
    list.removeAttribute('aria-busy');
    timer=setTimeout(refresh,10000);
  }
  filters.forEach((filter,index)=>filter.subscribe(()=>{
    if(!dialog.open)return;
    collapsed.clear();
    if(index===0)projects();
    render();
  }));
  dialog.addEventListener('keydown',event=>{if(event.key==='Escape')event.stopPropagation()});
  get('[data-close]').onclick=()=>dialog.close();
  get('[data-refresh]').onclick=refresh;
  let clock;
  function showTasks(children=false){
    childrenOnly=children;
    get('#tasksTitle').textContent=children?'子 Agent 任务':'任务中心';
    render();
    collapsed.clear();
    dialog.showModal();
    clock=setInterval(updateTimes,1000);
    void refresh();
  };
  document.querySelector('#taskCenterButton').onclick=()=>showTasks();
  document.addEventListener('visibilitychange',()=>{
    if(!dialog.open)return;
    if(document.hidden){version++;controller?.abort();clearTimeout(timer)}
    else void refresh();
  });
  dialog.onclose=()=>{version++;controller?.abort();clearTimeout(timer);clearInterval(clock)};
  return showTasks;
}
