import {highestQuotaProfile,orderedAccounts,quotaScore} from './account-quota.js';
export {highestQuotaProfile,orderedAccounts,quotaScore};
import {ui,uiValue,uiList,plain} from './ui-values.js';
import {resetSummary} from './credit-summary.js';
import {skeleton,node,button,dialogHeader,choice,row} from './panel-kit.js';
import {codexIcon} from './codex-icons.js';
import {attachmentSummary} from './attachments.js';
import {browserAuthorization} from './account-enrollment.js';
import {prepareBridge,rememberSwitch,sharedGroup,switchTarget} from './shared-switch.js';
import {navigateNewChat,openNewChatTab} from './new-chat.js';
import { accounts, accountPath, threadAddress, sharedDirectory } from './account-routing.js';

export function enrollmentStatus(job){
  const phase=job.phase;
  if(job.cardSigning==='pending'||job.cardSigning==='signing')return '正在用卡密登录，完成后会自动加入账号列表…';
  if(job.operationPending===true){
    const suffix='正等待部署或其他工作站操作结束，系统会自动重试。';
    if(phase==='creating')return '添加账号已排队。'+suffix;
    if(phase==='cancelling')return '正在排队取消。'+suffix;
    if(phase==='publishing')return '已授权，正在排队加入账号列表。'+suffix;
    if(phase==='waiting')return (job.url?'可继续使用下方链接授权。':'正在等待授权链接。')+'授权结果检查已排队。'+suffix;
  }
  return job.error||({
    creating:job.reserved?'正在获取授权链接…':'正在准备工作站和浏览器…',
    waiting:job.url?'请在新账号的浏览器中登录。授权完成后会自动添加。':'正在重新获取授权链接…',
    publishing:'已授权，正在加入账号列表…',cancelling:'正在取消…',failed:'添加失败，请重试。'
  })[phase]||'正在确认…';
}

async function profileData(profile, path, body, signal=AbortSignal.timeout(12000)) {
  const response = await fetch(accountPath(path,profile.id), {
    cache:'no-store',signal,
    ...(body ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)} : {}),
  });
  if (!response.ok) throw Error('工作站暂时不可用');
  const data = await response.json();
  if (data.error) throw Error(data.error);
  return data;
}

function sharedMembers(directory,...ids){
  return ids.every(id=>directory.some(p=>p.id===id&&p.shared===true));
}

const rpc = async (profile,method,params = {}) =>
  (await profileData(profile,'/api/rpc',{id:1,method,params})).result;

export function stationActivity(rows,latestUpdate){
  let last=0;
  const running=[];
  for(const t of [...rows,{updatedAt:latestUpdate}]){
    for(const stamp of [t.updatedAt,t.recencyAt]){
      if(Number.isFinite(stamp)&&stamp>last&&stamp<=8640000000000)last=stamp;
    }
    if(t.status?.type==='active'&&t.id)running.push({
      id:t.cageRoot||t.id,title:t.name?.trim()||attachmentSummary(t.preview||'').slice(0,100)
    });
  }
  return {last,running};
}

export function accountAvailable(usage){
  return resetSummary(usage?.rateLimitResetCredits)?.count>0||quotaScore(usage)>0;
}

// Keep the plain-text export and both panels on the same formatting rules.
function usageLines(usage,format){
  const limits=usage?.rateLimitsByLimitId?.codex??usage?.rateLimits;
  const lines=[];
  const number=(value,label)=>format===ui?uiValue(value,label):label;
  const stamp=(seconds,options)=>{
    const date=new Date(seconds*1000);
    const label=date.toLocaleString(undefined,options);
    return format===ui?uiValue(date,label):label;
  };
  for(const w of [limits?.primary,limits?.secondary]){
    if(!Number.isFinite(w?.usedPercent)||w.usedPercent<0||w.usedPercent>100)continue;
    const duration=w.windowDurationMins;
    const label=duration===10080?'每周':duration>=60?format`${duration/60} 小时`:duration?format`${duration} 分钟`:'额度';
    const remaining=100-w.usedPercent;
    const percent=number(remaining,remaining>0&&remaining<0.5?'<1':String(Math.round(remaining)));
    const reset=Number.isSafeInteger(w.resetsAt)&&w.resetsAt>0&&w.resetsAt<8640000000000
      ?format` ${stamp(w.resetsAt,{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})} ${format===ui&&globalThis.__codexWebuiI18n?.locale==='en'?'reset':'重置'}`:null;
    if(format===ui && globalThis.__codexWebuiI18n?.locale==='en'){
      const window=duration===10080?'Weekly':duration>=60?ui`${duration/60} h`:duration?ui`${duration} min`:'Quota';
      lines.push(ui`${window} remaining ${percent}%${reset}`);
    }else lines.push(format`${label}剩余 ${percent}%${reset}`);
  }
  const resets=resetSummary(usage?.rateLimitResetCredits);
  if(resets){
    const expiry=resets.earliestReportedExpiry;
    lines.push(format`可用重置次数 ${resets.count}${expiry?format` 已知最早到期 ${stamp(expiry)}`:null}`);
  }
  const credits=limits?.credits;
  if(credits?.unlimited===true)lines.push('额外信用额度不限量');
  else if(typeof credits?.balance==='string'&&/^\d{1,15}(\.\d{1,10})?$/.test(credits.balance))lines.push(format`信用余额 ${credits.balance}`);
  else if(typeof credits?.hasCredits==='boolean')lines.push(credits.hasCredits?'有可用信用额度':'暂无可用信用额度');
  return lines;
}

