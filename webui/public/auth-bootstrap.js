import {skeleton,createControl,installControls} from './standard-controls.js';
import { codexInterfaceMark } from './codex-brand.js';
import { createDomI18n, createI18n } from './i18n.js';

const $=selector=>document.querySelector(selector);
installControls($('#passwordGate'));
const i18n=globalThis.__codexWebuiI18n||createI18n();
globalThis.__codexWebuiI18n=i18n;
globalThis.__codexWebuiDomI18n=globalThis.__codexWebuiDomI18n||createDomI18n(i18n);
const t=message=>i18n.t(message);
const initialStatus=$('#initialThreadLoading .sr-only');
if(initialStatus)initialStatus.textContent=t('Loading conversation…');
for(const el of document.querySelectorAll('[data-skeleton]')){
  el.replaceChildren(skeleton(t(el.textContent.trim()),el.dataset.skeleton));
  delete el.dataset.skeleton;
}

async function loadApp(multiAccount,remoteProjects,scope){
  globalThis.__cageCacheScope=typeof scope==='string'?scope:'';
  const remote=new URL(location.href).searchParams.get('remote');
  if(remoteProjects||remote){
    const response=await fetch('/api/remote-hosts',{cache:'no-store',signal:AbortSignal.timeout(12000)});
    if(!response.ok)throw Error('无法加载远程主机');
    const hosts=await response.json();
    globalThis.__cageRemoteHosts=hosts;
    if(remote){
      const selected=hosts.find(h=>h.id===remote);
      if(!selected)throw Error('远程主机未配置');
      globalThis.__cageRemote=selected;
    }
  }
  if(multiAccount&&!remote){
    const response=await fetch('/api/profiles',{cache:'no-store',signal:AbortSignal.timeout(15000)});
    if(!response.ok)throw Error('账号列表加载失败');
    const profiles=await response.json();
    const revision=response.headers.get('x-cage-profile-revision');
    if(revision==='unavailable')globalThis.__cageCacheScope='';
    else if(globalThis.__cageCacheScope)globalThis.__cageCacheScope+=':'+(revision||'');
    const url=new URL(location.href);
    const explicit=url.searchParams.get('account');
    const requested=explicit||sessionStorage.getItem('cage:tab');
    const current=profiles.find(row=>row.id===requested)
      ||profiles.find(row=>row.id===localStorage.getItem('cage:last'))
      ||profiles[0];
    if(!current)throw Error('没有可用的工作站');
    if(requested&&current.id!==requested){
      // Never silently attach a requested thread or draft to a different account.
      location.replace('/?account='+encodeURIComponent(profiles[0].id));
      return;
    }
    sessionStorage.setItem('cage:tab',current.id);
    // Reloading an older tab must not replace the last deliberate choice.
    if(!profiles.some(row=>row.id===localStorage.getItem('cage:last')) ||
       (explicit && performance.getEntriesByType?.('navigation')?.[0]?.type==='navigate'))
      try{localStorage.setItem('cage:last',current.id)}catch{/* The URL still binds this tab. */}
    url.searchParams.set('account',current.id);
    history.replaceState(history.state,'',url);
    globalThis.__cageAccounts={profiles,current,revision,authScope:scope};
  }
  for(const href of ['/vendor/katex/katex.min.css','/vendor/xterm/xterm.css']){
    if(document.querySelector(`link[href="${href}"]`))continue;
    const link=document.createElement('link');link.rel='stylesheet';link.href=href;document.head.append(link);
  }
  // Authentication and the selected account are final before enabling local edits.
  function reveal(){
    $('#passwordGate').hidden=true;
    $('#app').removeAttribute('aria-hidden');
    $('#app').inert=false;
  }
  // An unavailable preview module must never gate an online session.
  if(globalThis.__cageCacheScope&&!remote){
    const warm=import('./history-preview.bundle.js').then(({startHistoryPreview})=>{
      if(globalThis.__codexWebuiDebug)return;
      const early=startHistoryPreview(globalThis.__cageCacheScope,globalThis.__cageAccounts,t);
      globalThis.__cageEarlyHistory=early;
      if(!$('#composer').inert)reveal();
      return early.ready;
    }).catch(()=>{});
    // Give local reads one short head start before the main bundle competes
    // for the UI thread. A locked database cannot hold up the workbench.
    await Promise.race([warm,new Promise(resolve=>setTimeout(resolve,40))]);
  }
  await import('/app.bundle.js');
  reveal();
}

