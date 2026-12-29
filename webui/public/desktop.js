import {extractDialog} from './thread-extract.js';
import {ui} from './ui-values.js';
import {prefixControl,prefixFor} from './git-defaults.js';
import {button as actionButton,controlModel,dialogHeader} from './panel-kit.js';
import {skeleton,createControl,model} from './standard-controls.js';
import {repositoryFor,rememberRepository,repositoryPicker} from './repository-picker.js';
import {preferenceKey,accounts} from './account-routing.js';
function button(label,click){
  return actionButton(label,event=>{event.stopPropagation();return click()});
}

export function userQuestions(questions,submit){
  const card=document.createElement('form'),read=[];
  card.className='cage-questions';
  card.setAttribute('aria-label','回答 Codex 的问题');
  const send=createControl('button'),error=document.createElement('div');
  error.setAttribute('role','alert');
  send.type='submit';send.className='cage-action';send.textContent='提交回答';
  let pending=false;
  function update(){
    error.textContent='';
    send.disabled=pending||read.some(f=>!f()[1].answers[0]);
  }
  for(const [index,q] of questions.entries()){
    const id=q.id??String(index);
    const field=document.createElement('fieldset'),title=document.createElement('legend');
    if(q.header){
      const header=document.createElement('small');
      header.textContent=q.header;
      title.append(header);
    }
    title.append(q.question||q.title||'请回答');
    field.append(title);
    const selected=model(null),answer=q.isSecret?null:model('');
    const text=createControl('input',{type:q.isSecret?'password':'text',autocomplete:'off'},answer);
    text.placeholder=q.options?.length?'或填写其他回答':'填写回答';
    text.setAttribute('aria-label',text.placeholder);
    for(const choice of q.options||[]){
      const option=typeof choice==='string'?{label:choice}:choice;
      if(!option?.label)continue;
      const label=document.createElement('label');
      const radio=createControl('input',{type:'radio',name:'choice-'+index,value:option.label},selected);
      radio.onchange=()=>{
        if(answer)answer.value='';else text.value='';
        update();
      };
      const copy=document.createElement('span');
      copy.textContent=option.label;
      if(option.description){
        const description=document.createElement('small');
        description.textContent=option.description;
        copy.append(description);
      }
      label.append(radio,copy);field.append(label);
    }
    text.oninput=()=>{
      if(text.value)selected.value=null;
      update();
    };
    field.append(text);card.append(field);
    read.push(()=>[id,{answers:[selected.value??text.value.trim()]}]);
  }
  card.append(error,send);update();
  card.onsubmit=async event=>{
    event.preventDefault();
    if(pending||send.disabled)return;
    const answers=Object.fromEntries(read.map(f=>f()));
    pending=true;update();
    for(const field of card.querySelectorAll('fieldset'))field.disabled=true;
    try{await submit({answers});card.remove()}
    catch(reason){
      pending=false;
      for(const field of card.querySelectorAll('fieldset'))field.disabled=false;
      update();error.textContent=reason.message||'提交失败，请重试。';
    }
  };
  return card;
}

export function threadActions({rpc,threadAction,archiveRestored,archiveChanged:onArchive,turnActions,state,mark,unread,group,changeProject,removeThread,renderThreads,renderHeader,refreshThreadList,openThread,startNewTask,titleOf}){
  const pinKey=accounts?.current.shared?'cage:shared-pins':preferenceKey('cage-pins');
  const pins=new Set(JSON.parse(localStorage.getItem(pinKey)||'[]'));
  if(accounts?.current.shared && !localStorage.getItem(pinKey)){
    for(const profile of accounts.profiles.filter(p=>p.shared)){
      for(const id of JSON.parse(localStorage.getItem(preferenceKey('cage-pins',profile.id))||'[]'))pins.add(id);
    }
    try{localStorage.setItem(pinKey,JSON.stringify([...pins]))}catch{/* Retry migration on next load. */}
  }
  const dialog=document.createElement('dialog');dialog.className='cage-menu';
  document.body.append(dialog);
  const close=()=>dialog.close();
  let viewVersion=0;
  function show(title,items,archive=false){
    viewVersion++;
    dialog.classList.toggle('archive-list',archive);
    const contents=document.createElement('div');
    contents.className='menu-items';
    contents.append(...items);
    dialog.replaceChildren(dialogHeader(dialog,title),contents);
    if(!dialog.open)dialog.showModal();
  }
  async function archived(cursor=null,previous=[]){
    const pending=skeleton('读取归档会话…',cursor?'compact':'list');
    const scroll=dialog.querySelector('.menu-items')?.scrollTop;
    show('已归档',[...previous,pending],true);
    if(cursor)pending.parentElement.scrollTop=scroll;
    const ticket=viewVersion;
    let result;
    try{result=await rpc(accounts?.current.shared?'cage/list':'thread/list',{archived:true,limit:50,cursor})}
    catch(error){pending.textContent=error.message;pending.className='tool-error';return}
    if(ticket!==viewVersion||!dialog.open)return;
    const items=[...previous,...result.data.map(thread=>button(ui`恢复 ${titleOf(thread)}`,async()=>{
      await threadAction(thread,'thread/unarchive');close();archiveRestored?.(thread);await refreshThreadList();
    }))];
    const top=pending.parentElement.scrollTop;
    show(items.length?'已归档':'没有已归档的会话',result.nextCursor?[...items,button('更多',()=>archived(result.nextCursor,items))]:items,true);
    dialog.querySelector('.menu-items').scrollTop=top;
  }
  document.querySelector('#threadList').after(button('Archived sessions',()=>archived()));
  async function rename(thread){
    const name=prompt('新的会话名称',titleOf(thread))?.trim();
    if(!name)return;
    await threadAction(thread,'thread/name/set',{name});
    for(const row of [thread,...state.threads])if(row.id===thread.id)row.name=name;
    if(state.active?.id===thread.id){state.active.name=name;renderHeader()}
    renderThreads();close();
  }
  async function fork(thread){
    const before=state.active?.id;
    const result=await threadAction(thread,'thread/fork',{excludeTurns:true,deferGoalContinuation:true});
    close();
    if(before===state.active?.id)await openThread(result.thread.id,result.thread);
    await refreshThreadList();
  }
  async function archive(thread){
    await threadAction(thread,'thread/archive');
    close();removeThread(thread);onArchive?.(thread);
    if(state.active?.id===thread.id)startNewTask(true);
    await refreshThreadList();
  }
  function menu(thread){
    const threadId=thread.id, pinId=thread.cageRoot||threadId;
    const wasUnread=unread?.(thread);
    show(titleOf(thread),[
      ...(mark&&unread
        ?[button(wasUnread?'标为已读':'标为未读',async()=>{
          close();if(unread(thread)===wasUnread)mark(thread);
        })]:[]),
      ...(turnActions?.(thread,close)||[]),
      ...(group?[button('会话分组',()=>{close();group(thread)})]:[]),
      button('更换项目',()=>{close();changeProject(thread)}),
      button('重命名',()=>rename(thread)),
      button(pins.has(pinId)?'取消置顶':'在项目内置顶',()=>{
        if(pins.has(pinId))pins.delete(pinId);else pins.add(pinId);
        localStorage.setItem(pinKey,JSON.stringify([...pins]));renderThreads();close();
      }),
      button('Extract by feature',()=>{close();extractDialog({thread,title:titleOf(thread),rpc,state,openThread,refreshThreadList})}),
      button('会话消毒（完整导入）',async()=>{
        if(!confirm('将所属工作站的完整历史（含工具记录）导入新的独立会话？开头将加入恢复说明，提醒模型核对工作区和未完成事项。原会话保留，外部文件不会复制。'))return;
        const result=await threadAction(thread,'host/thread/import');
        close();await refreshThreadList();await openThread(result.thread.id,result.thread);
      }),
      button('从这里新开对话',()=>fork(thread)),
      button('归档',()=>archive(thread)),
    ]);
  }
  function archiveChanged(){
    if(dialog.open&&dialog.classList.contains('archive-list'))void archived();
  }
  return {pins,menu,archived,archiveChanged,rename,archive,fork};
}

