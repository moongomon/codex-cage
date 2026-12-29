import {previewTitles,titleMessages} from './thread-retitle.js';
import styles from './thread-sidebar.css' with {type:'text'};
import {loadedDescendants,archivePages,eligible,filteredThreads,layouts,moveItem,orderedGroups,readView,recycleBin,rootOf,threadBatch} from './thread-sidebar.js';
import {node,field,choice,dialogHeader,skeleton,labeled} from './panel-kit.js';
import {matchesThread} from './thread-history.js';
import {threadWriter} from './account-routing.js';
import {codexIcon} from './codex-icons.js';
import {setIconLabel} from './standard-controls.js';
import {uiValue} from './ui-values.js';

const labels={
  group:['Group by','Workspace','Workspace tree','Single list'],
  sort:['Sort by','Manual order','Recently updated'],
  filter:['Show chats','Hide archived','Include archived','Archived only','Trash']
};
const messages={
  ...titleMessages,
  'Chat options':'会话选项','Chat options for “{title}”':'会话选项 “{title}”',
  'Mark as read':'标为已读','Mark as unread':'标为未读','Move to group':'移入分组',
  'Group by project':'按项目显示','Apply to selected':'应用到所选会话',
  'Loaded forks and descendants: {count}. Unloaded chats may also be affected.':'已加载的分叉和后代会话共 {count} 个。未加载的会话也可能受影响。',
  'Manage chats':'批量管理会话','Chat view':'会话视图','Group by':'分组方式','Workspace':'工作区',
  'Workspace tree':'工作区树','Single list':'单列表','Sort by':'排序方式','Manual order':'手动排序',
  'Recently updated':'最近更新','Show chats':'筛选会话','Hide archived':'隐藏已归档',
  'Include archived':'全部会话（含归档）','Archived only':'仅显示已归档','Trash':'回收站',
  'Move to trash':'移入回收站',
  'Drag to reorder chats or use the up and down arrow keys':'拖动调整会话顺序，也可使用上下方向键',
  'Drag to reorder groups or use the up and down arrow keys':'拖动调整分组顺序，也可使用上下方向键',
  'Restore chat':'恢复会话',
  'Archive selected':'批量归档','Restore selected':'批量恢复','Select all':'全选','Clear selection':'取消全选',
  'Selected':'已选','Selectable':'可选','Close':'关闭','Completed':'已完成','Skipped':'已跳过','Archived':'已归档',
  'Permanently delete':'永久删除','Search loaded chats by title or path':'按名称或路径搜索已加载的会话',
  'Move “{title}” to trash? Recover it from Archived sessions.':'将“{title}”移入回收站？可从已归档的会话恢复。',
  'Move {count} chats to trash? Recover them from Archived sessions.':'将所选的 {count} 个会话移入回收站？可从已归档的会话恢复。',
  'Restore “{title}”?':'恢复会话“{title}”？',
  'Trash labels are saved in this browser. Chats stay in Archived sessions.':'回收站标记保存在本浏览器，会话仍保留在已归档的会话中。',
  'Working chats are unavailable.':'运行中的会话暂不可操作。',
  'Cannot save this view in this browser.':'无法在本浏览器中保存此视图。',
  'Cannot update trash labels. Check Archived sessions.':'无法更新回收站标记，请查看已归档的会话。',
  'Stopped. Check active and archived chats before trying again.':'操作已停止，请核对当前会话和归档后再试。',
  'Loading archived chats…':'正在加载归档会话…','More archived chats':'加载更多归档会话',
  'Retry loading archives':'重试加载归档会话','Some accounts are offline. Retry':'部分账号离线，重试加载',
  'Refresh archives':'刷新归档','Restore':'恢复','Move “{title}” to trash':'将“{title}”移入回收站',
  'Permanently delete “{title}”? This cannot be undone.':'确定永久删除“{title}”？此操作无法撤销。',
  'Active chats':'未归档','Done':'完成','Processing chats…':'正在处理会话…'
};