function unavailable(reason){
  $('#app').inert=true;
  const gate=$('#passwordGate'),form=$('#passwordLoginForm');
  gate.hidden=false;
  $('#passwordCodexMark').innerHTML=codexInterfaceMark('password-codex-mark');
  $('#passwordTitle').textContent=t('Unable to open the workspace');
  const error=$('#passwordError');
  error.hidden=false;
  error.textContent=reason?.message==='没有可用的工作站'?reason.message:t('Check your connection and retry.');
  const retry=createControl('button');
  retry.type='button';retry.textContent=t('Retry');
  retry.onclick=()=>location.reload();
  form.replaceChildren($('#passwordCodexMark'),$('#passwordTitle'),error,retry);
  if(new URL(location.href).searchParams.has('remote')){
    const back=document.createElement('a');back.href='/';back.textContent='返回本机';form.append(back);
  }
  retry.focus();
}
async function start(){
  $('#app').inert=true;
  const response=await fetch('/api/auth/status',{cache:'no-store',signal:AbortSignal.timeout(15000)});
  if(!response.ok)throw Error('Authentication status failed');
  const status=await response.json();
  if(status.authenticated||(!status.setupRequired&&!status.passwordRequired)){await loadApp(status.multiAccount,status.remoteProjects,status.cacheScope);return}
  const cleanup=import('./conversation-cache.js').then(m=>m.clearConversationCache()).catch(()=>{});
  const gate=$('#passwordGate'),app=$('#app'),input=$('#passwordInput'),confirmInput=$('#passwordConfirmInput'),form=$('#passwordLoginForm'),button=$('#passwordLoginButton'),error=$('#passwordError'),title=$('#passwordTitle');
  let mode=status.setupRequired?'setup':'login';
  $('#passwordCodexMark').innerHTML=codexInterfaceMark('password-codex-mark');
  const configure=()=>{
    const setup=mode==='setup';
    title.textContent=t(setup?'Set a LAN password':'Log in');
    gate.setAttribute('aria-label',t(setup?'Codex WebUI password setup':'Codex WebUI login'));
    input.placeholder=t(setup?'New password':'Password');
    input.autocomplete=setup?'new-password':'current-password';
    input.minLength=setup?12:0;
    input.maxLength=256;
    confirmInput.hidden=!setup;confirmInput.required=setup;confirmInput.value='';
    button.textContent=t(setup?'Set password':'Log in');
  };
  configure();gate.hidden=false;app.setAttribute('aria-hidden','true');app.inert=true;requestAnimationFrame(()=>input.focus());
  form.onsubmit=async event=>{
    event.preventDefault();error.hidden=true;
    if(mode==='setup'&&input.value.length<12){error.textContent=t('Password must be at least 12 characters');error.hidden=false;input.focus();return}
    if(mode==='setup'&&input.value!==confirmInput.value){error.textContent=t('Passwords do not match');error.hidden=false;confirmInput.select();return}
    const endpoint=mode==='setup'?'/api/auth/setup':'/api/auth/login';
    button.disabled=true;button.setAttribute('aria-busy','true');button.textContent=t(mode==='setup'?'Setting password…':'Logging in…');
    try{
      const response=await fetch(endpoint,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({password:input.value})});
      const data=await response.json().catch(()=>({}));
      if(!response.ok){
        if(mode==='setup'&&response.status===409){mode='login';input.value='';configure();throw new Error(t('A password was already set. Log in to continue.'));}
        throw new Error(data.error||t(mode==='setup'?'Unable to set the password':'Unable to log in'));
      }
      input.value='';confirmInput.value='';
      await cleanup;
      await loadApp(status.multiAccount,status.remoteProjects,data.cacheScope).catch(unavailable);
    }catch(reason){error.textContent=reason instanceof Error?reason.message:String(reason);error.hidden=false;input.select()}
    finally{button.disabled=false;button.removeAttribute('aria-busy');button.textContent=t(mode==='setup'?'Set password':'Log in')}
  };
}

start().catch(unavailable);
