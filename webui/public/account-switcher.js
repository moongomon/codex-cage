import { accounts, accountPath, sessionDraft, preferenceKey, browserAddress } from './account-routing.js';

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
    stopPoll();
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
  let poll, generation=0;
  const stopPoll=()=>{ clearTimeout(poll); generation++; };
  dialog.addEventListener('close',stopPoll);
  async function provision(body){
    const response=await fetch('/api/provision',{
      cache:'no-store',signal:AbortSignal.timeout(9000),
      ...(body?{method:'POST',headers:{'Content-Type':'application/json','X-Cage-Action':'enroll'},body:JSON.stringify(body)}:{})
    });
    const data=await response.json();
    if(!response.ok)throw Error(data.error||'无法读取添加进度。');
    return data;
  }
  async function updateProfiles(){
    const response=await fetch('/api/profiles',{cache:'no-store'});
    if(!response.ok)throw Error('无法刷新账号列表。');
    const next=await response.json();
    if(!Array.isArray(next))throw Error('账号列表不可用。');
    const fresh=next.find(p=>p.id===current.id);
    if(fresh)Object.assign(current,fresh);
    profiles.splice(0,profiles.length,...next.map(p=>p.id===current.id?current:p));
  }
  function addForm({nextPort,limits}){
    page('添加账号');
    const form=node('form',null,'enroll-form');
    const field=(title,opts)=>{
      const label=node('label',title);
      const el=Object.assign(node('input'),opts);
      label.append(el);form.append(label);
      return el;
    };
    const name=field('账号名称',{required:true,maxLength:60,placeholder:'例如：个人账号',name:'name'});
    const id=field('账号标识（可选）',{pattern:'[a-z][a-z0-9\\-]{0,30}',maxLength:31,
      placeholder:'留空自动生成，或填写小写英文标识',name:'id'});
    const port=field('浏览器端口（可选）',{type:'number',name:'port',min:limits[0],max:limits[1],
      placeholder:nextPort?'自动分配 · 预计 '+nextPort:'暂无空闲端口'});
    const sharing=node('label','', 'enroll-check');
    const shared=Object.assign(node('input'),{type:'checkbox',name:'shared',checked:true});
    sharing.append(shared,'共享项目和会话列表');
    const hint=node('small','登录环境独立。跨账号第一次发送消息前会再次确认。');
    shared.onchange=()=>{hint.textContent=shared.checked?'登录环境独立。跨账号第一次发送消息前会再次确认。':'使用独立项目目录和会话列表。';};
    const error=node('p');error.setAttribute('role','alert');
    const add=button('创建并获取授权链接',null);add.type='submit';add.disabled=!nextPort;
    const footer=node('footer');footer.append(button('返回',show),add);
    form.append(node('small','留空从已分配的端口递增，自动跳过占用。范围 '+limits.join('–')+'。'),sharing,hint,error,footer);
    form.onsubmit=async e=>{
      e.preventDefault();
      if(add.disabled)return;
      add.disabled=true;error.textContent='';const version=generation;
      try{
        const result=await provision({action:'start',id:id.value.trim(),name:name.value.trim(),
          port:port.value?Number(port.value):null,shared:shared.checked});
        if(version===generation)track(result.job);
      }catch(e){error.textContent=e.message;add.disabled=false;}
    };
    dialog.append(form);name.focus();
  }
  function track(initial){
    page('添加账号');
    const version=generation;
    let job=initial;
    const card=node('section'),content=node('div'),status=node('p');
    status.setAttribute('role','status');
    card.append(node('strong',job.name),node('small',job.id+' · '+job.port+' · '+(job.shared?'共享项目':'独立项目')),status,content);
    dialog.append(card);
    let last='',requesting=false;
    async function refresh(action){
      if(requesting||version!==generation)return;
      clearTimeout(poll);
      requesting=true;
      try{
        const result=await provision(action?{action,jobId:initial.jobId}:undefined);
        if(version!==generation)return;
        if(result.job?.jobId!==initial.jobId){show();return;}
        job=result.job;
        if(job.phase==='done'){
          await updateProfiles();
          if(version!==generation)return;
          if(!profiles.some(p=>p.id===job.id))throw Error('正在同步账号…');
          show();toast(job.name+' 已添加，当前任务不受影响。');return;
        }
        if(job.phase==='cancelled'){addForm(result);return;}
        draw();
      }catch(e){
        if(version===generation)status.textContent=e.message;
      }finally{
        requesting=false;
        if(version===generation)poll=setTimeout(()=>refresh(),3000);
      }
    }
    function draw(){
      status.textContent=job.error||({creating:'正在准备工作站和浏览器…',waiting:'请复制授权链接，在新账号的容器浏览器中打开。完成授权后将自动添加。',publishing:'已授权，正在加入账号列表…',cancelling:'正在取消…',failed:'添加失败，请重试。'})[job.phase]||'正在确认…';
      if(last===job.phase && content.dataset.ready===String(Boolean(job.url)))return;
      last=job.phase;content.dataset.ready=String(Boolean(job.url));
      content.replaceChildren();
      if(job.phase==='waiting'&&job.url){
        const input=Object.assign(node('input'),{value:job.url,readOnly:true});
        input.setAttribute('aria-label','授权链接');
        const actions=node('footer');
        const copy=button('复制授权链接',async()=>{
          input.select();
          try{await navigator.clipboard.writeText(input.value);copy.textContent='已复制';}
          catch{status.textContent='链接已选中，请手动复制。';}
        });
        const link=node('a','打开新账号浏览器','cage-action');
        link.href=browserAddress(job.browser,job.port);link.target='_blank';link.rel='noopener noreferrer';
        actions.append(copy,link);
        content.append(input,actions,node('small','仅在自己的浏览器中使用此链接，请勿分享。'));
      }
      const footer=node('footer');
      if(['waiting','failed'].includes(job.phase))footer.append(button(job.phase==='waiting'?'重新获取链接':'重试',()=>refresh('retry')));
      if(['waiting','creating','failed'].includes(job.phase))footer.append(button('取消添加',()=>refresh('cancel')));
      content.append(footer);
    }
    draw();
    poll=setTimeout(()=>refresh(),1500);
  }
  async function enroll(){
    page('添加账号');
    const version=generation;
    const status=node('p','正在检查可用端口…');
    dialog.append(status);
    try{
      const data=await provision();
      if(version!==generation)return;
      if(data.job&&!['done','cancelled'].includes(data.job.phase))track(data.job);
      else addForm(data);
    }catch(e){
      if(version===generation){status.textContent=e.message;dialog.append(button('重试',enroll),button('返回',show));}
    }
  }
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
    const add=button('＋ 添加账号',enroll);
    add.classList.add('enroll-add');
    dialog.append(add);
    const version=generation;
    void provision().then(async({job})=>{
      if(version!==generation||!job)return;
      if(job.phase==='done'&&!profiles.some(p=>p.id===job.id)){
        await updateProfiles();
        if(version===generation&&profiles.some(p=>p.id===job.id))show();
      }else if(!['done','cancelled'].includes(job.phase))add.textContent='继续添加 · '+job.name;
    }).catch(()=>{});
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
