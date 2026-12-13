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
  const card=document.createElement('form');
  card.className='cage-questions';
  const read=[];
  for(const q of questions){
    const field=document.createElement('fieldset'), title=document.createElement('legend');
    title.textContent=q.question; field.append(title);
    let selected='';
    const text=document.createElement('input');
    text.type=q.isSecret?'password':'text'; text.autocomplete='off'; text.placeholder='填写回答';
    for(const option of q.options||[]){
      const label=document.createElement('label'), radio=document.createElement('input');
      radio.type='radio';radio.name=q.id;
      radio.onchange=()=>{selected=option.label;text.value='';text.required=false;};
      label.append(radio,option.label+' · '+option.description);field.append(label);
    }
    text.required=true;
    text.oninput=()=>{
      selected='';text.required=true;
      field.querySelectorAll('input[type=radio]').forEach(node=>node.checked=false);
    };
    field.append(text);card.append(field);
    read.push(()=>[q.id,{answers:[selected||text.value.trim()]}]);
  }
  const send=document.createElement('button');send.className='cage-action';send.textContent='提交回答';card.append(send);
  card.onsubmit=async e=>{
    e.preventDefault();
    const answers=Object.fromEntries(read.map(f=>f()));
    if(Object.values(answers).some(v=>!v.answers[0]))return;
    send.disabled=true;
    try{await submit({answers});card.remove();}
    catch(error){send.disabled=false;window.alert(error.message);}
  };
  return card;
}

export function threadActions({rpc,state,removeThread,renderThreads,renderHeader,refreshThreadList,openThread,startNewTask,titleOf}){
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
  return {pins, menu};
}

export async function renderIntegration(page,rows,rpc,cwd){
  const method={'plugins-settings':'plugin/installed','skills-settings':'skills/list',connections:'mcpServerStatus/list'}[page];
  if(!method)return;
  const list=document.createElement('div');rows.replaceChildren(list);list.textContent='正在读取…';
  try{
    const params=page==='connections'?{}:{cwds:cwd?[cwd]:[]};
    if(page==='skills-settings')params.forceReload=true;
    const result=await rpc(method,params);
    let entries;
    if(page==='plugins-settings')entries=result.marketplaces.flatMap(m=>m.plugins);
    else if(page==='skills-settings')entries=result.data.flatMap(m=>m.skills);
    else entries=result.data;
    list.textContent=entries.length?'':'没有找到项目';
    if(page==='connections'){
      list.append(button('重新加载 MCP 配置',async()=>{
        await rpc('config/mcpServer/reload',{});
        if(list.isConnected)await renderIntegration(page,rows,rpc,cwd);
      }));
    }
    if(page==='plugins-settings'){
      list.append(button('浏览可用插件',async()=>{
        const catalog=await rpc('plugin/list',params);
        const available=document.createElement('div');
        for(const market of catalog.marketplaces){
          for(const plugin of market.plugins.filter(x=>!x.installed)){
            available.append(button('安装 · '+plugin.name,async()=>{
              if(!confirm('从 '+market.name+' 安装 '+plugin.name+'？'))return;
              await rpc('plugin/install',{pluginName:plugin.name,...(market.path?{marketplacePath:market.path}:{remoteMarketplaceName:market.name})});
              if(list.isConnected)await renderIntegration(page,rows,rpc,cwd);
            }));
          }
        }
        if(!available.children.length)available.textContent='没有可安装的插件';
        list.querySelector('.cage-catalog')?.remove();available.className='cage-catalog';list.append(available);
      }));
    }
    for(const item of entries){
      const row=document.createElement('div');row.className='settings-row';
      const name=document.createElement('span');name.textContent=item.name;
      name.title=item.description||'';row.append(name);
      if(page==='skills-settings'){
        row.append(button(item.enabled?'停用':'启用',async()=>{
          await rpc('skills/config/write',{path:item.path,enabled:!item.enabled});
          if(list.isConnected)await renderIntegration(page,rows,rpc,cwd);
        }));
      }else if(page==='connections')row.append(item.authStatus+' · '+Object.keys(item.tools||{}).length+' 个工具');
      else row.append(item.enabled?'已启用':'已停用',button('卸载',async()=>{
        if(!confirm('卸载 '+item.name+'？'))return;
        await rpc('plugin/uninstall',{pluginId:item.id});
        if(list.isConnected)await renderIntegration(page,rows,rpc,cwd);
      }));
      list.append(row);
    }
  }catch(error){list.textContent=error.message;}
}

export async function renderProject(page,rows,rpc,cwd,open){
  if(!['git-settings','worktrees'].includes(page))return;
  const list=document.createElement('div');list.className='cage-project';list.textContent='读取项目…';rows.replaceChildren(list);
  const act=async(action,params={})=>{
    const result=await rpc('host/project',{cwd,action,...params});
    if(!list.isConnected)return;
    if(result.target){open(result.target);return;}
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
    const message=document.createElement('textarea');message.placeholder='提交说明';
    list.append(identity,message,button('提交已暂存文件',()=>{
      if(!message.value.trim())throw Error('请填写说明');
      if(confirm('以 '+(identity.value||'Git 默认身份')+' 提交到 '+result.branch+'？'))return act('commit',{identity:identity.value,message:message.value});
    }));
  };
  try{await act('status');}catch(e){list.textContent=e.message;}
}

export async function renderSchedules(rows,rpc,cwd,open){
  const list=document.createElement('div'); list.className='cage-project';list.textContent='正在读取…';rows.replaceChildren(list);
  const update=async params=>{
    const {jobs,zone}=await rpc('host/schedules',params);
    if(!list.isConnected)return;
    list.replaceChildren();
    const title=document.createElement('strong');
    title.textContent='每天运行 · '+zone+' · 只读检查'+(accounts?' · '+accounts.current.name:'');
    const time=document.createElement('input');time.type='time';time.value='09:00';
    const text=document.createElement('textarea');text.placeholder='例如，整理昨天的代码变更';
    list.append(title,cwd,text,time,button('创建任务',()=>{
      if(text.value.trim()&&confirm('每天 '+time.value+' 在 '+cwd+' 中运行？会消耗账号额度。'))
        return update({action:'add',cwd,time:time.value,text:text.value});
    }),button('刷新',()=>update({action:'list'})));
    for(const job of jobs){
      const row=document.createElement('div');
      row.textContent=job.time+' · '+job.cwd+'\n'+job.text+'\n';
      if(job.needsOwner)row.append('旧版任务已暂停。请只在一个账号中启用。');
      row.append(button(job.enabled?'暂停':'恢复',()=>{
        if(job.needsOwner&&!confirm('确定由当前账号每天执行？请先确认其他账号未启用同一任务。'))return;
        return update({action:'toggle',id:job.id});
      }),
        button('删除',()=>{if(confirm('删除此定时任务？'))return update({action:'remove',id:job.id});}));
      for(const run of job.runs){
        const label=run.day+' · '+run.status;
        row.append(document.createElement('br'),run.threadId?button(label,()=>open(run.threadId)):label);
      }
      list.append(row);
    }
  };
  try{await update({action:'list'});}catch(e){list.textContent=e.message;}
}
