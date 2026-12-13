import { accounts, accountPath, sessionDraft, preferenceKey } from './account-routing.js';

const node = (tag, text, cls) => {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (cls) el.className = cls;
  return el;
};
const button = (text, action) => {
  const el = node('button',text,'cage-action');
  el.type = 'button';
  el.onclick = action;
  return el;
};

async function profileData(profile, path, body) {
  const response = await fetch(accountPath(path,profile.id), {
    cache:'no-store',signal:AbortSignal.timeout(12000),
    ...(body ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)} : {}),
  });
  if (!response.ok) throw Error('工作站暂时不可用');
  const data = await response.json();
  if (data.error) throw Error(data.error);
  return data;
}

const rpc = async (profile,method,params = {}) =>
  (await profileData(profile,'/api/rpc',{id:1,method,params})).result;

export function usageText(usage) {
  const limits = usage?.rateLimitsByLimitId?.codex ?? usage?.rateLimits;
  return [limits?.primary,limits?.secondary].filter(w=>w && Number.isFinite(w.usedPercent))
    .map(w=>{
      const duration = w.windowDurationMins;
      const label = duration===10080?'每周':duration>=60?(duration/60)+' 小时':duration?duration+' 分钟':'额度';
      const reset = w.resetsAt ? ' · '+new Date(w.resetsAt*1000).toLocaleString(undefined,{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})+' 重置' : '';
      return label+'剩余 '+Math.max(0,Math.round(100-w.usedPercent))+'%'+reset;
    }).join('\n');
}