function control(text,action,cls='cage-action'){
  const el=node('button',text,cls);
  el.onclick=event=>{event.stopPropagation();action(event)};
  return el;
}
function popup(title,cls,t){
  const dialog=node('dialog',null,'cage-menu '+cls);
  dialog.dataset.i18nIgnore='';
  const header=dialogHeader(dialog,t(title));
  setIconLabel(header.lastElementChild,t('Close'));
  dialog.append(header);
  dialog.onclick=event=>event.stopPropagation();
  document.body.append(dialog);
  dialog.addEventListener('close',()=>dialog.remove());
  return dialog;
}

export function threadManager({list,i18n,scope,shared,state,groups,pins,current,project,projectName,shortPath,titleOf,
  expansion,saveExpansion,renderRow,render,renamed,reading,activeRows,historyControls,perform,rpc,removed,restored,purge,refresh,toast}){
  document.head.append(node('style',styles));
  i18n.register(messages);
  const t=i18n.t,viewKey=scope+':view',binKey=scope+':trash';
  const bin=recycleBin(localStorage,binKey);
  let view=readView(null),batchDialog;
  function read(){
    try{view=readView(localStorage.getItem(viewKey))}catch{}
  }
  read();
  function save(){
    try{localStorage.setItem(viewKey,JSON.stringify(view))}catch{toast(t('Cannot save this view in this browser.'))}
    render();
  }
  const archives=archivePages(cursor=>rpc(shared?'cage/list':'thread/list',{archived:true,limit:50,cursor}));
  const tools=node('div',null,'thread-view-tools');
  tools.dataset.i18nIgnore='';
  const manage=control('',openBatch,'sidebar-row'),options=control('',openView,'sidebar-row');
  tools.append(manage,options);
  manage.id='manageThreads';options.id='threadView';
  for(const el of [manage,options])el.setAttribute('aria-haspopup','dialog');
  list.before(tools);
  function updateToolbar(){
    manage.innerHTML=codexIcon('list');
    manage.append(node('span',t('Manage chats')));
    const filter=view.filter==='active'?'Chat view':labels.filter[layouts.filter.indexOf(view.filter)+1];
    options.replaceChildren(node('span',t(filter)));
    options.insertAdjacentHTML('beforeend',codexIcon('chevronDown'));
    options.title=t('Chat view');
  }
  updateToolbar();
  i18n.subscribe(()=>{updateToolbar();render()});
  window.addEventListener('storage',e=>{
    if(!e.key||e.key===viewKey){read();render()}
    if(!e.key||e.key.startsWith(binKey+':'))invalidate();
  });

  function selector(name,value,choices=layouts[name]){
    const [label,...names]=labels[name];
    return choice(t(label),choices.map(id=>[id,t(names[layouts[name].indexOf(id)])]),value);
  }
  function openView(){
    const dialog=popup('Chat view','thread-view-dialog',t);
    for(const name of Object.keys(layouts)){
      const input=selector(name,view[name]);
      input.name=name;
      input.onchange=()=>{
        view[name]=input.value;
        if(name==='filter')archives.reset();
        save();
      };
      dialog.append(labeled(input));
    }
    dialog.append(control(t('Done'),()=>dialog.close()));
    dialog.showModal();
  }

  function invalidate(){
    if(batch.busy)return;
    archives.reset();render();
  }
  function archivedControls(host){
    const page=archives.current;
    if(!page.ready&&!page.loading&&!page.error)void archives.load().then(render);
    if(page.loading){host.append(skeleton(t('Loading archived chats…'),'inline'));return}
    if(page.error||page.cursor){
      const label=page.error?'Retry loading archives':page.unavailable?'Some accounts are offline. Retry':'More archived chats';
      const button=control(t(label),()=>{
        void archives.load().then(render);render();
      },'cage-action history-more');
      if(page.error)button.title=page.error.message;
      host.append(button);
    }
  }
  function selectedRows(filter,query='',modal=false){
    const source=activeRows(modal);
    const archived=archives.current.rows.filter(row=>!query||matchesThread(row,query));
    const live=modal&&query?source.filter(row=>matchesThread(row,query)):source;
    return filteredThreads(live,archived,filter,bin);
  }
  function isCurrent(row){
    const source=row.archived?archives.current.rows:[...activeRows(true),...activeRows()];
    return matchesCurrent(row,source.find(t=>rootOf(t)===rootOf(row)));
  }
  function matchesCurrent(row,current){
    return !!current&&current.id===row.id&&current.cageOwner===row.cageOwner&&
      !current.ephemeral&&current.status?.type!=='active'&&
      !(state.active?.id===row.id&&state.active.status?.type==='active');
  }
  const batch=threadBatch({bin,perform,isCurrent,confirmed:(row,operation)=>{
    if(operation==='restore')restored(row);
    else if(!row.archived)removed(row);
  }});
  async function execute(operation,rows){
    if(batch.busy||!rows.length)return;
    if(operation==='delete'){
      const text=rows.length===1?t('Move “{title}” to trash? Recover it from Archived sessions.',{title:titleOf(rows[0])}):
        t('Move {count} chats to trash? Recover them from Archived sessions.',{count:rows.length});
      if(!confirm(text))return;
    }
    const work=batch.run(operation,rows);
    batchDialog?.draw();
    const result=await work;
    const status=node('span',null,'thread-batch-result');
    status.append(t('Completed'),uiValue(result.done));
    if(result.skipped)status.append(t('Skipped'),uiValue(result.skipped));
    if(result.error)status.append(t('Stopped. Check active and archived chats before trying again.'),uiValue(result.error.message));
    if(result.markFailed)status.append(t('Cannot update trash labels. Check Archived sessions.'));
    if(batchDialog)batchDialog.finish(status);
    else toast(status);
    invalidate();
    await refresh();
  }
  function archiveRestored(thread){
    try{bin.set(thread,false)}catch{toast(t('Cannot update trash labels. Check Archived sessions.'))}
    restored(thread);invalidate();
  }

  function openBatch(){
    if(batchDialog||batch.busy)return;
    const dialog=popup('Manage chats','thread-batch-dialog',t);
    const filter=selector('filter',view.filter==='all'?'active':view.filter,['active','archived','trash']);
    filter.options[0].text=t('Active chats');
    const query=field(t('Search loaded chats by title or path'),'','search');
    const fields=node('div',null,'thread-batch-fields'),bar=node('div',null,'thread-batch-actions');
    const items=node('div',null,'menu-items'),status=node('div'),hint=node('small');
    const count=node('div',null,'thread-batch-count');
    status.setAttribute('role','status');
    const selection=new Map();
    const all=control('',()=>{toggleAll();draw()});
    const apply=control('',()=>execute(filter.value==='active'?'archive':'restore',[...selection.values()]));
    const retitle=control(t('Regenerate titles'),()=>{
      if(batch.busy||!selection.size||filter.value!=='active')return;
      const rows=[...selection.values()].map(row=>({...row}));
      previewTitles(popup('Regenerate titles','thread-retitle-dialog',t),rows,{
        t,titleOf,rpc,isCurrent,
        settled(row,name){
          selection.delete(rootOf(row));
          if(name)renamed(row,name);
          else draw();
        },
        refresh
      });
    });
    const trash=control(t('Move to trash'),()=>execute('delete',[...selection.values()]),'cage-action thread-danger');
    const local=choice(t('Apply to selected'),[
      ['read',t('Mark as read')],['unread',t('Mark as unread')],['project',t('Group by project')],
      ...groups.all.map(g=>[g.id,t('Move to group')+' '+g.name])
    ]);
    const update=control(t('Apply to selected'),()=>{
      const current=new Map(activeRows(true).map(row=>[rootOf(row),row]));
      const rows=[...selection.values()].filter(row=>matchesCurrent(row,current.get(rootOf(row))));
      if(!rows.length||batch.busy)return;
      try{
        const action=local.value;
        if(action==='read'||action==='unread'){
          for(const row of rows)if(reading.unread(row)!==(action==='unread'))reading.toggle(row);
        }else groups.change('move',{id:action==='project'?null:action,threadIds:rows.map(rootOf)});
        status.replaceChildren(t('Completed'),' ',uiValue(rows.length));
        selection.clear();render();
      }catch(error){status.replaceChildren(uiValue(error.message))}
    });
    const reload=control(t('Refresh archives'),()=>{selection.clear();invalidate()});
    let visible=[];
    function toggleAll(){
      if(selection.size===visible.length)selection.clear();
      else for(const row of visible)selection.set(rootOf(row),row);
    }
    function counts(){
      all.textContent=t(selection.size&&selection.size===visible.length?'Clear selection':'Select all');
      all.disabled=!visible.length;
      retitle.disabled=update.disabled=local.disabled=apply.disabled=trash.disabled=!selection.size;
      count.replaceChildren(t('Selected'),uiValue(selection.size),t('Selectable'),uiValue(visible.length));
    }
    function draw(){
      const busy=batch.busy;
      fields.inert=bar.inert=items.inert=busy;
      dialog.querySelector('header button').disabled=busy;
      if(busy){status.textContent=t('Processing chats…');return}
      const active=filter.value==='active';
      apply.textContent=t(active?'Archive selected':'Restore selected');
      hint.textContent=t(active?'Working chats are unavailable.':'Trash labels are saved in this browser. Chats stay in Archived sessions.');
      if(active)hint.append(' ',t('Each preview uses a model request on the chat’s workstation.'));
      retitle.hidden=local.hidden=update.hidden=!active;trash.hidden=filter.value==='trash';reload.hidden=active;
      const rows=selectedRows(filter.value,query.value.trim().toLowerCase(),true);
      // This draw uses one live list snapshot. Recheck the writer before each RPC.
      visible=rows.filter(row=>eligible(row,active?'archive':'restore')&&
        !(state.active?.id===row.id&&state.active.status?.type==='active'));
      const valid=new Map(visible.map(row=>[rootOf(row),row]));
      for(const [id,row] of selection)if(!matchesCurrent(row,valid.get(id)))selection.delete(id);
      const focus=items.contains(document.activeElement)?document.activeElement.dataset.id:null;
      const scroll=items.scrollTop;
      items.replaceChildren();
      for(const row of rows){
        const line=node('label',null,'thread-batch-line'),check=field(titleOf(row),selection.has(rootOf(row)),'checkbox');
        check.dataset.id=row.id;check.disabled=!valid.has(rootOf(row));
        check.onchange=()=>{if(check.checked)selection.set(rootOf(row),row);else selection.delete(rootOf(row));counts()};
        const copy=node('span'),meta=node('small');
        copy.append(uiValue(titleOf(row)));
        for(const value of [threadWriter(row),row.cwd])if(value)meta.append(uiValue(value));
        copy.append(meta);line.append(check,copy);items.append(line);
      }
      if(active)historyControls(items,false);
      else archivedControls(items);
      if(!rows.length&&!items.childElementCount)items.append(node('div',t('No matching tasks'),'list-state'));
      if(focus)items.querySelector('input[data-id="'+CSS.escape(focus)+'"]')?.focus({preventScroll:true});
      items.scrollTop=scroll;
      counts();
    }
    filter.onchange=query.oninput=()=>{selection.clear();status.replaceChildren();items.scrollTop=0;draw()};
    fields.append(filter,query);bar.append(all,retitle,apply,trash,reload,local,update);
    dialog.append(fields,bar,count,hint,items,status);
    dialog.oncancel=event=>{if(batch.busy)event.preventDefault()};
    dialog.onclose=()=>{batchDialog=null};
    batchDialog={draw,finish(message){selection.clear();status.replaceChildren(message)}};
    archives.reset();draw();dialog.showModal();query.focus();
  }

  let cancelDrag;
  function movement(holder,ids,index,key){
    if(view.sort!=='manual'||ids.length<2)return;
    const folders=key==='folders',attr=folders?'data-project':'data-root';
    const handle=node('button',null,'thread-order');
    setIconLabel(handle,t(folders?'Drag to reorder groups or use the up and down arrow keys':
      'Drag to reorder chats or use the up and down arrow keys'));
    handle.setAttribute('aria-keyshortcuts','ArrowUp ArrowDown');
    handle.onclick=e=>e.stopPropagation();
    handle.oncontextmenu=e=>{e.preventDefault();e.stopPropagation()};
    function move(delta,keyboard=false){
      const order=moveItem(view[key],ids,index,delta);
      if(order===view[key]||!handle.isConnected)return;
      view[key]=order;
      save();
      if(keyboard)list.querySelector('['+attr+'="'+CSS.escape(ids[index])+'"] > .thread-order')?.focus();
    }
    handle.onkeydown=e=>{
      e.stopPropagation();
      if(e.key!=='ArrowUp'&&e.key!=='ArrowDown')return;
      e.preventDefault();
      if(!cancelDrag)move(e.key==='ArrowUp'?-1:1,true);
    };
    handle.onpointerdown=start=>{
      if(start.button!==0||!start.isPrimary||cancelDrag)return;
      const scroller=list.closest('.sidebar-scroll'),id=start.pointerId;
      const controller=new AbortController(),options={signal:controller.signal};
      let target,delta=0,frame,dragging=false;
      handle.setPointerCapture(id);
      function cancel(){
        controller.abort();
        cancelAnimationFrame(frame);
        target?.removeAttribute('data-drop');
        holder.classList.remove('thread-dragging');
        cancelDrag=null;
      }
      cancelDrag=cancel;
      // Only siblings from the same visible ordering (including pin status) are valid.
      function locate(x,y){
        let row=document.elementFromPoint(x,y);
        while(row&&row.parentElement!==holder.parentElement)row=row.parentElement;
        const next=row?ids.indexOf(row.getAttribute(attr)):-1;
        delta=next<0?0:next-index;
        if(target!==row){
          target?.removeAttribute('data-drop');
          target=row;
          if(delta)target.dataset.drop=delta<0?'before':'after';
        }
      }
      function track(x,y){
        cancelAnimationFrame(frame);
        locate(x,y);
        const rect=scroller.getBoundingClientRect();
        if(x<rect.left||x>rect.right||y<rect.top||y>rect.bottom)return;
        const step=y<rect.top+32?-8:y>rect.bottom-32?8:0;
        if(step)frame=requestAnimationFrame(()=>{
          const before=scroller.scrollTop;
          scroller.scrollTop+=step;
          if(scroller.scrollTop!==before)track(x,y);
        });
      }
      handle.addEventListener('pointermove',e=>{
        if(e.pointerId!==id)return;
        if(!dragging){
          if(Math.abs(e.clientY-start.clientY)<4)return;
          dragging=true;
          holder.classList.add('thread-dragging');
        }
        track(e.clientX,e.clientY);
      },options);
      handle.addEventListener('pointerup',e=>{
        if(e.pointerId!==id)return;
        if(dragging)locate(e.clientX,e.clientY);
        cancel();
        if(delta)move(delta);
      },options);
      for(const name of ['pointercancel','lostpointercapture'])
        handle.addEventListener(name,e=>{if(e.pointerId===id)cancel()},options);
      window.addEventListener('blur',cancel,options);
      window.addEventListener('keydown',e=>{
        if(e.key==='Escape'){e.preventDefault();cancel()}
      },{...options,capture:true});
    };
    holder.append(handle);
  }
  function archivedRow(thread){
    const row=node('div',null,'thread-item thread-archived'),title=titleOf(thread);
    row.dataset.id=thread.id;
    const restore=()=>{
      if(!batch.busy&&confirm(t('Restore “{title}”?',{title})))void execute('restore',[thread]);
    };
    const name=control(titleOf(thread,{fullName:true}),restore,'thread-name');
    name.title=[title,thread.cwd].filter(Boolean).join(' — ');
    const meta=node('span',null,'thread-meta'),trash=bin.has(thread);
    meta.append(node('span',t(trash?'Trash':'Archived')));
    const writer=threadWriter(thread);
    if(writer)meta.append(uiValue(writer));
    row.append(name,meta,control(t('Restore'),restore,'thread-restore'));
    const remove=control('',async()=>{
      if(batch.busy||!isCurrent(thread))return;
      if(!trash)return execute('delete',[thread]);
      const count=loadedDescendants(thread,[...state.threads,...archives.current.rows]);
      const warning=t('Loaded forks and descendants: {count}. Unloaded chats may also be affected.',{count});
      if(!bin.has(thread)||!confirm(t('Permanently delete “{title}”? This cannot be undone.',{title})+'\n'+warning))return;
      remove.disabled=true;
      try{
        if(await purge(thread))bin.set(thread,false);
      }finally{remove.disabled=false;invalidate()}
    },'thread-delete');
    remove.title=t(trash?'Permanently delete':'Move to trash');
    remove.setAttribute('aria-label',remove.title);
    remove.innerHTML=codexIcon('trash');
    row.append(remove);
    return row;
  }

  function paint(host,level,query,depth=0){
    const folders=level.map(g=>g.key);
    level.forEach((group,index)=>{
      const section=node('section',null,'sidebar-project-group'),key=group.key;
      section.dataset.project=key;
      section.style.setProperty('--thread-depth',String(Math.min(depth,4)));
      const flat=view.group==='flat',named=groups.name(key);
      const children=node('div',null,'sidebar-project-threads');
      const expanded=flat||!!query||(Object.hasOwn(expansion,key)?expansion[key]:
        group.current||!!named||view.group==='tree'||view.filter!=='active');
      const heading=control('',()=>{
        const next=heading.getAttribute('aria-expanded')!=='true';
        expansion[key]=next;saveExpansion();expand(next);
      },'sidebar-project-row');
      heading.title=named||(key==='__tasks__'?t('Tasks'):shortPath(key));
      heading.dataset.i18nIgnore='';
      heading.innerHTML=codexIcon(key==='__tasks__'?'messageSquare':'folderOpen');
      const title=node('span');
      title.append(named?uiValue(named):key==='__tasks__'?t('Tasks'):uiValue(projectName(key)));
      heading.append(title);
      heading.insertAdjacentHTML('beforeend',codexIcon('chevronRight','sidebar-project-chevron'));
      function expand(value){
        heading.setAttribute('aria-expanded',String(value));
        children.inert=!value;
        children.setAttribute('aria-hidden',String(!value));
        children.classList.toggle('expanded',value);
      }
      expand(expanded);
      children.style.setProperty('--sidebar-thread-count',String(group.threads.length));
      if(!flat){section.append(heading);movement(section,folders,index,'folders')}
      const pinned=group.threads.filter(t=>pins.has(rootOf(t))).map(rootOf);
      const regular=group.threads.filter(t=>!pins.has(rootOf(t))).map(rootOf);
      group.threads.forEach((thread,index)=>{
        const row=thread.archived?archivedRow(thread):renderRow(thread,query);
        row.dataset.root=rootOf(thread);
        const first=index<pinned.length;
        movement(row,first?pinned:regular,first?index:index-pinned.length,'chats');
        children.append(row);
      });
      paint(children,group.children,query,depth+1);
      section.append(children);host.append(section);
    });
  }

  function draw(query,preview){
    cancelDrag?.();
    updateToolbar();
    list.dataset.group=view.group;list.dataset.sort=view.sort;list.dataset.filter=view.filter;
    const rows=selectedRows(view.filter,query);
    const ordered=orderedGroups(rows,view,{pins,groups,project,current:current(),active:state.active?.id});
    list.replaceChildren();
    paint(list,ordered,query);
    if(view.filter==='active'||view.filter==='all'){
      if(!query)preview();
      historyControls(list);
    }
    if(view.filter!=='active')archivedControls(list);
    if(!list.children.length)list.append(node('div',t('No matching tasks'),'list-state'));
    batchDialog?.draw();
  }
  function archived(thread){
    try{bin.set(thread,false)}catch{toast(t('Cannot update trash labels. Check Archived sessions.'))}
    invalidate();
  }
  return {draw,invalidate,archived,archiveRestored,trash:thread=>execute('delete',[thread])};
}
