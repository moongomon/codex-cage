import {preferenceKey,accounts} from './account-routing.js';
function button(label, click){
  const el=document.createElement('button');
  el.className='cage-action'; el.type='button'; el.textContent=label;
  el.onclick=async event=>{
    event.stopPropagation();
    el.disabled=true;
    try{await click();}catch(error){window.alert(error.message);}
    finally{el.disabled=false;}
  };
  return el;
}

export function userQuestions(questions,submit){
  const card=document.createElement('form'),read=[];
  card.className='cage-questions';
  card.setAttribute('aria-label','回答 Codex 的问题');
  const send=document.createElement('button'),error=document.createElement('div');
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
    const text=document.createElement('input');
    text.type=q.isSecret?'password':'text';text.autocomplete='off';
    text.placeholder=q.options?.length?'或填写其他回答':'填写回答';
    text.setAttribute('aria-label',text.placeholder);
    for(const choice of q.options||[]){
      const option=typeof choice==='string'?{label:choice}:choice;
      if(!option?.label)continue;
      const label=document.createElement('label'),radio=document.createElement('input');
      radio.type='radio';radio.name='choice-'+index;radio.value=option.label;
      radio.onchange=()=>{text.value='';update()};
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
      if(text.value)field.querySelectorAll('input[type=radio]').forEach(node=>node.checked=false);
      update();
    };
    field.append(text);card.append(field);
    read.push(()=>[id,{answers:[field.querySelector(':checked')?.value||text.value.trim()]}]);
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

export function threadActions({rpc,state,changeProject,removeThread,renderThreads,renderHeader,refreshThreadList,openThread,startNewTask,titleOf}){
  const pinKey=accounts?.current.shared?'cage:shared-pins':preferenceKey('cage-pins');
  const pins=new Set(JSON.parse(localStorage.getItem(pinKey)||'[]'));
  if(accounts?.current.shared && !localStorage.getItem(pinKey)){
    for(const profile of accounts.profiles.filter(p=>p.shared)){
      for(const id of JSON.parse(localStorage.getItem(preferenceKey('cage-pins',profile.id))||'[]'))pins.add(id);
    }
    localStorage.setItem(pinKey,JSON.stringify([...pins]));
  }
  const dialog=document.createElement('dialog');dialog.className='cage-menu';
  document.body.append(dialog);
  const close=()=>dialog.close();
  function show(title,items){
    const heading=document.createElement('strong');heading.textContent=title;
    dialog.setAttribute('aria-label',title);
    dialog.replaceChildren(heading,...items,button('关闭',close));
    if(!dialog.open)dialog.showModal();
  }
  async function archived(cursor=null,previous=[]){
    const result=await rpc('thread/list',{archived:true,limit:50,cursor});
    const items=[...previous,...result.data.map(thread=>button('恢复 · '+titleOf(thread),async()=>{
      await rpc('thread/unarchive',{threadId:thread.id});close();await refreshThreadList();
    }))];
    show(items.length?'已归档':'没有已归档的会话',result.nextCursor?[...items,button('更多',()=>archived(result.nextCursor,items))]:items);
  }
  document.querySelector('#threadList').after(button('已归档的会话',()=>archived()));
  function menu(thread){
    const threadId=thread.id, pinId=thread.cageRoot||threadId;
    show(titleOf(thread),[
      button('更换项目',()=>{close();changeProject(thread)}),
      button('重命名',async()=>{
        const name=prompt('新的会话名称',titleOf(thread))?.trim();
        if(!name)return;
        await rpc('thread/name/set',{threadId,name});
        thread.name=name;
        if(state.active?.id===threadId){state.active.name=name;renderHeader();}
        renderThreads();close();
      }),
      button(pins.has(pinId)?'取消置顶':'在项目内置顶',()=>{
        if(pins.has(pinId))pins.delete(pinId);else pins.add(pinId);
        localStorage.setItem(pinKey,JSON.stringify([...pins]));renderThreads();close();
      }),
      button('从这里新开对话',async()=>{
        const result=await rpc('thread/fork',{threadId});
        close();await openThread(result.thread.id,result.thread);await refreshThreadList();
      }),
      button('归档',async()=>{
        await rpc('thread/archive',{threadId});close();removeThread(thread);
        if(state.active?.id===threadId)startNewTask();
        await refreshThreadList();
      }),
    ]);
  }
  return {pins, menu, archived};
}

export {renderIntegration} from './extensions.js';

export async function renderProject(page,rows,rpc,cwd,open){
  if(!['git-settings','worktrees'].includes(page))return;
  const list=document.createElement('div');list.className='cage-project';list.textContent='读取项目…';rows.replaceChildren(list);
  let draft='',author='';
  const act=async(action,params={})=>{
    const result=await rpc('host/project',{cwd,action,...params});
    if(!list.isConnected)return;
    if(result.target){open(result.target);return;}
    if(action==='commit')draft='';
    list.replaceChildren();
    const line=document.createElement('strong');line.textContent=cwd+' · '+(result.branch||'HEAD');list.append(line);
    if(page==='worktrees'){
      const info=document.createElement('pre');info.textContent=result.worktrees;
      list.append(info,button('从当前提交创建独立工作目录',()=>{
        const branch=prompt('新分支名称');if(branch)return act('worktree',{branch});
      }));
      return;
    }
    for(const [title,op] of [['切换分支','switch'],['新建分支','branch'],['拉取（仅快进）','pull'],['推送','push']]){
      list.append(button(title,()=>{
        if(['switch','branch'].includes(op)){const branch=prompt('分支名称');if(branch)return act(op,{branch});}
        else if(confirm(title+' · '+cwd+' · '+result.branch+'？'))return act(op);
      }));
    }
    for(const file of result.files){
      const row=document.createElement('div'),path=file.slice(3);
      row.append(file+' ');
      if(file[1]!==' ')row.append(button('暂存',()=>act('stage',{path})));
      if(![' ','?'].includes(file[0]))row.append(button('取消暂存',()=>act('unstage',{path})));
      list.append(row);
    }
    const identity=document.createElement('select');
    identity.append(new Option('使用 Git 配置',''),...(result.identities||[]).map(id=>new Option(id)));
    identity.setAttribute('aria-label','提交身份');
    identity.value=author;identity.onchange=()=>author=identity.value;
    const message=document.createElement('textarea');message.placeholder='提交说明';
    message.setAttribute('aria-label','提交说明');message.value=draft;message.oninput=()=>draft=message.value;
    list.append(identity,message,button('提交已暂存文件',()=>{
      if(!message.value.trim())throw Error('请填写说明');
      if(confirm('以 '+(identity.value||'Git 默认身份')+' 提交到 '+result.branch+'？'))return act('commit',{identity:identity.value,message:message.value});
    }));
  };
  try{await act('status');}catch(e){list.textContent=e.message;}
}

export {renderSchedules} from './schedules.js';