export function installAccountSwitcher({state,toast,resizePrompt,loadInitial,openThread}) {
  const {profiles,current} = accounts;
  const prompt = document.getElementById('prompt');
  const trigger = document.getElementById('switchAccount');
  trigger.hidden = false;
  trigger.setAttribute('aria-haspopup','dialog');
  const label = document.getElementById('activeAccount');
  label.textContent = current.name;
  const dialog = node('dialog',null,'cage-menu account-switcher');
  dialog.setAttribute('aria-label','账号工作站');
  document.body.append(dialog);
  let incoming = null;
  let draftChecked = false;
  let requested = new URL(location.href).searchParams.get('thread');
  if (requested) {
    const address = new URL(location.href);
    address.searchParams.delete('thread');
    history.replaceState(history.state,'',address);
  }
  const visit = (target, thread, draft) => {
    const currentThread=state.active;
    const keep=!thread && !draft && current.shared && target.shared && currentThread?.cageShared;
    if (keep) {
      thread=currentThread.id;
      const scroll=document.getElementById('conversation');
      if (prompt.value && !confirm('切换后会保留文字草稿。附件仍属于原工作站，需在目标账号重新选择。继续吗？'))return;
      sessionStorage.setItem('cage:view:'+target.id,JSON.stringify({
        id:thread,owner:currentThread.cageOwner||current.id,top:scroll.scrollTop,
        bottom:scroll.scrollHeight-scroll.clientHeight-scroll.scrollTop<48,
        draft:prompt.value,plan:state.planMode,model:state.selectedModel,
        effort:document.getElementById('effortSelect').value,expires:Date.now()+300000,
      }));
    } else if (prompt.value.trim() && !confirm('切换会丢弃当前未发送的草稿。仍要切换吗？')) return;
    const address = new URL('/',location.origin);
    address.searchParams.set('account',target.id);
    if (thread) address.searchParams.set('thread',thread);
    sessionStorage.removeItem('cage:handoff:'+target.id);
    if (draft) sessionStorage.setItem('cage:handoff:'+target.id,JSON.stringify({
      to:target.id, text:draft, expires:Date.now()+300000,
    }));
    location.assign(address.href);
  };
  function page(title) {
    const header=node('header');
    header.append(node('strong',title),button('关闭',()=>dialog.close()));
    dialog.replaceChildren(header);
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop=0;
  }
  function handoff(target) {
    page('交接到 '+target.name);
    dialog.append(node('p','仅把下方文字放入新会话草稿。请删掉敏感信息，目标账号需要的项目文件须另外提供。'));
    const draft=node('textarea');
    draft.setAttribute('aria-label','交接草稿');
    const messages=Array.from(document.querySelectorAll('#conversation .user-message,#conversation .message-text'));
    draft.value=messages.slice(-4).map(el=>(el.classList.contains('user-message')?'用户':'助手')+'：'+el.textContent.trim().slice(0,1500)).join('\n\n');
    const actions=node('footer');
    actions.append(button('返回',show),button('确认并放入草稿',()=>{
      if(draft.value.trim())visit(target,null,draft.value.trim());
    }));
    dialog.append(draft,actions);
  }
  async function login() {
    page('登录 '+current.name);
    const status=node('p','正在请求 Codex 登录链接…');
    dialog.append(status);
    try {
      const {url}=await profileData(current,'/api/profile/login',{});
      if (!dialog.contains(status)) return;
      status.textContent='复制授权链接，在此账号的容器浏览器中打开并完成授权。';
      const link=node('input');
      link.readOnly=true; link.value=url; link.setAttribute('aria-label','授权链接');
      dialog.append(link,button('复制授权链接',async()=>{
        link.select();
        try {await navigator.clipboard.writeText(link.value);toast('已复制');}
        catch {toast('已选中链接，请手动复制');}
      }),button('打开容器浏览器',()=>{
        dialog.close();
        document.getElementById('openPreview').click();
        document.getElementById('containerBrowser').click();
      }));
    } catch (error) {status.textContent=error.message;}
  }
  async function populate(profile, card) {
    const active = profile.id===current.id;
    const detail=node('p','正在读取账号…');
    const actions=node('footer');
    card.append(detail,actions);
    if (!active) {
      const keep=current.shared && profile.shared && state.active?.cageShared;
      actions.append(button(keep?'切换并保留对话':'切换',()=>visit(profile)));
    }
    try {
      const [identity,threads]=await Promise.all([
        profileData(profile,'/api/account'),
        rpc(profile,'thread/list',{limit:50,sortKey:'recency_at',sortDirection:'desc'}),
      ]);
      const loggedIn=identity.type && identity.type!=='unknown';
      const running=threads.data.filter(t=>t.status?.type==='active');
      detail.textContent=loggedIn?[identity.displayName,identity.planType].filter(Boolean).join(' · '):'未登录或授权已失效';
      if(running.length)detail.textContent+=' · '+running.length+' 个任务运行中';
      if (active && !loggedIn) actions.append(button('登录 Codex',login));
      if (!active && loggedIn && state.active) actions.append(button('交接当前对话',()=>handoff(profile)));
      if (active && loggedIn) actions.append(button('退出账号',async()=>{
        if(running.length)return toast('请先完成当前账号的任务');
        if(!confirm('退出 '+current.name+' 的 Codex 登录？本地项目和会话仍保留。'))return;
        try{await rpc(current,'account/logout'); location.reload();}catch{toast('退出失败，请稍后重试');}
      }));
      if(threads.data.length) {
        const recent=node('details');
        recent.append(node('summary','最近会话 · '+threads.data.length));
        for (const t of threads.data) {
          recent.append(button((t.status?.type==='active'?'● ':'')+String(t.name||t.preview||'未命名').slice(0,80),()=>{
            if(!active)return visit(profile,t.id);
            if(prompt.value.trim()&&!confirm('打开会话会丢弃当前草稿。继续吗？'))return;
            dialog.close();void openThread(t.id,t);
          }));
        }
        card.append(recent);
      }
      if (identity.type==='chatgpt') {
        const usage=await rpc(profile,'account/rateLimits/read').catch(()=>null);
        card.insertBefore(node('small',usageText(usage)||'暂无额度数据'), actions);
      }
    } catch { detail.textContent='工作站离线或无法读取状态'; }
  }
  const lastFinished=new Map();
  let checking=false, sharingWarning=false;
  async function checkActivity(){
    if(checking || document.hidden)return;
    checking=true;
    const others=profiles.filter(row=>row.id!==current.id);
    const completed=[];
    let running=0,conflict=false;
    try {
      await Promise.all(others.map(async profile=>{
        try {
          const result=await profileData(profile,'/api/profile/activity');
          if(!result.connected)return;
          running+=result.running;
          if(current.shared && profile.shared && result.running)conflict=true;
          if(result.lastFinished && lastFinished.has(profile.id) && lastFinished.get(profile.id)!==result.lastFinished.id){
            completed.push(profile.name+' 的任务'+(result.lastFinished.status==='completed'?'已完成':'已停止'));
          }
          lastFinished.set(profile.id,result.lastFinished?.id);
        } catch { /* An offline account must not disrupt the selected account. */ }
      }));
      trigger.lastElementChild.textContent=running?running+' 运行中 ⇄':'⇄';
      if(conflict&&!sharingWarning)completed.push('其他账号正在使用共享工作区。并行修改同一项目时，建议在设置中创建独立 Worktree。');
      sharingWarning=conflict;
      if(completed.length)toast(completed.join(' · '),6000);
    } finally {checking=false;}
  }
  void checkActivity();
  setInterval(checkActivity,20000);
  document.addEventListener('visibilitychange',checkActivity);

  const policyKey='cage:policy-check';
  let dates=[];
  async function checkPolicies(){
    if(localStorage.getItem(policyKey)!=='yes')return;
    try {
      const response=await fetch('/api/policy-dates',{cache:'no-store'});
      if(!response.ok)return;
      dates=await response.json();
      for(const page of dates){
        if(!page.date)continue;
        const key=policyKey+':'+page.url,previous=localStorage.getItem(key);
        if(previous && previous!==page.date)toast('OpenAI '+page.name+'的生效日期有变，请查看官方说明。',9500);
        localStorage.setItem(key,page.date);
      }
    }catch{ /* Policy page availability does not gate sign-in. */ }
  }
  void checkPolicies();
  setInterval(checkPolicies,86400000);
  function show(){
    page('账号工作站');
    dialog.append(node('p','切换后原任务继续运行。终端连接会关闭，未发送的内容不会自动转移。'));
    for (const profile of profiles) {
      const selected=profile.id===current.id;
      const card=node('section',null,selected?'current':'');
      card.append(node('strong',profile.name+(selected?' · 当前':'')+(profile.shared?' · 共享工作区':'')));
      dialog.append(card);
      void populate(profile,card);
    }
    const more=node('details');
    more.append(node('summary','添加账号'),node('p','在宿主机仓库中为新账号分配工作站。默认共享项目和会话，独立使用请加 --isolated。请选择空闲的浏览器端口。'),
      node('code','./cage accounts add work 工作 --port 3002\n./cage accounts apply'));
    dialog.append(more);
    const policies=node('details'),option=node('label'),checkbox=node('input');
    checkbox.type='checkbox';
    checkbox.checked=localStorage.getItem(policyKey)==='yes';
    const results=node('div');
    const render=()=>{
      results.replaceChildren();
      if(!checkbox.checked)return;
      if(!dates.length)results.textContent='暂未获取日期';
      for(const page of dates){
        const link=node('a',page.name+' · '+(page.date||'无法确认日期'));
        link.href=page.url;link.rel='noopener noreferrer';link.target='_blank';
        results.append(link,node('br'));
      }
    };
    checkbox.onchange=async()=>{
      localStorage.setItem(policyKey,checkbox.checked?'yes':'no');
      render();await checkPolicies();render();
    };
    option.append(checkbox,' 网页打开时每天核对官方政策生效日期');
    policies.append(node('summary','政策提醒'),option,results);
    dialog.append(policies);render();
  }
  trigger.onclick=show;
  let checked=false, wasSignedIn=false;
  return {
    takeView(id){
      const key='cage:view:'+current.id;
      const raw=sessionStorage.getItem(key);
      if(!raw)return;
      sessionStorage.removeItem(key);
      try {
        const data=JSON.parse(raw);
        if(data.id===id && data.expires>Date.now())return data;
      }catch{}
    },
    takeThread(){
      if(!draftChecked) {
        incoming=sessionDraft(sessionStorage,current.id);
        draftChecked=true;
      }
      if(incoming) {
        const draft=incoming;
        incoming=null;requested=null;
        localStorage.removeItem(preferenceKey('codex-webui-active-thread'));
        prompt.value=draft.text;
        resizePrompt();
        toast('已放入草稿，请核对目标账号和项目后发送。',5500);
        return '';
      }
      const thread=requested;requested=null;return thread;
    },
    loginResult(success){
      dialog.close();
      if(success){toast('已登录 '+current.name);void loadInitial(true);}
      else toast('账号授权未完成，请重新登录。',5000);
    },
    identity(account){
      if(wasSignedIn && account?.type==='unknown')toast(current.name+' 登录已失效，请在该账号中重新授权。',6500);
      if(account?.type) wasSignedIn=account.type!=='unknown';
      label.textContent=current.name+(account?.type==='unknown'?' · 待登录':'');
    },
    checkModel(selected){
      if(checked)return;
      checked=true;
      const wanted=localStorage.getItem('codex-webui-model');
      if(wanted && wanted!==selected) toast('当前账号不支持 '+wanted+'，请在发送前确认模型。',6500);
    },
  };
}