export function usageText(usage){
  return usageLines(usage,plain).join('\n');
}

export function cumulativeUsage(estimate,format=plain){
  if(!Number.isFinite(estimate?.percent)||!Number.isFinite(estimate.usd))return null;
  if(!Number.isFinite(estimate.since)||estimate.since<0||estimate.since>8640000000000)return null;
  const date=new Date(estimate.since*1000);
  const since=date.toISOString().slice(0,10);
  const fixed=(value,digits)=>format===ui?uiValue(value,value.toFixed(digits)):value.toFixed(digits);
  const amount=(value,count)=>count===0||!Number.isFinite(value)?'无记录':format`${fixed(value,1)}%`;
  const notes=[format`自 ${format===ui?uiValue(date,since):since} 起的可用记录（UTC）`,
    format`累计周额度 ${amount(estimate.weekly,estimate.weekCount)} 5 小时额度 ${amount(estimate.short,estimate.shortCount)}`,
    '1 个月按 4.348 周、20 美元折算。重叠时只计周额度，累计可超过 100%。'];
  if(estimate.extra>0)notes.push(format`缺少周记录时，按 5 小时用量的 15.65% 换算，累计补计 ${fixed(estimate.extra,1)}% 周额度。`);
  if(estimate.partial)notes.push('部分记录读取或保存失败。');
  notes.push('仅估算 Plus 订阅额度等值，不代表实际扣费。历史缺失可能导致低估。');
  const label=format`累计约用掉月额度的 ${fixed(estimate.percent,1)}% 折合 ${fixed(estimate.usd,2)} 美元`;
  return {label,detail:format===ui?linesFragment(notes):notes.join('\n')};
}

function linesFragment(lines){
  const fragment=document.createDocumentFragment();
  if(!lines.length)fragment.append('暂无额度数据');
  lines.forEach((line,i)=>fragment.append(i?'\n':'',line));
  return fragment;
}

export async function showUsage(rpc){
  const dialog=node('dialog',null,'cage-menu account-switcher');
  const body=node('div',null,'account-pages');
  dialog.append(dialogHeader(dialog,'当前工作站用量'),body);
  document.body.append(dialog);
  dialog.onclose=()=>dialog.remove();
  dialog.showModal();
  async function load(){
    body.replaceChildren(skeleton('正在读取额度…','compact'));
    try{
      const data=await rpc('account/rateLimits/read',{includeUsageHistory:true});
      body.replaceChildren(node('small',linesFragment(usageLines(data,ui))));
      const estimate=cumulativeUsage(data.cageUsageEstimate,ui);
      if(estimate)body.append(node('strong',estimate.label),node('small',estimate.detail));
    }catch{body.replaceChildren(node('p','无法读取当前工作站额度'))}
    body.append(button('刷新额度',load));
  }
  await load();
}