export {renderIntegration} from './extensions.js';

export async function renderProject(page,rows,rpc,cwd,open){
  if(!['git-settings','worktrees'].includes(page))return;
  const list=document.createElement('div');list.className='cage-project';list.replaceChildren(skeleton('读取项目…'));rows.replaceChildren(list);
  const origin=cwd;
  cwd=repositoryFor(origin);
  const choose=path=>{
    if(!list.isConnected)return;
    cwd=path;
    draft=author='';
    list.replaceChildren(skeleton('读取项目…'));
    return load();
  };
  let draft='',author='';
  const act=async(action,params={})=>{
    const result=await rpc('host/project',{cwd,action,...params});
    if(!list.isConnected)return;
    if(action==='status')rememberRepository(origin,cwd);
    if(result.target){open(result.target);return;}
    if(action==='commit')draft='';
    list.replaceChildren();
    const line=document.createElement('strong');line.append(ui`${cwd} ${result.branch||'HEAD'}`);list.append(line,button('切换仓库',()=>{
      if(draft&&!confirm('放弃未提交的说明并切换仓库？'))return;
      list.replaceChildren(repositoryPicker(rpc,choose));
    }));
    list.append(prefixControl(result.root||cwd,page==='worktrees'));
    if(page==='worktrees'){
      const info=document.createElement('pre');info.textContent=result.worktrees;
      list.append(info,button('从当前提交创建独立工作目录',()=>{
        const branch=prompt('新分支名称',prefixFor(result.root||cwd,true));if(branch)return act('worktree',{branch});
      }));
      return;
    }
    for(const [title,op] of [['切换分支','switch'],['新建分支','branch'],['拉取（仅快进）','pull'],['推送','push']]){
      list.append(button(title,()=>{
        if(['switch','branch'].includes(op)){const branch=prompt('分支名称',op==='branch'?prefixFor(result.root||cwd):'');if(branch)return act(op,{branch});}
        else if(confirm(title+' '+cwd+' '+result.branch+'？'))return act(op);
      }));
    }
    for(const file of result.files){
      const row=document.createElement('div'),path=file.slice(3);
      row.append(file+' ');
      if(file[1]!==' ')row.append(button('暂存',()=>act('stage',{path})));
      if(![' ','?'].includes(file[0]))row.append(button('取消暂存',()=>act('unstage',{path})));
      list.append(row);
    }
    const identity=createControl('select');
    identity.append(new Option('使用 Git 配置',''),...(result.identities||[]).map(id=>new Option(id)));
    identity.setAttribute('aria-label','提交身份');
    identity.value=author;controlModel(identity).subscribe(value=>author=value);
    const message=createControl('textarea');message.placeholder='提交说明';
    message.setAttribute('aria-label','提交说明');message.value=draft;controlModel(message).subscribe(value=>draft=value);
    list.append(identity,message,button('提交已暂存文件',()=>{
      if(!message.value.trim())throw Error('请填写说明');
      if(confirm('以 '+(identity.value||'Git 默认身份')+' 提交到 '+result.branch+'？'))return act('commit',{identity:identity.value,message:message.value});
    }));
  };
  async function load(){
    try{await act('status')}catch(e){
      if(list.isConnected)list.replaceChildren(repositoryPicker(rpc,choose,e));
    }
  }
  await load();
}

export {renderSchedules} from './schedules.js';