export function installAccountSwitcher({state,toast,loadInitial,openThread,markedImages,draftScope,clearCache,canSwitch,switchWorker}) {
  const t=key=>globalThis.__codexWebuiI18n.t(key);
  const {profiles} = accounts;
  let {current}=accounts;
  accounts.group=sharedGroup(profiles);
  let preparing;
  const prompt = document.getElementById('prompt');
  const trigger = document.getElementById('switchAccount');
  trigger.hidden = false;
  trigger.setAttribute('aria-haspopup','dialog');
  const label = document.getElementById('activeAccount');
  const runningLabel = document.getElementById('accountRunning');
  label.textContent = current.name;
  const dialog = node('dialog',null,'cage-menu account-switcher');
  dialog.setAttribute('aria-label','Account workstations');
  document.body.append(dialog);
  const addressFor=(target,summary)=>{
    const address=new URL('/',location.origin);
    address.searchParams.set('account',target.id);
    return summary?threadAddress(address.href,summary,target):address;
  };
  const visit = async (target, summary, {follow=false,newProject,enabled}={}) => {
    preparing?.abort();
    const request=++navigation,start=location.href,draft=draftScope(),panel=dialog.open;
    const valid=()=>request===navigation&&location.href===start&&draftScope()===draft&&(!panel||dialog.open)&&(!enabled||enabled());
    let view;
    const direct=!summary||summary.cageShared===true;
    const currentThread=state.active;
    const keep=!newProject && !summary && current.shared && target.shared && (currentThread?.cageShared||follow);
    if (keep) {
      const thread=currentThread.cageRoot||currentThread.id;
      const owner=follow?target.id:currentThread.cageOwner||current.id;
      summary={id:thread,cageOwner:owner};
      const scroll=document.getElementById('conversation');
      if (!follow && state.attachments?.length && !confirm('草稿含附件，请在发送前检查文件是否可用。继续切换吗？'))return;
      view={
        id:thread,owner,top:scroll.scrollTop,windowStart:state.turnWindow?.start,
        bottom:scroll.scrollHeight-scroll.clientHeight-scroll.scrollTop<=2,
        draft:prompt.value,images:[...markedImages],attachments:state.attachments,plan:state.planMode,model:state.selectedModel,
        effort:document.getElementById('effortSelect').value,expires:Date.now()+300000,
        selection:[prompt.selectionStart,prompt.selectionEnd,prompt.selectionDirection],
      };
    } else if ((prompt.value.trim() || state.attachments?.length) && !confirm(t('Your draft will stay with the original account in this browser. Switch accounts?'))) return;
    const href=addressFor(target,summary).href;
    if(!follow&&direct&&current.shared&&target.shared&&canSwitch()){
      const controller=preparing=new AbortController();
      const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(12000)]);
      let next,config,bridge;
      try{
        const [directory,auth,worker]=await Promise.all([
          fetchProfiles(true,signal),fetch('/api/auth/status',{cache:'no-store',signal}).then(r=>{
            if(!r.ok)throw Error();
            return r.json();
          }),profileData(target,'/api/config',undefined,signal)
        ]);
        if(!valid())return;
        signal.throwIfAborted();
        if(newProject&&!sharedMembers(directory.profiles,current.id,target.id))throw Error();
        next=switchTarget(accounts,target.id,directory.profiles,directory.revision,auth);
        if(next){
          config=worker;
          if(typeof config?.home!=='string')throw Error();
          bridge=await prepareBridge(next.id,signal,5000);
          if(!valid()||signal.aborted||!canSwitch()||(view&&!state.active?.cageShared)){
            bridge.source.close();
            return;
          }
          rememberSwitch(next.id,href);
          profiles.splice(0,profiles.length,...directory.profiles);
        }
      }catch{
        bridge?.source.close();
        if(valid()&&!controller.signal.aborted){
          if(panel)dialog.close();
          toast(t('Check your connection and retry.'));
        }
        return;
      }finally{if(preparing===controller)preparing=null}
      if(next){
        if(panel)dialog.close();
        checked=wasSignedIn=recoveryShown=false;
        runningLabel.replaceChildren();
        const previous=current;
        current=accounts.current=next;
        switchWorker({config,bridge,summary,view,previous,newProject});
        return;
      }
      // The authenticated workspace changed. Do not transfer a draft.
      view=null;
    }else if(newProject){
      const directory=await fetchProfiles().catch(()=>[]);
      if(!valid())return;
      if(!sharedMembers(directory,current.id,target.id))return toast(t('No shared account with available quota could be verified.'));
    }
    if(newProject){
      try{
        navigateNewChat(current.id,target.id,newProject,href);
      }catch{toast(t('Reading progress could not be saved in this browser.'))}
      return;
    }
    if(view)sessionStorage.setItem('cage:view:'+target.id,JSON.stringify(view));
    localStorage.setItem('cage:last',target.id);
    if(follow)location.replace(href);
    else location.assign(href);
  };
  const body=node('div',null,'account-pages');
  function page(title) {
    stopPoll();
    healthCards.clear();
    body.replaceChildren();
    dialog.replaceChildren(dialogHeader(dialog,title),body);
    if (!dialog.open) dialog.showModal();
    body.scrollTop=0;
  }
  let canceling=false,recoveryShown=false;
  async function login() {
    page('登录 '+current.name);
    const version=generation;
    const status=node('p',null,'profile-login');
    status.append(skeleton('正在请求 Codex 登录链接…','compact'));
    body.append(status);
    try {
      const {url,token}=await profileData(current,'/api/profile/login',{});
      if(version!==generation||!dialog.open)return;
      status.textContent='请在当前账号的容器浏览器中完成授权。';
      body.append(browserAuthorization(url,{openBrowser:()=>{
        recoveryShown=true;
        dialog.close();
        document.getElementById('openPreview').click();
        document.getElementById('containerBrowser').click();
      }}));
      if(token)body.append(button('取消本次登录',async()=>{
        canceling=true;
        try{
          const result=await profileData(current,'/api/profile/login',{action:'cancel',token});
          if(dialog.contains(status)&&dialog.open)show();
          toast(result.status==='canceled'?'已取消本次登录':'此登录已结束，请核对账号状态');
        }finally{canceling=false}
      },e=>toast(e.message)));
    } catch (error) {
      if(version!==generation||!dialog.open)return;
      status.textContent=error.message;
      body.append(button('重新获取授权链接',login),button('返回',show));
    }
  }
  const refreshCards=new Map();
  async function populate(profile, card) {
    const active = profile.id===current.id;
    const detail=node('p');
    detail.append(skeleton('正在读取账号…','inline'));
    const actions=node('footer');
    const work=node('div',null,'station-activity');
    card.append(detail,work,actions);
    let busy=false,running=[];
    async function refresh(){
      if(busy||!card.isConnected||!dialog.open)return;
      busy=true;
      try{
        const threads=await rpc(profile,'thread/list',{limit:50,sortKey:'recency_at',sortDirection:'desc',cageStationActivity:true});
        const info=stationActivity(threads.data,threads.cageLatestUpdate);
        running=info.running;
        work.replaceChildren(node('small',ui`Last activity ${info.last?new Date(info.last*1000):null}`));
        if(!info.last)work.firstChild.replaceChildren(t('Last activity')+' '+t('No activity recorded'));
        if(running.length)work.append(node('strong',ui`Running tasks ${running.length}`));
        for(const task of running){
          const item=node('div',null,'station-task');
          item.append(task.title?uiValue(task.title):t('Untitled task'),node('small',ui`Thread ID ${task.id}`));
          work.append(item);
        }
        return threads;
      }catch{
        work.replaceChildren(node('small',t('Activity unavailable')));
      }finally{busy=false}
    }
    refreshCards.set(profile.id,refresh);
    if (!active) actions.append(button('Switch',()=>visit(profile)));
    try {
      const [identity,threads]=await Promise.all([
        profileData(profile,'/api/account'),
        refresh(),
      ]);
      const loggedIn=identity.type && identity.type!=='unknown';
      const name=['Profile','ChatGPT'].includes(identity.displayName)?profile.name:identity.displayName;
      detail.replaceChildren(loggedIn?ui`${name} ${identity.planType}`:'未登录或授权已失效');

      if (active && !loggedIn) actions.append(button('登录 Codex',login));
      if (active && loggedIn) actions.append(button('Sign out',async()=>{
        if(running.length)return toast('请先完成当前账号的任务');
        if(!confirm('退出 '+current.name+' 的 Codex 登录？本地项目和会话仍保留。'))return;
        try{await rpc(current,'account/logout'); await clearCache?.(); location.reload();}catch{toast('退出失败，请稍后重试');}
      }));
      if(threads?.data.length && !(current.shared && profile.shared)) {
        const recent=node('details');
        recent.append(node('summary',ui`最近会话 ${threads.data.length}`));
        for (const t of threads.data) {
          const entry=button(attachmentSummary(t.name||t.preview||'未命名').slice(0,80),()=>{
            if(!active)return visit(profile,{id:t.id});
            dialog.close();void openThread(t.id,t);
          });
          if(t.status?.type==='active')entry.classList.add('status-dot');
          recent.append(entry);
        }
        card.append(recent);
      }
      if (identity.type==='chatgpt') {
        const end=typeof identity.subscriptionEnd==='string'?new Date(identity.subscriptionEnd):null;
        const subscription=identity.planType==='free'?'No paid subscription':
          end&&Number.isFinite(end.getTime())?ui`Subscription period ends ${uiValue(end,end.toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'}))}`:
          'Subscription end unavailable';
        card.insertBefore(node('small',subscription,'subscription-end'),actions);
        const quota=node('small');
        quota.append(skeleton('正在读取额度…','inline'));
        card.insertBefore(quota,actions);
        const usage=await rpc(profile,'account/rateLimits/read',{includeUsageHistory:true}).catch(()=>null);
        quota.replaceChildren(linesFragment(usageLines(usage,ui)));
        const estimate=cumulativeUsage(usage?.cageUsageEstimate,ui);
        if(estimate){
          const history=node('details');
          history.append(node('summary',estimate.label),node('small',estimate.detail));
          card.insertBefore(history,actions);
        }else if(usage&&identity.planType==='plus')quota.append('\n累计月用量估算暂不可用');
        return {score:quotaScore(usage),available:accountAvailable(usage)};
      }
    } catch { detail.textContent='工作站离线或无法读取状态'; }
  }
  const lastFinished=new Map(),healthCards=new Map(),healthCache=new Map(),requests=new Map();
  function displayHealth(id,health){
    const line=healthCards.get(id);
    if(!line)return;
    line.hidden=!health;
    line.replaceChildren();
    if(!health)return;
    const reason={
      backoff:'长时间过载重试',capacity:'容量异常回合',slow:'首个进展等待至少 3 分钟的回合'
    }[health.reason];
    const date=new Date(health.last);
    const stamp=date.toLocaleString(undefined,{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
    const metrics=node('div',null,'health-metrics');
    const retries=node('span',reason);
    retries.append(ui` ${health.count} 次`);
    metrics.append(retries,
      node('span',ui`最近 ${uiValue(date,stamp)}`),
      node('span',ui`恢复进度 ${health.good}/2`));
    line.append(node('strong',health.stale?'疑似软封禁 恢复待确认':'疑似软封禁'),metrics,
      node('span','仅据响应表现判断，限制原因未确认。连续两次正常回复后解除。'));
  }
  async function activity(profile){
    const id=profile.id;
    if(!requests.has(id)){
      requests.set(id,profileData(profile,'/api/profile/activity').then(result=>{
        if(result.connected){
          healthCache.set(id,result.health);
          displayHealth(id,result.health);
        }
        return result;
      }).finally(()=>requests.delete(id)));
    }
    return requests.get(id);
  }
  let checking=false, sharingWarning=false;
  async function checkActivity(){
    if(checking || document.hidden)return;
    checking=true;
    if(dialog.open)for(const refresh of refreshCards.values())void refresh();
    const watched=profiles.filter(row=>row.id!==current.id||dialog.open);
    const completed=[];
    let running=0,conflict=false;
    try {
      await Promise.all(watched.map(async profile=>{
        try {
          const result=await activity(profile);
          if(!result.connected||profile.id===current.id)return;
          running+=result.running;
          if(current.shared && profile.shared && result.running)conflict=true;
          if(result.lastFinished && lastFinished.has(profile.id) && lastFinished.get(profile.id)!==result.lastFinished.id){
            completed.push(result.lastFinished.status==='completed'?ui`${profile.name} 的任务已完成`:ui`${profile.name} 的任务已停止`);
          }
          lastFinished.set(profile.id,result.lastFinished?.id);
        } catch { /* An offline account must not disrupt the selected account. */ }
      }));
      if(!trigger.isConnected)return;
      runningLabel.replaceChildren(running?ui`${running} 运行中`:'');
      if(conflict&&!sharingWarning)completed.push('其他账号正在使用共享工作区。并行修改同一项目时，建议在设置中创建独立 Worktree。');
      sharingWarning=conflict;
      if(completed.length)toast(uiList(completed),6000);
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
        if(previous && previous!==page.date)toast(ui`OpenAI ${page.name}的生效日期有变，请查看官方说明。`,9500);
        localStorage.setItem(key,page.date);
      }
    }catch{ /* Policy page availability does not gate sign-in. */ }
  }
  void checkPolicies();
  setInterval(checkPolicies,86400000);
  let poll, generation=0;
  const stopPoll=()=>{ clearTimeout(poll); generation++; };
  dialog.addEventListener('close',()=>{
    if(dialog.open)return;
    preparing?.abort();
    stopPoll();
    body.replaceChildren();
  });
  async function provision(body){
    const response=await fetch('/api/provision',{
      cache:'no-store',signal:AbortSignal.timeout(9000),
      ...(body?{method:'POST',headers:{'Content-Type':'application/json','X-Cage-Action':'enroll'},body:JSON.stringify(body)}:{})
    });
    const data=await response.json();
    if(!response.ok)throw Error(data.error||'无法读取添加进度。');
    return data;
  }
  async function fetchProfiles(withRevision=false,signal=AbortSignal.timeout(9000)){
    const response=await fetch('/api/profiles',{cache:'no-store',signal});
    if(!response.ok)throw Error('无法刷新账号列表。');
    const next=await response.json();
    if(!Array.isArray(next)||next.some(p=>typeof p?.id!=='string'||!p.id))throw Error('账号列表不可用。');
    return withRevision?{profiles:next,revision:response.headers.get('x-cage-profile-revision')}:next;
  }
  async function updateProfiles(){
    const next=await fetchProfiles();
    const fresh=next.find(p=>p.id===current.id);
    if(fresh){Object.assign(current,fresh);label.textContent=current.name;}
    profiles.splice(0,profiles.length,...next.map(p=>p.id===current.id?current:p));
  }
  function addForm({nextPort,limits,standbyReady}){
    page('Add account');
    const form=node('form',null,'enroll-form');
    const field=(title,opts)=>{
      const label=node('label',title);
      const el=Object.assign(node('input'),opts);
      label.append(el);form.append(label);
      return el;
    };
    const name=field('账号名称',{required:true,maxLength:60,placeholder:'例如：个人账号',name:'name'});
    const id=field('账号标识（可选）',{pattern:'[a-z][a-z0-9\\-]{0,30}',maxLength:31,
      placeholder:'留空默认使用登录邮箱',name:'id'});
    form.append(node('small','默认标识会出现在会话链接中。邮箱不可用或已被占用时自动生成独立标识。'));
    const port=field('浏览器端口（可选）',{type:'number',name:'port',min:limits[0],max:limits[1],
      placeholder:nextPort?'自动分配 预计 '+nextPort:'暂无空闲端口'});
    const sharing=node('label','', 'enroll-check');
    const shared=Object.assign(node('input'),{type:'checkbox',name:'shared',checked:true});
    sharing.append(shared,'共享项目和会话列表');
    const hint=node('small','登录环境独立。首次发送时会自动携带共享会话的文字历史。');
    shared.onchange=()=>{hint.textContent=shared.checked?'登录环境独立。首次发送时会自动携带共享会话的文字历史。':'使用独立项目目录和会话列表。';};
    const error=node('p');error.setAttribute('role','alert');
    const add=button('创建并获取授权链接',null);add.type='submit';add.disabled=!nextPort;
    const availability=node('small');
    function updateAvailability(){
      const useReady=standbyReady&&shared.checked&&(!port.value||Number(port.value)===nextPort);
      availability.textContent=useReady?'工作站和浏览器已就绪，提交后直接获取授权链接。':'将按所选配置创建工作站和浏览器。';
      add.textContent=useReady?'获取授权链接':'创建并获取授权链接';
    }
    port.oninput=updateAvailability;
    shared.addEventListener('change',updateAvailability);
    updateAvailability();
    const footer=node('footer');footer.append(button('返回',show),add);
    form.append(node('small',ui`留空从已分配的端口递增，自动跳过占用。范围 ${limits[0]}–${limits[1]}。`),sharing,hint,availability,error,footer);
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
    body.append(form);name.focus();
  }
  function track(initial){
    page('Add account');
    const version=generation;
    let job=initial;
    const card=node('section'),content=node('div'),status=node('p'),deadline=node('small');
    status.setAttribute('role','status');
    card.append(node('strong',ui`${job.name}`),node('small',ui`${job.autoId?'授权后使用登录邮箱':job.id} ${job.port} ${job.shared?'共享项目':'独立项目'}`),status,deadline,content);
    body.append(card);
    let drawn,pending=Promise.resolve();
    const canRetry=()=>['waiting','failed'].includes(job.phase);
    const canCancel=()=>job.phase==='creating'||canRetry();
    // Serialize button actions with polling, then check the latest job state.
    function enqueue(action){
      pending=pending.then(()=>refresh(action));
      return pending;
    }
    async function refresh(action){
      if(version!==generation)return;
      if((action==='retry'&&!canRetry())||(action==='cancel'&&!canCancel()))return;
      clearTimeout(poll);
      try{
        const result=await provision(action?{action,jobId:initial.jobId}:undefined);
        if(version!==generation)return;
        if(result.job?.jobId!==initial.jobId){show();return;}
        job=result.job;
        if(job.phase==='done'){
          await updateProfiles();
          if(version!==generation)return;
          if(!profiles.some(p=>p.id===job.id))throw Error('正在同步账号…');
          show();toast(ui`${job.name} 已添加，账号标识 ${job.id}`);return;
        }
        if(job.phase==='cancelled'){addForm(result);return;}
        draw();
      }catch(e){
        if(version===generation)status.textContent=e.message;
      }finally{
        if(version===generation)poll=setTimeout(()=>enqueue(),3000);
      }
    }
    function draw(){
      status.textContent=enrollmentStatus(job);
      const expiry=Number.isFinite(job.expires)&&job.expires>0?new Date(job.expires*1000):null;
      deadline.replaceChildren(expiry&&Number.isFinite(expiry.getTime())&&['creating','waiting'].includes(job.phase)?
        ui`本次添加截止时间（本地） ${expiry}`:'');
      deadline.hidden=!deadline.textContent;
      if(drawn&&['phase','url','browser','port','error','cardSigning'].every(key=>drawn[key]===job[key]))return;
      drawn=job;
      content.replaceChildren();
      if(job.phase==='creating'&&!job.error)content.append(skeleton('正在准备账号…','compact'));
      if(job.phase==='waiting'&&job.url)content.append(browserAuthorization(job.url,{job}));
      const footer=node('footer');
      if(['waiting'].includes(job.phase)&&!job.cardSigning){
        // 卡密只留在本页内存储发一次，提交后清空输入框。
        const box=node('section',null,'card-login');
        const area=Object.assign(node('textarea'),{rows:3,spellcheck:false,
          placeholder:'账号----密码----验证器密钥'});
        area.setAttribute('aria-label','卡密');
        const signin=button('用卡密自动登录',async()=>{
          const text=area.value.trim();
          if(!text){status.textContent='请先粘贴卡密。';return;}
          area.value='';signin.disabled=true;
          try{
            await provision({action:'card',jobId:initial.jobId,card:text});
            status.textContent='正在用卡密登录…';
          }catch(e){status.textContent=e.message;}
          finally{signin.disabled=false;}
        });
        box.append(node('small','粘贴账号、密码----验证器密钥可跳过手动输入；要求邮箱验证码或手机号时，控制器会把这一步交还给你。凭据只交给本机控制器，不写入浏览器存储。'),area,signin);
        content.append(box);
      }
      if(canRetry())footer.append(button(job.phase==='waiting'?'重新获取链接':'重试',()=>enqueue('retry')));
      if(canCancel())footer.append(button('取消添加',()=>enqueue('cancel')));
      content.append(footer);
    }
    draw();
    poll=setTimeout(()=>enqueue(),job.reserved?400:1500);
  }
  async function enroll(){
    page('Add account');
    const version=generation;
    const status=node('p');
    status.append(skeleton('正在检查可用端口…','compact'));
    body.append(status);
    try{
      const data=await provision();
      if(version!==generation)return;
      if(data.job&&!['done','cancelled'].includes(data.job.phase))track(data.job);
      else addForm(data);
    }catch(e){
      if(version===generation){status.textContent=e.message;body.append(button('重试',enroll),button('返回',show));}
    }
  }
  function show(){
    page('Account workstations');
    body.append(node('p','Switching between shared workspaces keeps your chat and draft. Tasks keep running, but the terminal disconnects.'));
    const key='cage:account-sort';
    const sort=choice('Sort accounts',[['available','Quota first'],['default','Order added']],
      localStorage.getItem(key)==='default'?'default':'available');
    const hint=node('small','Higher 5-hour quota comes first. Below 15.65% weekly quota, the score is capped at weekly quota ÷ 15.65%.','sort-hint');
    const toolbar=row(node('span','Sort'),sort);
    body.append(toolbar,hint);
    refreshCards.clear();
    const cards=[];
    function reorder(){
      if(!body.contains(toolbar))return;
      hint.hidden=sort.value!=='available';
      const ordered=orderedAccounts(cards,sort.value);
      let next=hint.nextSibling;
      for(const {card} of ordered){
        if(card!==next){
          if(body.moveBefore)body.moveBefore(card,next);
          else body.insertBefore(card,next);
        }
        next=card.nextSibling;
      }
    }
    sort.onchange=()=>{
      localStorage.setItem(key,sort.value);
      reorder();
    };
    for (const profile of profiles) {
      const selected=profile.id===current.id;
      const card=node('section',null,selected?'current':'');
      card.append(node('strong',ui`${profile.name}${selected?' '+t('Current'):null}${profile.shared?' '+t('Shared workspace'):null}`));
      const health=node('div',null,'account-health');
      health.setAttribute('role','status');
      healthCards.set(profile.id,health);
      card.append(health);
      const notices=node('div',null,'station-notices');
      card.append(notices);
      void profileData(profile,'/api/profile/notices').then(result=>{
        if(result.unavailable)notices.append(node('small','工作站公告暂时不可用'));
        for(const entry of result.items||[]){
          if(entry.expiresAt<=Date.now())continue;
          const line=node('p',ui`工作站公告 ${entry.text}`);
          notices.append(line);
          const expire=()=>{
            if(!line.isConnected)return;
            const remaining=entry.expiresAt-Date.now();
            if(remaining<=0)line.remove();
            else setTimeout(expire,Math.min(remaining,60000));
          };
          expire();
        }
      }).catch(()=>{notices.textContent='工作站公告暂时不可用'});
      body.append(card);
      displayHealth(profile.id,healthCache.get(profile.id));
      void activity(profile).catch(()=>{});
      const entry={card,score:0,available:false};
      cards.push(entry);
      void populate(profile,card).then(rank=>{
        if(rank?.available){
          Object.assign(entry,rank);
          if(sort.value==='available')reorder();
        }
      });
    }
    reorder();
    const add=button('Add account',enroll);
    add.insertAdjacentHTML('afterbegin',codexIcon('plus','inline-mark'));
    add.classList.add('enroll-add');
    body.append(add);
    const version=generation;
    void provision().then(async({job})=>{
      if(version!==generation||!job)return;
      if(job.phase==='done'&&!profiles.some(p=>p.id===job.id)){
        await updateProfiles();
        if(version===generation&&profiles.some(p=>p.id===job.id))show();
      }else if(!['done','cancelled'].includes(job.phase))add.replaceChildren(ui`继续添加 ${job.name}`);
    }).catch(()=>{});
    const security=node('details'),securityText=node('small','展开查看本地状态');
    security.append(node('summary','WebUI access'),securityText);
    security.ontoggle=async()=>{
      if(!security.open)return;
      try{
        const response=await fetch('/api/auth/status',{cache:'no-store',signal:AbortSignal.timeout(6000)});
        if(!response.ok)throw Error();
        const data=await response.json();
        if(typeof data.passwordRequired!=='boolean'||typeof data.authenticated!=='boolean')throw Error();
        securityText.textContent=[data.authenticated?'当前浏览器已通过验证':'当前浏览器未验证',
          data.passwordRequired?'已配置 WebUI 密码或访问令牌':'未配置 WebUI 密码或访问令牌','云端账号安全设置未知'].join(' ');
      }catch{securityText.textContent='暂时无法读取本地访问状态'}
    };
    body.append(security);
    const policies=node('details'),option=node('label'),checkbox=node('input');
    checkbox.type='checkbox';
    checkbox.checked=localStorage.getItem(policyKey)==='yes';
    const results=node('div');
    const render=()=>{
      results.replaceChildren();
      if(!checkbox.checked)return;
      if(!dates.length)results.textContent='暂未获取日期';
      for(const page of dates){
        const link=node('a',ui`${page.name} ${page.date||'无法确认日期'}`);
        link.href=page.url;link.rel='noopener noreferrer';link.target='_blank';
        results.append(link,node('br'));
      }
    };
    checkbox.onchange=async()=>{
      localStorage.setItem(policyKey,checkbox.checked?'yes':'no');
      render();await checkPolicies();render();
    };
    option.append(checkbox,' 网页打开时每天核对官方政策生效日期');
    policies.append(node('summary','Policy notices'),option,results);
    body.append(policies);render();
  }
  trigger.onclick=async()=>{
    page('Account workstations');
    const version=generation;
    body.append(skeleton('正在刷新账号列表…','cards'));
    try{
      await updateProfiles();
      if(version===generation)show();
    }catch{
      if(version===generation){
        show();
        body.prepend(node('p','刷新失败，当前显示上次获取的账号。'));
      }
    }
  };
  let navigation=0;
  async function openHighestQuota(summary,newTab,openCurrent,chat){
    const start=location.href,draft=draftScope(),source=current.id;
    const request=newTab?null:++navigation;
    // Reserve the tab during the user gesture, before the quota requests.
    const tab=newTab?window.open('about:blank','_blank'):null;
    if(newTab&&!tab)return toast(t('Allow pop-ups to open a new tab.'));
    const loading=t('Checking available quota…');
    if(tab){
      try{
        tab.opener=null;
        tab.sessionStorage.clear();
        tab.document.body.textContent=loading;
      }catch{
        tab.close();
        return toast(t('Reading progress could not be saved in this browser.'));
      }
    }else toast(loading);
    function pending(){
      // Going back can restore the same URL after the user has left the conversation.
      if(!tab)return request===navigation&&location.href===start&&draftScope()===draft&&(!chat||chat.enabled());
      try{return !tab.closed&&tab.location.href==='about:blank'}catch{return false}
    }
    // Other tabs can add accounts. Keep this click's snapshot separate from the account panel.
    const directory=await fetchProfiles().catch(()=>[]);
    if(!pending())return;
    const target=sharedMembers(directory,source,summary?.cageOwner||source)
      ?await highestQuotaProfile(directory,p=>rpc(p,'account/rateLimits/read'))
      :undefined;
    if(!pending())return;
    // A quota lookup can outlive shared membership. Cross-account visits
    // verify the directory after draft confirmation in visit().
    const verify=chat&&target&&(tab||target.id===source);
    const latest=verify?await fetchProfiles().catch(()=>[]):directory;
    if(!pending())return;
    if(!target||!sharedMembers(latest,source,target.id)){
      tab?.close();
      return toast(t('No shared account with available quota could be verified.'));
    }
    const newProject=chat&&(target.id===source||sharedDirectory(chat.project)?chat.project:'~');
    if(tab&&chat){
      if(!openNewChatTab(newProject,target.id,tab))toast(t('Reading progress could not be saved in this browser.'));
    }else if(tab)tab.location.replace(addressFor(target,summary).href);
    else if(target.id===current.id)await openCurrent();
    else await visit(target,summary,{newProject,enabled:chat?.enabled});
  }
  let checked=false, wasSignedIn=false;
  return {
    openHighestQuota,
    openAsWriter:visit,
    async followWriter(id,stillCurrent){
      const directory=profiles.some(p=>p.id===id)?profiles:await fetchProfiles();
      const target=directory.find(p=>p.id===id&&p.shared===true);
      if(!target)throw Error('Shared account unavailable');
      if(stillCurrent())visit(target,null,{follow:true});
    },
    openWriterTab(target,summary){
      window.open(addressFor(target,summary).href,'_blank','noopener');
    },
    takeView(id){
      const key='cage:view:'+current.id;
      const raw=sessionStorage.getItem(key);
      if(!raw)return;
      sessionStorage.removeItem(key);
      try {
        const data=JSON.parse(raw);
        if(data.id===id && data.expires>Date.now())return data;
      }catch{
        // A stale or corrupted entry only means there is no view to restore.
      }
    },
    loginRequired(){
      // The worker broadcasts to every tab. Only prompt in the foreground,
      // and never interrupt an enrollment or another modal operation.
      if(recoveryShown||canceling||!document.hasFocus()||document.querySelector('dialog[open]'))return;
      recoveryShown=true;
      void login();
    },
    loginResult(success){
      if(canceling&&!success)return;
      if(dialog.querySelector('.profile-login'))dialog.close();
      if(success){toast(ui`已登录 ${current.name}`);void loadInitial(true);}
      else toast('账号授权未完成，请重新登录。',5000);
    },
    identity(account){
      if(wasSignedIn && account?.type==='unknown')toast(ui`${current.name} 登录已失效，请在该账号中重新授权。`,6500);
      if(account?.type){
        wasSignedIn=account.type!=='unknown';
        if(wasSignedIn)recoveryShown=false;
      }
      label.replaceChildren(uiValue(current.name),account?.type==='unknown'?' 待登录':'');
    },
    checkModel(selected){
      if(checked)return;
      checked=true;
      const wanted=localStorage.getItem('codex-webui-model');
      if(wanted && wanted!==selected) toast(ui`当前账号不支持 ${wanted}，请在发送前确认模型。`,6500);
    },
  };
}
