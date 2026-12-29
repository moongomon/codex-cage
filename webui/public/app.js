import {RecentHistory,PendingReads,appendedTurns} from './recent-history.js';
import {installComputer} from './computer.js';
import {isSupervisorMessage,markSupervisor} from './message-source.js';
import {compactionUsage} from './compaction-usage.js';
import {composerAction,guardComposerButton,pauseAfterTurn} from './composer-action.js';
import {reasoningLabels} from './reasoning-labels.js';
import {deliveryLinks} from './delivery-links.js';
import {BrowserPlugins} from './browser-plugins.js';
import {ui,uiValue,uiList} from './ui-values.js';
import {presets,copyReply,exportConversation} from './command-tools.js';
import {migration} from './migration.js';
import {localReport} from './local-report.js';
import {nativeRemote} from './native-remote.js';
import {fileStreams} from './file-streams.js';
import {liveEvent} from './live-panel.js';
import {realtime} from './realtime.js';
import {leaveConnections,mcpNotification} from './mcp-workbench.js';
import {settingsCatalog} from './settings-catalog.js';
import {executionEvent,preparePlan} from './execution-events.js';
import {configurationPanel} from './configuration.js';
import {modelPreferences} from './model-params.js';
import {openModelOptions} from './model-options.js';
import {side,recap,temporaryChat} from './aside.js';
import {showRecords} from './thread-records.js';
import {threadManager} from './thread-manager.js';
import {threadGroups} from './thread-groups.js';
import {browserReading,readingPrefix} from './browser-reading.js';
import {threadEvents} from './thread-events.js';
import {hasEarlier,olderPage,showItems} from './history-reader.js';
import {rememberWarning,diagnosticsOnly,notice,requestForm,terminals,installMatches,warningLog} from './protocol-ui.js';
import {installImageViewer} from './image-viewer.js';
import {skeleton,controlModel,setIconLabel,setButtonAction,buttonHtml,createControl,installControls,autoRefresh,showState} from './standard-controls.js';
import {browserTools} from './browser-tools.js';
import {sessionTools,textEditor} from './session-tools.js';
import {skillSuggestions} from './extensions.js';
import {gitPanel} from './git-panel.js';
import {installTaskCenter} from './task-center.js';
import {installGoals} from './goals.js';
import {TurnNotices} from './turn-notices.js';
import {turnClock,elapsedSeconds} from './turn-clock.js';
import {installAttention} from './attention.js';
import {historyPreview as createHistoryPreview} from './history-preview.js';
import {threadHistory,mergeThreads,threadUpdatedAt,renderSummaryThreadId} from './thread-history.js';
import {openingDraft,composeTarget} from './sync-composer.js';
import {draftStore,normalizedDraft,projectDraftKey,threadDraftKey} from './drafts.js';
import {AttachmentUploads,uploadAttachment} from './attachment-uploads.js';
import {attachmentCard,uploadCard,attachmentSummary,attachedText,splitAttachments,uploadedPath} from './attachments.js';
import {conversationScroll} from './conversation-scroll.js';
import {remoteHost,sharedDirectory,accounts,accountPath,preferenceKey,browserAddress,threadAddress,threadWriterProfile,threadWriter} from './account-routing.js';
import {installAutoContinue} from './auto-continue.js';
import {readingPosition,sharedRows} from './shared-switch.js';
import {installAccountSwitcher,showUsage} from './account-switcher.js';
import {installPanelResize} from './panel-resize.js';
import {threadActions,userQuestions,renderIntegration,renderProject,renderSchedules} from './desktop.js';
import {installAnnotations} from './annotations.js';
import { DEFAULT_TURN_PAGE_SIZE, applyComposerSuggestion, createLatestRequestGate, createTurnWindow, filterAppModels, getComposerAutocomplete, resolveComposerPlaceholder, selectModelState } from './ui-core.js';
import { agentMessageText, isImageReference, localImageUrl, localDownloadUrl, renderAssistantMarkdown, renderFileMarkdown, renderItemImages } from './rendering.js';
import { codexIcon, hydrateCodexIcons } from './codex-icons.js';
import { codexInterfaceMark } from './codex-brand.js';
import { createDomI18n, createI18n } from './i18n.js';
import { buildApprovalModel, createReviewPreferences, parseUnifiedDiff, permissionRows, splitDiffHunk, summarizeActivity, unifiedDiffFromFileChanges } from './codex-surfaces.js';
import { browserSandboxFor, normalizeBrowserUrl } from './browser-panel.js';
import { NO_ACTIVE_TURN, THREAD_NOT_FOUND, bridgeErrorCode, createBridgeError, threadInputErrorMessage } from './bridge-errors.js';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import {tabPreferences,openNewChatTab,requestedProject,finishNewChat} from './new-chat.js';
import {watchTabTitle} from './tab-title.js';
const preferences=tabPreferences();
// These are hints for the next visit. The URL and live worker remain
// authoritative if the browser is out of space.
function rememberHint(key,value){
  try{
    if(value==null)preferences.removeItem(key);
    else preferences.setItem(key,value);
  }catch{toast(t('Reading progress could not be saved in this browser.'))}
}
function preferredPermissionMode(){
  const saved=preferences.getItem('codex-webui-permission-mode');
  return saved??(accounts?.current.defaultPermission==='full-access'?'full-access':'default');
}
let workingClock=turnClock(preferences);
let workerEpoch=0;
const apiFetch=(path,options)=>fetch(typeof path==='string'?accountPath(path):path,options);
globalThis.__renderAssistantMarkdown = renderAssistantMarkdown;
const $ = (s) => document.querySelector(s);
installControls(document);
const i18n=globalThis.__codexWebuiI18n||createI18n();
globalThis.__codexWebuiI18n=i18n;
globalThis.__codexWebuiDomI18n=globalThis.__codexWebuiDomI18n||createDomI18n(i18n);
const t=(message,values)=>i18n.t(message,values);
const state = { attachments:[], ws:null, events:null, transport:'connecting', wsFallbackTimer:null, rpcId:1, pending:new Map(), threads:[], active:null, models:[], selectedModel:'', workspaceContext:null, projectless:false, composerMode:'local', planMode:false, permissionMode:preferredPermissionMode(), permissionProfiles:[], permissionVisibility:{autoReview:true,fullAccess:preferences.getItem('codex-webui-permission-full-access')!=='false'}, goalMode:false, backgroundAgentsVisible:false, cloudStartingState:null, placeholderText:null, composerMentions:[], turnWindow:null, tokenUsage:new Map(), items:new Map(), turns:new Map(), activities:new Map(), activityItems:new Map(), sideTasks:new Map(), dividers:new Map(), changes:new Map(), requestCards:new Map(), motion:new Map(), turnDiffs:new Map(), activeReview:null, account:null, connected:false, config:{home:'',defaultCwd:'',projectless:false} };
let folderBrowse={path:'~',parent:null,selected:null};
const reviewPreferences=createReviewPreferences(JSON.parse(preferences.getItem('codex-webui-review-preferences')||'{}'));
let reviewPatchState='undo';
let sidePanelReturnFocus=null,summaryPanelReturnFocus=null,imageViewerReturnFocus=null;
let bottomPanelLastView=null;
let pendingFullAccessAction='select';
let settingsMobileLayout=matchMedia('(max-width:480px)').matches;
const createTerminalState=(hostId,panelId)=>({hostId,panelId,term:null,fit:null,ws:null,resizeObserver:null,reconnectTimer:null});
const terminalStates={bottom:createTerminalState('terminalHost','bottomPanel'),side:createTerminalState('sideTerminalHost','sidePanel')};
const browserState={history:[],index:-1,loadTimer:null,loadRequest:0};
const accountRequestGate=createLatestRequestGate();
const accountUsageRequestGate=createLatestRequestGate();
let accountUsage=null,usagePhase='idle';
let accountUsageRefreshTimer;
const workspaceContextRequestGate=createLatestRequestGate();
const permissionProfileRequestGate=createLatestRequestGate();
const autocompleteState={match:null,items:[],selected:0,requestId:0,message:''};
const ACTIVE_THREAD_STORAGE_KEY='codex-webui-active-thread';
const SIDEBAR_PROJECT_EXPANSION_KEY='codex-webui-sidebar-project-expansion';
const sidebarActiveTurns=new Map();
const sidebarProjectExpansion=(()=>{try{return JSON.parse(preferences.getItem(SIDEBAR_PROJECT_EXPANSION_KEY)||'{}')}catch{return{}}})();
const ACTIVE_THREAD_SYNC_ACTIVE_MS=800,ACTIVE_THREAD_SYNC_IDLE_MS=2400,THREAD_LIST_POLL_MS=3000;
let activeThreadSyncTimer=null,activeThreadSyncGeneration=0,activeThreadSyncPromise=null,activeThreadSyncPromiseGeneration=-1,activeThreadSyncSignature='',threadListTimer=null,threadListInFlight=false,threadListSignature='';

const icons = {
  chevron:codexIcon('chevronRight','activity-chevron'),
  terminal:codexIcon('terminal'),
  file:codexIcon('file'),
  search:codexIcon('search'),
  tool:codexIcon('wrench'),
  check:codexIcon('check'),
};
hydrateCodexIcons();
function openingThread(){return document.documentElement.classList.contains('opening-thread')}
function finishThreadOpening(){
  if(!openingThread())return;
  document.documentElement.classList.remove('opening-thread');
  $('#composer').inert=false;
}
if(openingThread()){
  $('#emptyState')?.remove();
  $('#threadTitle').textContent='';
}else{
  $('#initialThreadLoading')?.remove();
  $('#emptyCodexMark').innerHTML=codexInterfaceMark('empty-codex-mark');
}

const WS_CONNECT_TIMEOUT_MS=5000;
function transportSwitchError(){const error=new Error('Bridge transport changed');error.silentTransportSwitch=true;return error}
function clearWsFallbackTimer(){clearTimeout(state.wsFallbackTimer);state.wsFallbackTimer=null}
function rejectWebSocketPending(){for(const pending of state.pending.values())pending.reject(transportSwitchError());state.pending.clear()}
async function postBridge(path,payload,signal){
  const epoch=workerEpoch;
  const response=await apiFetch(path,{signal,method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload),cache:'no-store'});
  const data=await historyPages.response(response,payload).catch(()=>({}));
  if(epoch!==workerEpoch)throw transportSwitchError();
  if(!response.ok)throw createBridgeError(data.error||'Codex bridge request failed',data.code);
  return data;
}
let queueEpoch=0,queueRevision=-1;
function resetQueueView(){
  queueEpoch++;
  queueRevision=-1;
  const list=$('#pendingTurns');
  list.hidden=true;list.replaceChildren();
}
function refreshDiagnostics(){
  $('#settingsPlaceholderRows .extension-list')?.dispatchEvent(new Event('refresh-diagnostics'));
}
let turnNotices=new TurnNotices();
function bridgeDisconnected(){
  pendingReads.clear();
  // Re-read only an interrupted opening after the new bridge has listed
  // the thread. Keep its draft, pending send and generation intact.
  if(opening?.request)opening.initial=true;
  turnNotices.live.clear();
  plugins.disconnect();
  liveEvent('offline');
  leaveConnections();
  resetQueueView();
  state.tokenUsage.clear();compactions.reset();
  for(const row of document.querySelectorAll('.context-compaction[data-status="inProgress"]'))setCompactionStatus(row,'unknown',false);
  state.connected=false;refreshDiagnostics();
  resetActiveThreadSync();
  activeThreadSyncPromise=null;
  if(state.active)state.active.canAcceptDirectInput=false;
  setActiveTurnId('');
  setStatus('connecting','Connecting to Codex');
}
function connectSse(){
  if(state.events)return;
  state.transport='sse';bridgeDisconnected();
  bindEvents(new EventSource(accountPath('/api/events')));
}
function bindEvents(events){
  state.events=events;
  events.onmessage=event=>{if(state.events!==events)return;try{handle(JSON.parse(event.data))}catch{}};
  events.onerror=()=>{if(state.events===events)bridgeDisconnected()};
}
function fallbackToSse(ws){
  if(state.transport==='sse'||(ws&&state.ws!==ws))return;
  clearWsFallbackTimer();rejectWebSocketPending();state.connected=false;
  if(ws){ws.onopen=ws.onmessage=ws.onerror=ws.onclose=null;try{ws.close()}catch{}}
  state.ws=null;connectSse();
}
function connect(){
  if(state.transport==='sse'||state.ws)return;
  const proto=location.protocol==='https:'?'wss:':'ws:';
  let ws;
  try{ws=new WebSocket(`${proto}//${location.host}${accountPath('/ws')}`)}catch{fallbackToSse();return}
  bindSocket(ws);
  state.wsFallbackTimer=setTimeout(()=>fallbackToSse(ws),WS_CONNECT_TIMEOUT_MS);
}
function bindSocket(ws){
  state.transport='ws';state.ws=ws;
  const fallback=()=>fallbackToSse(ws);
  ws.onopen=()=>{if(state.ws===ws)setStatus('connecting','Connecting to Codex')};
  ws.onmessage=(event)=>{if(state.ws!==ws)return;try{const message=JSON.parse(event.data);clearWsFallbackTimer();handle(message)}catch{fallback()}};
  ws.onerror=fallback;ws.onclose=fallback;
}
function rpc(method,params={},signal){
  if(['turn/start','turn/steer','turn/interrupt','thread/revert','thread/delete','thread/archive',
    'host/edit','host/thread/project','thread/compact/start','host/queue'].includes(method)&&
    !(method==='host/queue'&&(!params.action||params.action==='list')))pendingReads.clear();
  const id=state.rpcId++;
  if(state.transport==='sse')return postBridge('/api/rpc',{id,method,params},signal).then(message=>{if(message.type!=='rpc/result')throw createBridgeError(message.error||'Codex bridge request failed',message.code);return message.result});
  if(state.ws?.readyState===WebSocket.OPEN){try{state.ws.send(JSON.stringify({type:'rpc',id,method,params}));return new Promise((resolve,reject)=>{
    if(!signal)return state.pending.set(id,{resolve,reject});
    const cancel=()=>{state.pending.delete(id);reject(signal.reason)};
    signal.addEventListener('abort',cancel,{once:true});
    const done=callback=>value=>{signal.removeEventListener('abort',cancel);callback(value)};
    state.pending.set(id,{resolve:done(resolve),reject:done(reject)});
  })}catch{fallbackToSse(state.ws);return Promise.reject(transportSwitchError())}}
  return Promise.reject(transportSwitchError());
}
function respondToCodex(requestId,result,error){
  if(state.transport==='sse')return postBridge('/api/codex/respond',{requestId,result,error});
  if(state.ws?.readyState===WebSocket.OPEN){try{state.ws.send(JSON.stringify(error?{type:'codex/error',requestId,error}:{type:'codex/response',requestId,result}));return Promise.resolve()}catch{fallbackToSse(state.ws);return Promise.reject(transportSwitchError())}}
  return Promise.reject(transportSwitchError());
}
function handle(message){
  if(message.type==='bridge/status'){
    if(message.status==='connected'){const shouldLoad=!state.connected;state.connected=true;refreshDiagnostics();setStatus('connected','Codex connected');if(shouldLoad){void plugins.connect();updateCatalog();goals.refresh();refreshAttention();if(state.active){refreshQueue();scheduleActiveThreadSync(0);void subscribeToLoadedThread(state.active)}loadInitial();requestTaskNotifyPermission()}}
    else bridgeDisconnected();
    return;
  }
  if(message.type==='rpc/result'||message.type==='rpc/error'){
    const p=state.pending.get(message.id);if(!p)return;state.pending.delete(message.id);
    message.type==='rpc/result'?p.resolve(message.result):p.reject(createBridgeError(message.error,message.code));return;
  }
  if(message.type==='codex/notification') onNotification(message.payload.method,message.payload.params||{});
  if(message.type==='codex/request') onServerRequest(message.payload);
}
function setStatus(kind,text){
  $('#statusDot').className='status-dot'+(kind==='connected'?' connected':kind==='error'?' error':'');
  $('#statusText').textContent=t(text||kind);
}
const sharedMode=accounts?.current.shared;
const foreignThread=thread=>sharedMode && thread?.cageOwner && thread.cageOwner!==accounts.current.id;
const goals=installGoals({rpc,state,foreignThread,toast});
const refreshAttention=installAttention({state,openThread,onRequest:onServerRequest,foreignThread});
const showTasks=installTaskCenter(openThread,task=>showRecords(task,rpc,'timeline'));
const editText=textEditor(rpc);
// Keep the thread and its draft mounted while a plugin owns the center column.
let activePane=null;
watchTabTitle($('#threadTitle'),()=>activePane?.heading,remoteHost?.name);
function showConversationPane(pane){
  setMobileSidebarOpen(false);
  if(activePane===pane)return;
  activePane?.close();
  sessionView.cancelVoice();
  activePane=pane;
  closeComposerAutocomplete();
  setSidebarSearchOpen(false);
  const thread=$('#conversation');
  const top=thread.scrollTop,following=conversationViewport.following,origin=state.active?.id;
  thread.hidden=true;
  $('.composer-dock').hidden=true;
  $('.thread-heading').prepend(pane.heading);
  pane.element.hidden=false;
  pane.restore=()=>{
    if(activePane!==pane)return;
    activePane=null;
    pane.element.hidden=true;
    pane.heading.remove();
    thread.hidden=false;
    $('.composer-dock').hidden=false;
    if(state.active?.id===origin&&!following)conversationViewport.restore(top);
    else conversationViewport.latest();
    renderThreads();
    // Navigation may immediately switch to another thread or start a task.
    // Only consume an unread reply after its conversation actually returns.
    requestAnimationFrame(readVisibleReply);
  };
  renderThreads();
}
const plugins=new BrowserPlugins({state,foreignThread,rpc,notify:toast,t,i18n,showConversationPane});
if(!plugins.settingsPages.has('redaction'))$('[data-settings-page="redaction"]').remove();
hydrateCodexIcons();
const checkPlugins=()=>{if(!document.hidden)void plugins.refresh()};
setInterval(checkPlugins,5000);
document.addEventListener('visibilitychange',checkPlugins);
window.addEventListener('focus',checkPlugins);
plugins.subscribe(()=>{
  if(autocompleteState.match?.type==='slash')updateComposerAutocomplete();
});
const sessionView=sessionTools({
  runShortcut(action){
    if(activePane)return;
    if(action==='new')return freshConversation();
    if(action==='bottom')return $('#toggleBottomPanel').click();
    if(action==='sidePanel')return $('#toggleSidePanel').click();
    if(action==='model')return toggleModelMenu();
    if(action==='focus')return $('#prompt').focus();
    if(action==='goal')return goals.open();
    return shortcuts[action][1]();
  },
  plugins,panel:$('#sessionPanel'),rpc,state,preview:historyPreview,open:openThread,draft:appendDraft,
  voiceScope:()=>activePane?null:composerDraftId,
  notify(message,duration){
    toast(message,duration);
    const timer=toast.t;
    return ()=>{
      if(timer!==toast.t)return;
      clearTimeout(timer);
      $('#toast').classList.remove('show');
    };
  },
  show:()=>openUtilityPanel('session'),foreign:foreignThread,settings:()=>openSettings('general'),activeTurn:activeTurnId});
function appendDraft(text){
  const input=$('#prompt');
  input.value+=(input.value?'\n':'')+text;
  input.dispatchEvent(new Event('input',{bubbles:true}));
  if(overlayPanelsEnabled())setSidePanelOpen(false);
  input.focus();
}
function newProjectChat(path){setWorkspace(path);startNewTask()}
const gitView=gitPanel({panel:$('#gitPanel'),rpc,cwd:permissionProfileCwd,
  active:()=>foreignThread(state.active)?null:state.active,open:openThread,project:newProjectChat,bindNewChat,
  draft:appendDraft,notify:toast,model:()=>state.selectedModel||null});
const accountName=id=>accounts?.profiles.find(p=>p.id===id)?.name||id;
const historyPages=threadHistory({rpc,shared:sharedMode,apply:applyThreadSummaries,render:renderThreads,toast});
let initialLoad=0,initialListing=false,initialOptions=false,deferredView=null;
function restoreViewModel(view){
  if(state.models.some(m=>m.model===view.model)){
    state.selectedModel=view.model;updateEfforts(view.effort);syncModelLabel();
  }
}
function accessDenied(error){
  return bridgeErrorCode(error)===THREAD_NOT_FOUND||
    /权限|不在共享|不可访问|撤销|未启用共享|此会话已更新|no access|denied|forbidden|unauthorized|not shared/i.test(error.message);
}
function dropDeniedHistory(id,summary){
  opening?.finish(null);
  opening=null;
  sessionView.cancelVoice();
  computer.clear();
  composerDraftId++;
  if(summary)forgetHistory(summary);
  preview.remove(id);
  historyPages.remove(summary||{id});
  state.threads=state.threads.filter(row=>row.id!==id&&row.cageRoot!==id&&row.id!==summary?.id);
  threadListSignature='';
  state.active=null;
  resetActiveThreadSync();
  clearConversationRuntime();
  $('#threadTitle').textContent='';
  $('#threadPath').textContent='';
  $('#composer').inert=true;
  renderThreads();
}
function profilesChanged(error){
  if(bridgeErrorCode(error)!=='shared_profiles_changed')return false;
  state.threads=[];threadListSignature='';
  startNewTask(true);
  void clearHistoryCache().finally(()=>location.reload());
  return true;
}
function acceptFirstPage(page,ticket){
  preview.accept(page.data.filter(events.visible),ticket);
  historyPages.accept(page,state.threads);
}
function readSharedHistory(threadId,owner,cageRecent,signal,writerFrom){
  return rpc('cage/read',{cageRecent,cageWindow:true,includeActivity:true,threadId,owner,writerFrom},signal);
}
function loadWorkerOptions(refreshAccount){
  loadAccount(refreshAccount);
  const load=++initialLoad,permissions=permissionProfileRequestGate.next();
  // The composer still needs verified settings. Reading history does not.
  void Promise.all([rpc('model/list',{limit:200}),rpc('permissionProfile/list',{cwd:permissionProfileCwd(),limit:100}).catch(()=>({data:[]}))])
    .then(([models,profiles])=>{
      if(load!==initialLoad)return;
      state.models=filterAppModels(models.data||[]);renderModels();
      if(deferredView?.generation===composerDraftId)restoreViewModel(deferredView.view);
      deferredView=null;
      switcher?.checkModel(state.selectedModel);
      if(permissionProfileRequestGate.isCurrent(permissions))setPermissionProfiles(profiles.data||[]);
      initialOptions=true;
    }).catch(e=>{if(load===initialLoad&&!e.silentTransportSwitch)toast(e.message)});
  return load;
}
async function loadInitial(refreshAccount=false){
  const load=loadWorkerOptions(refreshAccount),ticket=preview.begin();
  initialListing=true;
  const generation=composerDraftId;
  function resume(final){
    if(generation!==composerDraftId||(state.active&&!opening?.initial)||location.hash==='#choose-project')return;
    const id=addressThread()||preferences.getItem(ACTIVE_THREAD_STORAGE_KEY);
    if(id&&(final||state.threads.some(row=>row.id===id||row.cageRoot===id)))void openThread(id,null,true,true,true);
  }
  // Let fast partial lists resolve the owner first. If the sidebar stalls,
  // overlap the read, but only open it through the usual list/route checks.
  const target=load===1&&sharedMode&&opening?.initial&&opening.id===addressThread()?opening:null;
  const ahead=target&&setTimeout(()=>{
    if(load!==initialLoad||opening!==target||!target.initial||target.request||target.writes||
       !accounts.profiles.some(p=>p.shared&&p.id===target.owner))return;
    const request=readSharedHistory(target.id,target.owner,true,target.signal);
    request.catch(()=>{}); // Navigation or a denied list may discard the promise.
    target.ahead={owner:target.owner,request};
  },75);
  try{
    const page=await historyPages.first(rows=>{
      if(load!==initialLoad)return;
      applyThreadSummaries(mergeThreads(rows,state.threads));
      resume(false);
    });
    if(load!==initialLoad)return;
    acceptFirstPage(page,ticket);
    scheduleThreadListRefresh();
    if(location.hash==='#choose-project'){
      history.replaceState(history.state,'',location.pathname+location.search);
      startNewTask(true);openFolderPicker();return;
    }
    resume(true);
  }catch(e){
    if(load!==initialLoad||e?.silentTransportSwitch||profilesChanged(e))return;
    toast(e.message);
    if(accessDenied(e)){
      state.threads=[];threadListSignature='';
      const id=addressThread()||preferences.getItem(ACTIVE_THREAD_STORAGE_KEY);
      if(id){
        beginComposerDraft(true);
        dropDeniedHistory(id,state.active);
        selectedThreadId=null;
      }
      void clearHistoryCache();
      renderThreads();
      if(id)showThreadReadError(false,()=>location.reload());
      return;
    }
    if((openingThread()||preview.waiting)&&!selectedThreadId){
      showThreadReadError(preview.visible,()=>{
        if(!preview.visible)showThreadLoading();
        void loadInitial();
      });
    }
  }finally{
    clearTimeout(ahead);
    if(target)delete target.ahead;
    if(load===initialLoad)initialListing=false;
  }
}
async function loadAccount(refresh=false){
  const requestId=accountRequestGate.next();
  accountUsageRequestGate.next();
  clearTimeout(accountUsageRefreshTimer);
  accountUsage=null;usagePhase='idle';
  renderAccountUsage();
  try{const response=await apiFetch(`/api/account${refresh?'?refresh=1':''}`,{cache:'no-store'}),account=await response.json();if(!response.ok)throw new Error(account.error||'Cannot load account');if(!accountRequestGate.isCurrent(requestId))return;renderAccount(account);loadAccountUsage()}catch{if(accountRequestGate.isCurrent(requestId))renderAccount({displayName:null,avatarUrl:null,planType:null,initials:'?'})}
}
async function loadAccountUsage(retry=true){
  if(!state.connected||state.account?.type!=='chatgpt')return;
  const requestId=accountUsageRequestGate.next();
  usagePhase=accountUsage?'refreshing':'loading';
  renderAccountUsage();
  try{
    const usage=await rpc('account/rateLimits/read');
    if(!accountUsageRequestGate.isCurrent(requestId)||state.account?.type!=='chatgpt')return;
    accountUsage=usage?.rateLimitsByLimitId?.codex??usage?.rateLimits;
    usagePhase=accountUsage?'ready':'empty';
    renderAccountUsage();
  }catch{
    // 一次失败就永久空白，用户只会以为“没这个功能”；补一次延迟重试
    if(!accountUsageRequestGate.isCurrent(requestId))return;
    usagePhase=accountUsage?'stale':'error';
    renderAccountUsage();
    if(retry)accountUsageRefreshTimer=setTimeout(()=>loadAccountUsage(false),4000);
  }
}
function scheduleAccountUsageRefresh(){
  clearTimeout(accountUsageRefreshTimer);
  accountUsageRefreshTimer=setTimeout(loadAccountUsage,500);
}
// 旧实现靠页面上写死的 300/10080 两行去反查窗口，账号只有周窗口时容易出现什么都不显示；
// 这里直接按服务端实际下发的窗口建行，窗口长度变了也不会消失
function usageWindowLabel(minutes){
  if(minutes===300)return t('5 hours');
  if(minutes===10080)return t('Weekly');
  if(!Number.isFinite(minutes))return t('Usage');
  if(minutes>=1440)return `${Math.round((minutes/1440)*10)/10} d`;
  return `${Math.round((minutes/60)*10)/10} h`;
}
function renderAccountUsage(){
  const usage=$('#sidebarUsage');
  const windows=state.account?.type==='chatgpt'?[accountUsage?.primary,accountUsage?.secondary]:[];
  const rows=[];
  for(const window of windows){
    if(!window||!Number.isFinite(window.usedPercent))continue;
    const label=usageWindowLabel(window.windowDurationMins);
    const remaining=Math.max(0,Math.min(100,100-window.usedPercent));
    const value=new Intl.NumberFormat(document.documentElement.lang,{style:'percent',maximumFractionDigits:1}).format(remaining/100);
    const row=document.createElement('div');
    row.className='sidebar-usage-row';
    row.title=t('{window}: {percent} remaining',{window:label,percent:value});
    const name=document.createElement('span');
    name.textContent=label;
    const amount=document.createElement('span');
    amount.className='sidebar-usage-value';
    amount.append(uiValue(remaining,value));
    row.append(name,amount);
    rows.push(row);
  }
  if(state.account?.type==='chatgpt'&&usagePhase!=='idle'&&(usagePhase!=='ready'||!rows.length)){
    const status=document.createElement('small');
    showState(status,{phase:usagePhase==='ready'?'empty':usagePhase},'暂无额度数据');
    rows.push(status);
  }
  usage.replaceChildren(...rows);
  usage.hidden=rows.length===0;
}
function renderAccount(account){
  state.account=account;
  const type=account?.type||'unknown',rawName=account?.displayName?.trim();
  const fallback=accounts && (!rawName || (type==='chatgpt' && ['Profile','ChatGPT'].includes(rawName)));
  const displayName=fallback?accounts.current.name:rawName||t('Settings');
  const initials=fallback?Array.from(displayName).slice(0,2).join('').toUpperCase():account?.initials?.trim()||'?';
  const plan=account?.planType?`${account.planType.charAt(0).toUpperCase()}${account.planType.slice(1)} plan`:type==='apiKey'?t('API key mode'):type==='amazonBedrock'?'Amazon Bedrock':'';
  const profileMenuAvailable=type==='chatgpt';
  $('#accountName').textContent=displayName;$('#accountMenuName').textContent=displayName;$('#settingsAccountName').textContent=displayName;$('#accountFooterMeta').textContent='';$('#accountMenuSubtitle').textContent=plan;$('#settingsAccountMeta').textContent=plan||t('Codex account');
  $('#accountButton').setAttribute('aria-label',profileMenuAvailable?'Open profile menu':'Open settings');
  const avatarUrl=profileMenuAvailable&&typeof account?.avatarUrl==='string'&&account.avatarUrl.startsWith('/api/account/avatar')?accountPath(account.avatarUrl):'',profileAvatars=[$('#accountMenuAvatar'),$('#settingsAccountAvatar')],footerAvatar=$('#accountAvatar'),profileAvatarClass=avatar=>`account-avatar${avatar.id==='accountMenuAvatar'?' account-menu-avatar':''}`;for(const avatar of profileAvatars){avatar.dataset.imageUrl=avatarUrl;avatar.className=`${profileAvatarClass(avatar)} account-initials`;avatar.textContent=initials}
  if(profileMenuAvailable){footerAvatar.dataset.imageUrl=avatarUrl;footerAvatar.className='account-avatar account-initials';footerAvatar.textContent=initials;profileAvatars.unshift(footerAvatar)}else{footerAvatar.dataset.imageUrl='';footerAvatar.className='account-avatar account-settings-icon';footerAvatar.innerHTML=codexIcon('wrench')}
  if(avatarUrl){const image=new Image;image.alt='';image.src=`${avatarUrl}?v=${Date.now()}`;image.onload=()=>{for(const avatar of profileAvatars){if(avatar.dataset.imageUrl!==avatarUrl)continue;avatar.className=profileAvatarClass(avatar);avatar.replaceChildren(image.cloneNode())}};image.onerror=()=>{for(const avatar of profileAvatars){if(avatar.dataset.imageUrl!==avatarUrl)continue;avatar.className=`${profileAvatarClass(avatar)} account-initials`;avatar.textContent=initials}}}
  if(!accounts&&!profileMenuAvailable)toggleAccountMenu(false);
  switcher?.identity(account);
  const apiMode=!profileMenuAvailable;$('#accountProfile').hidden=apiMode;$('#accountUsage').hidden=apiMode;$('#accountLogout').hidden=!!accounts||apiMode;
  const accountSettingsPage=$('[data-settings-page="profile"]');if(accountSettingsPage){accountSettingsPage.dataset.settingsAvailable=String(!apiMode);if(apiMode&&accountSettingsPage.classList.contains('active'))setSettingsPage('general-settings');filterSettingsNavigation($('#settingsSearch')?.value||'')}
  syncPermissionSettings();syncPermissionControl();
}
function toggleAccountMenu(force){const menu=$('#accountMenu'),open=force??menu.hidden;menu.hidden=!open;$('#accountButton').setAttribute('aria-expanded',String(open))}
const settingsPageAliases={general:'general-settings',account:'profile',keyboard:'keyboard-shortcuts'};
const settingsPages={
  schedules:{title:'定时任务'},'general-settings':{title:'General'},redaction:{title:'Privacy masking'},appearance:{title:'Appearance'},
  agent:{title:'Configuration'},'config-sources':{title:'配置来源与限制'},profile:{title:'Profile'},'keyboard-shortcuts':{title:'Keyboard shortcuts'},
  'apps-settings':{title:'App center'},'plugins-settings':{title:'Plugins'},'skills-settings':{title:'Skills'},'browser-use':{title:'Browser'},
  'computer-use':{title:'Computer use'},connections:{title:'Connections'},'cloud-settings':{title:'Cloud preferences'},
  'cloud-environments':{title:'运行环境'},'code-review':{title:'Code review'},'git-settings':{title:'Git'},
  'hooks-settings':{title:'Hooks'},experimental:{title:'实验功能'},diagnostics:{title:'诊断中心'},worktrees:{title:'Worktrees'},'data-controls':{title:'Archived chats'}
};
function normalizeSettingsPage(page='general-settings'){const candidate=settingsPageAliases[page]||page;return settingsPages[candidate]?candidate:'general-settings'}
function settingsRoutePage(pathname=location.pathname){const match=pathname.match(/^\/settings(?:\/([^/]+))?\/?$/);return match?normalizeSettingsPage(match[1]||'general-settings'):null}
function settingsPlaceholderRows(page){if(page==='agent')return[['Model',modelDisplay(selectedModel())],['Reasoning effort',reasoningLabel($('#effortSelect').value)],['Approval',selectedPermission().label]];return settingsPages[page]?.rows||[]}
function renderSettingsPlaceholder(page){const definition=settingsPages[page],title=$('#settingsPlaceholderTitle'),description=$('#settingsPlaceholderDescription'),rows=$('#settingsPlaceholderRows');title.textContent=t(definition.title);description.hidden=true;description.textContent='';rows.replaceChildren();for(const [label,value] of settingsPlaceholderRows(page)){const row=document.createElement('div');row.className='settings-row settings-readonly-row';const copy=document.createElement('span'),strong=document.createElement('strong'),status=document.createElement('span');strong.textContent=t(label);copy.append(strong);status.textContent=t(value);row.append(copy,status);rows.append(row)}const cwd=state.active?.cwd||state.workspaceContext?.cwd||state.config.defaultCwd;
  const pluginPage=plugins.settingsPages.get(page);
  if(pluginPage){
    rows.classList.add('tool-stack');
    rows.append(pluginPage.settings());
    return;
  }
  if(page==='appearance'){
    rows.classList.add('tool-stack');sessionView.settingsControls(rows,page);return;
  }
  rows.classList.remove('tool-stack');
  if(['hooks-settings','experimental','diagnostics','cloud-environments'].includes(page)){
    settingsCatalog(rows,{openRemote,page,rpc,cwd,warnings,state,remoteHost,hosts:globalThis.__cageRemoteHosts});
    return;
  }
  if(['agent','code-review','config-sources'].includes(page)){
    configurationPanel(rows,{rpc,cwd,models:state.models,openOptions:modelOptions,review:page==='code-review',showSources:page==='config-sources',
      refreshModels:async()=>{const result=await rpc('model/list',{limit:200});state.models=filterAppModels(result.data||[]);renderModels()}});
    if(page!=='code-review')return;
  }
  if(page==='computer-use'){
    rows.classList.add('tool-stack');
    computer.mount(rows);
    if(state.config.desktopUrl){
      const link=createControl('button',{className:'cage-action',textContent:t('Open external desktop in browser')});
      link.onclick=()=>{closeSettings();hideSettings();openBrowserPanel()};
      rows.append(link);
    }
    return;
  }
  const guide={
    'browser-use':[state.config.browserUrl?'侧栏可以打开网页，也可以切换到容器浏览器。':'侧栏可以打开允许嵌入的网页。当前工作站未配置容器浏览器。','打开浏览器',openBrowserPanel],
    'code-review':['打开 Git 面板，选择「审查」来检查未提交的修改或指定提交。','打开 Git',()=>openUtilityPanel('git')],
    'cloud-settings':['网页工作站暂不支持管理云端偏好。'],
    'data-controls':['可查看和恢复已归档的会话。','查看已归档的会话',actions.archived]
  }[page];
  if(guide){
    description.textContent=guide[0];description.hidden=false;
    if(guide[1]){
      const jump=createControl('button');jump.type='button';jump.className='cage-action';jump.textContent=guide[1];
      jump.onclick=async()=>{
        if(page!=='data-controls'){closeSettings();hideSettings();setMobileSidebarOpen(false)}
        jump.disabled=true;
        try{await guide[2]()}catch(error){description.textContent=error.message}finally{jump.disabled=false}
      };
      rows.append(jump);
    }
    return;
  }
  if(page==='schedules')void renderSchedules(rows,rpc,cwd,id=>{closeSettings();return openThread(id)},{text:draftText()||state.active?.preview||''});
  void renderIntegration(page,rows,rpc,cwd,foreignThread(state.active)?null:state.active?.id);
  void renderProject(page,rows,rpc,permissionProfileCwd(),path=>{hideSettings();setWorkspace(path);startNewTask()});}
function setSettingsPage(page='general-settings',{updateRoute=true}={}){leaveConnections();const selected=normalizeSettingsPage(page),contentPage=['general-settings','profile','keyboard-shortcuts'].includes(selected)?selected:'placeholder';for(const button of document.querySelectorAll('[data-settings-page]'))button.classList.toggle('active',button.dataset.settingsPage===selected);for(const content of document.querySelectorAll('[data-settings-content]'))content.hidden=content.dataset.settingsContent!==contentPage;if(contentPage==='placeholder')renderSettingsPlaceholder(selected);else $('#settingsPlaceholderRows').replaceChildren();
  if(selected==='general-settings')sessionView.settingsControls($('#generalPreferences'),'general');
  if(selected==='keyboard-shortcuts')sessionView.settingsControls($('#shortcutOptions'),'shortcuts');
  if($('#settingsDialog').open&&matchMedia('(max-width:480px)').matches){
    $('#settingsDialog').dataset.mobilePage='true';
    $('.settings-page:not([hidden]) .settings-mobile-back').focus();
  }
  $('#settingsPageTitle').textContent=t(settingsPages[selected].title);$('#settingsContent')?.scrollTo({top:0});if(updateRoute&&settingsRoutePage())history.replaceState({...history.state,codexWebuiSettings:true},'',`/settings/${selected}`+location.search)}
const settingsKeywords={
  'apps-settings':'应用 连接器 工具 apps connectors',
  'plugins-settings':'插件 市场 清单 远程搜索 marketplace plugins',
  'hooks-settings':'钩子 生命周期 主动触发 事件 Hooks',
  experimental:'实验功能 开关 features experimental',
  diagnostics:'警告 提示 诊断 连接 warnings diagnostics',
  'cloud-environments':'远程 本机 工作站 环境 remote environments',
  agent:'模型参数 服务等级 子 Agent 压缩 阈值 提供商 配置 model provider',
  redaction:'脱敏 隐私 privacy masking redact',
  'general-settings':plugins.keywords+' 语音 识别 语言 通知 偏好设置 voice speech language notification preferences',
  appearance:'主题 字号 深色 浅色 theme font size',
  'keyboard-shortcuts':'快捷键 shortcuts'
};
function filterSettingsNavigation(query=''){const normalized=query.trim().toLocaleLowerCase(),clear=$('#clearSettingsSearch');let visible=0;if(clear)clear.hidden=!normalized;for(const group of document.querySelectorAll('[data-settings-group]')){let groupVisible=0;for(const button of group.querySelectorAll('[data-settings-page]')){const available=button.dataset.settingsAvailable!=='false',matches=!normalized||button.textContent.toLocaleLowerCase().includes(normalized)||Boolean(settingsKeywords[button.dataset.settingsPage]?.includes(normalized));button.hidden=!available||!matches;if(!button.hidden){groupVisible++;visible++}}group.hidden=groupVisible===0}$('#settingsNavEmpty').hidden=visible!==0}
function clearSettingsSearch(){const input=$('#settingsSearch');input.value='';filterSettingsNavigation();input.focus()}
function showSettingsMobileNavigation(){const dialog=$('#settingsDialog');dialog.dataset.mobilePage='false';requestAnimationFrame(()=>$('#settingsSearch').focus())}
function syncSettingsResponsiveLayout(){const mobile=matchMedia('(max-width:480px)').matches;if(mobile===settingsMobileLayout)return;settingsMobileLayout=mobile;const dialog=$('#settingsDialog');if(dialog.open)dialog.dataset.mobilePage=String(mobile)}
let settingsOpener;
function hideSettings(){
  leaveConnections();
  const dialog=$('#settingsDialog');
  if(!dialog.open)return;
  $('#app').inert=false;
  dialog.close();
  document.body.classList.remove('settings-open');
  if(settingsOpener?.isConnected)settingsOpener.focus({preventScroll:true});
  settingsOpener=null;
}
function allowSettingsChange(){
  const dirty=$('#settingsDialog [data-unsaved]');
  if(!dirty)return true;
  if(!confirm('有尚未保存的修改，放弃修改并离开？'))return false;
  delete dirty.dataset.unsaved;
  return true;
}
function closeSettings(){if(!allowSettingsChange())return;if(settingsRoutePage()){if(typeof history.state?.codexSettingsReturnPath==='string'){history.back();return}history.replaceState({},'','/'+location.search);hideSettings();return}hideSettings()}
$('#closeSettingsNav').onclick=closeSettings;$('#settingsMobileBack').onclick=showSettingsMobileNavigation;for(const button of document.querySelectorAll('.settings-page .settings-mobile-back'))button.onclick=showSettingsMobileNavigation;$('#settingsSearch').oninput=event=>filterSettingsNavigation(event.currentTarget.value);$('#clearSettingsSearch').onclick=clearSettingsSearch;$('#settingsSearch').onkeydown=event=>{if(event.key==='Escape'&&event.currentTarget.value){event.preventDefault();clearSettingsSearch()}};addEventListener('resize',syncSettingsResponsiveLayout);addEventListener('popstate',()=>{
  if(accounts&&new URL(location.href).searchParams.get('account')!==accounts.current.id){
    // The history entry belongs to another worker. Never open it over this bridge.
    location.reload();return;
  }
  if($('#settingsDialog').open&&!allowSettingsChange()){
    const page=$('[data-settings-page].active')?.dataset.settingsPage||'general-settings';
    history.pushState({codexWebuiSettings:true,codexSettingsReturnPath:location.pathname+location.search},'','/settings/'+page+location.search);
    return;
  }
  const page=settingsRoutePage();
  if(page){showSettings(page,{updateRoute:false});return}
  hideSettings();
  if(plugins.restorePane())return;
  activePane?.close();
  const id=addressThread();
  if(id===selectedThreadId)return;
  if(id)void openThread(id,null,true,true);
  else startNewTask(true);
});
function showSettings(page='general-settings',{updateRoute=true}={}){
  void preview.stats();
  if(!$('#settingsDialog').open)settingsOpener=$('#accountMenu').contains(document.activeElement)?$('#accountButton'):document.activeElement;
  toggleAccountMenu(false);syncPermissionSettings();$('#settingsPermissionValue').textContent=t(selectedPermission().label);$('#settingsProjectValue').textContent=state.projectless?t('No project'):shortPath(state.active?.cwd||$('#projectPath').textContent);$('#settingsSearch').value='';filterSettingsNavigation();setSettingsPage(page,{updateRoute});const dialog=$('#settingsDialog'),mobile=matchMedia('(max-width:480px)').matches;settingsMobileLayout=mobile;dialog.dataset.mobilePage=String(mobile);if(!dialog.open)dialog.show();$('#app').inert=true;document.body.classList.add('settings-open');requestAnimationFrame(()=>{const target=mobile?$('.settings-page:not([hidden]) .settings-mobile-back'):document.querySelector('.settings-nav-back');target?.focus()})}
function openSettings(page='general-settings'){const selected=normalizeSettingsPage(page),current=settingsRoutePage();if(!current){history.pushState({codexWebuiSettings:true,codexSettingsReturnPath:location.pathname+location.search+location.hash},'',`/settings/${selected}`+location.search)}else if(current!==selected){history.replaceState({...history.state,codexWebuiSettings:true},'',`/settings/${selected}`+location.search)}showSettings(selected,{updateRoute:false})}
function reasoningLabel(value){return t(reasoningLabels[value]||String(value||'Medium'))}
function modelDisplay(model,stripPrefix=false){const value=String(model?.displayName||model?.model||state.selectedModel||'Select model').trim();if(!stripPrefix)return value;return value.replace(/^GPT-/i,'').trim()||value}
const nextOptions=createControl('button');
nextOptions.id='nextModelOptions';nextOptions.className='cage-action';nextOptions.hidden=true;
$('#composer').before(nextOptions);
const advanced=modelPreferences({preferences,selected:selectedModel,scope:()=>composerDraftId,changed:syncNextOptions});
function syncNextOptions(){
  const next=advanced.current()?.next;
  nextOptions.hidden=!next;
  if(next)nextOptions.replaceChildren('下一轮 ',uiList([next.tier,next.schema&&'JSON Schema',next.skip?.length&&'插件偏好'].filter(Boolean)),'　编辑');
}
function modelOptions(){
  closeModelMenu();
  openModelOptions({state,prefs:advanced,rpc,model:selectedModel(),effort:$('#effortSelect').value,
    currentTurn:activeTurnId,foreign:foreignThread,configuration:()=>openSettings('agent'),scope:()=>composerDraftId,toast});
}
nextOptions.onclick=modelOptions;
function configuredRpc(method,params,consume=true){
  const nested=method==='host/edit'||method==='host/queue';
  return advanced.submit(nested?params.settings:params,settings=>rpc(method,nested?{...params,settings}:settings),consume);
}
function selectedModel(){return state.models.find(x=>x.model===state.selectedModel)}
function renderModels(){
  const saved=preferences.getItem('codex-webui-model'),selection=selectModelState(state.models,saved);state.selectedModel=selection.model;
  if(!saved&&selection.model)rememberHint('codex-webui-model',selection.model);
  updateEfforts(selection.effort);syncModelLabel();renderModelMenuMain();
}
function chooseModel(model,keepOpen=false){const previous=$('#effortSelect').value;state.selectedModel=model;preferences.setItem('codex-webui-model',model);updateEfforts(previous);syncModelLabel();if(keepOpen)renderModelMenuMain();else closeModelMenu();toast(`Model: ${modelDisplay(selectedModel())}`)}
function syncModelLabel(){syncNextOptions();const model=selectedModel();$('#modelLabel').textContent=modelDisplay(model,true);$('#effortLabel').textContent=reasoningLabel($('#effortSelect').value)}
function updateEfforts(preferred){
  const model=selectedModel(),effort=$('#effortSelect');effort.innerHTML='';
  const supported=model?.supportedReasoningEfforts||[{reasoningEffort:'medium'}],values=supported.map(item=>item.reasoningEffort).filter(Boolean),saved=preferences.getItem(`codex-webui-effort:${state.selectedModel}`),selected=[saved,preferences.getItem('codex-webui-effort:last'),preferred,model?.defaultReasoningEffort,values[0],'medium'].find(value=>values.includes(value))||'medium';
  for(const value of values.length?values:['medium']){const option=document.createElement('option');option.value=value;option.textContent=value;option.selected=value===selected;effort.append(option)}
  if(!saved && state.selectedModel && supported.length)rememberHint(`codex-webui-effort:${state.selectedModel}`,effort.value);
  $('#effortLabel').textContent=reasoningLabel(effort.value);
}
function contextUsageValue(tokenUsage){const contextWindow=tokenUsage?.modelContextWindow,totalTokens=tokenUsage?.last?.totalTokens;if(!Number.isFinite(contextWindow)||contextWindow<=0||!Number.isFinite(totalTokens)||totalTokens<0)return null;const usedTokens=Math.min(totalTokens,contextWindow),percent=usedTokens/contextWindow*100;return Number.isFinite(percent)?{percent,usedTokens,contextWindow,remainingTokens:Math.max(contextWindow-usedTokens,0)}:null}
function renderContextUsage(){const indicator=$('#contextUsage'),usage=state.active?.id?contextUsageValue(state.tokenUsage.get(state.active.id)):null;if(!indicator)return;if(!usage){indicator.hidden=true;indicator.removeAttribute('data-tooltip');return}const percent=Math.max(0,Math.min(usage.percent,100)),rounded=Math.round(percent),remaining=Math.max(0,100-rounded),usedThousands=Math.round(usage.usedTokens/1000),windowThousands=Math.round(usage.contextWindow/1000),status=rounded>=50?`${rounded}% full`:`${rounded}% used (${remaining}% left)`;indicator.hidden=false;indicator.style.setProperty('--context-percent',String(percent));indicator.setAttribute('aria-label',`Context usage: ${rounded}%`);indicator.dataset.tooltip=`Context window:\n${status}\n${usedThousands}k / ${windowThousands}k tokens used\n本会话可用窗口 ${usage.contextWindow.toLocaleString('en-US')}`}
function menuTitle(text,back=false){return `<div class="model-menu-title-row">${back?`${buttonHtml({class:'model-menu-back',role:'menuitem',id:'modelMenuBack','aria-label':'Back'},`${codexIcon('chevronLeft')}`)}`:''}<div class="model-menu-title">${escapeHtml(text)}</div></div>`}
function renderModelMenuMain(){const menu=$('#modelMenu'),model=selectedModel(),effort=$('#effortSelect');menu.innerHTML=`<div class="model-menu-view model-menu-view-main">${menuTitle('Reasoning')}<div class="model-menu-list" data-model-menu-efforts></div><div class="model-menu-separator"></div>${buttonHtml({class:'model-submenu-button',role:'menuitem',id:'modelSubmenuButton'},`<span>Model</span><span class="model-submenu-value">${escapeHtml(modelDisplay(model))}</span>${codexIcon('chevronRight')}`)}</div>`;const list=menu.querySelector('[data-model-menu-efforts]');for(const option of effort.options){const button=createControl('button');button.type='button';button.className='model-effort-row';button.role='menuitemradio';button.dataset.value=option.value;if(option.value==='persistent')button.title='持续处理长任务，可能使用更多额度';button.setAttribute('aria-checked',String(option.selected));button.innerHTML=`<span>${escapeHtml(reasoningLabel(option.value))}</span><span class="model-check">${option.selected?codexIcon('check'):''}</span>`;button.onclick=()=>chooseEffort(option.value);list.append(button)}menu.querySelector('#modelSubmenuButton').onclick=()=>{renderModelSubmenu();focusMenuChoice(menu)};
  const settings=createControl('button');
  Object.assign(settings,{id:'modelAdvancedButton',className:'model-submenu-button',role:'menuitem',textContent:'高级参数',onclick:modelOptions});
  menu.querySelector('#modelSubmenuButton').before(settings);
}
function catalogLabel({normal,max,percent}){
  const number=value=>uiValue(value,value.toLocaleString('en-US'));
  const parts=[max?ui`最大窗口 ${number(max)}`:ui`默认窗口 ${number(normal)}`];
  if(percent)parts.push(ui`按 ${percent}% 计算可用 ${number(Math.floor((max||normal)*percent/100))}`);
  if(max&&max!==normal)parts.push(ui`原默认值 ${number(normal)}`);
  const lines=document.createDocumentFragment();
  for(const part of parts){
    const line=document.createElement('span');
    line.append(part);
    lines.append(line);
  }
  return lines;
}
function renderModelSubmenu(){const menu=$('#modelMenu');menu.innerHTML=`<div class="model-menu-view model-menu-view-models">${menuTitle('Model',true)}<div class="model-menu-list model-list"></div></div>`;menu.querySelector('#modelMenuBack').onclick=()=>{renderModelMenuMain();$('#modelSubmenuButton').focus()};const list=menu.querySelector('.model-list');for(const model of state.models){const button=createControl('button');button.type='button';button.className='model-option';button.role='menuitemradio';button.dataset.model=model.model;button.setAttribute('aria-checked',String(model.model===state.selectedModel));button.innerHTML=`<span class="model-option-copy"><strong>${escapeHtml(modelDisplay(model))}</strong>${model.catalogLimits?`<small class="catalog-limits"></small>`:''}${model.description?`<small>${escapeHtml(model.description)}</small>`:''}</span><span class="model-check">${model.model===state.selectedModel?codexIcon('check'):''}</span>`;if(model.catalogLimits)button.querySelector('.catalog-limits').append(catalogLabel(model.catalogLimits));button.onclick=()=>chooseModel(model.model);list.append(button)}}
function chooseEffort(value){const effort=$('#effortSelect');if(![...effort.options].some(option=>option.value===value))return;effort.value=value;$('#effortLabel').textContent=reasoningLabel(value);preferences.setItem(`codex-webui-effort:${state.selectedModel}`,value);preferences.setItem('codex-webui-effort:last',value);closeModelMenu();toast(`Reasoning: ${reasoningLabel(value)}`)}
// The mobile footer clips descendants on some browsers. Keep the DOM ancestry
// for outside-click handling, but paint the menu in the browser's top layer.
function positionPicker(menu){
  const mobile=window.matchMedia?.('(max-width:720px), (pointer:coarse)')?.matches;
  if(menu.hidden||!mobile){
    if(menu.hasAttribute('popover')){
      menu.hidePopover();
      menu.removeAttribute('popover');
    }
    return;
  }
  const viewport=window.visualViewport;
  const top=viewport?.offsetTop||0, height=viewport?.height||window.innerHeight;
  const bottom=top+height;
  const footer=menu.closest('.composer-footer').getBoundingClientRect();
  const edge=Math.min(bottom-8,Math.max(top+Math.min(160,height-8),footer.top-6));
  menu.style.setProperty('--picker-bottom',window.innerHeight-edge+'px');
  menu.style.setProperty('--picker-height',edge-top-8+'px');
  menu.style.setProperty('--picker-center',((viewport?.offsetLeft||0)+(viewport?.width||window.innerWidth)/2)+'px');
  menu.style.setProperty('--picker-width',(viewport?.width||window.innerWidth)-16+'px');
  if(menu.showPopover&&!menu.hasAttribute('popover')){
    menu.setAttribute('popover','manual');
    menu.showPopover();
  }
}
function resizePickers(){
  for(const menu of [$('#permissionMenu'),$('#modelMenu')])if(!menu.hidden)positionPicker(menu);
}
window.addEventListener('resize',resizePickers);
window.visualViewport?.addEventListener('resize',resizePickers);
window.visualViewport?.addEventListener('scroll',resizePickers);
function openModelMenu(view='main'){if(view==='models')renderModelSubmenu();else renderModelMenuMain();$('#modelMenu').hidden=false;positionPicker($('#modelMenu'));$('#modelButton').setAttribute('aria-expanded','true')}
function toggleModelMenu(){const menu=$('#modelMenu');if(menu.hidden)openModelMenu();else closeModelMenu()}
function closeModelMenu(){const menu=$('#modelMenu');menu.hidden=true;positionPicker(menu);$('#modelButton').setAttribute('aria-expanded','false')}
const permissionModes={
  default:{kind:'legacy',label:'Ask for approval',description:'Always ask for permission before editing external files or using the internet',icon:'shield',approvalPolicy:'on-request',approvalsReviewer:'user',sandbox:'workspace-write'},
  'guardian-approvals':{kind:'legacy',label:'Approve for me',description:'Only ask for actions detected as potentially unsafe',icon:'shield',approvalPolicy:'on-request',approvalsReviewer:'auto_review',sandbox:'workspace-write'},
  'full-access':{kind:'legacy',label:'Full access',description:'Unrestricted access to the internet and any file on your computer',icon:'terminal',approvalPolicy:'never',approvalsReviewer:'user',sandbox:'danger-full-access'},
};
const PERMISSION_PROFILE_PREFIX='profile:';
const RESERVED_PERMISSION_PROFILE_IDS=new Set(['default','guardian-approvals','full-access','custom']);
function permissionProfileCwd(){if(state.projectless)return null;const path=state.active?.cwd||state.workspaceContext?.cwd||preferences.getItem('codex-webui-project')||state.config.defaultCwd||null;return typeof path==='string'&&path.startsWith('~')?state.config.home+path.slice(1):path}
function permissionProfileId(mode=state.permissionMode){return String(mode||'').startsWith(PERMISSION_PROFILE_PREFIX)?String(mode).slice(PERMISSION_PROFILE_PREFIX.length):null}
function autoReviewSupported(){return state.account?.type==='chatgpt'}
function permissionModeDefinition(mode=state.permissionMode){if(Object.hasOwn(permissionModes,mode))return{mode,...permissionModes[mode]};const profileId=permissionProfileId(mode),profile=profileId&&state.permissionProfiles.find(item=>item.id===profileId);return profile?{kind:'profile',mode,profileId,label:profile.id,description:profile.description||'Custom permission profile',icon:'file',allowed:profile.allowed!==false}:null}
function permissionModeAvailable(mode=state.permissionMode){const selected=permissionModeDefinition(mode);if(!selected||selected.allowed===false)return false;if(mode==='guardian-approvals')return autoReviewSupported();if(mode==='full-access')return state.permissionVisibility.fullAccess;return true}
function permissionKey(thread=state.active){
  return thread?.id&&!thread.ephemeral&&!foreignThread(thread)?'codex-webui-permission-thread:'+thread.id:null;
}
function threadPermission(){
  const key=permissionKey();
  return key?preferences.getItem(key):null;
}
function accountPermission(){
  const mode=preferredPermissionMode();
  return permissionModeDefinition(permissionModeAvailable(mode)?mode:'default');
}
function savePermission(key,mode){
  try{
    if(mode===null)preferences.removeItem(key);
    else preferences.setItem(key,mode);
    return true;
  }catch{
    syncPermissionControl();
    toast(t('Could not save permission settings.'));
    return false;
  }
}
function togglePermissionScope(){
  const key=permissionKey();
  if(!key)return;
  if(threadPermission()===null)savePermission(key,selectedPermission().mode);
  else{
    if(accountPermission().mode==='full-access'&&state.permissionMode!=='full-access'){
      pendingFullAccessAction={key,inherit:true};
      closePermissionMenu();$('#fullAccessDialog').showModal();return;
    }
    savePermission(key,null);
  }
  syncPermissionControl();
}
$('#permissionScope').onclick=togglePermissionScope;
window.addEventListener('storage',e=>{
  if(!e.key||e.key.includes('codex-webui-permission-')){
    state.permissionVisibility.fullAccess=preferences.getItem('codex-webui-permission-full-access')!=='false';
    syncPermissionControl();
  }
});
function normalizePermissionMode(){
  // Account and project capabilities arrive asynchronously. A temporary fallback must not erase the preference.
  const wanted=threadPermission()??preferredPermissionMode();
  state.permissionMode=permissionModeAvailable(wanted)?wanted:'default';
}
function selectedPermission(){normalizePermissionMode();return permissionModeDefinition()||{mode:'default',...permissionModes.default}}
function setPermissionProfiles(profiles=[]){state.permissionCwd=permissionProfileCwd();const seen=new Set;state.permissionProfiles=(Array.isArray(profiles)?profiles:[]).flatMap(profile=>{if(!profile||typeof profile.id!=='string')return[];const id=profile.id.trim(),key=id.toLocaleLowerCase();if(!id||id.startsWith(':')||RESERVED_PERMISSION_PROFILE_IDS.has(key)||seen.has(key))return[];seen.add(key);return[{id,description:typeof profile.description==='string'?profile.description:'',allowed:profile.allowed!==false}]});normalizePermissionMode();syncPermissionControl()}
async function loadPermissionProfiles(){
  const cwd=permissionProfileCwd();
  if(state.permissionCwd!==cwd){state.permissionCwd=cwd;setPermissionProfiles([])}
  if(!state.connected)return;const requestId=permissionProfileRequestGate.next();try{const result=await rpc('permissionProfile/list',{cwd:permissionProfileCwd(),limit:100});if(permissionProfileRequestGate.isCurrent(requestId))setPermissionProfiles(result.data||[])}catch{if(permissionProfileRequestGate.isCurrent(requestId))setPermissionProfiles([])}}
function permissionThreadPolicy(selected=selectedPermission()){if(selected.kind==='profile')return{permissions:selected.profileId};return{approvalPolicy:selected.approvalPolicy,approvalsReviewer:selected.approvalsReviewer,sandbox:selected.sandbox}}
function permissionTurnPolicy(cwd,selected=selectedPermission()){
  if(!permissionModeAvailable(selected.mode)||selected.scope&&(selected.scope!==permissionKey()||selected.mode!==threadPermission()))throw Error(t('The selected permission is no longer available. Check permissions and try again.'));
  if(selected.kind==='profile')return{permissions:selected.profileId,approvalPolicy:null,approvalsReviewer:null};const sandboxPolicy=selected.sandbox==='danger-full-access'?{type:'dangerFullAccess'}:{type:'workspaceWrite',writableRoots:cwd?[cwd]:[],networkAccess:false,excludeTmpdirEnvVar:false,excludeSlashTmp:false};return{permissions:null,approvalPolicy:selected.approvalPolicy,approvalsReviewer:selected.approvalsReviewer,sandboxPolicy}}
function renderPermissionMenu(){
  const scope=$('#permissionScope');
  scope.hidden=!permissionKey();
  scope.setAttribute('aria-checked',String(threadPermission()!==null));
  scope.title=threadPermission()===null?'Use a separate permission for this conversation':'Restore the account default';
  const list=$('#permissionOptions');if(!list)return;list.innerHTML='';const modes=['default'];if(autoReviewSupported())modes.push('guardian-approvals');if(state.permissionVisibility.fullAccess)modes.push('full-access');for(const profile of state.permissionProfiles)modes.push(`${PERMISSION_PROFILE_PREFIX}${profile.id}`);for(const mode of modes){const option=permissionModeDefinition(mode);if(!option)continue;const checked=mode===state.permissionMode,button=createControl('button');button.type='button';button.className='permission-option';button.dataset.permissionMode=mode;button.role='menuitemradio';button.disabled=option.allowed===false;button.setAttribute('aria-checked',String(checked));const description=option.allowed===false?'Not allowed by managed settings':option.description;button.innerHTML=`<span class="permission-option-icon">${codexIcon(option.icon)}</span><span class="permission-option-copy"><strong>${escapeHtml(option.optionLabel||option.label)}</strong><small>${escapeHtml(description)}</small></span><span class="permission-option-check">${checked?codexIcon('check'):''}</span>`;button.onclick=()=>choosePermissionMode(mode);list.append(button)}}
function syncPermissionSettings(){const autoRow=$('#settingsAutoReviewRow'),autoToggle=$('#settingsAutoReviewToggle'),fullToggle=$('#settingsFullAccessToggle');if(autoRow)autoRow.hidden=true;if(autoToggle)autoToggle.checked=autoReviewSupported();if(fullToggle)fullToggle.checked=state.permissionVisibility.fullAccess;syncTaskNotifySettings()}
const TASK_NOTIFY_STORAGE_KEY='codex-webui-task-notify';
function taskNotifyEnabled(){return preferences.getItem(TASK_NOTIFY_STORAGE_KEY)!=='false'}
function syncTaskNotifySettings(){const toggle=$('#settingsTaskNotifyToggle');if(toggle)toggle.checked=taskNotifyEnabled()&&('Notification' in window)&&Notification.permission!=='denied'}
async function setTaskNotifyEnabled(enabled){const on=Boolean(enabled);preferences.setItem(TASK_NOTIFY_STORAGE_KEY,String(on));if(on&&'Notification'in window&&Notification.permission==='default'){try{await Notification.requestPermission()}catch{}}syncTaskNotifySettings();if(on&&(!window.Notification||Notification.permission==='denied'))toast(t('Browser notifications are blocked'))}
function maybeNotifyTaskCompleted(p){if(!taskNotifyEnabled())return;if(!('Notification'in window)||Notification.permission!=='granted')return;if(document.hasFocus()&&!document.hidden)return;const thread=state.threads.find(x=>x.id===p.threadId),title=thread?.name||t('Task completed');const options={body:title,tag:'codex-turn-'+(p.turn?.id||Date.now())};
  try{new Notification(t('Task completed'),options)}catch{
    navigator.serviceWorker?.getRegistration().then(reg=>reg?.showNotification(t('Task completed'),options)).catch(()=>{})
  }}
function requestTaskNotifyPermission(){if(taskNotifyEnabled()&&'Notification'in window&&Notification.permission==='default')Notification.requestPermission().catch(()=>{})}
function syncPermissionControl(){normalizePermissionMode();const selected=selectedPermission();$('#modeButton').setAttribute('aria-label',t(state.planMode?'Plan mode':selected.label));$('#modeButton .control-label').textContent=t(state.planMode?'Plan mode':selected.label);$('#modeButton').classList.toggle('active',state.planMode||state.permissionMode!=='default');if($('#settingsPermissionValue'))$('#settingsPermissionValue').textContent=t(selected.label);syncPermissionSettings();renderPermissionMenu()}
function setPermissionMode(mode){if(!permissionModeAvailable(mode))return;const selected=permissionModeDefinition(mode);if(!savePermission(threadPermission()===null?'codex-webui-permission-mode':permissionKey(),mode))return;syncPermissionControl();closePermissionMenu();toast(selected.label)}
function setPermissionVisibility(kind,enabled){if(!enabled&&kind==='fullAccess'){
    if(preferredPermissionMode()==='full-access')preferences.setItem('codex-webui-permission-mode','default');
    if(threadPermission()==='full-access')preferences.setItem(permissionKey(),'default');
  }
  state.permissionVisibility[kind]=Boolean(enabled);preferences.setItem(kind==='autoReview'?'codex-webui-permission-auto-review':'codex-webui-permission-full-access',String(Boolean(enabled)));normalizePermissionMode();syncPermissionControl()}
function openPermissionMenu(){closeModelMenu();syncPermissionControl();$('#permissionMenu').hidden=false;positionPicker($('#permissionMenu'));$('#modeButton').setAttribute('aria-expanded','true')}
function closePermissionMenu(){const menu=$('#permissionMenu');if(menu.contains(document.activeElement))$('#modeButton').focus();menu.hidden=true;positionPicker(menu);$('#modeButton').setAttribute('aria-expanded','false')}
function focusMenuChoice(menu){
  const selected=menu.querySelector('[aria-checked=true]:enabled')||menu.querySelector('button:enabled');
  selected?.focus();
}
for(const [trigger,menu,open,close] of [
  [$('#modeButton'),$('#permissionMenu'),openPermissionMenu,closePermissionMenu],
  [$('#modelButton'),$('#modelMenu'),openModelMenu,closeModelMenu]
]){
  trigger.setAttribute('aria-controls',menu.id);
  trigger.onkeydown=event=>{
    if(!['ArrowDown','ArrowUp','Enter',' '].includes(event.key))return;
    event.preventDefault();open();focusMenuChoice(menu);
  };
  menu.onkeydown=event=>{
    if(event.key==='Tab'){close();return}
    if(event.key==='ArrowRight'&&event.target.id==='modelSubmenuButton'){
      event.preventDefault();event.target.click();return;
    }
    if(event.key==='ArrowLeft'&&menu.querySelector('#modelMenuBack')){
      event.preventDefault();$('#modelMenuBack').click();return;
    }
    const choices=[...menu.querySelectorAll('button:enabled')];
    const index=choices.indexOf(event.target);
    const next={ArrowDown:index+1,ArrowUp:index-1,Home:0,End:choices.length-1}[event.key];
    if(!Number.isInteger(next)||!choices.length)return;
    event.preventDefault();choices[(next+choices.length)%choices.length].focus();
  };
}
function togglePermissionMenu(){if($('#permissionMenu').hidden)openPermissionMenu();else closePermissionMenu()}
function choosePermissionMode(mode){closePermissionMenu();if(mode==='full-access'&&state.permissionMode!=='full-access'){pendingFullAccessAction={key:permissionKey(),scoped:threadPermission()!==null};const dialog=$('#fullAccessDialog');if(!dialog.open)dialog.showModal();return}setPermissionMode(mode)}
let folderRequest=0,folderTimer,folderTarget=null;
let cloning=false;
function resetClone(){
  if(!$('#cloneProject'))return;
  $('#cloneProject').open=false;
  $('#cloneUrl').value=$('#cloneName').value=$('#cloneStatus').textContent='';
}
if($('#cloneProject')){
$('#cloneUrl').oninput=()=>{
  const field=$('#cloneName');
  if(!field.value||field.value===field.dataset.suggested){
    field.value=$('#cloneUrl').value.trim().replace(/\/$/,'').split(/[/:]/).at(-1).replace(/\.git$/,'');
    field.dataset.suggested=field.value;
  }
};
$('#cloneProject').onkeydown=e=>{
  if(e.key==='Enter'&&e.target.tagName==='INPUT'&&!e.isComposing){e.preventDefault();$('#cloneSubmit').click()}
};
$('#cloneSubmit').onclick=async()=>{
  const status=$('#cloneStatus'),button=$('#cloneSubmit');
  if(cloning)return;
  if(!folderBrowse.selected||folderBrowse.missing){status.textContent='请先选择已存在的上级目录。';return}
  const ticket=++folderRequest;
  const body={action:'clone',path:folderBrowse.selected,name:$('#cloneName').value.trim(),url:$('#cloneUrl').value.trim()};
  cloning=true;button.disabled=true;button.setAttribute('aria-busy','true');status.textContent='正在克隆…';
  $('#folderConfirm').disabled=true;
  try{
    const response=await apiFetch('/api/folders',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    const result=await response.json();
    if(!response.ok||!result.path)throw Error(result.error||'克隆失败');
    if(ticket!==folderRequest||!$('#folderDialog').open){toast(ui`已克隆至 ${result.path}`);return}
    resetClone();await loadFolders(result.path);
  }catch(error){
    if(ticket===folderRequest&&$('#folderDialog').open)status.textContent=error.message;
    else toast(error.message);
  }finally{
    button.disabled=cloning=false;button.removeAttribute('aria-busy');
    if(ticket===folderRequest)$('#folderConfirm').disabled=!folderBrowse.selected;
  }
};
}
function folderAction(){
  return folderTarget?t('Change project'):t('Use this folder');
}
function typedFolderPath(){
  const input=$('#folderPathInput').value.trim();
  if(!input||input.startsWith('/')||input.startsWith('~'))return input;
  return (folderBrowse.base||state.config.defaultCwd||'~/projects')+'/'+input;
}
function clearFolderSelection(){
  folderBrowse.selected=null;
  folderBrowse.missing=false;
  $('#folderConfirm').textContent=folderAction();
  $('#folderConfirm').disabled=true;
  $('#folderSelection').textContent=t('No folder selected');
  for(const button of document.querySelectorAll('.folder-item.selected')){
    button.classList.remove('selected');button.setAttribute('aria-pressed','false');
  }
}
$('#folderPathInput').oninput=()=>{
  folderRequest++;
  clearFolderSelection();
  $('#folderList').replaceChildren();
  clearTimeout(folderTimer);
  if(typedFolderPath())folderTimer=setTimeout(()=>loadFolders(typedFolderPath(),true),350);
};
async function loadFolders(path=folderBrowse.path,typing=false){
  clearTimeout(folderTimer);
  if(!path)return;
  const ticket=++folderRequest,list=$('#folderList');
  clearFolderSelection();
  if(!typing)$('#folderPathInput').value=path;
  $('#folderUp').disabled=true;
  list.replaceChildren(skeleton(t('Loading folders…')));
  try{
    const response=await apiFetch('/api/folders?path='+encodeURIComponent(path)+'&project=1'),data=await response.json();
    if(ticket!==folderRequest)return;
    if(!response.ok)throw Error(data.error||t('Cannot browse folder'));
    folderBrowse={path:data.path,parent:data.parent,selected:data.path,missing:data.missing,
      base:typing?folderBrowse.base:(data.missing?data.parent:data.path)};
    if(!typing)$('#folderPathInput').value=data.path;
    $('#folderSelection').textContent=data.path;
    $('#folderConfirm').disabled=false;
    $('#folderUp').disabled=!data.parent;
    list.replaceChildren();
    if(data.missing){
      $('#folderConfirm').textContent=t('Create and use');
      list.innerHTML='<div class="list-state" role="status">'+escapeHtml(t('This folder does not exist. Missing parent folders will also be created.'))+'</div>';
      return;
    }
    for(const folder of data.folders){
      const row=document.createElement('div'),pick=createControl('button'),enter=createControl('button');
      row.className='folder-entry';
      pick.type=enter.type='button';pick.className='folder-item';
      pick.innerHTML=icons.file+'<span>'+escapeHtml(folder.name)+'</span>';
      pick.title=folder.path;pick.setAttribute('aria-pressed','false');
      pick.onclick=()=>{
        clearFolderSelection();folderBrowse.selected=folder.path;
        $('#folderSelection').textContent=folder.path;
        $('#folderConfirm').disabled=false;
        pick.classList.add('selected');pick.setAttribute('aria-pressed','true');
      };
      enter.className='icon-button';
      setIconLabel(enter,t('Open folder')+' '+folder.name);
      enter.innerHTML=codexIcon('chevronRight');
      enter.onclick=pick.ondblclick=()=>loadFolders(folder.path);
      row.append(pick,enter);list.append(row);
    }
    if(!data.folders.length)list.innerHTML='<div class="list-state">No subfolders</div>';
  }catch(error){
    if(ticket!==folderRequest)return;
    list.innerHTML='<div class="list-state" role="alert">'+escapeHtml(error.message)+'</div>';
    $('#folderUp').disabled=!folderBrowse.parent;
  }
}
function installProjectHosts(){
  const hosts=globalThis.__cageRemoteHosts;
  if(!hosts?.length)return;
  const label=document.createElement('label'),select=createControl('select');
  label.id='projectHostRow';label.append('运行位置',select);
  select.id='projectHost';
  select.append(new Option('本机',''));
  for(const host of hosts)select.append(new Option(host.transport+' '+host.name,host.id));
  const hostSelection=controlModel(select);
  hostSelection.value=remoteHost?.id||'';
  select.onchange=()=>{
    const next=new URL('/',location.origin);
    if(select.value)next.searchParams.set('remote',select.value);
    next.hash='choose-project';
    // Keep the original tab and its drafts attached to the original host.
    window.open(next.href,'_blank','noopener');
    hostSelection.value=remoteHost?.id||'';
  };
  $('#projectlessOption').before(label);
  if(remoteHost){
    const badge=document.createElement('a');
    badge.className='remote-host-badge';badge.href='/';badge.title='返回本机';
    badge.replaceChildren(ui`${remoteHost.transport} ${remoteHost.name}`);
    $('#threadTitle').before(badge);
  }
}
installProjectHosts();
function openFolderPicker(target=null){
  const dialog=$('#folderDialog');
  resetClone();
  folderTarget=target?{threadId:target.id,previous:target.cwd,...(foreignThread(target)?{owner:target.cageOwner}:{})}:null;
  const path=target?.cwd||(state.projectless?state.config.defaultCwd:$('#projectPath').textContent)||'~/projects';
  folderBrowse={base:path,path,parent:null,selected:null};
  if($('#projectHostRow'))$('#projectHostRow').hidden=Boolean(target);
  $('#projectlessOption').hidden=Boolean(target);
  $('#projectlessOption').classList.toggle('selected',state.projectless);
  dialog.querySelector('.folder-head strong').textContent=target?t('Change project'):t('Project');
  dialog.querySelector('.folder-head span').textContent=target
    ?'当前项目：'+target.cwd+'。下一条消息将附上新旧项目名和路径，文件不会移动。'
    :t('Choose where new tasks should work.');
  dialog.showModal();
  loadFolders(path);
}
// Opening a conversation sets its workspace from the summary and then the full read.
const workspaceReads=new Map();
function readWorkspace(path){
  if(!workspaceReads.has(path)){
    const request=apiFetch('/api/workspace/context?cwd='+encodeURIComponent(path),{cache:'no-store'})
      .then(response=>{
        if(!response.ok)throw Error('Workspace context unavailable');
        return response.json();
      }).finally(()=>{if(workspaceReads.get(path)===request)workspaceReads.delete(path)});
    workspaceReads.set(path,request);
  }
  return workspaceReads.get(path);
}
async function syncWorkspaceContext(path){
  const requestId=workspaceContextRequestGate.next();
  let context;
  try{context=await readWorkspace(path)}
  catch{context={cwd:path,project:path.split('/').filter(Boolean).at(-1)||path,environment:'Local',branch:'No branch'}}
  if(!workspaceContextRequestGate.isCurrent(requestId)||state.projectless)return;
  state.workspaceContext=context;
  if(!state.active)showEmpty();
}
function syncProjectControl(){const button=$('#composerProjectButton'),label=$('#composerProjectLabel');button.hidden=Boolean(state.active);label.textContent=state.projectless?'Tasks':($('#projectName').textContent||'Project')}
function refreshComposerPlaceholder(){const followUpType=state.active?(state.active.source==='cloud'?'cloud':'local'):undefined;$('#prompt').placeholder=t(resolveComposerPlaceholder({followUpType,composerMode:state.composerMode,cloudStartingState:state.cloudStartingState,isBackgroundSubagentsPanelVisible:state.backgroundAgentsVisible,isGoalModeActive:state.goalMode,isPlanModeActive:state.planMode,placeholderText:state.placeholderText,isHome:!state.active}))}
function setWorkspace(path){const name=path.split('/').filter(Boolean).at(-1)||path,resolved=path.replace(/^~/,state.config.home);workspaceContextRequestGate.next();state.projectless=false;state.workspaceContext={cwd:resolved,project:name,environment:'Local',branch:null};$('#projectPath').textContent=shortPath(path);$('#projectName').textContent=name;rememberHint('codex-webui-project',path);syncProjectControl();if(!state.active)showEmpty();if(!$('#summaryPanel').hidden)syncSummaryPanel();syncWorkspaceContext(resolved);if(state.connected)loadPermissionProfiles();renderSideFiles()}
function setProjectless(){workspaceContextRequestGate.next();state.projectless=true;state.workspaceContext=null;$('#projectPath').textContent='~';$('#projectName').textContent=t('Tasks');rememberHint('codex-webui-project','~');syncProjectControl();if(!state.active){$('#threadPath').textContent='';showEmpty()}if(!$('#summaryPanel').hidden)syncSummaryPanel();if(state.connected)loadPermissionProfiles();renderSideFiles()}
function resetReviewState(){state.turnDiffs.clear();state.activeReview=null;reviewPatchState='undo';$('#reviewTab').hidden=true;if(!$('#reviewPanelContent').hidden)setSidePanelView('launcher','New tab');renderChanges()}
function clearConversationRuntime(){compactions.reset();$('#threadHits')?.remove();for(const animation of state.motion.values())animation?.destroy?.();state.items.clear();state.turns.clear();state.activities.clear();state.activityItems.clear();state.sideTasks.clear();state.dividers.clear();state.motion.clear();state.requestCards.clear();$('#jumpQuestion').hidden=true;renderSideTasks()}
// Track the requested destination even while a slow read is in flight.
let selectedThreadId=null;
function addressThread(){
  return new URL(location.href).searchParams.get('thread')||null;
}
function rememberActiveThread(thread,replace=false){
  const id=thread?.cageRoot||thread?.id;
  selectedThreadId=id||null;
  renderSummaryThreadId($('#summaryThreadId'),thread);
  rememberHint(ACTIVE_THREAD_STORAGE_KEY,id?String(id):null);
  const url=threadAddress(location.href,thread);
  if(url.href===location.href)return;
  if(replace||settingsRoutePage()||id===addressThread())history.replaceState(history.state,'',url);
  else history.pushState(history.state,'',url);
}
function quotaButton(className){
  const button=createControl('button');
  button.className=className;
  button.title=t('Open as the user with the most quota. Left-click for a new tab, right-click for this tab.');
  button.setAttribute('aria-label',t('Open as the user with the most quota'));
  button.innerHTML=codexIcon('userZap');
  return button;
}
function bindNewChat(button,project,current,enabled=()=>true){
  function bind(control,open){
    control.onclick=event=>{
      if(enabled())open(Boolean(event.detail&&event.pointerType!=='touch'&&!event.sourceCapabilities?.firesTouchEvents));
    };
    control.oncontextmenu=event=>{
      if(event.button!==2||event.pointerType==='touch')return;
      event.preventDefault();
      if(enabled())open(false);
    };
  }
  button.title='Left-click for a new tab, right-click for this tab.';
  bind(button,newTab=>{
    if(!newTab)return current();
    if(!openNewChatTab(project()))toast(t('Allow pop-ups to open a new tab.'));
  });
  if(sharedMode){
    const best=quotaButton('icon-button new-chat-quota');
    if(button.id)best.setAttribute('aria-describedby',button.id);
    bind(best,newTab=>switcher.openHighestQuota(null,newTab,current,{project:project()||'~',enabled}));
    button.after(best);
  }
}
bindNewChat($('#newTask'),()=>state.projectless?'~':state.active?.cwd||state.workspaceContext?.cwd||preferences.getItem('codex-webui-project'),freshConversation);
function freshConversation(){
  // Returning from a thread restores the project draft. An explicit second New chat
  // starts empty, keeping one recoverable draft for this project.
  const key=projectDraft();
  if(!state.active&&draftKey===key&&($('#prompt').value||state.attachments.length||uploads.unfinished.length)){
    drafts.write('previous:'+key,{text:$('#prompt').value,attachments:state.attachments,unfinished:uploads.unfinished,images:[...markedImages]});
    const backup=drafts.read('previous:'+key);
    if(backup.text!==$('#prompt').value||backup.attachments.length!==state.attachments.length||backup.unfinished.length!==uploads.unfinished.length)return;
    drafts.write(key,{});
  }
  startNewTask();
}
function updatePreviousDraft(){
  const restore=$('#previousDraft');
  const saved=draftKey&&!state.active?drafts.read('previous:'+draftKey):null;
  restore.hidden=!saved||!(saved.text||saved.attachments.length||saved.unfinished.length)||Boolean($('#prompt').value||state.attachments.length||uploads.unfinished.length);
  restore.onclick=()=>{
    if(!saved||state.active||$('#prompt').value||state.attachments.length||uploads.unfinished.length)return;
    drafts.write(draftKey,saved);
    sessionView.cancelVoice();
    restoreDraft(draftKey);
    drafts.write('previous:'+draftKey,{});
    restore.hidden=true;
  };
}
function startNewTask(replace=false,background=false){
  saveReadingPosition();
  preview.cancel();loadingReadingId=null;
  if(!background){
    activePane?.close();
    setMobileSidebarOpen(false);
  }
  finishThreadOpening();
  resetActiveThreadSync();beginComposerDraft();setActiveTurnId('');rememberActiveThread(null,replace);state.active=null;goals.select();plugins.select();refreshAttention();renderSharedHistory(null);state.composerMentions=[];state.turnWindow=null;clearConversationRuntime();state.changes.clear();resetReviewState();closeComposerAutocomplete();renderThreadTitle();$('#threadPath').textContent=state.projectless?'':$('#projectPath').textContent;$('#prompt').value='';setPlanMode(false);syncProjectControl();renderContextTray();renderContextUsage();restoreDraft(projectDraft());if(!$('#summaryPanel').hidden)syncSummaryPanel();showEmpty();conversationViewport.latest();renderThreads();renderSideFiles();$('#prompt').focus()
}
async function useSelectedFolder(){
  const path=folderBrowse.selected,dialog=$('#folderDialog'),button=$('#folderConfirm');
  if(!path||button.disabled||cloning)return;
  if(folderBrowse.missing){
    const ticket=++folderRequest;
    button.disabled=true;button.textContent=t('Creating…');
    try{
      const response=await apiFetch('/api/folders',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({path})});
      const data=await response.json();
      if(ticket!==folderRequest||!dialog.open)return;
      if(!response.ok||data.path!==path)throw Error(data.error||t('Cannot create folder'));
    }catch(error){
      if(ticket!==folderRequest||!dialog.open)return;
      button.disabled=false;button.textContent=t('Create and use');
      $('#folderList').innerHTML='<div class="list-state" role="alert">'+escapeHtml(error.message)+'</div>';
      return;
    }
  }
  if(folderTarget){
    const target=folderTarget,ticket=++folderRequest;
    button.disabled=true;
    try{
      const result=await rpc(target.owner?'cage/project':'host/thread/project',{...target,cwd:path});
      const update={cwd:result.cwd,projectless:false,cagePreviousCwd:result.from};
      for(const thread of [...state.threads,state.active]){
        if(thread?.id===target.threadId)Object.assign(thread,update);
      }
      if(state.active?.id===target.threadId)renderHeader();
      renderThreads();refreshThreadsSoon();
      if(ticket===folderRequest&&dialog.open)dialog.close();
      toast(ui`项目已切换至 ${result.cwd}`);
    }catch(error){
      if(ticket!==folderRequest||!dialog.open)return;
      button.disabled=false;button.textContent=folderAction();
      $('#folderList').innerHTML='<div class="list-state" role="alert">'+escapeHtml(error.message)+'</div>';
    }
    return;
  }
  setWorkspace(path);dialog.close();startNewTask();
}
$('#folderDialog').addEventListener('close',()=>clearTimeout(folderTimer));
function useProjectless(){setProjectless();$('#folderDialog').close();startNewTask()}
function titleOf(thread,{fullName=false}={}){
  const name=thread.name?.trim();
  const text=attachmentSummary(name||thread.preview||'').replace(/\s+/g,' ').trim()||t('Untitled task');
  return fullName&&name?text:text.slice(0,110).replace(/[\uD800-\uDBFF]$/,'');
}
function renderThreadTitle(){
  $('#threadTitle').textContent=state.active?titleOf(state.active,{fullName:true}):openingThread()?'':t('New task');
}
function shortPath(path=''){const home=state.config.home;return home&&path.startsWith(home)?'~'+path.slice(home.length):path}
function sidebarProjectKey(thread={}){return thread.projectless||!thread.cwd?'__tasks__':(String(thread.cwd).replace(/\/+$/,'')||'/')}
function sidebarProjectName(key){if(key==='__tasks__')return'Tasks';if(key===state.config.home)return'Home';return key.split(/[\\/]/).filter(Boolean).at(-1)||key}
function currentSidebarProjectKey(){if(state.projectless)return'__tasks__';return String(state.active?.cwd||state.workspaceContext?.cwd||$('#projectPath').textContent||'').replace(/^~/,state.config.home).replace(/\/+$/,'')}
function saveSidebarProjectExpansion(){preferences.setItem(SIDEBAR_PROJECT_EXPANSION_KEY,JSON.stringify(sidebarProjectExpansion))}
function removeThread(thread){
  if(!state.active&&(loadingReadingId===thread.id||addressThread()===thread.id))startNewTask(true);
  preview.remove(thread.id);
  forgetHistory(thread);
  historyPages.remove(thread);
  state.threads=state.threads.filter(item=>item.id!==thread.id);
  renderThreads();
}
function threadAction(thread,method,params={},signal){
  const threadId=thread.id;
  return foreignThread(thread)
    ?rpc('cage/action',{owner:thread.cageOwner,threadId,method,...params},signal)
    :rpc(method,{threadId,...params},signal);
}
async function deleteThread(thread){
  if(!thread?.id)return;
  const title=titleOf(thread);
  if(!confirm(t('Delete “{title}”? This permanently deletes the thread and its descendants.',{title})))return;
  try{
    await threadAction(thread,'thread/delete',{},AbortSignal.timeout?.(30000));
    const wasActive=state.active?.id===thread.id;
    drafts.write(threadDraftKey(thread),null);
    removeThread(thread);
    await refreshThreadList();
    if(wasActive&&state.active?.id===thread.id)startNewTask(true,true);else renderThreads();
    toast(t('Thread deleted'));return true;
  }catch(error){console.error('Could not delete thread',error);toast(uiList([t('Could not delete thread'),error.message]))}
}
function syncThreadWorkingRow(row,status){
  // Cached sidebar entries only have a title until the live list arrives.
  if(!row||row.hasAttribute('data-preview')||row.classList.contains('thread-archived'))return;
  const waiting=status?.activeFlags?.some(flag=>flag==='waitingOnApproval'||flag==='waitingOnUserInput');
  const working=status?.type==='active'&&!waiting;
  row.querySelector('.thread-working-spinner').hidden=!working;
  if(working)row.setAttribute('aria-description',t('Working'));
  else if(row.classList.contains('thread-unread'))row.setAttribute('aria-description',t('Unread'));
  else row.removeAttribute('aria-description');
}
function updateSidebarThreadActivity(method,params){
  const threadId=params.threadId||state.active?.id;
  if(!threadId)return;
  const turnId=params.turn?.id;
  let status=params.status;
  if(method==='turn/started'){
    if(turnId)sidebarActiveTurns.set(threadId,turnId);
    status={type:'active'};
  }else if(method==='turn/completed'){
    const active=sidebarActiveTurns.get(threadId);
    if(turnId&&active&&turnId!==active)return;
    sidebarActiveTurns.delete(threadId);
    status={type:'idle'};
  }else if(status?.type!=='active'){
    sidebarActiveTurns.delete(threadId);
  }
  if(!status)return;
  const index=state.threads.findIndex(item=>item.id===threadId);
  if(index>=0)state.threads[index]={...state.threads[index],status};
  syncThreadWorkingRow(document.querySelector(`.thread-item[data-id="${CSS.escape(threadId)}"]`),status);
  threadListSignature='';
}
const reading=browserReading(localStorage,()=>toast(t('Reading progress could not be saved in this browser.')));
$('#markAllRead').onclick=()=>{
  const changed=reading.readAll();
  if(changed)renderThreads();
  toast(t(changed?'All conversations marked as read.':'No unread conversations.'));
};
window.addEventListener('storage',event=>{
  if(event.key===null||event.key.startsWith(readingPrefix))renderThreads();
});
let loadingReadingId=null,opening=null;
function bindOpening(id,owner,view){
  opening=openingDraft(id,owner,view);
  loadingReadingId=id;
  restoreDraft(threadDraftKey({id}),view);
  if(view){
    if(initialOptions)restoreViewModel(view);
    else deferredView={generation:composerDraftId,view};
    setPlanMode(view.plan);
  }
}
function viewingThread(thread){
  if(activePane||loadingReadingId===thread.id)return false;
  return document.visibilityState==='visible'&&state.active?.id===thread.id&&conversationViewport.following;
}
function displayedReply(thread){
  return thread.turns?.findLast(turn=>turn.status==='completed'&&turn.items?.some(item=>item.type==='agentMessage'))?.id.replace(/^shared-/,'')||'';
}
function showReplyHint(show){
  const button=$('#backToLatest');
  if(show===button.hasAttribute('data-new-reply'))return;
  button.toggleAttribute('data-new-reply',show);
  button.querySelector('[data-i18n-ui]').textContent=show?'View new messages':'Back to latest';
}
function noteReply(thread,turn){
  if(!thread||turn?.status!=='completed'||!turn.id)return;
  if(thread.id===state.active?.id&&!loadingReadingId&&!conversationViewport.following)showReplyHint(true);
  const reply={id:turn.id.replace(/^shared-/,''),at:turn.completedAt};
  if(reading.observe(thread,reply,{live:true,viewing:viewingThread(thread)}))renderThreads();
}
const events=threadEvents({state,foreign:foreignThread,refresh:refreshThreadsSoon,remove:removeThread,
  leave:()=>{saveDraft();startNewTask(true,true)},archiveChanged:()=>{actions.archiveChanged();sidebar.invalidate()}});
const grouping=threadGroups({
  key:preferenceKey('thread-groups',sharedMode?'shared-workspace':accounts?.current.id),
  render:renderThreads,title:titleOf,threads:()=>state.threads,toast
});
const actions=threadActions({rpc,threadAction,archiveRestored:thread=>sidebar.archiveRestored(thread),archiveChanged:thread=>sidebar.archived(thread),turnActions,state,unread:reading.unread,mark:thread=>{reading.toggle(thread);renderThreads()},group:grouping.open,changeProject:openFolderPicker,removeThread,renderThreads,renderHeader,refreshThreadList,openThread,startNewTask:replace=>startNewTask(replace,true),titleOf});
let searchGeneration=0;
$('#threadSearch').addEventListener('input',()=>{searchGeneration++;$('#threadHits')?.remove()});
const sidebar=threadManager({
  list:$('#threadList'),i18n,scope:preferenceKey('thread-sidebar',sharedMode?'shared-workspace':accounts?.current.id),
  shared:sharedMode,state,groups:grouping.store,pins:actions.pins,current:currentSidebarProjectKey,
  project:sidebarProjectKey,projectName:sidebarProjectName,shortPath,titleOf,
  expansion:sidebarProjectExpansion,saveExpansion:saveSidebarProjectExpansion,renderRow:renderThreadRow,
  render:renderThreads,reading,activeRows:all=>(all?state.threads:historyPages.rows(state.threads)).filter(events.visible),
  historyControls:(list,search)=>historyPages.controls(list,()=>state.threads,search),
  renamed(row,name){
    for(const thread of [...state.threads,state.active]){
      if(thread?.id===row.id&&thread.cageOwner===row.cageOwner&&
         (thread.name||null)===(row.name||null))thread.name=name;
    }
    if(state.active?.id===row.id)renderThreadTitle();
    renderThreads();
  },
  perform:(thread,method)=>threadAction(thread,method,{},AbortSignal.timeout?.(30000)),rpc,removed(thread){
    if(state.active?.id===thread.id){saveDraft();startNewTask(true,true)}
    removeThread(thread);
  },
  restored(thread){
    if(!foreignThread(thread))events.notify('thread/unarchived',{threadId:thread.id});
  },
  purge:deleteThread,refresh:refreshThreadList,toast
});
function renderThreads(){
  sidebar.draw($('#threadSearch').value.trim().toLowerCase(),()=>preview.append(state.threads));
}
function renderThreadRow(thread,q){
  const row=document.createElement('div');row.className='thread-item'+(!activePane&&state.active?.id===thread.id?' active':'');row.dataset.id=thread.id;
  if(reading.unread(thread)){
    row.classList.add('thread-unread');
    row.setAttribute('aria-description',t('Unread'));
  }
  row.title=[titleOf(thread),shortPath(thread.cwd),thread.gitInfo?.branch,thread.searchSnippet].filter(Boolean).join(' — ');const name=createControl('button');name.type='button';if(!activePane&&state.active?.id===thread.id)name.setAttribute('aria-current','page');name.className='thread-name';name.textContent=titleOf(thread,{fullName:true});const meta=document.createElement('span');meta.className='thread-meta';const remove=createControl('button');remove.type='button';remove.className='thread-delete';remove.title=t('Move to trash');remove.setAttribute('aria-label',t('Move “{title}” to trash',{title:titleOf(thread)}));remove.innerHTML=codexIcon('trash');remove.onkeydown=event=>event.stopPropagation();remove.onclick=event=>{event.stopPropagation();void sidebar.trash(thread)};const spinner=document.createElement('span');spinner.className='turn-working-spinner thread-working-spinner';spinner.setAttribute('aria-hidden','true');const more=createControl('button');
  more.type='button';more.className='thread-delete thread-options';more.innerHTML=codexIcon('ellipsis');more.setAttribute('aria-label',t('Chat options for “{title}”',{title:titleOf(thread)}));more.title=t('Chat options');
  more.onclick=e=>{e.stopPropagation();actions.menu(thread)};
  row.oncontextmenu=e=>{e.preventDefault();actions.menu(thread)};
  if(actions.pins.has(thread.cageRoot||thread.id))name.insertAdjacentHTML('afterbegin',codexIcon('pin','inline-mark'));
  row.append(spinner,name);
  const writer=threadWriter(thread);
  if(writer){
    const badge=uiValue(writer);
    badge.classList.add('thread-writer');
    badge.title=t('Last worked on by {account}',{account:writer});
    meta.append(badge);
  }
  const updated=threadUpdatedAt(thread);
  if(updated){
    const time=uiValue(updated.date,updated.label);
    time.title=t('Last updated {time}',{time:updated.date.toLocaleString()});
    time.setAttribute('aria-label',time.title);
    meta.append(time);
  }
  if(meta.childElementCount){
    meta.id='thread-meta-'+thread.id;
    name.setAttribute('aria-describedby',meta.id);
    row.append(meta);
  }
  row.append(more);
  const target=threadWriterProfile(thread);
  if(target){
    const visit=createControl('button');
    visit.type='button';
    visit.className='thread-open-writer';
    visit.title=t('Open as target user. Left-click for a new tab, right-click for this tab.');
    visit.setAttribute('aria-label',t('Open as target user'));
    visit.setAttribute('aria-describedby',meta.id);
    visit.innerHTML=codexIcon('userArrowRight');
    visit.onclick=event=>{
      event.stopPropagation();
      switcher.openWriterTab(target,thread);
    };
    visit.oncontextmenu=event=>{
      event.preventDefault();
      event.stopPropagation();
      if(target.id===accounts.current.id)void open();
      else switcher.openAsWriter(target,thread);
    };
    row.append(visit);
    if(thread.cageShared&&accounts.current.shared){
      const best=quotaButton('thread-open-quota');
      best.setAttribute('aria-describedby',meta.id);
      best.onclick=best.oncontextmenu=event=>{
        event.preventDefault();
        event.stopPropagation();
        void switcher.openHighestQuota(thread,event.type==='click',open);
      };
      row.append(best);
    }
  }
  row.append(remove);syncThreadWorkingRow(row,thread.status);const open=async()=>{
    // Explicit reload, search, edit and retry still enter openThread.
    if(!q&&!activePane&&state.active?.id===thread.id&&historyKey(state.active)===historyKey(thread)&&
       !$('#conversation .history-load-error')&&(!opening||opening.request)){
      setMobileSidebarOpen(false);
      return;
    }
    const generation=searchGeneration;
    if(!await openThread(thread.id,thread)||!q||generation!==searchGeneration)return;
    if($('#threadSearch').value&&$('#threadSearch').value.trim().toLowerCase()!==q)return;
    await locateMatches(state.active,q);
  };row.onclick=event=>{if(event.target.closest('.thread-delete,.thread-open-writer,.thread-open-quota'))return;open()};row.onkeydown=event=>{if(event.target.closest('.thread-delete,.thread-open-writer,.thread-open-quota'))return;if(event.key==='Enter'||event.key===' '){event.preventDefault();open()}};
  return row;
}
const pendingOlder=new WeakMap();
function fetchOlder(thread){
  if(pendingOlder.has(thread))return pendingOlder.get(thread);
  const cursor=thread.cagePriorCursor;
  const request=olderPage(rpc,thread).then(({older,changes})=>{
    if(state.active!==thread||cursor!==thread.cagePriorCursor)return false;
    const visible=state.turnWindow?.start||0;
    Object.assign(thread,changes);
    thread.turns=older.concat(thread.turns);
    state.turnWindow={...state.turnWindow,threadId:thread.id,start:visible+older.length};
    renderSharedHistory(thread);
    rememberHistory(thread);
    return true;
  }).finally(()=>pendingOlder.delete(thread));
  pendingOlder.set(thread,request);
  return request;
}

async function locateMatches(thread,q,before=thread.turns.length){
  const generation=searchGeneration;
  const current=()=>state.active===thread&&generation===searchGeneration;
  const panel=$('.composer-dock');
  const root=$('#conversation');
  const moreAvailable=()=>hasEarlier(thread);
  const hits=[];
  let limit=before;
  const scan=()=>{
    for(const [index,turn] of thread.turns.entries()){
      if(index>=limit)break;
      for(const item of turn.items||[]){
        const text=item.type==='userMessage'?textFromInput(item.content):item.type==='agentMessage'?item.text:'';
        if(text?.toLowerCase().includes(q))hits.push({turn,id:item.id});
      }
    }
  };
  scan();
  let failure;
  try{
    while(!hits.length&&moreAvailable()&&current()){
      const previous=thread.turns.length;
      if(!await fetchOlder(thread))return;
      limit=thread.turns.length-previous;
      scan();
    }
  }catch(e){failure=e.message}
  if(!current())return;
  $('#threadHits')?.remove();
  root.querySelector('.load-older')?.remove();
  renderHistoryPager(root,thread,{hiddenCount:state.turnWindow?.start||0});
  if(failure)toast(failure);
  if(!hits.length&&!moreAvailable()&&before!==0)return;
  // Keep later matches reachable after searching an older page.
  if(limit!==thread.turns.length){
    limit=thread.turns.length;
    const first=hits[0];
    hits.length=0;
    scan();
    if(first){
      const start=hits.findIndex(hit=>hit.turn===first.turn&&hit.id===first.id);
      hits.push(...hits.splice(0,start));
    }
  }
  if(hits.length)installMatches(panel,hits,({turn,id})=>{
    if(!current())return;
    const index=thread.turns.indexOf(turn);
    if(index<0)return;
    if(index<state.turnWindow?.start)renderThread(thread,state.turnWindow.start-index);
    const hit=state.items.get(id)||[...state.items.values()].find(el=>el.querySelector('.user-message,.message-text')?.textContent.toLowerCase().includes(q));
    if(!hit)return;
    root.querySelector('.history-match')?.classList.remove('history-match');
    conversationViewport.restore(root.scrollTop+hit.getBoundingClientRect().top-root.getBoundingClientRect().top-50);
    hit.classList.add('history-match');
    setTimeout(()=>hit.classList.remove('history-match'),4500);
  });
  if(moreAvailable()){
    const bar=$('#threadHits')||document.createElement('div');
    bar.id='threadHits';
    const more=createControl('button');
    more.textContent=failure?'重试搜索':'查找更早匹配';
    more.onclick=()=>{more.disabled=true;void locateMatches(thread,q,0)};
    bar.append(more);
    panel.append(bar);
  }
  const bar=$('#threadHits');
  if(bar){
    const close=createControl('button');
    close.textContent='关闭定位';
    close.onclick=()=>{searchGeneration++;bar.remove()};
    bar.append(close);
    panel.prepend(bar);
  }
}
const pendingThreadSubscriptions = new Set();
async function subscribeToLoadedThread(thread) {
  if (foreignThread(thread) || !thread?.id || !['idle', 'active'].includes(thread.status?.type)
      || pendingThreadSubscriptions.has(thread.id)) return;
  const epoch=workerEpoch;
  pendingThreadSubscriptions.add(thread.id);
  try {
    // Subscribe to the existing server-side thread so pending desktop
    // approval requests reach the browser without starting a second writer.
    await rpc('thread/resume', {threadId: thread.id, excludeTurns: true});
  } catch (error) {
    if(epoch===workerEpoch)console.warn('Could not subscribe to the loaded Codex thread', error.message);
  } finally {
    if(epoch===workerEpoch)pendingThreadSubscriptions.delete(thread.id);
  }
}
// Keep only confirmed reads, scoped to the viewer and writer.
const recentThreads=new RecentHistory(),pendingReads=new PendingReads();
const historyKey=thread=>preferenceKey(JSON.stringify([thread.cageOwner||'',thread.cageRoot||thread.id,thread.id,
  thread.cwd,!!thread.cageShared]));
function historyPreview(thread){
  const cached=recentThreads.get(historyKey(thread));
  return cached?{...thread,turns:JSON.parse(cached.data)}:null;
}
function forgetHistory(thread){
  pendingReads.clear();
  recentThreads.delete(historyKey(thread));
}
function rememberHistory(thread){
  recentThreads.save(historyKey(thread),thread.turns,hasEarlier(thread));
}
function saveReadingPosition(){
  if(!state.active)return;
  // Readers can scroll a confirmed memory snapshot while its refresh waits.
  if((opening||loadingReadingId)&&!$('#conversation > [data-waiting-for-history]'))return;
  const saved=recentThreads.get(historyKey(state.active));
  if(!saved)return;
  const root=$('#conversation'),start=state.turnWindow?.start||0;
  const bottom=root.scrollHeight-root.clientHeight-root.scrollTop<=2;
  const turns=state.active.turns||[];
  // Request an expanded foreign window in the same read. The server
  // resolves this turn ID against the freshly verified writer revision.
  const writerFrom=foreignThread(state.active)
    ?turns[Math.max(start,state.active.cagePriorTurns||0)]?.id:undefined;
  saved.view={top:root.scrollTop,bottom,point:bottom?null:readingAnchor(),firstTurn:turns[start]?.id,
    writerFrom,visibleTurns:turns.length-start};
}
function readWindow(id,owner,cageRecent,summary,from,share){
  const load=()=>sharedMode?readSharedHistory(id,owner,cageRecent,undefined,from)
    :rpc('thread/read',{threadId:id,includeTurns:true,cageRecent});
  if(!share||!summary||!cageRecent)return load();
  const key=JSON.stringify([historyKey(summary),id,owner,from,summary.updatedAt,summary.recencyAt,
    summary.cageLastReply?.id,summary.status]);
  return pendingReads.read(key,load,summary.id);
}
function readingAnchor(){
  const root=$('#conversation'),top=root.getBoundingClientRect().top;
  for(const node of root.children){
    const key=node.dataset.promptTurn?'promptTurn':'turnId';
    if(!node.dataset[key])continue;
    const rect=node.getBoundingClientRect();
    if(rect.bottom>top)return {key,id:node.dataset[key],offset:rect.top-top};
  }
}
function restoreReadingPosition(point,top){
  const root=$('#conversation');
  const node=point&&[...root.children].find(el=>el.dataset[point.key]===point.id);
  conversationViewport.restore(node?root.scrollTop+node.getBoundingClientRect().top-
    root.getBoundingClientRect().top-point.offset:top);
}
function showThreadLoading(){
  const placeholder=skeleton(t('Loading conversation…'),'conversation');
  placeholder.classList.add('conversation-loading');
  $('#conversation').replaceChildren(placeholder);
}
function showThreadReadError(cached,onRetry){
  $('#conversation .history-load-error')?.remove();
  const notice=document.createElement('div');
  notice.className='list-state history-load-error';notice.setAttribute('role','alert');
  const retry=createControl('button');
  retry.type='button';retry.className='cage-action';retry.textContent=t('Read again');
  retry.onclick=()=>{notice.remove();onRetry()};
  preview.stopSyncNotice?.();
  notice.append(cached?t('Sync failed. Showing cached messages.'):t('Could not load the conversation. Check your workstation connection.'),retry);
  if(cached)$('#conversation').append(notice);
  else $('#conversation').replaceChildren(notice);
}
// Paging belongs to one confirmed read. A sidebar row or a fallback
// from an earlier window must never supply cursors to a new snapshot.
function threadHead({turns,olderCursor,visitedCursors,cageWriterCursor,cagePriorPending,
  cagePriorTurns,cagePriorCursor,cageActivityMissing,...head}){
  return head;
}
async function openThread(id,fallbackSummary=null,cageRecent=true,replace=false,background=false,ownerHint){
  if(!background){activePane?.close();setMobileSidebarOpen(false)}
  const listedSummary=state.threads.find(x=>x.id===id||x.cageRoot===id),summary=listedSummary||fallbackSummary,deferTransition=Boolean(fallbackSummary&&!listedSummary);
  if(!deferTransition)saveReadingPosition();
  const cached=cageRecent&&listedSummary&&recentThreads.get(historyKey(listedSummary));
  const saved=cached?.view;
  let clipped=false;
  const continuing=!deferTransition&&opening?.id===(summary?.cageRoot||id);
  const view=continuing?opening.view:switcher?.takeView(id);
  const switching=continuing&&opening.switching;
  const requestedOwner=addressThread()===id?new URL(location.href).searchParams.get('threadOwner'):null;
  const owner=summary?.cageOwner||ownerHint||requestedOwner||view?.owner||preferences.getItem('owner:'+id)||accounts?.current.id;
  const ticket=preview.begin(),readStart=performance.now();
  // Start the server check before rendering a dense cached window.
  const writerFrom=switching?view?.writerFrom:saved?.writerFrom;
  const warm=cached&&!continuing&&!replace&&!background
    ?readWindow(id,owner,cageRecent,listedSummary,writerFrom,true):null;
  if(!deferTransition){
    showReplyHint(false);
    if(cached)preview.cancel();
    resetActiveThreadSync();
    if(!continuing){
      beginComposerDraft(true);
      setActiveTurnId('');
    }
    rememberActiveThread(summary||{id,cageOwner:owner},replace);
    if(!summary){
      state.active=null;
      $('#threadTitle').textContent='';
    }else{
      state.active=cached?{...threadHead(summary),turns:JSON.parse(cached.data)}:summary;
      state.composerMentions=[];state.turnWindow=null;clearConversationRuntime();state.changes.clear();
      resetReviewState();closeComposerAutocomplete();renderContextTray();renderContextUsage();renderHeader(switching);renderThreads();
      if(cached){
        const start=saved?.firstTurn?state.active.turns.findIndex(turn=>turn.id===saved.firstTurn):-1;
        clipped=!!saved?.firstTurn&&start<0;
        if(start>=0)state.turnWindow={threadId:state.active.id,start};
        renderThread(state.active,0,cached.earlier);
        for(const item of $('#conversation').children){
          item.inert=true;
          item.dataset.waitingForHistory='';
        }
        if(saved&&!saved.bottom)restoreReadingPosition(saved.point,saved.top);
        else scrollOpenedThreadToBottom();
        preview.waitForSync?.($('#conversation'),performance.now()-readStart);
      }
    }
    if(!cached){
      void preview.show(summary?.cageRoot||id,owner,summary?.id,
        switching&&view&&!view.bottom?view.top:undefined,switching?opening.snapshot:null);
      if(switching)opening.snapshot=null;
      if(!preview.visible)showThreadLoading();
    }
    if(continuing){
      opening.owner=owner;
      opening.initial=false;
    }else bindOpening(summary?.cageRoot||id,owner,view);
    loadingReadingId=summary?.id||id;
  }
  const request=Symbol();
  if(!deferTransition)opening.request=request;
  const openingGeneration=composerDraftId;
  try{
    let result,thread,keepView,resume;
    let ahead=continuing&&background&&cageRecent&&listedSummary&&!opening.writes&&opening.ahead;
    if(ahead&&ahead.owner!==owner)ahead=null;
    let prefetch=warm;
    let share=!deferTransition&&!switching&&!replace&&!background&&!opening?.writes;
    while(true){
      const revision=opening?.writes;
      result=ahead?await ahead.request:prefetch?await prefetch:await readWindow(id,owner,cageRecent,listedSummary,
        writerFrom,share);
      prefetch=null;share=false;
      if(openingGeneration!==composerDraftId||(!deferTransition&&opening?.request!==request))return false;
      // The list may have found a new writer, or a send may have overtaken
      // the snapshot. Only repeat the read, never the send.
      const head=result.thread;
      const superseded=ahead&&(head.id!==listedSummary.id||head.cageOwner!==owner||
        head.cwd!==listedSummary.cwd||(head.updatedAt??0)<listedSummary.updatedAt);
      ahead=null;
      if(!deferTransition&&(superseded||revision!==opening.writes))continue;
      thread={...threadHead(summary||{}),...result.thread};
      if(!events.visible(thread))return false;

      // A native writer pages differently from the shared projection. Only
      // fetch earlier pages if the reader was actually looking above the tail.
      keepView=cached&&historyKey(thread)===historyKey(summary);
      resume=switching?view:keepView?saved:null;
      if(resume?.firstTurn&&thread.turns?.length&&thread.id===summary?.id){
        const target=opening;
        // A new reply can move the first visible turn to the previous page.
        // Only fresh cursors are allowed to retrieve it. Bound work on edits.
        const goal=resume.visibleTurns+(resume.bottom?0:1);
        while(hasEarlier(thread)&&thread.turns.length<goal&&
            !thread.turns.some(turn=>turn.id===resume.firstTurn)){
          let page;
          try{page=await olderPage(rpc,thread)}catch(error){
            if(keepView||accessDenied(error)||bridgeErrorCode(error)==='shared_profiles_changed')throw error;
            break;
          }
          if(opening!==target||target.request!==request)return false;
          if(revision!==target.writes||!page.older.length)break;
          Object.assign(thread,page.changes);
          thread.turns=page.older.concat(thread.turns);
        }
        if(opening!==target||target.request!==request)return false;
      }
      // A confirmed send can also overtake a later page. Commit the
      // window only if the whole read still belongs to this revision.
      if(deferTransition||revision===opening.writes)break;
    }
    if(sharedMode){
      rememberHint('owner:'+result.thread.id,result.thread.cageOwner);
      rememberHint('owner:'+(result.thread.cageRoot||result.thread.id),result.thread.cageOwner);
    }
    const anchor=preview.anchor();
    preview.cancel();
    preview.save(thread,ticket);
    const previous=keepView?state.active?.turns:null;
    const position=keepView&&clipped&&!saved.bottom?saved.top:
      keepView&&!conversationViewport.following?$('#conversation').scrollTop:null;
    const windowStart=keepView?state.turnWindow?.start:undefined;
    const point=position!==null?(clipped?saved.point:readingAnchor()):null;
    rememberHistory(thread);
    const transition=deferTransition||draftKey!==threadDraftKey(thread);
    resetActiveThreadSync();
    if(transition)beginComposerDraft();
    if(thread.cageRoot&&thread.cageRoot!==thread.id){
      // thread/started may arrive before the gateway binds the new writer.
      const head=threadHead(thread);
      let found=false;
      state.threads=state.threads.flatMap(row=>{
        if(row.id!==thread.id&&(row.cageRoot||row.id)!==thread.cageRoot)return [row];
        if(found)return [];
        found=true;
        return [{...threadHead(row),...head}];
      });
    }
    state.active=thread;
    autoContinue?.reset(result.thread);
    const currentTurn=threadRuntimeTurn(thread);
    if(!foreignThread(thread)){
      turnNotices.thread(thread);
      observePause(thread.id,currentTurn,true);
    }
    rememberActiveThread(thread,replace||!deferTransition);
    loadingReadingId=null;
    opening?.finish({thread});
    opening=null;
    for(const item of document.querySelectorAll('#conversation > [data-waiting-for-history]')){
      item.inert=false;delete item.dataset.waitingForHistory;
      if(item.dataset.pluginTurn)plugins.userMessage(item);
    }
    syncComposerSubmitState();
    finishThreadOpening();
    $('#composer').inert=false;
    renderHeader(switching||!!summary&&!deferTransition&&summary.cwd===thread.cwd&&
      !!summary.projectless===!!thread.projectless);renderThreads();
    const same=keepView&&previous?.length===thread.turns?.length&&cached.data===recentThreads.get(historyKey(thread))?.data;
    const added=keepView&&!same&&previous&&appendedTurns(previous,thread.turns||[]);
    if(same||added){
      const root=$('#conversation');
      if(added)for(const turn of added)renderTurn(turn,root);
      // The old pager was inert. Bind only the newly verified cursor.
      root.querySelector('.load-older')?.remove();
      const page=createTurnWindow(thread.turns,DEFAULT_TURN_PAGE_SIZE,windowStart);
      state.turnWindow={...page,threadId:thread.id};
      renderHistoryPager(root,thread,page);
    }else{
      setActiveTurnId('');state.turnWindow=null;clearConversationRuntime();state.changes.clear();
      resetReviewState();closeComposerAutocomplete();
      if(thread.turns?.length){
        const first=resume?.firstTurn?thread.turns.findIndex(turn=>turn.id===resume.firstTurn):-1;
        const start=first>=0?first:hasEarlier(thread)?undefined:view&&!view.bottom?view.windowStart:position!==null?windowStart:undefined;
        if(Number.isSafeInteger(start))state.turnWindow={threadId:thread.id,start};
        renderThread(thread);
      }else $('#conversation').innerHTML='<div class="list-state conversation-loading">No conversation history loaded. Send a message to continue.</div>';
    }
    if(transition)state.composerMentions=[];
    renderContextTray();renderContextUsage();
    if(!foreignThread(thread)&&(!thread.status||thread.status.type==='active'))syncTurnRuntime(currentTurn);
    if(transition)restoreDraft(threadDraftKey(thread),view);
    if(transition&&view){
      if(initialOptions)restoreViewModel(view);
      else deferredView={generation:composerDraftId,view};
      setPlanMode(view.plan);
    }
    if(anchor)preview.restore(anchor,state.items);
    else if(view&&!view.bottom)conversationViewport.restore(view.top);
    else if(position!==null)restoreReadingPosition(point,position);
    else scrollOpenedThreadToBottom();
    // A settled memory hit needs only the regular poll. Changed turns still win.
    if(!foreignThread(thread)&&currentTurn?.status==='completed'&&thread.status?.type!=='active')
      activeThreadSyncSignature=JSON.stringify(currentTurn);
    preview.synced(performance.now()-readStart);
    const displayed=displayedReply(thread);
    if(previous&&displayed&&!conversationViewport.following&&displayed!==displayedReply({turns:previous})&&
       !previous.some(turn=>turn.id.replace(/^shared-/,'')===displayed&&turn.status==='completed'))showReplyHint(true);
    if(displayed&&!thread.cageLastReply)reading.observe(thread,{id:displayed});
    if(!activePane&&document.visibilityState==='visible'&&reading.read(thread,true,displayed))renderThreads();
    refreshAttention();
    scheduleActiveThreadSync(same&&thread.status?.type!=='active'?ACTIVE_THREAD_SYNC_IDLE_MS:0);
    void subscribeToLoadedThread(thread);return true}
  catch(error){
    if(openingGeneration!==composerDraftId||(!deferTransition&&opening?.request!==request))return false;
    if(deferTransition){toast(error?.message||'Could not load side task');return false}
    if(summary&&state.active?.id!==summary.id&&state.active?.cageRoot!==(summary.cageRoot||summary.id))return false;
    if(profilesChanged(error))return false;
    const denied=accessDenied(error);
    if(denied)dropDeniedHistory(id,summary);
    showThreadReadError(!denied&&(cached||preview.visible),()=>openThread(id,fallbackSummary,true,true,false,owner));
    return false;
  }
}

const historyNotice='续聊时自动复制附件到当前账号，并传递可用的命令、输出和工具记录，可能含敏感信息。';
function renderSharedHistory(thread){
  const notice=$('#sharedHistoryNotice');
  if(thread?.cageActivityMissing){
    notice.hidden=false;
    notice.classList.add('over-limit');
    notice.textContent='部分历史操作暂时无法读取，已保留对话文字。';
    const retry=createControl('button');
    retry.type='button';retry.className='cage-action';retry.textContent='重新加载';
    retry.onclick=async()=>{
      const generation=composerDraftId;
      const current=()=>generation===composerDraftId&&state.active?.id===thread.id;
      retry.disabled=true;retry.setAttribute('aria-busy','true');retry.textContent='正在读取…';
      try{
        const {thread:restored}=await rpc('cage/read',{
          threadId:thread.id,owner:thread.cageOwner,includeActivity:true,retryActivity:true,cageRecent:true,loadPrior:true
        });
        if(!current())return;
        if(restored.id!==thread.id)throw Error('会话已在其他账号更新，请重新打开。');
        restoreHistoryPrefix(restored);
        renderSharedHistory(state.active);
        if(restored.cageActivityMissing)toast('仍有历史操作无法读取，请检查原工作站后重试。',5500);
      }catch(error){
        if(current())toast(error.message,5500);
      }finally{retry.disabled=false;retry.removeAttribute('aria-busy');retry.textContent='重新加载'}
    };
    notice.append(' ',retry);
    if(foreignThread(thread))notice.append(' '+historyNotice);
    return;
  }
  notice.hidden=!foreignThread(thread)||!thread.cageHistoryLimit;
  if(notice.hidden)return;
  const used=thread.cageHistoryBytes,limit=thread.cageHistoryLimit;
  notice.classList.toggle('over-limit',used>limit);
  const size=uiValue(used,used.toLocaleString()),max=uiValue(limit,limit.toLocaleString());
  notice.replaceChildren(used>limit
    ? ui`跨账号续聊 对话文字共 ${size} 字节，优先发送近期记录（最多 ${max} 字节）。模型可按需检索更早的消息。`
    : ui`跨账号续聊 ${size} / ${max} 字节（对话文字）`);
  notice.append(' '+historyNotice);
}
function renderHeader(reuseWorkspace=false){syncPermissionControl();goals.select();plugins.select();const t=state.active;renderSharedHistory(t);if(!t)return;renderThreadTitle();if(t.projectless){state.projectless=true;state.workspaceContext=null;$('#projectName').textContent='Tasks';$('#projectPath').textContent='~';$('#threadPath').textContent='';renderSideFiles()}else{$('#threadPath').textContent=shortPath(t.cwd);if(!reuseWorkspace||state.workspaceContext?.cwd!==t.cwd)setWorkspace(t.cwd||state.config.home)}syncProjectControl();refreshComposerPlaceholder();$('#threadSource').textContent=t.source||'local'}
// Only the predecessor turns are immutable. The writer (even when viewed
// from a different account) may receive new events while the request runs.
function restoreHistoryPrefix(restored){
  const thread=state.active,root=$('#conversation');
  const old=thread.turns||[],count=thread.cagePriorTurns;
  if(!Number.isInteger(count)||!Number.isInteger(restored.cagePriorTurns))
    throw Error('请刷新页面后重新打开此会话。');
  const prefix=restored.turns.slice(0,restored.cagePriorTurns);
  thread.cageActivityMissing=restored.cageActivityMissing;
  if(restored.cageActivityMissing&&JSON.stringify(prefix)===JSON.stringify(old.slice(0,count)))return;
  const start=state.turnWindow?.start||0;
  const top=root.scrollTop,height=root.scrollHeight,following=conversationViewport.following;
  const visibleIds=new Set(old.slice(start,count).map(turn=>turn.id));
  for(const node of [...root.children]){
    if(visibleIds.has(node.dataset.promptTurn||node.dataset.turnId))node.remove();
  }
  for(const turn of old.slice(start,count)){
    for(const item of turn.items)state.items.delete(item.id);
    for(const map of [state.turns,state.activities,state.activityItems,state.dividers])map.delete(turn.id);
  }
  const partial=thread.cagePriorPending;
  thread.turns=prefix.concat(old.slice(count));
  thread.cagePriorTurns=prefix.length;
  thread.cagePriorPending=false;
  thread.cagePriorCursor=null;
  // An activity-only turn can be absent from the text snapshot.
  const firstId=old[start]?.id;
  // A retry may return the complete prefix after only one small page.
  // Keep the visible anchor, filling at most one page of unseen history.
  const index=thread.turns.findIndex(turn=>turn.id===firstId);
  const anchor=index<0?Math.min(start,prefix.length):index;
  const nextStart=start?anchor:partial?Math.min(anchor,Math.max(0,thread.turns.length-DEFAULT_TURN_PAGE_SIZE)):0;
  const page=createTurnWindow(thread.turns,DEFAULT_TURN_PAGE_SIZE,nextStart);
  state.turnWindow={...page,threadId:thread.id};
  rememberHistory(thread);
  prependTurns(root,prefix.slice(page.start));
  renderHistoryPager(root,thread,page);
  if(following)scrollOpenedThreadToBottom();
  else conversationViewport.restore(top+root.scrollHeight-height);
}
function prependTurns(root,turns){
  root.querySelector('.load-older')?.remove();
  const laterUser=root.querySelector('.user-turn');
  const block=document.createElement('div');
  root.prepend(block);
  for(const turn of turns)renderTurn(turn,block);
  if(laterUser){
    for(const card of block.querySelectorAll('.async-question .cage-questions'))card.parentElement.closeQuestion();
  }
  block.replaceWith(...block.childNodes);
  updateQuestionJump();
}
function renderHistoryPager(root,thread,page,earlier=hasEarlier(thread)){
  if(page.hiddenCount||earlier){
    const more=createControl('button');
    more.className='load-older';more.type='button';
    more.replaceChildren(t('Load earlier messages'),earlier?'':ui` (${page.hiddenCount})`);
    more.onclick=async()=>{
      if(page.hiddenCount)return renderThread(thread,DEFAULT_TURN_PAGE_SIZE);
      more.disabled=true;
      try{
        if(await fetchOlder(thread)&&more.isConnected)renderThread(thread,DEFAULT_TURN_PAGE_SIZE);
      }catch(e){toast(e.message)}finally{more.disabled=false}
    };
    root.prepend(more);
  }
}
function renderThread(thread,loadMore=0,earlier=hasEarlier(thread)){
  const root=$('#conversation'),oldTop=root.scrollTop,oldHeight=root.scrollHeight;
  const keepPosition=loadMore||!conversationViewport.following;
  const turns=thread.turns||[];
  const previous=state.turnWindow?.threadId===thread.id?state.turnWindow.start:undefined;
  const page=createTurnWindow(turns,DEFAULT_TURN_PAGE_SIZE,previous,loadMore);
  state.turnWindow={...page,threadId:thread.id};
  if(loadMore){
    // Prepend just the requested page. Rebuilding the latest turn would lose
    // live messages, expanded commands and unanswered form inputs.
    prependTurns(root,turns.slice(page.start,previous));
  }else{
    if(thread.id)refreshQueue();
    clearConversationRuntime();
    root.replaceChildren();
    for(const turn of page.visible)renderTurn(turn,root);
    syncTurnWorkingIndicator();
    if(!root.children.length)showEmpty();
  }
  renderHistoryPager(root,thread,page,earlier);
  if(keepPosition)conversationViewport.restore(oldTop+(loadMore?root.scrollHeight-oldHeight:0));
  else scrollOpenedThreadToBottom();
}
function showEmpty(){if(openingThread()||preview.visible)return;const root=$('#conversation'),project=state.projectless?null:(state.workspaceContext?.project||$('#projectName').textContent?.trim());root.innerHTML=`<div class="empty-state" id="emptyState">${codexInterfaceMark('empty-codex-mark')}<h1>${project?`What can I help with in ${escapeHtml(project)}?`:'What can I help?'}</h1></div>`}
function ensureTurnTimeline(turnId,root=$('#conversation')){let turn=state.turns.get(turnId);if(turn?.isConnected)return turn;turn=document.createElement('article');turn.className='turn assistant-turn native-turn-timeline';turn.dataset.turnId=turnId;turn.innerHTML='<div class="assistant-body"><div class="turn-event-stream"></div></div><div class="worked-for-divider" data-worked-for-divider hidden><span>Worked</span><div></div></div><div class="turn-final-slot"></div>';root.append(turn);state.turns.set(turnId,turn);state.dividers.set(turnId,turn.querySelector('[data-worked-for-divider]'));return turn}
function formatWorkedDuration(durationMs){if(!Number.isFinite(durationMs)||durationMs<1000)return null;const seconds=Math.max(1,Math.round(durationMs/1000));if(seconds<60)return`${seconds}s`;const minutes=Math.floor(seconds/60),rest=seconds%60;return rest?`${minutes}m ${rest}s`:`${minutes}m`}
function turnDurationMs(turn={}){if(Number.isFinite(turn.durationMs))return turn.durationMs;if(Number.isFinite(turn.startedAt)&&Number.isFinite(turn.completedAt))return Math.max(0,(turn.completedAt-turn.startedAt)*1000);if(Number.isFinite(turn.startedAtMs)&&Number.isFinite(turn.completedAtMs))return Math.max(0,turn.completedAtMs-turn.startedAtMs);return undefined}
function syncWorkedForDivider(turnId,durationMs){const turn=state.turns.get(turnId),divider=state.dividers.get(turnId);if(!turn||!divider)return;if(Number.isFinite(durationMs))turn.dataset.durationMs=String(durationMs);const hasActivity=Boolean(turn.querySelector('[data-agent-activity-group]')),hasFinal=Boolean(turn.querySelector('[data-local-conversation-final-assistant]'));divider.hidden=!(hasActivity&&hasFinal);const duration=formatWorkedDuration(Number(turn.dataset.durationMs));divider.querySelector('span').replaceChildren(duration?ui`Worked for ${duration}`:'Worked')}
const pendingCompactions=new Set();
async function requestCompaction(){
  const threadId=state.active?.id;
  if(!threadId)return toast(t('Open a conversation first'));
  if(foreignThread(state.active))return toast(t('Open the conversation in its working account to compact context.'));
  if(pendingCompactions.has(threadId)||$('#conversation').querySelector('.context-compaction[data-status="inProgress"]'))
    return toast(t('Context compaction already requested.'));
  pendingCompactions.add(threadId);
  toast(t('Context compaction requested'));
  try{await rpc('thread/compact/start',{threadId})}
  catch(error){if(state.active?.id===threadId)toast(ui`Unable to compact context ${error.message}`)}
  finally{pendingCompactions.delete(threadId)}
}
const compactions=compactionUsage((row,before,after)=>{
  const stats=document.createElement('span');
  stats.className='compaction-usage';
  stats.append(ui` ${uiValue(before,before.toLocaleString())} → ${uiValue(after,after.toLocaleString())} tokens`);
  row.append(stats);
});
const compactionLabels={
  inProgress:'Compacting context…',
  completed:'Context compacted',
  failed:'Context compaction failed',
  interrupted:'Context compaction interrupted',
  unknown:'Checking compaction status…'
};
function setCompactionStatus(row,status,live){
  if(row.dataset.status===status)return;
  row.dataset.status=status;
  row.textContent=t(compactionLabels[status]);
  if(status!=='inProgress')compactions.finish(row,status);
  if(live){toast(row.querySelector('.compaction-usage')?uiList([t(compactionLabels[status]),row.lastChild.cloneNode(true)]):row.textContent);scrollBottom()}
}
function renderCompaction(item,turnId,root,live,ordinal){
  if(!turnId)return;
  root.querySelector('#emptyState')?.remove();
  const stream=ensureTurnTimeline(turnId,root).querySelector('.turn-event-stream');
  const rows=Array.from(stream.querySelectorAll('.context-compaction'));
  const status=['inProgress','failed','interrupted'].includes(item.status)?item.status:'completed';
  // Rollout snapshots use positional IDs. The app-server uses its own item IDs.
  let row=rows.find(el=>el.dataset.compactionId===item.id);
  if(!row&&ordinal!=null)row=rows[ordinal];
  if(!row&&!item.id)row=rows.at(-1);
  if(!row&&status!=='inProgress'&&['inProgress','unknown'].includes(rows.at(-1)?.dataset.status))row=rows.at(-1);
  if(!row){
    row=document.createElement('div');
    row.className='context-compaction';
    row.setAttribute('role','status');
    stream.append(row);
  }
  if(item.id&&(live||!row.dataset.compactionId))row.dataset.compactionId=item.id;
  if(['completed','failed','interrupted'].includes(row.dataset.status))return;
  if(live&&status==='inProgress')compactions.start(row,state.active?.id,turnId,state.tokenUsage.get(state.active?.id));
  setCompactionStatus(row,status,live);
}
function finishCompactions(turn,live){
  if(!turn?.id||turn.status==='inProgress')return;
  const status=turn.status==='completed'?'completed':turn.status==='failed'?'failed':'interrupted';
  for(const row of state.turns.get(turn.id)?.querySelectorAll('.context-compaction')||[]){
    if(['inProgress','unknown'].includes(row.dataset.status))setCompactionStatus(row,status,live);
  }
}
function renderTurn(turn,root=$('#conversation'),live=false){
  // A snapshot may contain thousands of tool calls. Index existing rows
  // once, then settle each affected group and the review once per turn.
  const batch={rows:new Map(),groups:new Set(),review:false,large:turn.items?.length>64};
  for(const row of state.turns.get(turn.id)?.querySelectorAll('.activity-item')||[])
    batch.rows.set(row.dataset.itemId,row);
  let ordinal=0,userIndex=0;
  for(const item of turn.items||[]){
    if(item.type==='userMessage'){
      const index=/^host-user-/.test(item.id)?Number(item.id.split('-').at(-1))-1:userIndex++;
      if(index>0){
        const existing=state.turns.get(turn.id)?.querySelectorAll('[data-steering]')[index-1];
        if(existing&&!existing.dataset.optimisticUser&&existing.messageText===textFromInput(item.content))state.items.set(item.id,existing);
        upsertItem({...item,steering:true},turn.id,root,false,batch);
        continue;
      }
    }
    if(item.type==='contextCompaction'){
      const status=item.status||(['failed','interrupted'].includes(turn.status)?turn.status:'completed');
      renderCompaction({...item,status},turn.id,root,false,ordinal++);
    }else if(item.type==='plan')upsertItem({...item,status:item.status||turn.status},turn.id,root,false,batch);
    else if(item.type==='agentMessage'&&turn.cageFileOwner){
      upsertItem({...item,cageFileOwner:turn.cageFileOwner,cwd:turn.cageFileCwd||item.cwd},turn.id,root,false,batch);
    }else upsertItem(item,turn.id,root,false,batch);
  }
  for(const group of batch.groups)if(group.isConnected)updateActivitySummary(group,false);
  if(batch.review){syncTurnReviewFromItems(turn.id);renderChanges()}
  finishCompactions(turn,live);
  syncWorkedForDivider(turn.id,turnDurationMs(turn));
}

function textFromInput(content=[]){return content.filter(x=>x.type==='text').map(x=>x.text).join('\n')}
function claimOptimisticUser(item,root,turnId){
  if(String(item.id).startsWith('local-')||isSupervisorMessage(item))return null;
  const text=textFromInput(item.content);
  // The rollout can be polled before the native notification arrives. Match
  // each such placeholder once, even when the same words are sent twice.
  const timeline=state.turns.get(turnId);
  if(!String(item.id).startsWith('host-user-')){
    const rollout=[...(timeline?.querySelectorAll('[data-rollout-user]')||[])].find(node=>node.messageText===text);
    if(rollout){
      delete rollout.dataset.rolloutUser;
      state.items.set(item.id,rollout);
      return rollout;
    }
  }
  const candidates=[...root.querySelectorAll('.user-turn[data-optimistic-user="true"]')];
  const el=candidates.find(node=>node.messageText===text&&(!node.dataset.steering||timeline?.contains(node)));
  if(!el)return null;
  for(const [id,node] of state.items)if(node===el)state.items.delete(id);
  delete el.dataset.optimisticUser;
  state.items.set(item.id,el);
  return el;
}
function agentMessageIdFamily(id){const value=String(id||'');return /^item[-_]/.test(value)?'app':/^(?:msg_|host-message-)/.test(value)?'rollout':''}
function isCommentary(item){
  return Boolean(item.phase==='commentary'||item.phase==='partial_answer'||item.questions?.length);
}
function claimEquivalentAgentMessage(item,turnId){
  const family=agentMessageIdFamily(item.id);
  if(!family)return null;
  const text=agentMessageText(item,''),commentary=isCommentary(item);
  for(const [id,node] of state.items){
    if(agentMessageIdFamily(id)===family||node.closest('[data-turn-id]')?.dataset.turnId!==turnId)continue;
    const existingCommentary=node.dataset.localConversationCommentary!==undefined;
    const preamble=node.dataset.beforeSpawn&&!item.phase;
    if((existingCommentary===commentary||preamble)&&node.querySelector('.message-text')?.dataset.raw===text){
      state.items.set(item.id,node);
      return node;
    }
  }
  return null;
}
function placeAgentMessage(el,item,timeline){
  if(item.phase==='final_answer')el.dataset.explicitFinal='true';
  const commentary=isCommentary(item)||el.dataset.beforeSteer==='true'||
    (el.dataset.beforeSpawn==='true'&&!el.dataset.explicitFinal);
  const slot=timeline.querySelector(commentary?'.turn-event-stream':'.turn-final-slot');
  el.className=commentary?'assistant-response assistant-commentary':'assistant-response';
  el.toggleAttribute('data-local-conversation-final-assistant',!commentary);
  el.toggleAttribute('data-local-conversation-commentary',commentary);
  if(el.parentElement!==slot)slot.append(el);
}
function fileOwner(item){
  const owner=item.cageFileOwner||state.active?.cageOwner;
  return sharedMode&&accounts.profiles.some(p=>p.shared&&p.id===owner)?owner:undefined;
}
function workstationFileUrl(url,endpoint){
  return url.origin===location.origin&&(url.pathname===accountPath(endpoint)||
    (sharedMode&&accounts.profiles.some(p=>p.shared&&url.pathname===accountPath(endpoint,p.id))));
}
function imageCwd(item={}){return item.cwd||state.active?.cwd||state.config.defaultCwd||'.'}
function sideTaskStatus(item,threadId){
  const status=item.agentsStates?.[threadId]?.status;
  if(status)return status;
  if(item.type==='subAgentActivity')return ['completed','interrupted'].includes(item.kind)?item.kind:'running';
  if(item.status==='failed')return 'errored';
  // A successful spawn or message delivery says nothing about the result.
  if(['spawnAgent','sendInput','resumeAgent'].includes(item.tool))return 'running';
  return item.status==='completed'?'completed':'running';
}
function updateSideTasks(item){
  if(!foreignThread(state.active))turnNotices.activity(state.active?.id,item);
  const ids=item.type==='subAgentActivity'?[item.agentThreadId]:item.receiverThreadIds||[];
  for(const threadId of ids){
    if(!threadId||threadId===state.active?.id)continue;
    const previous=state.sideTasks.get(threadId);
    const status=sideTaskStatus(item,threadId);
    if(previous){
      if(item.startedAtMs!=null&&item.startedAtMs<previous.eventTime)continue;
      if(['completed','interrupted','errored'].includes(previous.status)&&
         status==='running'&&(item.kind==='started'||item.tool==='spawnAgent'))continue;
    }
    state.sideTasks.set(threadId,{threadId,status,eventTime:item.startedAtMs??previous?.eventTime,
      agentPath:item.agentPath||previous?.agentPath||'',prompt:item.prompt||previous?.prompt||'',
      model:item.model||previous?.model||'',reasoningEffort:item.reasoningEffort||previous?.reasoningEffort||'',
      message:item.agentsStates?.[threadId]?.message||previous?.message||''});
  }
  renderSideTasks();
}
function renderSideTasks(){
  const list=$('#sideTaskList');
  if(!list)return;
  list.replaceChildren();
  for(const task of state.sideTasks.values()){
    const name=task.agentPath||task.model;
    const button=createControl('button',{className:'side-task-card'});
    button.dataset.threadId=task.threadId;
    button.innerHTML=`${codexIcon('messageSquare')}<span class="side-task-copy"><strong></strong><small></small></span><span class="side-task-status"></span>`;
    button.querySelector('strong').append(name?uiValue(name):'Side task');
    button.querySelector('small').append(uiList([task.model,task.reasoningEffort,task.message||task.prompt||task.threadId]));
    const badge=button.querySelector('.side-task-status');
    badge.className+=' '+task.status;
    badge.textContent=task.status;
    button.onclick=async()=>{
      button.disabled=true;
      button.setAttribute('aria-busy','true');
      await openThread(task.threadId,{id:task.threadId,name:name||'Side task',preview:task.prompt||task.message||'',
        cwd:state.active?.cwd||state.config.defaultCwd,source:'local',sideTask:true});
      if(button.isConnected){button.disabled=false;button.removeAttribute('aria-busy')}
    };
    list.append(button);
  }
  const count=state.sideTasks.size;
  if(!count)list.innerHTML='<div class="side-task-empty">Side tasks started by this chat will appear here.</div>';
  $('#summarySideTasks')?.replaceChildren(count?uiValue(count):'No side tasks',count?(count===1?' side task':' side tasks'):'');
}
function upsertItem(item,turnId,root=$('#conversation'),live=true,batch=null){
  if(item.type==='reasoning'){
    const previous=state.activityItems.get(turnId)?.get(String(item.id));
    item={...item,
      summary:joinActivityText(item.summary).trim()?item.summary:previous?.summary,
      content:joinActivityText(item.content).trim()?item.content:previous?.content,
    };
    if(!summarizeActivity(item).active&&!activityOutput(item)){
      const group=(batch?batch.rows.get(String(item.id)):state.turns.get(turnId)?.querySelector(`[data-item-id="${CSS.escape(String(item.id))}"]`))?.closest('[data-agent-activity-group]');
      group?.remove();
      state.activityItems.get(turnId)?.delete(String(item.id));
      syncWorkedForDivider(turnId);
      return;
    }
  }
  root.querySelector('#emptyState')?.remove();
  if((item.type==='subAgentActivity'&&item.kind==='started'||item.type==='collabAgentToolCall'&&item.tool==='spawnAgent')&&
     !state.activityItems.get(turnId)?.has(String(item.id))){
    // Older providers can omit the phase on a progress message. A subsequent
    // spawn puts that preamble in the event stream, ahead of the activity.
    const timeline=state.turns.get(turnId);
    for(const message of timeline?.querySelectorAll('.turn-final-slot > :not([data-explicit-final])')||[]){
      message.dataset.beforeSpawn='true';
      placeAgentMessage(message,{},timeline);
    }
  }
  let el=state.items.get(item.id);if(!el&&item.type==='userMessage')el=claimOptimisticUser(item,root,turnId);if(!el&&item.type==='agentMessage')el=claimEquivalentAgentMessage(item,turnId);if(!el){
    if(item.type==='userMessage'){el=document.createElement('article');el.className='turn user-turn';if(String(item.id).startsWith('local-'))el.dataset.optimisticUser='true';el.innerHTML=`<div class="user-bubble"><div class="user-message"></div><div class="user-message-footer"><div class="user-message-records"></div><div class="user-message-actions" data-i18n-ui>${buttonHtml({class:'user-edit'},'Edit')}${buttonHtml({class:'user-fork'},'Fork')}</div></div></div>`;const timeline=state.turns.get(turnId);
      const stream=timeline?.querySelector('.turn-event-stream');
      const final=timeline?.querySelector('.turn-final-slot');
      if(timeline?.isConnected&&(item.steering||stream.childElementCount||final.childElementCount||root.querySelector('[data-prompt-turn="'+CSS.escape(turnId)+'"]'))){
        // A message without a phase can already be streaming in the final slot.
        for(const response of [...final.children]){
          response.dataset.beforeSteer='true';
          placeAgentMessage(response,{},timeline);
        }
        el.dataset.steering='true';
        stream.append(el);
        syncWorkedForDivider(turnId);
      }else if(timeline?.isConnected)root.insertBefore(el,timeline);
      else root.append(el)}
    else if(item.type==='agentMessage'){const timeline=ensureTurnTimeline(turnId,root);el=document.createElement('div');el.innerHTML='<div class="message-text"></div>';placeAgentMessage(el,item,timeline)}
    else if(item.type==='imageGeneration'){const timeline=ensureTurnTimeline(turnId,root);el=document.createElement('div');el.className='assistant-generated-image';timeline.querySelector('.turn-event-stream').append(el)}
    else if(['commandExecution','fileChange','mcpToolCall','dynamicToolCall','collabAgentToolCall','subAgentActivity','executionNotice','webSearch','reasoning','plan','imageView'].includes(item.type)){const id=activityItemId(item);el=ensureActivity(turnId,root,id,item.type==='imageView'||item.type==='reasoning',batch);addActivity(item,el,id,batch)}
    else return;
    if(item.type==='userMessage'||item.type==='agentMessage'||item.type==='imageGeneration')state.items.set(item.id,el);
  }
  if(item.type==='userMessage'){
    if(String(item.id).startsWith('host-user-')){
      if(!el.dataset.nativeUser)el.dataset.rolloutUser='true';
    }else if(!String(item.id).startsWith('local-')){
      el.dataset.nativeUser='true';delete el.dataset.rolloutUser;
    }
    if(!el.dataset.steering)el.dataset.promptTurn=turnId;
    if(isSupervisorMessage(item))markSupervisor(el);
    renderUserContent(el,item);
    if(!String(item.id).startsWith('local-')){
      for(const card of root.querySelectorAll('.async-question .cage-questions')){
        if(card.compareDocumentPosition(el)&Node.DOCUMENT_POSITION_FOLLOWING)card.parentElement.closeQuestion();
      }
    }
    if(item.sharedHistory){
      el.querySelector('.user-message-actions')?.remove();
      renderSharedAttachments(el,item);
    }else attachUserMessageActions(el,item,turnId);
    // Only a confirmed initial prompt can have per-turn contributions.
    // Transcripts prefix the source turn ID. Native IDs are opaque.
    if(turnId&&!el.dataset.optimisticUser&&!el.dataset.steering&&!item.steering)
      el.dataset.pluginTurn=item.sharedHistory?String(turnId).replace(/^shared-/,''):turnId;
    else delete el.dataset.pluginTurn;
    plugins.userMessage(el);
  }
  if(item.type==='agentMessage'){const timeline=ensureTurnTimeline(turnId,root),body=el.querySelector('.message-text'),text=agentMessageText(item,body.dataset.raw??''),cwd=imageCwd(item),owner=fileOwner(item);placeAgentMessage(el,item,timeline);body.dataset.raw=text;body.innerHTML=renderAssistantMarkdown(text,{cwd,owner})+renderItemImages(item,{cwd,owner,className:'message-image-grid structured-message-images',excludeText:text});deliveryLinks(body,turnId,{workstationFileUrl,t,toast,fileAccessMessage});renderAsyncQuestions(el,item);syncWorkedForDivider(turnId)}
  if(item.type==='imageGeneration'){const html=renderItemImages(item,{cwd:imageCwd(item),className:'generated-image-grid'});el.innerHTML=html||`<div class="generated-image-pending ${item.status==='inProgress'?'loading-shimmer':''}">${item.status==='failed'?'Image generation failed':'Generating image'}</div>`}
  if(!item.sharedHistory&&item.type==='fileChange'){for(const ch of item.changes||[]){const path=ch.path||ch.filePath||'Changed file';state.changes.set(path,ch)}if(batch)batch.review=true;else{syncTurnReviewFromItems(turnId);renderChanges()}}
  if(!item.sharedHistory&&(item.type==='collabAgentToolCall'||item.type==='subAgentActivity'))updateSideTasks(item)
  if(live)scrollBottom();
}
function activityGroupExpansionKey(activity){const threadId=state.active?.id,turnId=activity.closest('[data-turn-id]')?.dataset.turnId,anchor=activity.dataset.activityGroupAnchor;return threadId&&turnId&&anchor?`codex-webui-activity-group:${threadId}:${turnId}:${anchor}`:null}
function savedActivityGroupExpansion(activity){const key=activityGroupExpansionKey(activity),saved=key&&preferences.getItem(key);return saved==='open'?true:saved==='closed'?false:null}
function setActivityGroupOpen(activity,open,persist=false){const button=activity.querySelector('.activity-summary'),items=activity.querySelector('.activity-items');button.classList.toggle('open',open);items.classList.toggle('open',open);if(persist&&!activity.classList.contains('single')){const key=activityGroupExpansionKey(activity);if(key)preferences.setItem(key,open?'open':'closed')}}
function ensureActivity(turnId,root,itemId,standalone=false,batch){const turn=ensureTurnTimeline(turnId,root),stream=turn.querySelector('.turn-event-stream'),existing=batch?batch.rows.get(itemId)?.closest('[data-agent-activity-group]'):itemId?turn.querySelector(`[data-item-id="${CSS.escape(String(itemId))}"]`)?.closest('[data-agent-activity-group]'):null;if(existing?.isConnected)return existing;let activity=standalone?null:state.activities.get(turnId);if(!activity?.isConnected||activity.parentElement!==stream||stream.lastElementChild!==activity||activity.dataset.standalone==='true'){activity=document.createElement('div');activity.className='activity-group active';activity.dataset.agentActivityGroup='';activity.dataset.activityGroupAnchor=String(itemId||'activity');if(standalone)activity.dataset.standalone='true';activity.innerHTML=`${buttonHtml({class:'activity-summary open'},`<span class="activity-summary-icon" aria-hidden="true"></span><span class="activity-summary-copy loading-shimmer">Working</span>${icons.chevron}`)}<div class="activity-items open"></div>`;activity.querySelector('.activity-summary').onclick=()=>setActivityGroupOpen(activity,!activity.querySelector('.activity-summary').classList.contains('open'),true);stream.append(activity);state.activities.set(turnId,activity)}if(!state.activityItems.has(turnId))state.activityItems.set(turnId,new Map);return activity}
function joinActivityText(value){if(typeof value==='string')return value;if(Array.isArray(value))return value.filter(part=>typeof part==='string').join('\n');return''}
function activityOutput(item){if(item.type==='mcpToolCall'&&item.progress)return item.progress;if(item.type==='plan')return item.text||'';if(item.type==='reasoning')return joinActivityText(item.summary).trim()||joinActivityText(item.content).trim();const output=item.aggregatedOutput??item.output?.aggregatedOutput??item.output;if(typeof output==='string')return output;if(Array.isArray(output))return output.join('\n');return joinActivityText(item.content)||(item.result?JSON.stringify(item.result,null,2):'')}
function commandText(item){return item.command||(item.commandActions||[]).map(action=>action?.command).filter(Boolean).join('\n')||''}
function commandExitCode(item){return item.exitCode??item.output?.exitCode}
function commandFooter(item,data){if(data.active)return{label:'',icon:''};if(item.executionStatus==='interrupted'||item.status==='interrupted'||item.status==='cancelled')return{label:'Stopped',icon:''};const exitCode=commandExitCode(item);if(data.tone==='error')return{label:exitCode==null?'Failed':`Exit code ${exitCode}`,icon:''};return{label:'Success',icon:icons.check}}
function renderCommandShell(out,item,data){if(out.dataset.outputKind!=='command'){out.dataset.outputKind='command';out.className='activity-output command-shell-wrap';out.innerHTML='<div class="command-shell"><div class="command-shell-body"><div class="command-shell-command"><span aria-hidden="true">$</span><code></code></div><div class="command-shell-output"><pre></pre></div></div><div class="command-shell-footer"></div></div>'}const output=activityOutput(item),pre=out.querySelector('.command-shell-output pre'),footer=commandFooter(item,data);out.querySelector('.command-shell-command code').textContent=commandText(item);pre.textContent=output||(data.active?'':'No output');pre.classList.toggle('empty',!output);out.querySelector('.command-shell-footer').innerHTML=`${footer.icon}<span>${footer.label}</span>`}
function inlineFileChangeDiff(change){const raw=unifiedDiffFromFileChanges([change]),review=parseUnifiedDiff(raw);if(!review.hasChanges){const diff=change.diff||change.unified_diff||'';return diff?`<pre>${escapeHtml(diff)}</pre>`:''}return `<div class="file-change-inline-diff">${review.files.flatMap(file=>file.hunks.map(hunk=>`<div class="file-change-inline-hunk"><div class="review-hunk-head">${escapeHtml(hunk.header)}</div><div class="review-lines">${hunk.lines.map(reviewLineHtml).join('')}</div></div>`)).join('')}</div>`}
function renderFileChangeOutput(out,item,data){out.dataset.outputKind='file-change';out.className='activity-output file-change-output';const changes=item.changes||[],legacy=activityOutput(item);if(!changes.length){out.innerHTML=`<div class="file-change-progress ${data.active?'loading-shimmer':''}">${escapeHtml(legacy||(data.active?'Waiting for patch details…':'No patch details'))}</div>`;return}out.innerHTML=changes.map(change=>{const path=change.path||change.filePath||'Changed file',kind=typeof change.kind==='string'?change.kind:change.kind?.type||'update';return `<section class="file-change-output-item"><div class="file-change-output-head">${codexIcon('fileDiff')}<span>${escapeHtml(shortPath(path))}</span><small>${escapeHtml(kind)}</small></div>${inlineFileChangeDiff(change)}</section>`}).join('')}
function isExplorationActivity(item,data=summarizeActivity(item)){return item.type==='commandExecution'&&['read','search','list'].includes(data.category)}
function renderActivityOutput(out,item,data){if(item.type==='imageView'){out.dataset.outputKind='image';out.className='activity-output activity-image-output';out.innerHTML=renderItemImages(item,{cwd:imageCwd(item),className:'activity-image-grid'})||'<div class="message-image-unavailable" data-i18n-ui>Image unavailable</div>';return}if(item.type==='commandExecution'&&(data.category==='command'||item.sharedHistory)){renderCommandShell(out,item,data);return}if(item.type==='fileChange'){renderFileChangeOutput(out,item,data);return}if(item.type==='reasoning'){const text=activityOutput(item);out.dataset.outputKind='reasoning';out.className='activity-output reasoning-output message-text';out.innerHTML=text?renderAssistantMarkdown(text,{cwd:imageCwd(item)}):'';return}out.dataset.outputKind='plain';out.className='activity-output';out.textContent=isExplorationActivity(item,data)?'':activityOutput(item)||''}
function activityItemExpansionKey(row){const threadId=state.active?.id,turnId=row.closest('[data-turn-id]')?.dataset.turnId,itemId=row.dataset.itemId;return threadId&&turnId&&itemId?`codex-webui-activity-item:${threadId}:${turnId}:${itemId}`:null}
function savedActivityItemExpansion(row){const key=activityItemExpansionKey(row),saved=key&&preferences.getItem(key);return saved==='open'?true:saved==='closed'?false:null}
function setActivityExpanded(row,expanded,persist=false){row.classList.toggle('expanded',expanded);row.setAttribute('aria-expanded',String(expanded));if(persist){const key=activityItemExpansionKey(row);if(key)preferences.setItem(key,expanded?'open':'closed')}}
function motionIcon(name){return `<span class="activity-motion" data-animation="${name}"></span>`}
function mountMotion(row){const holder=row.querySelector('.activity-motion');if(holder)holder.innerHTML=codexIcon('loaderCircle','motion-fallback')}
function activityIconName(item,data=summarizeActivity(item)){if(item.type==='reasoning')return null;if(data.tone==='error')return'triangleAlert';if(item.type==='fileChange')return'fileDiff';if(data.category==='image')return'image';if(data.category==='read')return'file';if(data.category==='search'||item.type==='webSearch')return'search';if(data.category==='list')return'list';if(data.category==='command')return'terminal';return'wrench'}
function stopMotion(row,tone){const animation=state.motion.get(row);animation?.destroy();state.motion.delete(row);const holder=row.querySelector('.activity-motion'),turnId=row.closest('[data-turn-id]')?.dataset.turnId,item=state.activityItems.get(turnId)?.get(row.dataset.itemId),data=item?summarizeActivity(item):{tone};if(!holder)return;const icon=activityIconName(item||{},data);holder.innerHTML=icon?codexIcon(icon):''}
function activityItemId(item){return String(item.id||item.callId||item.requestId||`${item.type}-${Date.now()}`)}
function joinActivityParts(parts){return parts.length<2?parts[0]||'Worked':`${parts.slice(0,-1).join(', ')} and ${parts.at(-1)}`}
function completedActivitySummary(items){const summaries=items.map(item=>({item,data:summarizeActivity(item)})),commands=summaries.filter(({item,data})=>item.type==='commandExecution'&&data.category==='command').length,explored=summaries.some(({data})=>['read','search','list'].includes(data.category)&&data.tone!=='error'),edits=summaries.filter(({item,data})=>item.type==='fileChange'&&data.tone!=='error').reduce((count,{item})=>count+Math.max(1,item.changes?.length||0),0),web=summaries.some(({item,data})=>item.type==='webSearch'&&data.tone!=='error'),images=summaries.some(({data})=>data.category==='image'&&data.tone!=='error'),failed=summaries.some(({data})=>data.tone==='error'),parts=[],add=(leading,following)=>parts.push(parts.length?following:leading);if(edits)add(edits===1?'Edited a file':'Edited files',edits===1?'edited a file':'edited files');if(explored)add('Read files','read files');if(commands)add(commands===1?'Ran a command':'Ran commands',commands===1?'ran a command':'ran commands');if(web)add('Searched the web','searched the web');if(images)add('Viewed images','viewed images');if(!parts.length&&failed)return'Activity failed';return joinActivityParts(parts)}
function completedActivityPrimaryItem(items){const summaries=items.map(item=>({item,data:summarizeActivity(item)})),find=predicate=>summaries.find(predicate)?.item;return find(({item,data})=>item.type==='fileChange'&&data.tone!=='error')||find(({data})=>['read','search','list'].includes(data.category)&&data.tone!=='error')||find(({data})=>data.category==='command'&&data.tone!=='error')||find(({item,data})=>item.type==='webSearch'&&data.tone!=='error')||find(({data})=>data.category==='image'&&data.tone!=='error')||items.find(item=>summarizeActivity(item).tone==='error')||items[0]}
function setActivitySummaryIcon(activity,item){const holder=activity.querySelector('.activity-summary-icon'),icon=item&&activityIconName(item);if(holder){holder.hidden=!icon;holder.innerHTML=icon?codexIcon(icon):''}}
function commandRowSummary(item,data,expanded){if(data.active)return data.label;const interrupted=item.executionStatus==='interrupted'||item.status==='interrupted'||item.status==='cancelled',command=commandText(item);if(expanded)return interrupted?'Stopped command':'Ran command';return`${interrupted?'Stopped':'Ran'}${command?` ${command}`:' command'}`}
function updateCommandRowSummary(row,item,data,expanded=row.classList.contains('expanded')){const summary=row.querySelector('.activity-name');if(summary)summary.textContent=commandRowSummary(item,data,expanded)}
function updateActivitySummary(activity,divider=true){const turn=activity.closest('[data-turn-id]'),turnId=turn?.dataset.turnId,allItems=state.activityItems.get(turnId),rows=[...activity.querySelectorAll('.activity-item')],items=rows.map(row=>allItems?.get(row.dataset.itemId)).filter(Boolean),summary=activity.querySelector('.activity-summary-copy');if(!turn||!summary)return;activity.classList.toggle('single',items.length===1);const activeItem=items.findLast?.(item=>summarizeActivity(item).active)||[...items].reverse().find(item=>summarizeActivity(item).active),savedOpen=savedActivityGroupExpansion(activity);if(activeItem){const data=summarizeActivity(activeItem);setActivitySummaryIcon(activity,activeItem);summary.textContent=data.label;summary.classList.add('loading-shimmer');activity.classList.add('active');setActivityGroupOpen(activity,items.length===1||(savedOpen??true))}else{setActivitySummaryIcon(activity,completedActivityPrimaryItem(items));summary.textContent=completedActivitySummary(items);summary.classList.remove('loading-shimmer');activity.classList.remove('active');setActivityGroupOpen(activity,items.length===1||(savedOpen??false))}if(divider)syncWorkedForDivider(turnId)}
function addActivity(item,activity,id=activityItemId(item),batch){const data=summarizeActivity(item),turn=activity.closest('[data-turn-id]'),turnId=turn.dataset.turnId,items=state.activityItems.get(turnId)||new Map,box=activity.querySelector('.activity-items');items.set(id,item);state.activityItems.set(turnId,items);let row=batch?batch.rows.get(id):box.querySelector(`[data-item-id="${CSS.escape(id)}"]`);if(!row?.isConnected){row=document.createElement('div');batch?.rows.set(id,row);row.className='activity-item entering';row.dataset.itemId=id;box.append(row);const out=document.createElement('div');out.className='activity-output';box.append(out)}const imageView=item.type==='imageView',reasoning=item.type==='reasoning',command=item.type==='commandExecution'&&data.category==='command',fileChange=item.type==='fileChange',wasActive=row.dataset.activityWasActive==='true',savedExpanded=savedActivityItemExpansion(row),existingExpanded=row.dataset.expansionInitialized?row.classList.contains('expanded'):imageView,expanded=reasoning?(data.active?true:wasActive?false:(savedExpanded??existingExpanded)):(savedExpanded??existingExpanded);row.dataset.expansionInitialized='true';row.dataset.activityWasActive=String(data.active);row.className=`activity-item ${command?'command-activity ':''}${reasoning?'reasoning-activity ':''}${imageView?'image-activity ':''}${fileChange?'file-change-activity ':''}${data.active?'active':'settled'} ${data.tone}`;if(command){state.motion.get(row)?.destroy();state.motion.delete(row);row.innerHTML=`<span class="activity-command-icon">${icons.terminal}</span><div class="activity-copy"><div class="activity-name ${data.active?'loading-shimmer':''}">${escapeHtml(commandRowSummary(item,data,expanded))}</div></div><span class="activity-command-chevron">${icons.chevron}</span>`}else if(reasoning){state.motion.get(row)?.destroy();state.motion.delete(row);row.innerHTML=`<div class="activity-copy"><div class="activity-name ${data.active?'loading-shimmer':''}">${escapeHtml(data.label)}</div></div><span class="activity-reasoning-chevron">${icons.chevron}</span>`}else{const detail=shortPath(data.detail||'');row.innerHTML=`${motionIcon(data.animation)}<div class="activity-copy"><div class="activity-name ${data.active?'loading-shimmer':''}"><span class="activity-label">${escapeHtml(data.label)}</span>${detail?` <span class="activity-detail">${escapeHtml(detail)}</span>`:''}</div></div><span class="activity-result">${fileChange?icons.chevron:''}</span>`}const out=row.nextElementSibling;
  // Leave collapsed shells and diffs as placeholders on dense history pages.
  // Live updates and previously expanded rows must always show fresh output.
  let deferred=batch?.large&&!data.active&&!expanded&&(command||fileChange||item.sharedHistory&&isExplorationActivity(item,data));
  if(deferred){
    out.replaceChildren();
    out.className='activity-output';
    delete out.dataset.outputKind;
  }else renderActivityOutput(out,item,data);
  const reasoningOutput=reasoning&&!!activityOutput(item),expandable=imageView||command||fileChange||(item.sharedHistory&&isExplorationActivity(item,data))||(reasoning&&!data.active&&reasoningOutput)||(!reasoning&&!isExplorationActivity(item,data)&&!!activityOutput(item));
  if(item.type==='plan'&&item.text){
    if(!data.active&&!item.sharedHistory&&!foreignThread(state.active)&&item.status==='completed'){
      out.querySelector('.prepare-plan')?.remove();
      const button=createControl('button',{className:'summary-row prepare-plan',textContent:'批准计划并在新会话准备草稿'});
      button.onclick=async()=>{
        const origin=state.active;
        if(!origin||button.disabled||!confirm('批准此计划并在新会话准备执行草稿？不会自动发送。'))return;
        button.disabled=true;
        try{
          saveDraft();
          const {thread,prompt}=await preparePlan(rpc,{cwd:origin.cwd,model:state.selectedModel,...permissionThreadPolicy(accountPermission())},item.text);
          drafts.write(threadDraftKey(thread),{text:prompt});
          if(state.active?.id!==origin.id||foreignThread(state.active))return toast('已在新会话准备草稿');
          await openThread(thread.id,thread);
          if(state.active?.id===thread.id)setPlanMode(false);
        }catch(error){toast(error.message)}
        finally{button.disabled=false}
      };
      out.append(button);
    }
  }
  const liveReasoning=reasoning&&data.active&&reasoningOutput;
  setButtonAction(row,expandable&&!liveReasoning?()=>{
    const next=!row.classList.contains('expanded');
    if(next&&deferred){renderActivityOutput(out,item,data);deferred=false}
    setActivityExpanded(row,next,true);
    if(command)updateCommandRowSummary(row,item,data,next);
  }:null);
  if(expandable&&!liveReasoning)setActivityExpanded(row,item.type==='plan'&&data.active&&!wasActive&&savedExpanded===null?true:expanded);
  else row.classList.toggle('expanded',Boolean(liveReasoning));
  if(!command&&!reasoning){if(data.active)mountMotion(row,data.animation);else stopMotion(row,data.tone)}
  if(batch)batch.groups.add(activity);
  else updateActivitySummary(activity);
}
function diffForTurn(turnId){return state.turnDiffs.get(turnId)||null}
function recordTurnReview(turnId,raw,source='fileChange'){if(!turnId||!raw)return null;const existing=state.turnDiffs.get(turnId);if(source!=='native'&&existing?.source==='native')return existing;const review=parseUnifiedDiff(raw);if(!review.hasChanges)return null;review.turnId=turnId;review.raw=raw;review.source=source;state.turnDiffs.set(turnId,review);state.activeReview=review;$('#reviewTab').hidden=false;renderChanges();return review}
function syncTurnReviewFromItems(turnId){const items=state.activityItems.get(turnId),changes=items?[...items.values()].flatMap(item=>item?.type==='fileChange'&&Array.isArray(item.changes)?item.changes:[]):[],raw=unifiedDiffFromFileChanges(changes);if(raw)recordTurnReview(turnId,raw)}
function saveReviewPreferences(){preferences.setItem('codex-webui-review-preferences',JSON.stringify(reviewPreferences))}
function reviewLineHtml(line){if(!line)return '<div class="review-line empty"><span class="review-sign"></span><code></code></div>';return `<div class="review-line ${line.type}"><span class="review-sign">${line.type==='add'?'+':line.type==='delete'?'−':' '}</span><code>${escapeHtml(line.text)}</code></div>`}
function reviewHunkHtml(hunk){if(reviewPreferences.mode==='split'){return `<div class="review-split-lines">${splitDiffHunk(hunk).map(row=>`<div class="review-split-row"><div class="review-side old">${reviewLineHtml(row.left)}</div><div class="review-side new">${reviewLineHtml(row.right)}</div></div>`).join('')}</div>`}return `<div class="review-lines">${hunk.lines.map(reviewLineHtml).join('')}</div>`}
function syncReviewControls(review){
  const has=!!review?.hasChanges;
  for(const id of ['reviewMode','reviewWrap','reviewExpand'])$('#'+id).disabled=!has;
  const patch=$('#reviewPatch');
  patch.disabled=!has||!state.active?.id||!review?.turnId;
  setIconLabel($('#reviewMode'),reviewPreferences.mode==='unified'?'Switch to split diff':'Switch to unified diff');
  setIconLabel($('#reviewWrap'),reviewPreferences.wrap?'Disable word wrap':'Enable word wrap');
  setIconLabel($('#reviewExpand'),reviewPreferences.expanded?'Collapse all diffs':'Expand all diffs');
  setIconLabel(patch,reviewPatchState==='undo'?'Undo changes':'Reapply changes');
  patch.innerHTML=codexIcon(reviewPatchState==='undo'?'undo':'redo');
}
function showChangeCount(count){
  $('#changeSummary').replaceChildren(count?uiValue(count):'No changes yet',count?(count===1?' changed file':' changed files'):'');
}
function renderChanges(){const list=$('#changeList'),review=state.activeReview||[...state.turnDiffs.values()].at(-1)||null,reviewVisible=document.body.classList.contains('side-panel-open')&&!$('#reviewPanelContent').hidden;document.body.classList.toggle('review-split-open',reviewVisible&&reviewPreferences.mode==='split'&&!!review?.hasChanges&&innerWidth>1200);list.dataset.mode=reviewPreferences.mode;list.classList.toggle('wrap',reviewPreferences.wrap);if(review?.hasChanges){$('#changeCount').textContent=review.fileCount;showChangeCount(review.fileCount);$('#reviewStats').innerHTML=`<span class="plus">+${review.linesAdded}</span><span class="minus">−${review.linesDeleted}</span>`;list.innerHTML='';for(const file of review.files){const section=document.createElement('section');section.className='review-file';section.dataset.path=file.path;section.innerHTML=`${buttonHtml({class:'review-file-head','aria-expanded':reviewPreferences.expanded},`${codexIcon('chevronDown','review-chevron')}<span class="review-file-name">${escapeHtml(shortPath(file.path))}</span><span class="review-file-stats"><span class="plus">+${file.linesAdded}</span><span class="minus">−${file.linesDeleted}</span></span>`)}<div class="review-hunks"${reviewPreferences.expanded?'':' hidden'}></div>`;const body=section.querySelector('.review-hunks');for(const hunk of file.hunks){const h=document.createElement('div');h.className='review-hunk';h.innerHTML=`<div class="review-hunk-head">${escapeHtml(hunk.header)}</div>${reviewHunkHtml(hunk)}`;body.append(h)}section.querySelector('.review-file-head').onclick=e=>{const open=e.currentTarget.getAttribute('aria-expanded')==='true';e.currentTarget.setAttribute('aria-expanded',String(!open));body.hidden=open};list.append(section)}syncReviewControls(review);return}$('#reviewStats').textContent='';$('#changeCount').textContent=state.changes.size;showChangeCount(state.changes.size);list.innerHTML='';for(const [path,ch] of state.changes){const el=document.createElement('div');el.className='change-item';el.innerHTML=`<div class="change-path">${icons.file}<span>${escapeHtml(shortPath(path))}</span></div><div class="change-stats"><span class="plus">+${ch.additions||0}</span> <span class="minus">−${ch.deletions||0}</span></div>`;list.append(el)}if(!state.changes.size)list.innerHTML='<div class="panel-empty">Changes made by Codex will appear here.</div>';syncReviewControls(null)}
async function applyActiveReviewPatch(){const review=state.activeReview;if(!review?.turnId||!state.active?.id)return;const action=reviewPatchState,button=$('#reviewPatch');button.disabled=true;button.innerHTML=codexIcon('loaderCircle','review-loading');try{const response=await apiFetch('/api/review/patch',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({threadId:state.active.id,turnId:review.turnId,action})}),result=await response.json();if(!response.ok)throw new Error(result.error||'Review patch failed');reviewPatchState=action==='undo'?'reapply':'undo';toast(action==='undo'?'Changes reverted':'Changes reapplied')}catch(error){toast(error.message)}finally{syncReviewControls(review)}}
function applyTerminalInteraction(p){const itemId=String(p.itemId),current=state.activityItems.get(p.turnId)?.get(itemId);if(current?.type!=='commandExecution')return;let buffer=current.terminalInputBuffer||'',commands=[];for(const char of String(p.stdin||'')){if(char==='\r'||char==='\n'){const command=buffer.trim();if(command)commands.push(command);buffer='';continue}if(char==='\u0003'){buffer='';continue}if(char==='\b'||char==='\u007f'){buffer=buffer.slice(0,-1);continue}buffer+=char}const actions=[...(current.commandActions||[]),...commands.map(command=>({type:'unknown',command}))];upsertItem({...current,status:'inProgress',terminalInputBuffer:buffer,commandActions:actions},p.turnId)}

function updateCatalog(detail){
  if(!$('#settingsDialog').open)return;
  const page=$('[data-settings-page].active')?.dataset.settingsPage;
  if(!['apps-settings','plugins-settings'].includes(page))return;
  $('#settingsPlaceholderRows .extension-list')?.dispatchEvent(new CustomEvent('catalog-update',{detail}));
}
function onNotification(method,p){
  if(p?.threadId&&/^(turn|item|thread)\//.test(method))pendingReads.invalidate(p.threadId);
  if(opening&&p?.threadId&&p.threadId===state.active?.id&&!foreignThread(state.active)&&
     (method==='turn/completed'||method==='turn/started'))opening.writes++;
  if(method==='host/cagePlugins/reviewed')return maybeNotifyTaskCompleted(p);
  if(method==='host/cagePlugins/changed'){void plugins.refresh(true);return}
  if(['thread/queue/changed','host/voice','host/files','host/migration','remoteControl/status/changed'].includes(method))return liveEvent(method,p);
  if(method==='app/list/updated'){updateCatalog(p);return}
  if(method==='skills/changed')updateCatalog();
  if(method.startsWith('mcpServer/'))return mcpNotification(method,p);
  if(events.notify(method,p))return;
  if(sharedMode&&method==='cage/list/partial')return historyPages.listPartial(p);
  if(method===(sharedMode?'cage/search/partial':'thread/search/partial'))return historyPages.partial(p);
  const warning=notice(method,p);
  if(warning){
    if(rememberWarning(warnings,warning)){
      refreshDiagnostics();
      if(!diagnosticsOnly(method,p))toast(notice(method,p,ui),10000);
    }
    return;
  }
  gitView.observe(method,p||{});
  sessionView.observe(method,p||{});
  if(method==='turn/plan/updated'&&p.threadId&&Array.isArray(p.plan)){
    latestPlans.delete(p.threadId);
    latestPlans.set(p.threadId,p.plan);
    if(latestPlans.size>100)latestPlans.delete(latestPlans.keys().next().value);
    if(p.threadId===state.active?.id&&!$('#summaryPanel').hidden)syncSummaryPanel();
  }
  if(method==='skills/changed'){
    skillLookup=null;
    if(autocompleteState.match?.type==='skill')void searchSkillSuggestions(autocompleteState.match);
  }
  if(method==='turn/completed'||(method==='item/completed'&&p.item?.type==='fileChange'))refreshVisibleFolders();
  // A delayed start cannot reopen a turn whose pause was already confirmed.
  if(method==='turn/started'&&p.threadId&&p.turn?.id&&pausedTurn(p.threadId)==='ready:'+p.turn.id)return;
  if(method==='turn/started'||method==='turn/completed')observePause(p.threadId,{...p.turn,status:method==='turn/started'?'inProgress':p.turn?.status});
  const announce=turnNotices.observe(method,p)&&
    (p.threadId!==state.active?.id||!activeTurnId()||activeTurnId()===p.turn.id);
  if(announce&&!p.cageSupervised&&p.turn.status==='completed')maybeNotifyTaskCompleted(p);
  goals.notify(method,p);
  if(method==='thread/compacted'||(p.item?.type==='contextCompaction'&&['item/started','item/completed'].includes(method))){
    if(!state.active||p.threadId!==state.active.id)return;
    const status=method==='item/started'?'inProgress':p.item?.status||'completed';
    renderCompaction({...p.item,status},p.turnId,$('#conversation'),true);
    return;
  }
  if(method==='host/loginRequired'){
    switcher?.loginRequired();
    toast('账号需要重新登录，请检查消息队列和每日任务。',6500);
    loadAccount();
    return;
  }
  if(method==='host/queue'){renderQueue(p);return;}
  if(announce)noteReply(state.threads.find(t=>t.id===p.threadId)||(!p.threadId||state.active?.id===p.threadId?state.active:null),p.turn);
  if(method==='turn/completed')workingClock.finish(p.threadId||state.active?.id,p.turn?.id);
  if(['turn/completed','turn/started','serverRequest/resolved'].includes(method))refreshAttention();
  if(method==='thread/status/changed'||method==='turn/started'||method==='turn/completed')updateSidebarThreadActivity(method,p);
  if (p.threadId && p.threadId !== state.active?.id) {
    if (method === 'turn/completed') {
      refreshThreadsSoon();
      return;
    }
    if (method.startsWith('item/') || method.startsWith('turn/') || method === 'serverRequest/resolved') return;
  }
  if(p.threadId&&p.threadId===state.active?.id&&!foreignThread(state.active)){
    const update=executionEvent(method,p,state.activityItems.get(p.turnId));
    if(update){
      if(!p.turnId)return toast(uiList([update.label,update.detail,update.output]),9000);
      return upsertItem(update,p.turnId);
    }
    if(method==='item/started'&&['plan','mcpToolCall'].includes(p.item?.type)&&state.activityItems.get(p.turnId)?.has(p.item.id))return;
  }
  if(method==='turn/started'||method==='turn/completed')refreshQueue();
  if(method==='serverRequest/resolved'){
    const request=state.requestCards.get(p.requestId);
    if(request){
      state.requestCards.delete(p.requestId);
      request.card.remove();updateQuestionJump();
      if(request.group)setApprovalWaiting(request.group,request.itemId,false);
    }
    return;
  }
  if(method==='account/updated'||method==='account/login/completed'){
    loadAccount(true);
    if(method==='account/login/completed'&&accounts)switcher.loginResult(p.success);
  }
  else if(method==='account/rateLimits/updated'&&(!p.rateLimits?.limitId||p.rateLimits.limitId==='codex'))scheduleAccountUsageRefresh();
  else if(method==='thread/started'&&!state.threads.some(t=>t.id===p.thread.id)){state.threads.unshift(p.thread);renderThreads()}
  else if(method==='thread/name/updated'){
    for(const thread of [...state.threads,state.active]){
      if(thread?.id===p.threadId&&!foreignThread(thread))thread.name=p.threadName??p.name??null;
    }
    renderThreads();renderHeader();
  }
  else if(method==='turn/started'){resetActiveThreadSync();if(!p.threadId||p.threadId===state.active?.id)setActiveTurnId(p.turn?.id||'',p.turn);scrollBottom();scheduleActiveThreadSync(0)}
  else if(method==='item/started')upsertItem({...p.item,status:'inProgress'},p.turnId);
  else if(method==='item/completed'){const status=['failed','declined','interrupted','cancelled','canceled'].includes(p.item?.status)?p.item.status:'completed';upsertItem({...p.item,status},p.turnId)}
  else if(method==='item/agentMessage/delta'){let el=state.items.get(p.itemId);if(!el){upsertItem({id:p.itemId,type:'agentMessage',text:''},p.turnId);el=state.items.get(p.itemId)}const body=el.querySelector('.message-text');body.dataset.raw=(body.dataset.raw||'')+p.delta;body.innerHTML=renderAssistantMarkdown(body.dataset.raw,{cwd:imageCwd()});scrollBottom()}
  else if(method==='item/reasoning/summaryPartAdded')upsertReasoningDelta(p,null);
  else if(method==='item/reasoning/summaryTextDelta')upsertReasoningDelta(p,'summary');
  else if(method==='item/reasoning/textDelta')upsertReasoningDelta(p,'content');
  else if(method==='item/commandExecution/outputDelta'){const turn=state.turns.get(p.turnId),row=turn?.querySelector(`[data-item-id="${CSS.escape(p.itemId)}"]`),item=state.activityItems.get(p.turnId)?.get(String(p.itemId));if(item)item.aggregatedOutput=(item.aggregatedOutput||'')+(p.delta||'');if(row){const target=row.nextElementSibling.querySelector('.command-shell-output pre')||row.nextElementSibling;target.textContent=(target.classList.contains('empty')?'':target.textContent||'')+(p.delta||'');target.classList.remove('empty')}}
  else if(method==='item/commandExecution/terminalInteraction')applyTerminalInteraction(p)
  else if(method==='item/fileChange/outputDelta'){const itemId=String(p.itemId),current=state.activityItems.get(p.turnId)?.get(itemId),item=current?.type==='fileChange'?{...current,status:'inProgress'}:{id:itemId,type:'fileChange',status:'inProgress',changes:[]};item.aggregatedOutput=(item.aggregatedOutput||'')+(p.delta||'');upsertItem(item,p.turnId)}
  else if(method==='item/fileChange/patchUpdated'){const itemId=String(p.itemId),current=state.activityItems.get(p.turnId)?.get(itemId),item=current?.type==='fileChange'?{...current,status:'inProgress',changes:p.changes||[]}:{id:itemId,type:'fileChange',status:'inProgress',changes:p.changes||[]};upsertItem(item,p.turnId)}
  else if(method==='turn/diff/updated'){if(p.threadId&&state.active?.id&&p.threadId!==state.active.id)return;recordTurnReview(p.turnId,p.diff||'','native')}
  else if(method==='turn/completed'){resetActiveThreadSync();if((!p.threadId||p.threadId===state.active?.id)&&(!p.turn?.id||activeTurnId()===p.turn.id))setActiveTurnId('');if(p.turn?.id)renderTurn(p.turn,$('#conversation'),true);scheduleActiveThreadSync(0);refreshThreadsSoon()}
  else if(method==='thread/tokenUsage/updated'){compactions.update(p);const threadId=p.threadId;if(threadId&&p.tokenUsage)state.tokenUsage.set(threadId,p.tokenUsage);if(threadId===state.active?.id)renderContextUsage()}
  else if(method==='thread/status/changed'){
    if(p.threadId===state.active?.id){
      const wasUnloaded=state.active.status?.type==='notLoaded';
      state.active.status=p.status;
      if(wasUnloaded)void subscribeToLoadedThread(state.active);
      scheduleActiveThreadSync(0);
    }
    refreshThreadsSoon();
  }
  else if(method==='error')toast(p.error?.message||p.message||'Codex error');
}
function upsertReasoningDelta(p,field){const itemId=String(p.itemId),items=state.activityItems.get(p.turnId),current=items?.get(itemId),item=current?.type==='reasoning'?{...current,status:'inProgress'}:{id:itemId,type:'reasoning',status:'inProgress',summary:[],content:[]};if(field){const index=field==='summary'?(p.summaryIndex??0):(p.contentIndex??0),parts=Array.isArray(item[field])?[...item[field]]:[];while(parts.length<=index)parts.push('');parts[index]=(parts[index]||'')+(p.delta||'');item[field]=parts}upsertItem(item,p.turnId);scrollBottom()}
function setApprovalWaiting(group,itemId,waiting){if(!group)return;const row=itemId?group.querySelector(`[data-item-id="${CSS.escape(itemId)}"]`):null,summary=group.querySelector('.activity-summary-copy');group.classList.toggle('waiting-approval',waiting);if(waiting){summary.textContent='Waiting for approval';summary.classList.remove('loading-shimmer');if(row){row.querySelector('.activity-name')?.classList.remove('loading-shimmer');state.motion.get(row)?.pause()}}else{if(row){row.querySelector('.activity-name')?.classList.add('loading-shimmer');state.motion.get(row)?.play()}updateActivitySummary(group)}}
function approvalIcon(kind){return kind==='network'?codexIcon('globe'):kind==='patch'?codexIcon('fileDiff'):kind==='permission'?codexIcon('shield'):codexIcon('terminal')}
function approvalBody(model,p){if(model.kind==='exec'||model.kind==='network')return `<div class="approval-command"><code>${escapeHtml(p.command||model.title)}</code></div>`;if(model.kind==='patch'){const review=diffForTurn(p.turnId);return review?.hasChanges?`${buttonHtml({class:'approval-review-link'},`${codexIcon('fileDiff')}<span>Review ${review.fileCount} changed file${review.fileCount===1?'':'s'}</span><span class="plus">+${review.linesAdded}</span><span class="minus">−${review.linesDeleted}</span>`)}`:''}return permissionRows(p.permissions).map(row=>`<div class="permission-row"><span>${escapeHtml(row.label)}</span><code>${escapeHtml(shortPath(row.value))}</code></div>`).join('')}
async function onServerRequest(req){
  const p=req.params||{};
  if(p.threadId && p.threadId!==state.active?.id){refreshAttention();return}
  if(state.requestCards.get(req.id)?.card.isConnected)return;
  if(req.method==='item/tool/requestUserInput'&&p.questions?.length){
    const card=userQuestions(p.questions,async answer=>{
      await respondToCodex(req.id,answer);
      if(state.requestCards.get(req.id)?.card===card)state.requestCards.delete(req.id);
      card.remove();updateQuestionJump();
    });
    state.requestCards.set(req.id,{card});
    ensureTurnTimeline(p.turnId).querySelector('.turn-event-stream').append(card);updateQuestionJump();
    scrollBottom();return;
  }

  if(!['item/commandExecution/requestApproval','item/fileChange/requestApproval','item/permissions/requestApproval'].includes(req.method)){
    const card=requestForm(req,async(result,error)=>{
      await respondToCodex(req.id,result,error);
      if(state.requestCards.get(req.id)?.card===card)state.requestCards.delete(req.id);
    });
    state.requestCards.set(req.id,{card});
    $('#conversation').append(card);
    scrollBottom();return;
  }
  const group=ensureActivity(p.turnId||'approval',$('#conversation'),p.itemId),model=buildApprovalModel(req),card=document.createElement('section');card.className='approval-card';card.dataset.codexApprovalSurface='';card.innerHTML=`<div class="approval-content"><div class="approval-identity">${approvalIcon(model.kind)}<span>${escapeHtml(model.identity)}</span></div><div class="approval-title">${escapeHtml(model.title)}</div>${model.subtitle?`<div class="approval-subtitle">${escapeHtml(shortPath(model.subtitle))}</div>`:''}${model.reason?`<div class="approval-reason"><span>Reason</span><p>${escapeHtml(model.reason)}</p></div>`:''}</div><div class="approval-body">${approvalBody(model,p)}</div><form class="approval-actions">${model.leading?`${buttonHtml({class:'approval-leading'},`${escapeHtml(model.leading.label)}`)}`:''}<div class="approval-actions-main">${buttonHtml({class:'approval-deny'},`${escapeHtml(model.deny.label)}`)}${model.scoped?`<div class="approval-split">${buttonHtml({type:'submit',class:'approval-primary',autofocus:true},`${escapeHtml(model.primary.label)}`)}${buttonHtml({class:'approval-menu-toggle','aria-label':'Approval options','aria-expanded':'false'},`${codexIcon('chevronDown')}`)}<div class="approval-menu" hidden>${buttonHtml({class:'approval-scoped'},`${escapeHtml(model.scoped.label)}`)}</div></div>`:`${buttonHtml({type:'submit',class:'approval-primary',autofocus:true},`${escapeHtml(model.primary.label)}`)}`}</div></form>`;group.after(card);state.requestCards.set(req.id,{card,group,itemId:p.itemId});setApprovalWaiting(group,p.itemId,true);const answer=(decision)=>{setApprovalWaiting(group,p.itemId,decision!==model.deny.decision);card.querySelectorAll('button').forEach(b=>b.disabled=true);respondToCodex(req.id,model.kind==='permission'?decision:{decision}).catch(error=>{if(!error?.silentTransportSwitch)toast(error.message)});card.remove();state.requestCards.delete(req.id)};card.querySelector('form').onsubmit=e=>{e.preventDefault();answer(model.primary.decision)};card.querySelector('.approval-deny').onclick=()=>answer(model.deny.decision);card.querySelector('.approval-scoped')?.addEventListener('click',()=>answer(model.scoped.decision));card.querySelector('.approval-leading')?.addEventListener('click',()=>answer(model.leading.decision));card.querySelector('.approval-review-link')?.addEventListener('click',()=>openReviewPanel(diffForTurn(p.turnId)));const menuToggle=card.querySelector('.approval-menu-toggle'),menu=card.querySelector('.approval-menu');menuToggle?.addEventListener('click',()=>{const open=menu.hidden;menu.hidden=!open;menuToggle.setAttribute('aria-expanded',String(open))});scrollBottom()}
const warnings=[];
function openRecords(view){
  if(!state.active?.id||foreignThread(state.active))return toast('请先打开当前账号的会话');
  showRecords(state.active,rpc,view);
}
function conversationAction(action){
  if(!state.active?.id)return toast('请先打开会话');
  return action(state.active);
}
function localAction(action){
  if(!state.active?.id||foreignThread(state.active))return toast('请先打开当前账号的会话');
  return action(state.active);
}
function openRemote(){
  nativeRemote(rpc,()=>state.active&&!foreignThread(state.active)?{threadId:state.active.id,turnId:activeTurnId()}:null);
}
function withConversation(fn){
  const thread=state.active;
  if(!thread?.id)return toast('请先打开会话');
  return fn(thread,rpc,sharedMode?(thread.cageOwner||accounts.current.id):null,()=>state.active?.id===thread.id,toast);
}
const shortcuts={
  fork:['从这里新开对话',()=>conversationAction(actions.fork)],
  rename:['重命名当前会话',()=>conversationAction(actions.rename)],
  archive:['归档当前会话',()=>conversationAction(thread=>confirm('归档「'+titleOf(thread)+'」？')&&actions.archive(thread))],
  delete:[t('Move to trash'),()=>conversationAction(sidebar.trash)],
  permissions:['选择权限模式',openPermissionMenu],
  theme:['主题和字号',()=>openSettings('appearance')],
  export:['导出对话',()=>withConversation(exportConversation)],
  copy:['复制最新回复',()=>withConversation(copyReply)],
  presets:['提示词预设',()=>presets(preferences,appendDraft,()=>composerDraftId)],
  cd:['更换项目目录',()=>openFolderPicker(state.active||null)],
  import:['导入 Claude Code 配置和历史',()=>migration(rpc,foreignThread(state.active)?null:currentComposerCwd(),()=>{refreshThreadsSoon();updateCatalog()})],
  feedback:['本地问题反馈',()=>localReport(state,warnings,true)],
  remote:['执行环境与远程控制',openRemote],
  options:['模型高级参数',modelOptions],
  side:['在新标签创建独立分叉',()=>localAction(thread=>side(thread,rpc,toast))],
  btw:['临时插问',()=>localAction(thread=>temporaryChat(rpc,thread.id,state.selectedModel))],
  temporary:['临时会话',()=>temporaryChat(rpc,null,state.selectedModel)],
  recap:['近期回顾',()=>state.active?recap(state.active):toast('请先打开会话')],
  timeline:['会话时间线',()=>openRecords('timeline')],
  queue:['管理原生待发记录',()=>openRecords('queue')],
  attachments:['会话附件及归属',()=>openRecords('attachments')],
  metadata:['回合元数据',()=>openRecords('metadata')],
  groups:['管理会话分组',()=>grouping.open(state.active)],
  items:['逐条浏览会话消息',()=>{
    if(!state.active?.id||foreignThread(state.active))return toast('请先打开当前账号的会话');
    showItems(state.active,rpc);
  }],
  new:['新建会话',()=>$('#newTask').click()],
  resume:['搜索并打开会话',()=>setSidebarSearchOpen(true)],
  subagents:['查看子 Agent 任务',()=>showTasks(true)],
  usage:['当前工作站额度和重置时间',()=>showUsage(rpc)],
  files:['流式查找文件及监听变化',()=>{
    const cwd=currentComposerCwd();
    if(!cwd||foreignThread(state.active))return toast('请先选择当前工作站项目');
    fileStreams(cwd,rpc,appendDraft,currentComposerCwd);
  }],
  realtime:['实时语音对话',()=>localAction(thread=>realtime(thread.id,rpc,preferences,()=>state.active?.id))],
  voice:['Start or stop dictation',sessionView.voice],
  agents:['打开任务中心',()=>$('#taskCenterButton').click()],
  skills:['管理技能',()=>openSettings('skills-settings')],
  apps:['应用中心',()=>openSettings('apps-settings')],
  plugins:['管理插件',()=>openSettings('plugins-settings')],
  hooks:['当前目录的 Hook 清单',()=>openSettings('hooks-settings')],
  experimental:['实验功能开关',()=>openSettings('experimental')],
  diagnostics:['诊断中心',()=>openSettings('diagnostics')],
  config:['工作站配置',()=>openSettings('agent')],
  'debug-config':['配置来源与限制',()=>openSettings('config-sources')],
  diff:['查看当前变更',()=>openReviewPanel()],
  review:['打开 Git 审查面板',()=>openUtilityPanel('git','审查')],
  worktree:['打开 Git 工作树面板',()=>openUtilityPanel('git','工作树')],
  pwd:['显示当前目录',()=>toast(state.active?.cwd||state.workspaceContext?.cwd||state.config.defaultCwd,6000)],
  warnings:['查看配置和模型提示',()=>warningLog(warnings)],
};
const slashCommandCatalog=[
  ...['ps','stop'].map(id=>({id,title:'后台终端',description:'查看、终止或清理当前会话进程',icon:'wrench',requiresThread:true})),
  {id:'goal',title:'会话目标',description:'设置、暂停或查看当前会话目标',icon:'check',requiresThread:true},
  ...plugins.commands,
  {id:'model',title:'Model',description:'Choose model and reasoning effort',icon:'wrench'},
  {id:'plan',title:'Plan mode',description:'Turn plan mode on',icon:'list'},
  {id:'project',title:'Project',description:'Choose project for new tasks',icon:'folderOpen'},
  {id:'reasoning',title:'Reasoning',description:'Choose reasoning effort',icon:'wrench'},
  {id:'init',title:'Init',description:'Create an AGENTS.md file with instructions for Codex',icon:'file'},
  {id:'mcp',title:'MCP',description:'Show MCP server status',icon:'wrench'},
  {id:'compact',title:'Compact',description:"Compact this task's context",icon:'list',requiresThread:true},
  {id:'status',title:'Status',description:'Show task id, context usage, and rate limits',icon:'info',requiresThread:true},
  ...Object.entries(shortcuts).map(([id,[title]])=>({id,get title(){return t(title)},description:title,icon:'wrench'})),
];
let skillLookup;
function closeComposerAutocomplete(){skillLookup=null;const menu=$('#composerAutocomplete');autocompleteState.requestId++;menu.hidden=true;menu.replaceChildren();delete menu.dataset.type;autocompleteState.match=null;autocompleteState.items=[];autocompleteState.selected=0;autocompleteState.message=''}
function renderComposerAutocomplete(pending=false){const menu=$('#composerAutocomplete'),items=autocompleteState.items;menu.innerHTML='';menu.dataset.type=autocompleteState.match?.type||'';menu.setAttribute('aria-label',autocompleteState.match?.type==='slash'?'Slash command menu':'Mention menu');if(!items.length){const empty=document.createElement('div');empty.className='autocomplete-empty';if(pending)empty.append(skeleton(t(autocompleteState.message),'compact'));else empty.textContent=autocompleteState.message||(autocompleteState.match?.type==='mention'?'Type to search for files':'No commands');menu.append(empty)}else for(const[index,item]of items.entries()){const button=createControl('button');button.type='button';button.className='autocomplete-item'+(index===autocompleteState.selected?' selected':'');button.dataset.autocompleteId=item.id;button.role='option';button.setAttribute('aria-selected',String(index===autocompleteState.selected));button.innerHTML=`${codexIcon(item.icon||'file')}<span class="autocomplete-copy"><strong class="autocomplete-title">${escapeHtml(item.title)}</strong><small class="autocomplete-description">${escapeHtml(item.description)}</small></span>`;button.onpointerdown=event=>event.preventDefault();button.onclick=event=>{event.stopPropagation();selectComposerAutocomplete(index)};menu.append(button)}menu.hidden=false}
function currentComposerCwd(){if(state.projectless&&!state.active)return'';const path=state.active?.cwd||$('#projectPath').textContent||state.config.defaultCwd;return path.startsWith('~')?state.config.home+path.slice(1):path}
async function searchMentionSuggestions(match){const query=match.query.trim(),requestId=++autocompleteState.requestId;if(!query){autocompleteState.items=[];autocompleteState.message=state.projectless&&!state.active?'Choose a project to mention files':'Type to search for files';renderComposerAutocomplete();return}const tasks=state.threads.filter(thread=>titleOf(thread).toLowerCase().includes(query.toLowerCase())).slice(0,5).map(thread=>({id:`task:${thread.id}`,source:'task',threadId:thread.id,title:titleOf(thread),description:`Task ${shortPath(thread.cwd)}`,icon:'messageSquare'})),cwd=currentComposerCwd();if(!cwd){autocompleteState.items=[{id:'choose-project',source:'action',title:'Choose project',description:'Select a project to mention files',icon:'folderOpen'},...tasks];autocompleteState.selected=0;autocompleteState.message='';renderComposerAutocomplete();return}autocompleteState.items=[];autocompleteState.message='Searching files…';renderComposerAutocomplete(true);try{const response=await apiFetch(`/api/files/search?cwd=${encodeURIComponent(cwd)}&query=${encodeURIComponent(query)}`,{cache:'no-store'}),data=await response.json();if(!response.ok)throw new Error(data.error||'File search unavailable');if(requestId!==autocompleteState.requestId||autocompleteState.match?.type!=='mention'||autocompleteState.match.query!==match.query)return;const files=(data.items||[]).map(item=>{const parts=item.path.split('/');return{id:`${item.kind}:${item.path}`,source:item.kind,path:item.path,title:parts.at(-1),description:parts.length>1?parts.slice(0,-1).join('/'):(item.kind==='folder'?'Folder':'File'),icon:item.kind==='folder'?'folderOpen':'file'}});autocompleteState.items=[...files,...tasks];autocompleteState.selected=0;autocompleteState.message=autocompleteState.items.length?'':'No files or tasks found';renderComposerAutocomplete()}catch(error){if(requestId!==autocompleteState.requestId)return;autocompleteState.items=tasks;autocompleteState.message=tasks.length?'':error.message;renderComposerAutocomplete()}}
async function searchSkillSuggestions(match){
  const request=++autocompleteState.requestId;
  const cwd=permissionProfileCwd();
  // Share the list only while typing a single skill token. New menus read again.
  if(!skillLookup||skillLookup.cwd!==cwd||performance.now()-skillLookup.started>2000){
    skillLookup={cwd,started:performance.now(),list:rpc('skills/list',{cwds:cwd?[cwd]:[]})};
    autocompleteState.items=[];autocompleteState.message='正在读取技能…';renderComposerAutocomplete(true);
  }
  try{
    const items=await skillSuggestions(rpc,cwd,match.query,skillLookup.list);
    if(request!==autocompleteState.requestId)return;
    autocompleteState.items=items;autocompleteState.message='没有匹配的技能';
  }catch(error){if(request!==autocompleteState.requestId)return;skillLookup=null;autocompleteState.message=error.message}
  renderComposerAutocomplete();
}
function updateComposerAutocomplete(){const input=$('#prompt'),match=getComposerAutocomplete(input.value,input.selectionStart??input.value.length);if(!match){closeComposerAutocomplete();return}autocompleteState.match=match;autocompleteState.selected=0;if(match.type==='skill'){void searchSkillSuggestions(match);return}skillLookup=null;if(match.type==='slash'){autocompleteState.requestId++;const query=match.query.trim().toLowerCase();autocompleteState.items=slashCommandCatalog.filter(item=>(!item.visible||item.visible())&&(!item.requiresThread||state.active)&&(item.id!=='goal'||!foreignThread(state.active))&&(item.id.includes(query)||item.title.toLowerCase().includes(query))).sort((a,b)=>Number(b.id===query)-Number(a.id===query));autocompleteState.message='';renderComposerAutocomplete();return}searchMentionSuggestions(match)}
function moveComposerAutocomplete(delta){if(!autocompleteState.items.length)return;autocompleteState.selected=(autocompleteState.selected+delta+autocompleteState.items.length)%autocompleteState.items.length;renderComposerAutocomplete()}
const modelNotReady=()=>t('Wait for the model list to load, then send again.');
function turnModelSettings(){
  const model=state.selectedModel,effort=$('#effortSelect').value;
  if((initialListing&&!opening&&!state.active&&!state.threads.length)||!model||!selectedModel()||!effort)throw Error(modelNotReady());
  return {model,effort,collaborationMode:{mode:state.planMode?'plan':'default',settings:{
    model,reasoning_effort:effort,developer_instructions:null
  }}};
}
function prepareTurn(consume=true){
  const settings=turnModelSettings();
  return {model:settings.model,permission:{...selectedPermission(),scope:threadPermission()===null?null:permissionKey()},dispatch:advanced.prepare(settings,consume)};
}
function setPlanMode(active){state.planMode=Boolean(active);refreshComposerPlaceholder();syncPermissionControl()}
function applyAutocompleteToken(match,replacement){const input=$('#prompt'),result=applyComposerSuggestion(input.value,match,replacement);input.value=result.text;input.setSelectionRange(result.cursor,result.cursor);resizePrompt()}
function renderContextTray(){const tray=$('#composerContextTray');tray.innerHTML='';for(const mention of state.composerMentions){const chip=document.createElement('div');chip.className='composer-context-chip';chip.dataset.contextId=mention.id;chip.innerHTML=`${codexIcon(mention.icon||'file')}<span>${escapeHtml(mention.title)}</span>${buttonHtml({'aria-label':'Remove '+mention.title},`${codexIcon('x')}`)}`;chip.querySelector('button').onclick=()=>{state.composerMentions=state.composerMentions.filter(item=>item.id!==mention.id);renderContextTray()};tray.append(chip)}for(const row of uploads.rows){
    tray.append(uploadCard(row,uploads,()=>{
      const {path}=row;
      for(const [label,image] of markedImages){
        if(image!==path)continue;
        markedImages.delete(label);
        $('#prompt').value=$('#prompt').value.replace(label,'');
      }
      uploads.remove(row);
    },t));
  }
  tray.hidden=!tray.childElementCount;
}
function openGoalCommand(seed=''){
  const input=$('#prompt'),command=input.value,generation=composerDraftId;
  void goals.open(seed,()=>{
    // Only consume the command that was saved. Cancel and failed saves retain it.
    if(generation!==composerDraftId||input.value!==command)return;
    input.value='';
    resizePrompt();
    input.focus();
  });
}
function selectComposerAutocomplete(index=autocompleteState.selected){const item=autocompleteState.items[index],match=autocompleteState.match;if(!item||!match)return;const id=item.id;
  if(item.source==='skill'){applyAutocompleteToken(match,'$'+item.name);closeComposerAutocomplete();return}
  if(match.type==='slash'&&item.local){
    applyAutocompleteToken(match,item.title);
    closeComposerAutocomplete();
    $('#prompt').focus();
    return;
  }
  if(id==='goal'&&item.source!=='file'&&item.source!=='task'){
    closeComposerAutocomplete();
    openGoalCommand();
    return;
  }
  if(item.source==='action'&&id==='choose-project'){closeComposerAutocomplete();openFolderPicker()}else if(item.source==='file'||item.source==='folder'){applyAutocompleteToken(match,`@${item.path}`);if(!state.composerMentions.some(mention=>mention.id===item.id))state.composerMentions.push({...item});renderContextTray();closeComposerAutocomplete()}else if(item.source==='task'){applyAutocompleteToken(match,`@${item.title}`);if(!state.composerMentions.some(mention=>mention.id===item.id))state.composerMentions.push({...item});renderContextTray();closeComposerAutocomplete()}else{if(id==='init')applyAutocompleteToken(match,'/init');closeComposerAutocomplete();if(item.source!=='skill'&&Object.hasOwn(shortcuts,id)){$('#prompt').value='';resizePrompt();try{Promise.resolve(shortcuts[id][1]()).catch(e=>toast(e.message))}catch(e){toast(e.message)}return}if(id==='plan'){setPlanMode(!state.planMode);$('#prompt').value='';resizePrompt()}else if(id==='model'){ $('#prompt').value='';resizePrompt();openModelMenu()}else if(id==='reasoning'){ $('#prompt').value='';resizePrompt();openModelMenu()}else if(id==='project'){ $('#prompt').value='';resizePrompt();openFolderPicker()}else if(id==='mcp'){ $('#prompt').value='';resizePrompt();showSettings('connections')}else if(id==='compact'){ $('#prompt').value='';resizePrompt();void requestCompaction()}else if(id==='ps'||id==='stop'){ $('#prompt').value='';resizePrompt();if(state.active?.id&&!foreignThread(state.active))terminals(state.active.id,rpc);else toast('请打开当前账号的会话')}else if(id==='status'){ $('#prompt').value='';resizePrompt();toast(state.active?.id?`Task ${state.active.id}`:'No active task')}}requestAnimationFrame(()=>$('#prompt').focus())}
function handlePromptInput(){updatePreviousDraft();resizePrompt();updateComposerAutocomplete()}
function handlePromptKeydown(event) {
  // Some browsers report an IME key as 229 at the composition boundary.
  if (event.isComposing || event.keyCode === 229) return;
  if (!$('#composerAutocomplete').hidden) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      moveComposerAutocomplete(event.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
      event.preventDefault();
      selectComposerAutocomplete();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      closeComposerAutocomplete();
      return;
    }
  }
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    if(!event.repeat&&draftText())$('#composer').requestSubmit();
  }
}
async function resumeActiveThread(){
  const thread=state.active;
  if(!thread||foreignThread(thread))return null;
  const generation=composerDraftId;
  const resumed=await rpc('thread/resume',{threadId:thread.id,excludeTurns:true});
  if(generation!==composerDraftId||state.active?.id!==thread.id)return resumed;
  Object.assign(state.active,resumed.thread,{turns:state.active.turns});
  renderHeader();return resumed;
}
const computer=installComputer({
  owner:()=>accounts?.current.id||'default',thread:()=>state.active?.id,scope:()=>composerDraftId,
  blocked:()=>!!(remoteHost||state.config.redaction||opening),
  settings:()=>openSettings('computer-use'),
  vision:()=>selectedModel()?.inputModalities?.includes('image')!==false
});
const attachmentButton = document.querySelector('[data-composer-control="add"]');
const attachmentInput = $('#composerFileInput');
const uploads=new AttachmentUploads((...args)=>uploadAttachment(apiFetch,...args),()=>{
  state.attachments=uploads.paths;
  renderContextTray();resizePrompt();
});
function composerProgress(){return {uploads:0}}
function uploading(){return progress.uploads>0||uploads.pending}
function attachmentsBlocked(){return uploading()||checkingDraftFiles||uploads.failed}
let progress=composerProgress();
const pendingSends=new Set();
const commandSaves=new Map();
const pauseBusy=new Set();
const interruptReceipts=new Map();
function commandKey(){
  return composerDraftId+'\n'+$('#prompt').value;
}
function sendingCurrentDraft(){
  return [...pendingSends].some(send=>send.draft===progress||(send.key&&send.key===draftKey));
}
function renderComposerProgress(){
  const status=$('#composerProgress'),labels=[];
  if(commandSaves.size&&commandSaves.has(commandKey()))labels.push(t(commandSaves.get(commandKey())));
  if(sendingCurrentDraft())labels.push(t('Sending… Waiting for Codex confirmation'));
  if(uploading())labels.push(t('Uploading'));
  else if(checkingDraftFiles)labels.push(t('Checking attachments…'));
  else if(uploads.failed)labels.push(t('Retry or remove failed attachments before sending.'));
  const {file}=uploads;
  const content=document.createDocumentFragment();
  content.append(labels.join('  '));
  if(file)content.append(ui` ${file.index}/${file.total}  ${file.name}`);
  if(status.textContent!==content.textContent)status.replaceChildren(content);
  status.hidden=!labels.length;
}
let composerDraftId = 0;
let enqueuing=false;

let annotationNumber=0;
const markedImages = new Map();
const drafts=draftStore(preferences,message=>toast(message,6500));
let draftKey=null,checkingDraftFiles=false;
const projectDraft=()=>projectDraftKey(currentSidebarProjectKey());
function saveDraft(){
  drafts.write(draftKey,{text:$('#prompt').value,attachments:state.attachments,unfinished:uploads.unfinished,images:[...markedImages]});
}
function restoreDraft(key,view){
  // Draft storage is scoped to the viewer. Submission separately verifies
  // the live writer, including when the list has not arrived yet.
  $('#composer').inert=false;
  draftKey=key;
  renderComposerProgress();
  let saved=drafts.read(key);
  if(view&&(view.draft||view.attachments?.length)){
    const incoming=normalizedDraft({...view,text:view.draft});
    if(!saved.text&&!saved.attachments.length&&!saved.unfinished.length){
      saved=incoming;
      drafts.write(key,saved);
    }else if(saved.text!==incoming.text||JSON.stringify(saved.attachments)!==JSON.stringify(incoming.attachments)){
      toast('已恢复当前账号的草稿，原草稿仍在上一个账号中。',5500);
    }
  }
  $('#prompt').value=saved.text;
  uploads.reset(saved.attachments,saved.unfinished);
  state.attachments=saved.attachments;
  markedImages.clear();
  for(const [label,path] of saved.images){
    markedImages.set(label,path);
    annotationNumber=Math.max(annotationNumber,Number(label.match(/\d+/)[0]));
  }
  renderContextTray();resizePrompt(false);updatePreviousDraft();
  if(saved.attachments.length){
    const generation=composerDraftId;
    checkingDraftFiles=true;
    syncAttachmentUploadControls();
    void verifyDraftFiles(generation,saved.attachments.slice()).finally(()=>{
      if(generation!==composerDraftId)return;
      checkingDraftFiles=false;
      syncAttachmentUploadControls();
    });
  }
}
async function verifyDraftFiles(generation,files){
  const missing=new Set();
  let uncertain=false;
  for(const path of files){
    if(generation!==composerDraftId)return;
    try{
      const result=await apiFetch('/api/files/download?'+new URLSearchParams({path}),{
        method:'HEAD',cache:'no-store',signal:AbortSignal.timeout(6000)
      });
      if(result.status===404)missing.add(path);
      else if(!result.ok)uncertain=true;
    }catch{uncertain=true}
  }
  if(generation!==composerDraftId)return;
  const lost=state.attachments.filter(path=>missing.has(path));
  if(lost.length){
    uploads.missing(missing);
    state.attachments=uploads.paths;
    for(const [label,path] of markedImages)if(missing.has(path))markedImages.delete(label);
    renderContextTray();resizePrompt();
    toast(ui`草稿附件已失效，请重新上传：${uiList(lost.map(path=>path.split('/').at(-1)))}`,8000);
  }else if(uncertain)toast('暂时无法确认草稿附件是否可用，发送前请检查。',5500);
}

const clearAnnotations = installAnnotations({
  open:openBrowserPanel, toast, navigate:navigateBrowser,
  remoteUrl(){
    const url=browserAddress(state.config?.browserUrl,accounts?.current.browserPort);
    if(!url)return null;
    let target;try{target=new URL(url.replace('https://{host}:','https://'+location.hostname+':'),location.href)}catch{return null}
    return normalizeBrowserUrl(target.href).url;
  },
  async attach(blob,text,current){
    const draft=composerDraftId;
    const batch=progress;batch.uploads++;
    syncAttachmentUploadControls();
    try{
      const res=await apiFetch('/api/files/upload?name=codex-preview.png',{
        method:'POST',headers:{'Content-Type':'application/octet-stream'},body:blob
      });
      const result=await res.json();
      if(!res.ok||!result.path)throw Error(result.error||'截图上传失败');
      if(!current()||draft!==composerDraftId)return false;
      const input=$('#prompt');
      const label='[标注截图 '+(++annotationNumber)+']';
      markedImages.set(label,result.path);
      if(uploadedPath(result.path))addAttachment(result.path);
      input.value+=[input.value?'\n':'',label,'\n',text,'\n'].join('');
      resizePrompt();
      if(overlayPanelsEnabled())setSidePanelOpen(false);
      input.focus();
      return true;
    }finally{
      batch.uploads--;
      syncAttachmentUploadControls();
    }
  }
});
const browserToolsView=browserTools({state:browserState,navigate:navigateBrowser,update:updateBrowserControls,reset:clearAnnotations,
  status:setBrowserStatus,draft:appendDraft,desktop:()=>state.config?.desktopUrl,toast});
function forgetSentImages(parts){
  for(const [label,path] of markedImages){
    if(parts.some(part=>part.type==='localImage'&&part.path===path||
      part.type==='text'&&part.text.includes(label)&&splitAttachments(part.text).paths.includes(path)))markedImages.delete(label);
  }
}
function renderUserContent(el,item){
  const raw=textFromInput(item.content);
  const {text,paths}=splitAttachments(raw);
  const files=new Map(paths.map(path=>[path,undefined]));
  for(const part of item.content||[]){
    if(part.type==='localImage' && uploadedPath(part.path))files.set(part.path,undefined);
  }
  const labels=new Set();
  for(const {path,owner} of item.copies||item.attachments||[]){
    if(!uploadedPath(path)||!accounts?.profiles.some(p=>p.shared&&p.id===owner))continue;
    files.set(path,owner);
    labels.add('[附件] '+path.split('/').at(-1));
  }
  const message=el.querySelector('.user-message');
  const body=text.split('\n').filter(line=>!labels.has(line)).join('\n');
  if(message.textContent!==body)message.textContent=body;
  message.hidden=!body || !!el.querySelector('.user-message-edit');
  el.messageText=raw;
  const key=JSON.stringify([...files]);
  if(key===el.attachmentKey)return;
  el.attachmentKey=key;
  el.querySelector('.message-attachments')?.remove();
  if(!files.size)return;
  const row=document.createElement('div');row.className='message-attachments';
  for(const [path,owner] of files)row.append(attachmentCard(path,{owner}));
  message.before(row);
}
function renderSharedAttachments(el,item){
  el.querySelector('.shared-files')?.remove();
  if(!item.attachments?.length)return;
  const row=document.createElement('div');row.className='shared-files';
  for(const {path,owner} of item.attachments){
    if(!accounts?.profiles.some(profile=>profile.id===owner&&profile.shared))continue;
    const name=path.split('/').at(-1);
    const button=createControl('button');
    button.type='button';button.className='cage-action';button.replaceChildren(ui`附加 ${name}`);
    button.onclick=async()=>{
      const draft=composerDraftId;
      if(!confirm('把 '+name+' 从 '+accountName(owner)+' 复制到 '+accounts.current.name+' 的当前草稿？'))return;
      button.disabled=true;const batch=progress;batch.uploads++;syncAttachmentUploadControls();
      try{
        const data=await fetch(accountPath('/api/files/download?'+new URLSearchParams({path}),owner));
        if(!data.ok || Number(data.headers.get('content-length'))>25*1024*1024)throw Error('原附件已失效或过大。');
        const blob=await data.blob();
        if(draft!==composerDraftId)return;
        const response=await apiFetch('/api/files/upload?name='+encodeURIComponent(name),{
          method:'POST',headers:{'content-type':'application/octet-stream'},body:blob});
        const result=await response.json();
        if(!response.ok||!result.path)throw Error('附件复制失败。');
        if(draft!==composerDraftId)return;
        addAttachment(result.path);
        $('#prompt').focus();
      }catch(error){toast(error.message);}
      finally{button.disabled=false;batch.uploads--;syncAttachmentUploadControls();}
    };
    row.append(button);
  }
  el.querySelector('.user-bubble').append(row);
}
function draftText(){
  return attachedText($('#prompt').value.trim(),state.attachments);
}
function addAttachment(path){
  if(!uploadedPath(path))throw Error('附件地址无效');
  uploads.attach(path);state.attachments=uploads.paths;
  renderContextTray();resizePrompt();
}
function messageInput(text){
  const parts=[{type:'text',text}];
  // Keep the text references for queue edits and account handoff. Only
  // bind actual draft files as native image parts, never paths typed in text.
  const modalities=selectedModel()?.inputModalities;
  const images=new Set();
  if(!state.config.redaction&&(!Array.isArray(modalities)||modalities.includes('image'))){
    for(const path of state.attachments)if(/\.(png|jpe?g|gif|webp)$/i.test(path))images.add(path);
  }
  for(const [label,path] of markedImages){
    if(text.includes(label)){
      if(!Array.isArray(modalities)||modalities.includes('image'))images.add(path);
      if(sharedMode&&!splitAttachments(text).paths.includes(path))parts[0].text+='\nAttached file: '+JSON.stringify(path);
    }
  }
  for(const path of images)parts.push({type:'localImage',path});
  return parts;
}

function beginComposerDraft(loading=false) {
  opening?.finish(null);
  opening=null;
  autoContinue?.reset(null,loading);
  advanced.clear();
  $('#sharedHistoryNotice').hidden=true;
  draftKey=null;checkingDraftFiles=false;$('#prompt').value='';
  uploads.reset();state.attachments=[];markedImages.clear(); clearAnnotations();resetQueueView();renderContextTray();
  sessionView.cancelVoice();
  computer.clear();
  composerDraftId++;
  progress=composerProgress();
  syncAttachmentUploadControls();

}
function syncAttachmentUploadControls() {
  renderComposerProgress();
  attachmentButton.disabled=uploading()||checkingDraftFiles;
  $('#enqueue').disabled=enqueuing||attachmentsBlocked();
  const button=$('#sendButton');
  button.disabled=pauseBusy.has(state.active?.id)||
    (button.dataset.submitMode==='pause'?interruptPending(state.active?.id,activeTurnId()):attachmentsBlocked())||
    (commandSaves.size>0&&commandSaves.has(commandKey()));
}

attachmentButton.onclick = () => attachmentInput.click();
attachmentInput.onchange = () => {
  const files = [...attachmentInput.files];
  attachmentInput.value = '';
  uploads.add(files);
};
$('#prompt').addEventListener('paste', event => {
  const clipboard = event.clipboardData;
  if (!clipboard) return;
  // 只认图片会让“粘一个文件”落空，剪贴板里凡有文件就当附件上传
  const itemFiles = [...clipboard.items].filter(item => item.kind === 'file').map(item => item.getAsFile()).filter(Boolean);
  const files = [...clipboard.files].filter(Boolean).length ? [...clipboard.files].filter(Boolean) : itemFiles;
  if (!files.length) return;
  if (!clipboard.getData('text/plain')) event.preventDefault();
  uploads.add(files.map(file => {
    if (file.name) return file;
    const extension = (file.type.split('/')[1] || 'bin').split('+')[0].replace(/[^a-z0-9]/gi, '') || 'bin';
    return new File([file], `clipboard-file.${extension}`, { type: file.type });
  }));
});
// 拖拽：上游只有「+」按钮，拖文件进来没有任何反应，这里补一个全窗口拖放区（含目录递归展开）
const dropHint = document.createElement('div');
dropHint.className = 'drop-hint';
dropHint.hidden = true;
dropHint.textContent = t('Drop files here to attach them');
document.body.append(dropHint);
let dropHintDepth = 0;
function showDropHint(visible) { dropHint.hidden = !visible; }
function hasDroppedFiles(dataTransfer) { return [...(dataTransfer?.types || [])].includes('Files'); }
async function readDirectoryEntries(reader, collected = []) {
  const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
  if (!batch.length) return collected;
  collected.push(...batch);
  return readDirectoryEntries(reader, collected);
}
async function filesFromEntry(entry) {
  if (entry.isFile) return [await new Promise((resolve, reject) => entry.file(resolve, reject))];
  if (!entry.isDirectory) return [];
  const children = await readDirectoryEntries(entry.createReader());
  return (await Promise.all(children.map(filesFromEntry))).flat();
}
async function filesFromDataTransfer(dataTransfer) {
  const entries = [...(dataTransfer?.items || [])]
    .filter(item => item.kind === 'file')
    .map(item => item.webkitGetAsEntry?.())
    .filter(Boolean);
  if (!entries.length) return [...(dataTransfer?.files || [])];
  return (await Promise.all(entries.map(filesFromEntry))).flat().filter(file => file && typeof file.name === 'string');
}
for (const type of ['dragenter', 'dragover']) {
  window.addEventListener(type, event => {
    if (!hasDroppedFiles(event.dataTransfer)) return;
    event.preventDefault();
    if (type === 'dragenter') dropHintDepth++;
    if (dropHintDepth || type === 'dragover') showDropHint(true);
  });
}
window.addEventListener('dragleave', () => {
  dropHintDepth = Math.max(0, dropHintDepth - 1);
  if (!dropHintDepth) showDropHint(false);
});
window.addEventListener('drop', event => {
  if (!hasDroppedFiles(event.dataTransfer)) return;
  event.preventDefault();
  dropHintDepth = 0;
  showDropHint(false);
  const batch=progress;
  batch.uploads++;
  syncAttachmentUploadControls();
  void filesFromDataTransfer(event.dataTransfer).then(files=>{
    if(batch===progress)uploads.add(files);
  }).catch(()=>{
    if(batch===progress)toast(t('Select this file again'));
  }).finally(()=>{
    batch.uploads--;
    syncAttachmentUploadControls();
  });
});

let sendingShared=false;
let previewSequence=0;
// Non-blocking questions arrive as agentMessage.questions, with no RPC request
// to resolve. Reply through the conversation without consuming a draft.
async function sendQuestionReply(text){
  const thread=state.active;
  if(!thread)throw Error('请重新打开会话。');
  if(foreignThread(thread))return sendShared(text,true);
  const prepared=selectedModel()?prepareTurn(false):null;
  if(thread.canAcceptDirectInput!==true)await resumeActiveThread();
  if(state.active?.id!==thread.id)throw Error('会话已切换。');
  const input=[{type:'text',text}],turnId=activeTurnId();
  if(turnId){
    try{return await steerWithPreview(thread.id,turnId,input)}
    catch(error){
      if(bridgeErrorCode(error)!==NO_ACTIVE_TURN)throw error;
      if(activeTurnId()===turnId)setActiveTurnId('');
    }
  }
  if(state.active?.id!==thread.id)throw Error('会话已切换。');
  if(!prepared)throw Error(modelNotReady());
  const id='local-'+(++previewSequence);
  if(!state.config.redaction&&!state.config.maskingControl)upsertItem({id,type:'userMessage',content:input},'optimistic');
  try{
    await startTurnWithIndicator({threadId:thread.id,input,cwd:thread.cwd,...permissionTurnPolicy(thread.cwd,prepared.permission)},prepared.dispatch);
  }catch(error){
    state.items.get(id)?.remove();state.items.delete(id);
    throw error;
  }
}

function updateQuestionJump(){
  const jump=$('#jumpQuestion'),cards=document.querySelectorAll('#conversation .cage-questions');
  jump.hidden=!cards.length;
  if(cards.length)jump.replaceChildren(cards.length>1?ui`待回答 ${cards.length} 组问题`:'查看待回答的问题');
}
$('#jumpQuestion').onclick=()=>{
  const card=$('#conversation .cage-questions');
  if(!card)return updateQuestionJump();
  card.scrollIntoView({block:'center'});
  (card.querySelector('input:checked')||card.querySelector('input'))?.focus({preventScroll:true});
};

function renderAsyncQuestions(el,item){
  if(!item.questions?.length||el.querySelector('.async-question'))return;
  const questions=item.questions.map(({title,options},index)=>({
    id:String(index),question:title,options
  }));
  const container=document.createElement('div');
  container.className='async-question';
  const body=el.querySelector('.message-text');
  const plain=questions.map(q=>[q.question,...(q.options||[]).map(option=>'- '+option)].join('\n')).join('\n\n');
  const duplicate=body.dataset.raw?.trim()===plain||body.dataset.raw?.trim()===questions[0].question;
  if(duplicate)body.hidden=true;
  const form=userQuestions(questions,async ({answers})=>{
    const text=questions.map(q=>'回答「'+q.question+'」：'+answers[q.id].answers[0]).join('\n');
    await sendQuestionReply(text);
    container.closeQuestion();
  });
  container.append(form);el.append(container);
  container.closeQuestion=()=>{
    container.replaceChildren();
    body.hidden=false;
    if(!body.dataset.raw)container.textContent=plain;
    updateQuestionJump();
  };
  updateQuestionJump();
}

async function steerWithPreview(threadId,turnId,input){
  const id='local-'+(++previewSequence);
  if(!state.config.redaction&&!state.config.maskingControl)upsertItem({id,type:'userMessage',content:input,steering:true},turnId);
  try{
    await rpc('turn/steer',{threadId,expectedTurnId:turnId,input});
    forgetSentImages(input);
  }catch(error){
    state.items.get(id)?.remove();state.items.delete(id);
    throw error;
  }
}

async function sendShared(text,answerOnly=false,submission){
  if(answerOnly&&(sendingShared||state.active?.status?.type==='active'||!state.active?.cageDigest||!state.active?.cageCount)){
    throw Error('请等原账号完成任务，再重新打开会话回答。');
  }
  const thread=state.active;
  if(sendingShared)return;
  if(thread.status?.type==='active')return toast('原账号还在执行此会话。请等待完成，或切回原账号。');
  if(!thread.cageDigest||!thread.cageCount)return toast('未能读取共享会话，请刷新后重试。');
  if(!answerOnly&&!submission)sessionView.cancelVoice();
  sendingShared=true;
  const input=submission?.parts||(answerOnly?[{type:"text",text}]:messageInput(text));
  const pending=createWorkingIndicator();
  $('#conversation').append(pending);
  try{
    const sharedParams={
      threadId:thread.cageRoot||thread.id,
      cwd:thread.cwd,sharedConversation:{owner:thread.cageOwner,revision:thread.id,digest:thread.cageDigest},
      input,...permissionTurnPolicy(thread.cwd,submission?.prepared.permission)
    };
    const result=submission
      ?await submission.prepared.dispatch(settings=>rpc('turn/start',{...sharedParams,...settings}))
      :await configuredRpc('turn/start',{...sharedParams,...turnModelSettings()},!answerOnly);
    if(state.active?.id!==thread.id)return;
    if(!answerOnly&&!submission&&draftText()===text&&!attachmentsBlocked()){$('#prompt').value='';uploads.reset();state.attachments=[];}
    forgetSentImages(input);resizePrompt();
    if(!answerOnly&&!submission){state.composerMentions=[];renderContextTray()}
    await openThread(result.threadId,{id:result.threadId,cwd:thread.cwd,cageOwner:accounts.current.id});
    refreshThreadsSoon();
  }catch(e){if(answerOnly)throw e;if(submission)recoverInput(submission);toast(e.message,6500);}
  finally{pending.remove();sendingShared=false;}
}

function deliveryKey(){
  // A newly selected thread can precede its draft binding. During a read
  // the logical root stays fixed even if the native writer changes.
  return opening||!state.active?draftKey:threadDraftKey(state.active);
}
function takeInput(text,persist=true){
  sessionView.cancelVoice();
  const prompt=$('#prompt');
  const sent={key:deliveryKey(),generation:composerDraftId,text,original:prompt.value,files:state.attachments,images:[...markedImages],
    mentions:state.composerMentions,parts:messageInput(text),uploads:uploads.reset()};
  state.attachments=[];prompt.value='';state.composerMentions=[];
  renderContextTray();resizePrompt(persist);
  return sent;
}
function recoverInput(sent){
  const {key,original,files,images,mentions}=sent;
  if(!key)return;
  if(deliveryKey()!==key){
    const saved=drafts.read(key);
    if(saved.text===original&&JSON.stringify(saved.attachments)===JSON.stringify(files))return;
    drafts.write(key,{unfinished:saved.unfinished,text:[original,saved.text].filter(Boolean).join('\n'),
      attachments:[...new Set([...files,...saved.attachments])],images:[...images,...saved.images]});
    return;
  }
  const prompt=$('#prompt');
  if(sent.generation!==composerDraftId&&prompt.value===original&&
    JSON.stringify(state.attachments)===JSON.stringify(files))return;
  prompt.value=[original,prompt.value].filter(Boolean).join('\n');
  uploads.restore(sent.uploads);
  state.attachments=uploads.paths;
  for(const [label,path] of images)if(!markedImages.has(label))markedImages.set(label,path);
  state.composerMentions=[...mentions,...state.composerMentions];
  renderContextTray();resizePrompt();
}
async function submitWhileOpening(){
  const target=opening,generation=composerDraftId,text=draftText(),input=$('#prompt');
  if(!text&&target.verified===state.active?.id&&$('#sendButton').dataset.submitMode==='pause')return interruptTurn(true);
  if(!text||attachmentsBlocked()||sendingCurrentDraft())return;
  if(!state.connected||!initialOptions)return toast(modelNotReady());
  if(plugins.parse(input.value)||/^\/goal(?:\s|$)/i.test(input.value.trim()))return toast(t('Wait for this chat to sync before running a command.'));
  const pending={draft:progress,key:draftKey};
  const current=()=>generation===composerDraftId&&draftKey===pending.key;
  pendingSends.add(pending);renderComposerProgress();
  const unavailable=()=>Error(t('Could not verify this chat. Check the conversation and send again.'));
  let submission,dispatched=false;
  try{
    const prepared=prepareTurn();
    // Until verification finishes keep the last saved draft on reload.
    submission={...takeInput(text,false),prepared};
    const head=await composeTarget(target,sharedMode,rpc);
    if(!current())return;
    if(!head||!events.visible(head.thread))throw unavailable();
    const {thread}=head;
    let turnId='';
    if(!foreignThread(thread)&&thread.status?.type==='active'){
      const latest=head.turnId?null:await latestThreadTurn(thread.id);
      if(!current())return;
      turnId=head.turnId||(latest?.status==='inProgress'&&latest.id);
      if(!turnId)throw unavailable();
    }
    if(!opening){
      if(state.active?.id!==thread.id||state.active.cageOwner!==thread.cageOwner)
        throw unavailable();
    }else{
      target.verified=thread.id;
      state.active={...(state.active?.id===thread.id?state.active:{}),...thread};
    }
    if(!state.connected||prepared.permission.scope!==(threadPermission()===null?null:permissionKey()))throw unavailable();
    if(foreignThread(thread)&&(sendingShared||thread.status?.type==='active'||!thread.cageDigest||!thread.cageCount))
      throw unavailable();
    saveDraft();
    dispatched=true;
    await deliverPrompt({...submission,turnId});
  }catch(error){
    if(!current())return;
    if(accessDenied(error)){
      dropDeniedHistory(target.id,state.active);
      showThreadReadError(false,()=>openThread(target.id,null,true,true,false,target.owner));
    }else toast(error.message,5200);
  }finally{
    if(submission&&!dispatched)recoverInput(submission);
    pendingSends.delete(pending);renderComposerProgress();
  }
}
async function submitPrompt(event){
  event.preventDefault();
  if($('#composer').inert||pauseBusy.has(state.active?.id))return;
  closeComposerAutocomplete();closePermissionMenu();
  if(opening)return submitWhileOpening();
  if(preview.waiting||loadingReadingId)return;
  const input=$('#prompt');
  const local=plugins.parse(input.value);
  if(local){
    const thread=state.active,original=input.value,generation=composerDraftId;
    const key=commandKey();
    if(commandSaves.has(key))return;
    const current=()=>generation===composerDraftId&&state.active?.id===thread?.id&&input.value===original;
    commandSaves.set(key,local.pending);
    syncAttachmentUploadControls();
    try{
      await local.run({thread,current,clear(){
        if(current()){input.value='';input.dispatchEvent(new Event('input',{bubbles:true}))}
      }});
    }catch(e){if(current())toast(e.message,5000)}
    finally{commandSaves.delete(key);syncAttachmentUploadControls()}
    return;
  }
  const command=input.value.trim().match(/^\/goal(?:\s+([\s\S]*))?$/i);
  if(command){openGoalCommand(command[1]);return}
  if(!draftText()){
    const mode=$('#sendButton').dataset.submitMode;
    if(mode==='pause')return interruptTurn(true);
    if(mode==='continue')return continueTurn();
    return;
  }
  return deliverPrompt();
}
async function deliverPrompt(submission){
  const input=$('#prompt');
  const text=submission?.text??draftText(),turnId=submission?.turnId??activeTurnId();
  const originThreadId=state.active?.id,originGeneration=composerDraftId;
  const originChanged=()=>originGeneration!==composerDraftId||Boolean(originThreadId&&state.active?.id!==originThreadId);
  if(!submission&&attachmentsBlocked())return;
  // A second submission during opening could create another thread or take
  // the first submission's one-shot options. Keep the new text editable.
  if(!submission&&!turnId&&sendingCurrentDraft())return toast(t('Sending… Waiting for Codex confirmation'));
  let prepared=submission?.prepared;
  if(!prepared&&!foreignThread(state.active)&&(!turnId||selectedModel())){
    try{
      prepared=prepareTurn();
    }catch(error){return toast(error.message)}
  }
  const pending={draft:progress,key:state.active?threadDraftKey(state.active):null};
  if(!submission){pendingSends.add(pending);renderComposerProgress()}
  try{
    if(foreignThread(state.active))return await sendShared(text,false,submission);
    const sent=submission||takeInput(text);
    const {parts,key:originalKey}=sent,generation=composerDraftId;
    const restoreInput=()=>recoverInput(sent);
    if(turnId&&state.active){let resumed=false;const steer=async(id,forceResume=false)=>{if(forceResume||state.active?.canAcceptDirectInput!==true){await resumeActiveThread();resumed=true;if(originChanged())throw createBridgeError('Turn recovery superseded by navigation',NO_ACTIVE_TURN)}await steerWithPreview(originThreadId,id,parts)};try{await steer(turnId);return}catch(error){if(originChanged()){restoreInput();return}let failure=error;if(!resumed&&bridgeErrorCode(error)===THREAD_NOT_FOUND){try{await steer(turnId,true);return}catch(resumeError){failure=resumeError}}if(bridgeErrorCode(failure)!==NO_ACTIVE_TURN){restoreInput();if(!failure?.silentTransportSwitch)toast(t(threadInputErrorMessage(failure)),5200);return}if(activeTurnId()===turnId)setActiveTurnId('');await syncActiveThread();if(originChanged()){restoreInput();return}const refreshed=activeTurnId();if(refreshed&&refreshed!==turnId){try{await steer(refreshed);return}catch(refreshError){if(originChanged()){restoreInput();return}if(bridgeErrorCode(refreshError)!==NO_ACTIVE_TURN){restoreInput();if(!refreshError?.silentTransportSwitch)toast(t(threadInputErrorMessage(refreshError)),5200);return}if(activeTurnId()===refreshed)setActiveTurnId('')}}}}
    if(originChanged()){restoreInput();return}
    if(turnId&&!state.active)setActiveTurnId('');
    if(!prepared){restoreInput();return toast(modelNotReady())}
    let optimisticId=null,device={};
    try{
      if(!state.active){
        device=await computer.prepare();
        if(generation!==composerDraftId||state.active){restoreInput();return}
        const startingProjectless=state.projectless,cwd=$('#projectPath').textContent.replace(/^~/,state.config.home);
        const res=await rpc('thread/start',{...device,cwd,model:prepared.model,...permissionThreadPolicy(prepared.permission),
          sessionStartSource:'startup',cageAutoTitle:true});
        if(generation!==composerDraftId){restoreInput();return}
        state.active={...res.thread,projectless:startingProjectless,cageShared:sharedMode&&sharedDirectory(cwd),cageOwner:accounts?.current.id};
        draftKey=threadDraftKey(state.active);
        pending.key=sent.key=draftKey;
        // Text composed while opening belongs to the newly created thread.
        if(input.value||state.attachments.length||uploads.unfinished.length){
          saveDraft();
          const saved=drafts.read(draftKey),previous=drafts.read(originalKey);
          if(saved.text===input.value&&saved.text===previous.text&&saved.attachments.length===state.attachments.length
            &&JSON.stringify(saved.attachments)===JSON.stringify(previous.attachments))drafts.write(originalKey,{});
        }
        rememberActiveThread(state.active);
        state.threads=[state.active,...state.threads.filter(t=>t.id!==state.active.id)];
        renderContextUsage();renderHeader();renderThreads();$('#conversation').innerHTML='';
      }else if(state.active.canAcceptDirectInput!==true)await resumeActiveThread();
      if(generation!==composerDraftId||originChanged()){restoreInput();return}
      const {id:threadId,cwd}=state.active;
      const policy=permissionTurnPolicy(cwd,prepared.permission);
      const optimistic={id:'local-'+Date.now(),type:'userMessage',content:parts};
      optimisticId=optimistic.id;
      // A protected submission can return different text. Wait for the
      // native item so an unmasked duplicate never remains in the transcript.
      if(!state.config.redaction&&!state.config.maskingControl)upsertItem(optimistic,'optimistic');
      const reconcile=!originThreadId&&autoContinue?.firstTurn();
      try{
        await startTurnWithIndicator({...device,threadId,input:parts,cwd,...policy,...(reconcile?{cageAutoContinue:true}:{})},prepared.dispatch);
      }finally{if(reconcile)reconcile()}
      forgetSentImages(parts);
    }catch(error){
      if(optimisticId){state.items.get(optimisticId)?.remove();state.items.delete(optimisticId)}
      restoreInput();
      if(!error?.silentTransportSwitch)toast(t(threadInputErrorMessage(error)),5200);
    }
  }finally{
    if(!submission){pendingSends.delete(pending);renderComposerProgress()}
  }
}
function threadSummarySignature(threads){return JSON.stringify(threads.map(thread=>[thread.id,thread.cageOwner,thread.cageLastWriter,threadWriter(thread),thread.cwd,thread.updatedAt,thread.recencyAt,thread.status,thread.name,thread.cageLastReply?.id,thread.gitInfo?.branch]))}
function applyThreadSummaries(threads){threads=threads.filter(events.visible);
  for(const thread of threads){
    const viewing=viewingThread(thread)&&displayedReply(state.active)===thread.cageLastReply?.id;
    reading.observe(thread,thread.cageLastReply,{viewing});
  }
  const nextSignature=threadSummarySignature(threads),changed=nextSignature!==threadListSignature;threadListSignature=nextSignature;state.threads=threads;const summary=state.active&&threads.find(thread=>thread.id===state.active.id);if(summary){const {turns,status:previousStatus,cwd,name,preview}=state.active;
    Object.assign(state.active,summary,{turns});
    if(cwd!==summary.cwd&&summary.cwd)renderHeader();
    else if(name!==state.active.name||preview!==state.active.preview)renderThreadTitle();
    if(foreignThread(summary)&&previousStatus?.type==='active')state.active.cageWasRunning=true;
    if(previousStatus?.type==='notLoaded')void subscribeToLoadedThread(summary);if(summary.status?.type==='active')scheduleActiveThreadSync(0)}if(changed)renderThreads()}
function scheduleThreadListRefresh(delay=THREAD_LIST_POLL_MS){clearTimeout(threadListTimer);threadListTimer=setTimeout(refreshThreadList,document.visibilityState==='hidden'?Math.max(delay,8000):delay)}
async function refreshThreadList(){
  if(initialListing||threadListInFlight){scheduleThreadListRefresh(1000);return}
  threadListInFlight=true;
  const load=initialLoad,ticket=preview.begin();
  try{
    const result=await historyPages.first();
    if(load===initialLoad)acceptFirstPage(result,ticket);
  }catch(error){if(load===initialLoad)profilesChanged(error)}finally{threadListInFlight=false;scheduleThreadListRefresh()}
}
function refreshThreadsSoon(){scheduleThreadListRefresh(600)}
function resetActiveThreadSync(){activeThreadSyncGeneration++;clearTimeout(activeThreadSyncTimer);activeThreadSyncTimer=null;activeThreadSyncSignature=''}
function scheduleActiveThreadSync(delay=ACTIVE_THREAD_SYNC_IDLE_MS){clearTimeout(activeThreadSyncTimer);if(!state.active)return;activeThreadSyncTimer=setTimeout(syncActiveThread,document.visibilityState==='hidden'?Math.max(delay,6000):delay)}
async function latestThreadTurn(threadId){
  const epoch=workerEpoch;
  const live=await rpc('host/thread/live',{threadId}).catch(()=>null);
  // A disconnected worker looks like an empty live result. Never retry its
  // private thread ID on the replacement worker.
  if(epoch!==workerEpoch)throw transportSwitchError();
  if(live?.active&&live.turn){
    // A live record can outlive the turn it describes; only the thread status proves it is still running.
    const {thread}=await rpc('thread/read',{threadId,includeTurns:false});
    const known=thread?.status?.type;
    if(known&&known!=='active'&&!['idle','notLoaded','systemError'].includes(known))return null;
    if(known==='active'){
      if(live.beforeRestart&&activeTurnId()&&activeTurnId()!==live.turn.id)return null;
      return live.turn;
    }
    if(activeTurnId()&&activeTurnId()!==live.turn.id)return null;
    return {...live.turn,status:'interrupted',restartInterrupted:Boolean(live.beforeRestart),staleLive:!live.beforeRestart,
      items:live.turn.items.map(item=>item.status==='inProgress'?{...item,status:'interrupted'}:item)};
  }
  try{const result=await rpc('thread/turns/list',{threadId,limit:1,sortDirection:'desc',itemsView:'full'});return result.data?.[0]||null}catch(error){
    if(/not materialized yet.*before first user message/i.test(error.message))return null;
    throw error;
  }
}
function activeTurnId(){return $('#sendButton')?.dataset.turnId||''}
async function queueRequest(params){
  const epoch=queueEpoch;
  const snapshot=await (params.action==='add'?configuredRpc('host/queue',params):rpc('host/queue',params));
  if(epoch===queueEpoch)renderQueue(snapshot);
}
function refreshQueue(){
  const threadId=state.active?.id;
  if(threadId&&state.connected&&!foreignThread(state.active))void queueRequest({threadId,action:'list'}).catch(()=>{});
}
function renderQueue({threadId,items,error,revision}){
  if(threadId!==state.active?.id||!Array.isArray(items))return;
  // HTTP replies and the event stream may arrive in either order.
  if(Number.isSafeInteger(revision)){
    if(revision<=queueRevision)return;
    queueRevision=revision;
  }
  const list=$('#pendingTurns');list.hidden=!items.length;list.replaceChildren();
  const action=(row,label,params)=>{
    const btn=createControl('button');btn.type='button';btn.className='cage-action';btn.textContent=label;
    btn.onclick=()=>{
      if(params.action==='edit'){
        const original=splitAttachments(params.text);
        const text=prompt('修改消息',original.text);if(text===null)return;
        params.text=attachedText(text.trim(),original.paths);if(!params.text)return;
      }
      queueRequest({threadId,...params}).catch(e=>toast(e.message));
    };
    row.append(btn);
  };
  if(error&&items.length){list.append(error);action(list,'继续',{action:'retry',id:items[0].id});}
  items.forEach(({id,text},i)=>{
    const row=document.createElement('div'),name=document.createElement('span');
    const parsed=splitAttachments(text);
    name.replaceChildren(ui`${i+1}. ${parsed.text}`);row.append(name);
    for(const path of parsed.paths)row.append(attachmentCard(path));
    if(i)action(row,'上移',{action:'up',id});
    action(row,'编辑',{action:'edit',id,text});action(row,'删除',{action:'remove',id});list.append(row);
  });
}
$('#enqueue').onclick=async()=>{
  if(loadingReadingId||preview.waiting)return;
  const threadId=state.active?.id,turnId=activeTurnId(),prompt=$('#prompt'),text=draftText();
  if(!threadId||!turnId||!text||attachmentsBlocked()||plugins.parse(prompt.value))return;
  const parts=messageInput(text),draft=composerDraftId;
  enqueuing=true;syncAttachmentUploadControls();
  try{
    await queueRequest({threadId,turnId,action:'add',input:parts,settings:turnModelSettings()});
    if(draft!==composerDraftId)return;
    if(state.active?.id===threadId&&draftText()===text&&!attachmentsBlocked()){prompt.value='';uploads.reset();state.attachments=[];state.composerMentions=[];renderContextTray();resizePrompt();}
    forgetSentImages(parts);
  }catch(e){toast(e.message);}
  finally{enqueuing=false;syncAttachmentUploadControls();}
};

// Only a user-requested pause in this tab can offer continuation.
const pauseKey=id=>preferenceKey('paused-turn:'+id);
function pausedTurn(id){
  try{return sessionStorage.getItem(pauseKey(id))}catch{return null}
}
function observePause(id,turn,latest=false){
  if(!id||!turn?.id)return;
  if(interruptPending(id,turn.id)&&['interrupted','completed','failed'].includes(turn.status))
    interruptReceipts.delete(id);
  const saved=pausedTurn(id),next=pauseAfterTurn(saved,turn,latest);
  if(next===saved)return;
  if(next)sessionStorage.setItem(pauseKey(id),next);
  else sessionStorage.removeItem(pauseKey(id));
  if(state.active?.id===id)syncComposerSubmitState();
}
function readyPause(){
  const thread=state.active;
  if(!thread?.id||foreignThread(thread)||activeTurnId()||opening||loadingReadingId||preview.waiting)return null;
  const saved=pausedTurn(thread.id);
  return saved?.startsWith('ready:')?saved:null;
}
// A menu can outlive the turn it was opened for. Bind each action to the
// original conversation and turn, including the confirmed pause marker.
function turnActions(thread,close){
  const id=thread?.id,turnId=activeTurnId(),saved=readyPause(),generation=composerDraftId;
  if(!id||id!==state.active?.id||foreignThread(thread)||foreignThread(state.active)||
     pauseBusy.has(id)||interruptPending(id,turnId)||opening||(!turnId&&!saved))return [];
  function action(label,run){
    const button=createControl('button',{className:'cage-action',textContent:t(label)});
    button.onclick=()=>{
      close();setMobileSidebarOpen(false);
      if(generation!==composerDraftId||state.active?.id!==id||activeTurnId()!==turnId||
        readyPause()!==saved)return toast(t('Conversation changed. Check the latest message.'));
      void run();
    };
    return button;
  }
  if(!turnId)return draftText()?[action('Continue paused task',continueTurn)]:[];
  return [...(draftText()?[action('Pause task',()=>interruptTurn(true))]:[]),
    action('Stop',()=>interruptTurn(false))];
}
function interruptPending(id,turnId){
  return Boolean(turnId&&interruptReceipts.get(id)?.turnId===turnId);
}
// A bridge failure can follow a successful write. Never replay that write.
function requestRejected(error){
  return typeof error.code==='string'&&!/timed? ?out|exited|shutting down|disconnect|connection|bridge request failed|fetch failed/i.test(error.message);
}
async function interruptTurn(pause){
  const thread=state.active,id=thread?.id,turnId=activeTurnId();
  if(!id||!turnId||foreignThread(thread)||pauseBusy.has(id)||interruptPending(id,turnId))return;
  pauseBusy.add(id);
  // Track the target even if another conversation is visible at receipt time.
  const receipt={turnId};
  interruptReceipts.set(id,receipt);
  try{
    if(pause)sessionStorage.setItem(pauseKey(id),turnId);
    else if(pausedTurn(id))sessionStorage.removeItem(pauseKey(id));
    syncComposerSubmitState();
    await rpc('turn/interrupt',{threadId:id,turnId});
    // The receipt can precede the terminal event. Allow a manual retry if
    // neither the event nor polling confirms the interruption.
    if(interruptReceipts.get(id)===receipt){
      setTimeout(()=>{
        if(interruptReceipts.get(id)!==receipt)return;
        interruptReceipts.delete(id);
        if(state.active?.id===id)syncComposerSubmitState();
      },5000);
    }
  }catch(error){
    interruptReceipts.delete(id);
    if(requestRejected(error)&&pausedTurn(id)===turnId)
      sessionStorage.removeItem(pauseKey(id));
    if(state.active?.id!==id||activeTurnId()!==turnId)return;
    if(bridgeErrorCode(error)===NO_ACTIVE_TURN)setActiveTurnId('');
    else if(!error.silentTransportSwitch)toast(t(threadInputErrorMessage(error)),5200);
  }finally{
    pauseBusy.delete(id);syncComposerSubmitState();
    if(state.active?.id===id)scheduleActiveThreadSync(0);
  }
}
async function continueTurn(){
  const thread=state.active,id=thread?.id,saved=readyPause(),generation=composerDraftId;
  if(!saved||pauseBusy.has(id)||sendingCurrentDraft())return;
  const current=()=>generation===composerDraftId&&state.active?.id===id&&readyPause()===saved;
  pauseBusy.add(id);syncComposerSubmitState();
  let dispatched=false;
  try{
    const prepared=prepareTurn(false);
    const resumed=await resumeActiveThread();
    if(!current())return;
    if(resumed.thread.id!==id||resumed.thread.status?.type!=='idle')throw Error(t('Wait for the conversation to be idle.'));
    const {data}=await rpc('thread/turns/list',{threadId:id,limit:1,sortDirection:'desc',itemsView:'notLoaded'});
    if(!current())return;
    const last=data[0];
    if(!last||'ready:'+last.id!==saved||last.status!=='interrupted'){
      sessionStorage.removeItem(pauseKey(id));
      return toast(t('Conversation changed. Check the latest message.'));
    }
    const policy=permissionTurnPolicy(thread.cwd,prepared.permission);
    // Consume before dispatch. A lost response must not trigger a replay.
    sessionStorage.removeItem(pauseKey(id));
    dispatched=true;
    await startTurnWithIndicator({threadId:id,input:[{type:'text',text:t('Continue the paused task. Check existing results first and avoid repeating completed actions.')}],
      cwd:thread.cwd,...policy},prepared.dispatch);
  }catch(error){
    const rejected=requestRejected(error);
    if(dispatched&&rejected&&!pausedTurn(id)&&
       (state.active?.id!==id||!activeTurnId()))sessionStorage.setItem(pauseKey(id),saved);
    if(state.active?.id===id)toast(dispatched&&!rejected?
      t('Could not confirm whether the task resumed. Check the latest message before retrying.'):error.message);
  }finally{
    pauseBusy.delete(id);syncComposerSubmitState();
    if(state.active?.id===id)scheduleActiveThreadSync(0);
  }
}

guardComposerButton($('#sendButton'),$('#prompt'),()=>JSON.stringify([
  composerDraftId,state.active?.id,activeTurnId(),readyPause(),$('#sendButton').dataset.submitMode,draftText()
]));
function syncComposerSubmitState(){
  const local=plugins.parse($('#prompt').value),active=activeTurnId(),draft=draftText();
  const {id,label,icon}=composerAction(active,draft,readyPause(),local);
  $('#enqueue').hidden=Boolean(local)||!active||!draft;
  const button=$('#sendButton');
  button.dataset.submitMode=id;
  button.classList.toggle('steer',id==='steer');
  button.innerHTML=codexIcon(icon);
  setIconLabel(button,t(label));
  syncAttachmentUploadControls();
}
function syncTurnWorkingIndicator(snapshot){
  const root=$('#conversation'),current=root.querySelector('.turn-working');
  const turnId=state.connected?activeTurnId():'';
  const previousTurn=current?.closest('[data-turn-id]');
  // Only a pending send (outside a timeline) can supply a provisional start.
  const pendingStart=current&&!previousTurn?current.startedAtMs:undefined;
  const start=turnId?workingClock.start(state.active?.id,snapshot||{id:turnId},pendingStart):null;
  if(current&&previousTurn?.dataset.turnId===turnId){
    updateWorkingTime(current,start);
    return;
  }
  current?.remove();
  if(previousTurn&&!previousTurn.querySelector('.turn-event-stream > *, .turn-final-slot > *'))previousTurn.remove();
  if(!turnId)return;
  const turn=ensureTurnTimeline(turnId,root);
  turn.append(createWorkingIndicator(start));
}
async function startTurnWithIndicator(params,dispatch){
  const pending=createWorkingIndicator();
  $('#conversation').append(pending);
  scrollBottom();
  try{
    const result=await dispatch(settings=>rpc('turn/start',{...params,...settings}));
    // A start notification may beat the RPC reply. Accept a more precise
    // timestamp for that same turn without reviving a completed turn.
    const turn=result?.turn;
    if(state.active?.id===params.threadId){
      if(opening)opening.writes++;
      if(turn?.status==='completed'&&turn.items?.length)syncTurnSnapshot(turn,params.threadId);
      // The user item can arrive before the native acceptance receipt.
      const prompt=turn?.id&&$('#conversation').querySelector('[data-plugin-turn="'+CSS.escape(turn.id)+'"]');
      if(prompt)plugins.userMessage(prompt);
    }
    if(state.active?.id===params.threadId&&turn?.status==='inProgress'
      &&(pending.isConnected||activeTurnId()===turn.id)){
      syncTurnRuntime(turn);
    }
  }finally{
    pending.remove();
  }
}
function updateWorkingTime(indicator,start){
  indicator.startedAtMs=start;
  const text=elapsedSeconds(start)+'s';
  if(indicator.dataset.elapsed!==text)indicator.dataset.elapsed=text;
}
function createWorkingIndicator(start=Date.now()){
  const indicator=document.createElement('div');
  indicator.className='turn-working';
  updateWorkingTime(indicator,start);
  const timer=setInterval(()=>{
    if(!indicator.isConnected){clearInterval(timer);return}
    updateWorkingTime(indicator,indicator.startedAtMs);
  },1000);
  indicator.setAttribute('role','status');
  indicator.innerHTML='<span class="turn-working-spinner" aria-hidden="true"></span><span data-i18n-ui>Working...</span>';
  return indicator;
}
// Editing changes conversation history only. Files on disk are not restored.
function userMessageText(item){return item?.content?textFromInput(item.content):''}
function attachUserMessageActions(el,item,turnId){
  const actions=el.querySelector('.user-message-actions');
  if(!actions)return;
  const owner=state.active?.id;
  actions.hidden=!turnId||!owner||String(item.id).startsWith('local-');
  const edit=actions.querySelector('.user-edit'),fork=actions.querySelector('.user-fork');
  edit.hidden=el.classList.contains('supervisor-turn');
  edit.title='Edit this message and send it again';
  edit.onclick=event=>{event.stopPropagation();void openUserMessageEditor(el,item,turnId,owner)};
  fork.hidden=!!foreignThread(state.active)||turnId?.startsWith('shared-');
  fork.title='Fork a new conversation through this turn';
  fork.onclick=event=>{event.stopPropagation();void forkUserMessage(fork,owner,turnId)};
}
const pendingForks=new Set();
async function forkUserMessage(button,threadId,turnId){
  const generation=composerDraftId;
  const current=()=>generation===composerDraftId&&state.active?.id===threadId&&!foreignThread(state.active);
  if(!button.isConnected||!current()||pendingForks.has(threadId))return;
  if(activeTurnId()===turnId)return toast(t('Wait for this turn to finish before forking.'));
  if(uploading())return toast(t('Wait for uploads to finish before forking.'));
  pendingForks.add(threadId);
  button.disabled=true;
  try{
    const {thread}=await rpc('thread/fork',{threadId,lastTurnId:turnId,deferGoalContinuation:true});
    if(!thread?.id||thread.id===threadId)throw Error(t('Could not confirm the fork. Check the conversation list.'));
    if(current())await openThread(thread.id,thread);
  }catch(error){
    if(current())toast(t(threadInputErrorMessage(error)),5200);
  }finally{
    pendingForks.delete(threadId);
    button.disabled=false;
    refreshThreadsSoon();
  }
}
async function openUserMessageEditor(el,item,turnId,threadId){
  const generation=composerDraftId;
  const current=()=>state.active?.id===threadId&&generation===composerDraftId;
  if(!current()||!el.isConnected||el.classList.contains('supervisor-turn'))return;
  const bubble=el.querySelector('.user-bubble');
  if(!bubble||!threadId||!turnId||bubble.querySelector('.user-message-edit'))return;
  const message=bubble.querySelector('.user-message'),original=splitAttachments(userMessageText(item));
  const box=document.createElement('div');
  box.className='user-message-edit';
  const area=createControl('textarea');
  area.className='user-message-input';
  area.rows=1;
  controlModel(area).value=original.text;
  const actions=document.createElement('div');
  actions.className='user-message-edit-actions';
  const cancel=createControl('button'),save=createControl('button');
  cancel.type=save.type='button';
  cancel.className='user-edit-cancel';
  cancel.textContent=t('Cancel');
  save.className='user-edit-save';
  save.textContent=t('Save and resend');
  actions.append(cancel,save);
  if(el.dataset.steering){
    const note=document.createElement('small');
    note.textContent='重发将在当前会话中替换这一轮，并带上本轮之前的要求。';
    box.append(note);
  }
  box.append(area,actions);
  const grow=()=>{area.style.height='auto';area.style.height=`${Math.min(240,area.scrollHeight)}px`};
  const close=()=>{box.remove();message.hidden=!message.textContent};
  const resend=async()=>{
    const edited=attachedText(area.value.trim(),original.paths);
    if(!edited){area.focus();return}
    if(save.disabled||!current()||!box.isConnected)return;
    if(activeTurnId())return toast('请等待任务结束后再编辑。');
    if(uploading())return toast('请等附件上传完成后再编辑。');
    save.disabled=cancel.disabled=area.disabled=true;
    save.textContent='正在重发…';
    try{
      const result=await configuredRpc('host/edit',{threadId,beforeTurnId:turnId,messageId:item.id,
        messageIndex:el.dataset.steering?[...el.closest('[data-turn-id]').querySelectorAll('[data-steering]')].indexOf(el)+1:0,
        originalText:userMessageText(item),text:edited,settings:{
        ...turnModelSettings(),
        ...permissionTurnPolicy(state.active.cwd)
      }});
      refreshThreadsSoon();
      if(!current())return;
      preview.remove(threadId);forgetHistory(state.active);
      const draft=$('#prompt').value,images=new Map(markedImages),mentions=state.composerMentions,files=state.attachments;
      if(result.threadId!==threadId||result.forked)return toast('重发结果异常，请刷新核对原会话。');
      const opened=await openThread(threadId,state.active,false,true);
      if(!opened){toast('消息已提交，请重新打开会话查看。');return;}
      if(state.active?.id===result.threadId){
        if(!$('#prompt').value || $('#prompt').value===draft){
          $('#prompt').value=draft;
          for(const [label,path] of images)markedImages.set(label,path);
          state.attachments=files;state.composerMentions=mentions;renderContextTray();resizePrompt();
        }
      }
    }catch(error){
      save.disabled=cancel.disabled=area.disabled=false;
      save.textContent=t('Save and resend');
      toast(threadInputErrorMessage(error),5200);
    }
  };
  area.oninput=grow;
  area.onkeydown=event=>{
    if(event.key==='Escape'&&!save.disabled){event.preventDefault();close()}
    else if(event.key==='Enter'&&(event.metaKey||event.ctrlKey)){event.preventDefault();void resend()}
  };
  cancel.onclick=close;
  save.onclick=()=>void resend();
  message.hidden=true;
  bubble.append(box);
  grow();
  area.focus();
  area.setSelectionRange(area.value.length,area.value.length);
}
function setActiveTurnId(turnId='',snapshot){const button=$('#sendButton');if(!button)return;button.dataset.turnId=turnId||'';syncComposerSubmitState();syncTurnWorkingIndicator(snapshot)}
function linkedSideActivity(turn){
  return turn?.rootTurnId&&turn.rootTurnId!==turn.id&&turn.items?.length&&turn.items.every(item=>
    item.type==='subAgentActivity'||(item.type==='collabAgentToolCall'&&item.tool==='spawnAgent'));
}
function threadRuntimeTurn(thread){
  const last=thread.turns?.at(-1);
  // An auxiliary record at the end of a history page cannot settle the
  // in-progress root turn. Only use the explicit link in an active thread.
  if(thread.status?.type==='active'&&linkedSideActivity(last)){
    return thread.turns.findLast(t=>t.id===last.rootTurnId&&t.status==='inProgress')||last;
  }
  return last;
}
function syncTurnRuntime(turn){
  if(linkedSideActivity(turn)&&activeTurnId()===turn.rootTurnId)return;
  observePause(state.active?.id,turn,true);
  if(turn?.status==='inProgress')setActiveTurnId(turn.id,turn);
  else if(turn?.id){
    workingClock.finish(state.active?.id,turn.id);
    if(activeTurnId()===turn.id)setActiveTurnId('');
  }
}
function syncTurnSnapshot(turn,threadId=state.active?.id){if(!turn||!threadId||threadId!==state.active?.id)return false;const root=$('#conversation'),turns=state.active.turns||[],index=turns.findIndex(existing=>existing.id===turn.id);if(index<0)turns.push(turn);else turns[index]=turn;state.active.turns=turns;root.querySelectorAll('.conversation-loading').forEach(node=>node.remove());renderTurn(turn,root);syncTurnRuntime(turn);scrollBottom();return true}
function syncActiveThread(){
  if(!state.connected)return Promise.resolve();
  if(activeThreadSyncPromise&&activeThreadSyncPromiseGeneration===activeThreadSyncGeneration){
    return activeThreadSyncPromise;
  }
  activeThreadSyncPromiseGeneration=activeThreadSyncGeneration;
  const pending=runActiveThreadSync().finally(()=>{
    if(activeThreadSyncPromise===pending)activeThreadSyncPromise=null;
  });
  activeThreadSyncPromise=pending;
  return pending;
}
const interruptedNotices=new Set();
async function runActiveThreadSync(){
  if(!state.active||preview.waiting||loadingReadingId)return;
  const ticket=preview.begin();
  const generation=activeThreadSyncGeneration,threadId=state.active.id;
  const current=()=>generation===activeThreadSyncGeneration&&threadId===state.active?.id;
  let nextDelay=ACTIVE_THREAD_SYNC_IDLE_MS;
  try{
    if(!$('#pendingTurns').hidden)refreshQueue();
    if(foreignThread(state.active)){
      if(state.active.status?.type==='active'||state.active.cageWasRunning){
        const active=state.active;
        const writerFrom=active.turns?.[active.cagePriorTurns||0]?.id;
        const {thread}=await rpc('cage/read',{cageRecent:true,cageWindow:true,includeActivity:true,
          threadId,owner:active.cageOwner,writerFrom});
        if(current()&&active===state.active&&writerFrom!==active.turns?.[active.cagePriorTurns||0]?.id){
          // The user extended the window while we were reading it. Never
          // replace the larger window with this older request's short tail.
          nextDelay=0;
          return;
        }
        if(current()&&thread.id===threadId&&state.active===active&&
          (thread.cageDigest!==active.cageDigest||thread.cageActivityRevision!==active.cageActivityRevision||
           !thread.cagePriorPending&&thread.cageActivityMissing!==active.cageActivityMissing)){
          // The live writer may change during pagination. Keep only the
          // already verified immutable prefix for this exact writer.
          if(thread.cagePriorPending&&active.cagePriorTurns&&thread.cageRoot===active.cageRoot&&thread.cageOwner===active.cageOwner){
            thread.turns=active.turns.slice(0,active.cagePriorTurns).concat(thread.turns);
            for(const field of ['cagePriorTurns','cagePriorPending','cagePriorCursor','cageActivityMissing'])
              thread[field]=active[field];
          }
          if(state.turnWindow?.start>=thread.turns.length)state.turnWindow=null;
          state.active=thread;
          renderThreadTitle();
          preview.save(thread,ticket);
          rememberHistory(thread);
          renderSharedHistory(thread);
          renderThread(thread);
          if(!conversationViewport.following&&displayedReply(thread)&&displayedReply(thread)!==displayedReply(active))
            showReplyHint(true);
          readVisibleReply();
        }
        if(current())state.active.cageWasRunning=thread.status.type==='active';
      }
      return;
    }
    const turn=await latestThreadTurn(threadId);
    if(!current()||!turn)return;
    const signature=JSON.stringify(turn);
    nextDelay=turn.status==='inProgress'?ACTIVE_THREAD_SYNC_ACTIVE_MS:ACTIVE_THREAD_SYNC_IDLE_MS;
    if(signature===activeThreadSyncSignature)return;
    activeThreadSyncSignature=signature;
    const before=displayedReply(state.active);
    syncTurnSnapshot(turn,threadId);
    if(!conversationViewport.following&&displayedReply(state.active)!==before)showReplyHint(true);
    readVisibleReply();
    if(turn.status!=='inProgress'){rememberHistory(state.active);preview.save(state.active,ticket)}
    if(turn.restartInterrupted||turn.staleLive){
      if(!interruptedNotices.has(turn.id)){
        interruptedNotices.add(turn.id);
        toast(turn.restartInterrupted?'服务已重启，上一轮任务已中断。请检查修改后再继续。':'上一轮任务已不再运行，界面已同步为中断。',6500);
      }
    }
  }catch(error){
    if(current()&&foreignThread(state.active)&&accessDenied(error)){
      const summary=state.active,owner=summary.cageOwner,id=summary.cageRoot||threadId;
      dropDeniedHistory(id,summary);
      showThreadReadError(false,()=>openThread(id,null,true,true,false,owner));
    }
    // The next poll retries without assuming that a network error ended the turn.
  }finally{
    if(current())scheduleActiveThreadSync(nextDelay);
  }
}
function resizePrompt(persist=true){if(persist)saveDraft();const e=$('#prompt');e.style.height='auto';e.style.height=Math.min(190,e.scrollHeight)+'px';syncComposerSubmitState()}
const conversationViewport=globalThis.__cageEarlyHistory?.viewport||conversationScroll($('#conversation'),$('#backToLatest'));
// Plugin records can arrive after a confirmed render and grow turns above
// the last reply. Only readers already following the tail should move.
new MutationObserver(records=>{
  if(conversationViewport.following&&records.some(r=>r.target.classList?.contains('user-message-records')))
    conversationViewport.update();
}).observe($('#conversation'),{childList:true,subtree:true});
function scrollBottom(){conversationViewport.update()}
function scrollOpenedThreadToBottom(){conversationViewport.latest()}
function escapeHtml(v=''){return String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
function toast(text,duration=2200){const e=$('#toast');e.replaceChildren(text??'');e.classList.add('show');clearTimeout(toast.t);toast.t=setTimeout(()=>e.classList.remove('show'),duration)}
const latestPlans=new Map();
autoRefresh($('#sidebarUsage'),()=>loadAccountUsage(false),60000);
function syncSummaryPanel(){
  const thread=state.active;
  $('#summaryWorkspace').textContent=state.projectless?'No project':($('#projectName').textContent||'Local workspace');
  $('#summaryBranch').textContent=state.projectless?'':state.workspaceContext?.branch||thread?.gitInfo?.branch||
    (thread?.source==='remote'?'Remote workspace':'Local workspace');
  const profile=accounts?.profiles.find(p=>p.id===thread?.cageOwner)||accounts?.current;
  const history=(thread?.turns||[]).flatMap(t=>t.items||[]);
  const actions=history.filter(i=>i.sharedHistory&&i.type!=='userMessage'&&i.type!=='agentMessage').length;
  const source=uiList([profile?.name,thread?.cwd||state.workspaceContext?.cwd,
    actions?ui`已恢复 ${actions} 条历史操作`:null]);
  $('#summarySource').replaceChildren(source.hasChildNodes()?source:'本地工作区');
  const plan=$('#summaryPlan'),steps=latestPlans.get(thread?.id);
  plan.replaceChildren();
  if(steps?.length){
    for(const {step,status} of steps){
      const row=document.createElement('div');
      row.className='plan-step';
      row.dataset.status=status;
      row.innerHTML=codexIcon(status==='completed'?'check':status==='inProgress'?'circleDot':'circle');
      row.firstElementChild.setAttribute('role','img');
      row.firstElementChild.setAttribute('aria-label',status==='completed'?'已完成':status==='inProgress'?'进行中':'待处理');
      row.append(step);
      plan.append(row);
    }
  }else{
    plan.textContent=history.findLast(i=>i.type==='plan'&&i.text)?.text||'当前会话还没有计划。';
  }
  renderSideTasks();
}
$('#summarySchedules').onclick=()=>{setSummaryPanelOpen(false);openSettings('schedules')};
$('#summaryBrowser').onclick=openBrowserPanel;
$('#summaryTasks').onclick=()=>{setSummaryPanelOpen(false);$('#taskCenterButton').click()};

function overlayPanelsEnabled(){return matchMedia('(max-width:1200px)').matches}
function setOverlayBackgroundInert(inert){
  $('.topbar').inert=inert;
  $('#sidebar').inert=inert;
  const contentInert=inert||document.body.classList.contains('mobile-sidebar-open');
  $('.conversation-shell').inert=contentInert;
  $('.bottom-panel').inert=contentInert;
}
function focusPanel(panel,closeButton){if(!overlayPanelsEnabled())return;setOverlayBackgroundInert(true);panel.setAttribute('aria-modal','true');requestAnimationFrame(()=>closeButton.focus())}
function restorePanelFocus(panel,target){panel.setAttribute('aria-modal','false');if(!document.body.classList.contains('side-panel-open')&&!document.body.classList.contains('summary-panel-open'))setOverlayBackgroundInert(false);if(overlayPanelsEnabled()&&target?.isConnected)requestAnimationFrame(()=>target.focus())}
function syncOverlayPanelMode(){const overlay=overlayPanelsEnabled(),sideOpen=document.body.classList.contains('side-panel-open'),summaryOpen=document.body.classList.contains('summary-panel-open');setOverlayBackgroundInert(overlay&&(sideOpen||summaryOpen));$('#sidePanel').setAttribute('aria-modal',String(overlay&&sideOpen));$('#summaryPanel').setAttribute('aria-modal',String(overlay&&summaryOpen));if(overlay){const panel=summaryOpen?$('#summaryPanel'):sideOpen?$('#sidePanel'):null,close=summaryOpen?$('#closeSummaryPanel'):sideOpen?$('#closeSidePanel'):null;if(panel&&close&&!panel.contains(document.activeElement))requestAnimationFrame(()=>close.focus())}renderChanges()}
function setBrowserStatus(text,tone='ready'){const status=$('#browserStatus');status.dataset.tone=tone;$('#browserStatusText').textContent=text}
function updateBrowserControls(){const current=browserState.history[browserState.index]||'';$('#browserBack').disabled=browserState.index<=0;$('#browserForward').disabled=browserState.index<0||browserState.index>=browserState.history.length-1;$('#browserRefresh').disabled=!current;for(const link of [$('#browserOpenExternal'),$('#browserNoticeExternal')]){link.hidden=!current;if(current)link.href=current}}
function showBrowserNotice(title,description){$('#browserNoticeTitle').textContent=title;$('#browserNoticeDescription').textContent=description;$('#browserNotice').hidden=false;$('#browserLoading').hidden=true;$('#browserFrameShell').setAttribute('aria-busy','false');setBrowserStatus(title,'error')}
function finishBrowserLoad(requestId){if(requestId!==browserState.loadRequest)return;clearTimeout(browserState.loadTimer);$('#browserLoading').hidden=true;$('#browserNotice').hidden=true;$('#browserFrameShell').setAttribute('aria-busy','false');setBrowserStatus($('#remoteGuide').hidden?'页面空白时，请检查网站是否允许嵌入。':'容器浏览器 若已登录仍空白，请检查 WEBUI_ORIGINS。','loaded')}
function navigateBrowser(value,{push=true}={}){const result=normalizeBrowserUrl(value);if(result.error){showBrowserNotice('Invalid address',result.error);$('#browserUrl').setAttribute('aria-invalid','true');return false}
  if(!clearAnnotations.canLeave()){
    $('#browserUrl').value=browserState.history[browserState.index]||'';
    return false;
  }
  clearAnnotations();const url=result.url;$('#browserUrl').removeAttribute('aria-invalid');$('#browserUrl').value=url;if(push&&browserState.history[browserState.index]!==url){browserState.history=browserState.history.slice(0,browserState.index+1);browserState.history.push(url);browserState.index=browserState.history.length-1}const requestId=++browserState.loadRequest,frame=$('#browserFrame');clearTimeout(browserState.loadTimer);$('#browserEmpty').hidden=true;$('#browserNotice').hidden=true;$('#browserLoading').hidden=false;frame.hidden=false;frame.setAttribute('sandbox',browserSandboxFor(url,location.href));$('#browserFrameShell').setAttribute('aria-busy','true');setBrowserStatus('Loading page...','loading');updateBrowserControls();frame.onload=()=>finishBrowserLoad(requestId);frame.onerror=()=>requestId===browserState.loadRequest&&showBrowserNotice('Page could not be loaded','The site did not complete the embedded request. Open it externally to continue.');frame.src=url;browserToolsView.save();browserState.loadTimer=setTimeout(()=>{if(requestId===browserState.loadRequest)showBrowserNotice('Page may have blocked embedding','This site did not finish loading in the panel. It may block embedded browsers; you can open it externally instead.')},10000);return true}
function moveBrowserHistory(delta){const next=browserState.index+delta;if(next<0||next>=browserState.history.length)return;if(navigateBrowser(browserState.history[next],{push:false})){browserState.index=next;browserToolsView.save();updateBrowserControls()}}
function openBrowserPanel(){const tab=$('#utilityTab');tab.textContent='Browser';tab.dataset.sidePanelTab='browser';tab.hidden=false;setSidePanelOpen(true,false);setSidePanelView('browser','Browser');updateBrowserControls();if(browserState.index<0&&!overlayPanelsEnabled())requestAnimationFrame(()=>$('#browserUrl').focus())}
function setSidePanelView(view,title,section){
  $('#sessionPanel').hidden=view!=='session';
  if(view==='session')void sessionView.render(true);
  $('#gitPanel').hidden=view!=='git';
  if(view==='git')void gitView.render(true,undefined,section);
  const launcher=view==='launcher',review=view==='review',files=view==='files',browser=view==='browser',terminal=view==='terminal',sideTask=view==='side-task';$('#sidePanelLauncher').hidden=!launcher;$('#reviewPanelContent').hidden=!review;$('#browserPanel').hidden=!browser;$('#sideTerminalPanel').hidden=!terminal;$('#sideTaskPanel').hidden=!sideTask;$('#filesPanel').hidden=!files;for(const tab of document.querySelectorAll('.side-panel-tab')){const selected=tab.dataset.sidePanelTab===view;tab.classList.toggle('active',selected);tab.setAttribute('aria-selected',String(selected))}$('#newTab').hidden=false;if(review)$('#reviewTab').hidden=false;if(files||browser||terminal||sideTask||view==='git'||view==='session')$('#utilityTab').hidden=false;$('#sidePanelTitle').textContent=title||(launcher?'New tab':review?'Review':$('#utilityTab').textContent);renderChanges();if(files)renderSideFiles(true);if(terminal)requestAnimationFrame(()=>{initializeTerminal(terminalStates.side);fitTerminal(terminalStates.side);terminalStates.side.term?.focus()});if(sideTask)renderSideTasks();if(overlayPanelsEnabled()&&document.body.classList.contains('side-panel-open'))requestAnimationFrame(()=>$('#closeSidePanel').focus())}
function openReviewPanel(review=null){state.activeReview=review||[...state.turnDiffs.values()].at(-1)||state.activeReview;setSidePanelOpen(true,false);setSidePanelView('review','Review')}
let sideFilesRoot;
let sideFilesController;
function showFileTreeStatus(container,message){
  const status=document.createElement('div');
  status.className='files-tree-status';
  status.setAttribute('role','status');
  status.textContent=t(message);
  container.replaceChildren(status);
}
// Cache directory names only. File previews, downloads and edits read from the worker.
const folderListings=new Map();
let folderRefresh;
function refreshVisibleFolders(){
  if(!sideFilesRoot||$('#filesPanel').hidden||$('#sidePanel').hidden)return;
  clearTimeout(folderRefresh);
  const root=sideFilesRoot,signal=sideFilesController.signal;
  folderRefresh=setTimeout(()=>{
    if(signal.aborted||$('#filesPanel').hidden||$('#sidePanel').hidden)return;
    const tree=$('#filesTree');
    void loadFileTreeLevel(tree,root,root,signal,true);
    for(const directory of tree.querySelectorAll('details[open]')){
      if(directory.getClientRects().length)void loadFileTreeLevel(directory.lastElementChild,root,directory.folderPath,signal,true);
    }
  },120);
}
async function loadFileTreeLevel(container,root,path,signal,background=false){
  const key=preferenceKey(JSON.stringify([root,path]));
  const cached=folderListings.get(key);
  const ticket=container.listingTicket=Symbol();
  const current=()=>!signal.aborted&&ticket===container.listingTicket;
  if(!background){
    if(cached)drawFileTree(container,root,JSON.parse(cached),signal);
    else container.replaceChildren(skeleton(t('Loading files…'),path===root?'list':'compact'));
  }
  try{
    const query=new URLSearchParams({workspaceRoot:root,path});
    const response=await apiFetch('/api/folders?'+query,{signal,cache:'no-store'});
    if(!response.ok)throw Error('Could not load files');
    const {folders,files=[]}=await response.json();
    if(!current())return;
    const names=rows=>rows.map(({name,path})=>({name,path}));
    const listing={folders:names(folders),files:names(files)};
    const value=JSON.stringify(listing);
    folderListings.delete(key);
    if(value.length<=100000){
      folderListings.set(key,value);
      if(folderListings.size>32)folderListings.delete(folderListings.keys().next().value);
    }
    if(value!==cached||container.querySelector(':scope > .files-tree-status'))drawFileTree(container,root,listing,signal);
  }catch{
    if(!current())return;
    folderListings.delete(key);
    showFileTreeStatus(container,'Could not load files');
  }
}
function drawFileTree(container,root,{folders,files},signal){
  const existing=new Map([...container.children].filter(el=>el.folderSignal===signal)
    .map(el=>[el.folderPath,el]));
  const entries=document.createDocumentFragment();
  for(const folder of folders){
    const previous=existing.get(folder.path);
    if(previous){entries.append(previous);continue}
    const directory=document.createElement('details');
    directory.folderPath=folder.path;
    directory.folderSignal=signal;
    const summary=document.createElement('summary');
    summary.className='files-tree-row';
    summary.innerHTML=`${codexIcon('chevronRight','files-tree-chevron')}${codexIcon('folderOpen')}<span>${escapeHtml(folder.name)}</span>`;
    const children=document.createElement('div');
    children.className='files-tree-children';
    directory.append(summary,children);
    directory.ontoggle=()=>{
      if(directory.open&&!signal.aborted)void loadFileTreeLevel(children,root,folder.path,signal);
    };
    entries.append(directory);
  }
  for(const file of files){
    const link=document.createElement('a');
    link.className='files-tree-row files-tree-file';
    link.href=localDownloadUrl(encodeURIComponent(file.path),root);
    link.download=file.name;
    link.innerHTML=`${codexIcon('file')}<span>${escapeHtml(file.name)}</span>`;
    const bar=document.createElement('div');bar.className='file-actions';
    const preview=createControl('button'),edit=createControl('button');
    preview.className=edit.className='cage-action';preview.type=edit.type='button';
    preview.textContent='预览';edit.textContent='编辑';
    preview.onclick=()=>{
      const copy=link.cloneNode(true);
      copy.dataset.filePreview=link.href;copy.dataset.fileReference=file.path;
      if(/\.md(?:own)?$/i.test(file.name))copy.dataset.fileMarkdown='';
      void openFilePreview(copy);
    };
    edit.onclick=()=>editText(file.path);
    bar.append(link,preview,edit);entries.append(bar);
  }
  if(entries.childNodes.length)container.replaceChildren(entries);
  else showFileTreeStatus(container,'This folder is empty');
}
function renderSideFiles(force=false){
  void gitView.render();
  void sessionView.render();
  if($('#filesPanel').hidden||$('#sidePanel').hidden)return;
  const root=state.active
    ? (state.active.projectless?null:state.active.cwd)
    : (state.projectless?null:state.workspaceContext?.cwd);
  if(!force&&root===sideFilesRoot)return;
  sideFilesRoot=root;
  sideFilesController?.abort();
  const heading=$('#filesPanelRoot'),tree=$('#filesTree');
  heading.hidden=!root;
  heading.textContent=root?shortPath(root):'';
  heading.title=root||'';
  if(!root){showFileTreeStatus(tree,'No project folder for this chat');return}
  sideFilesController=new AbortController();
  loadFileTreeLevel(tree,root,root,sideFilesController.signal);
}
function openUtilityPanel(kind,section){
  if(kind==='browser'){openBrowserPanel();return}
  const title={session:'对话工具',git:'Git',terminal:'Terminal','side-task':'Side tasks',files:'Files'}[kind];
  if(!title)return;
  const tab=$('#utilityTab');
  tab.textContent=t(title);
  tab.dataset.sidePanelTab=kind;
  setSidePanelOpen(true,false);
  setSidePanelView(kind,t(title),section);
}
function setSidePanelOpen(open,reset=true){const panel=$('#sidePanel'),trigger=$('#toggleSidePanel'),wasOpen=!panel.hidden;if(open){setMobileSidebarOpen(false);setSummaryPanelOpen(false);if(!wasOpen){sidePanelReturnFocus=document.activeElement instanceof HTMLElement?document.activeElement:trigger;panel.hidden=false;document.body.classList.add('side-panel-open');trigger.setAttribute('aria-pressed','true');trigger.setAttribute('aria-expanded','true')}if(reset)setSidePanelView('launcher','New tab');if(!wasOpen)focusPanel(panel,$('#closeSidePanel'))}else{panel.hidden=true;document.body.classList.remove('side-panel-open','review-split-open');trigger.setAttribute('aria-pressed','false');trigger.setAttribute('aria-expanded','false');restorePanelFocus(panel,sidePanelReturnFocus);sidePanelReturnFocus=null}}
function setSummaryPanelOpen(open){const panel=$('#summaryPanel'),trigger=$('#toggleSummaryPanel');if(open){setMobileSidebarOpen(false);setSidePanelOpen(false,false);summaryPanelReturnFocus=document.activeElement instanceof HTMLElement?document.activeElement:trigger;panel.hidden=false;document.body.classList.add('summary-panel-open');trigger.setAttribute('aria-pressed','true');trigger.setAttribute('aria-expanded','true');syncSummaryPanel();focusPanel(panel,$('#closeSummaryPanel'))}else{panel.hidden=true;document.body.classList.remove('summary-panel-open');trigger.setAttribute('aria-pressed','false');trigger.setAttribute('aria-expanded','false');restorePanelFocus(panel,summaryPanelReturnFocus);summaryPanelReturnFocus=null}}
function closeImageViewer(){const dialog=$('#imageViewer');if(dialog.open)dialog.close()}
const fitImage=installImageViewer($('#imageViewer'));
const imagePlaceholder=skeleton(t('Loading preview…'),'media');
function openImageViewer(source,title='Image',path=''){const dialog=$('#imageViewer'),image=$('#imageViewerImage');imageViewerReturnFocus=document.activeElement instanceof HTMLElement?document.activeElement:null;$('#imageViewerTitle').textContent=title||'Image';$('#imageViewerPath').textContent=path||title||'';$('#imageViewerError').hidden=true;image.hidden=true;fitImage();image.before(imagePlaceholder);image.alt=title||'';image.src=source;$('#imageViewerOriginal').href=source;if(!dialog.open)dialog.showModal();requestAnimationFrame(()=>$('#closeImageViewer').focus())}
function fileAccessMessage(response,image=false){
  const reason=response?.headers.get('x-cage-file-error');
  if(reason==='protected')return t('Access denied. This path or link is protected.');
  if(response?.status===403)return t('Permission denied. The workstation cannot read this file.');
  if(response?.status===401)return t('Please sign in again to open this file.');
  if(response?.status===404){
    const path=response.url&&new URL(response.url).searchParams.get('path');
    return /^\/(?:tmp|var\/tmp|mnt\/data)\//.test(path)
      ?t('Temporary file missing. It may have been removed when the workstation was rebuilt.')
      :t('File not found on this workstation.');
  }
  if(response?.status===413)return t(image?'Image exceeds the 25 MiB preview limit.':'File exceeds the 512 MiB download limit.');
  return t(image?'Image could not be loaded.':'File preview could not be loaded');
}
async function reportImageError(){
  imagePlaceholder.remove();
  const image=$('#imageViewerImage'),status=$('#imageViewerError'),src=image.src;
  image.hidden=true;
  status.hidden=false;
  status.textContent=fileAccessMessage(null,true);
  const url=new URL(src,location.origin);
  if(!workstationFileUrl(url,'/api/images/local'))return;
  const response=await apiFetch(url,{method:'HEAD',cache:'no-store'}).catch(()=>null);
  if(image.src===src&&image.hidden)status.textContent=fileAccessMessage(response,true);
}
async function checkedDownload(link,url){
  const response=await apiFetch(url,{method:'HEAD',cache:'no-store'}).catch(()=>null);
  if(!link.isConnected||link.href!==url.href)return;
  if(!response?.ok){
    const message=fileAccessMessage(response);
    if(link.id==='filePreviewDownload'){
      const status=$('#filePreviewStatus');
      status.hidden=false;
      status.textContent=message;
    }else toast(message,5500);
    return;
  }
  const download=document.createElement('a');
  download.href=url.href;
  download.download=link.download;
  download.click();
}
const MAX_FILE_PREVIEW_BYTES=512*1024;
const MAX_HTML_PREVIEW_BYTES=16*1024*1024;
const previewMode=$('#filePreviewMode');
let filePreviewRequest;
function resetPreviewMode(){
  previewMode.hidden=true;
  previewMode.onclick=null;
  $('#filePreviewContent').replaceChildren();
}
function showHtmlPreview(content,text,filename){
  // Run self-contained reports in a separate opaque origin, never the WebUI document.
  const policy="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; form-action 'none'; base-uri 'none'";
  function show(source){
    content.parentElement.scrollTop=0;
    setIconLabel(previewMode,t(source?'Preview HTML':'View HTML source'));
    previewMode.innerHTML=codexIcon(source?'globe':'file');
    previewMode.onclick=()=>show(!source);
    content.className=source?'':'file-preview-html';
    if(source){
      showFilePreviewText(content,text);
      return;
    }
    const frame=document.createElement('iframe');
    frame.title=filename;
    frame.setAttribute('sandbox','allow-scripts');
    frame.referrerPolicy='no-referrer';
    frame.srcdoc='<!doctype html><meta http-equiv="Content-Security-Policy" content="'+policy+'">'+text;
    content.replaceChildren(frame);
  }
  previewMode.hidden=false;
  show(false);
}
async function readFilePreview(response,limit){
  if(limit===MAX_HTML_PREVIEW_BYTES&&Number(response.headers.get('content-length'))>limit){
    void response.body.cancel().catch(()=>{});
    return {text:'',truncated:true};
  }
  const reader=response.body.getReader(),decoder=new TextDecoder();
  let bytes=0,text='';
  while(true){
    const {value,done}=await reader.read();
    if(done)return {text:text+decoder.decode(),truncated:false};
    const remaining=limit-bytes;
    if(value.byteLength>remaining){
      text+=decoder.decode(value.subarray(0,remaining));
      void reader.cancel().catch(()=>{});
      return {text,truncated:true};
    }
    bytes+=value.byteLength;
    text+=decoder.decode(value,{stream:true});
  }
}
function showFilePreviewText(container,text,lineStart,lineEnd){
  const pre=document.createElement('pre');
  pre.className='file-preview-text';
  container.replaceChildren(pre);
  const lines=lineStart?text.split('\n'):null;
  if(!lines||lineStart>lines.length){pre.textContent=text;return}
  const end=Math.max(lineStart,lineEnd||0),mark=document.createElement('mark');
  mark.textContent=lines.slice(lineStart-1,end).join('\n');
  const prefix=lineStart>1?lines.slice(0,lineStart-1).join('\n')+'\n':'';
  const suffix=end<lines.length?'\n'+lines.slice(end).join('\n'):'';
  pre.append(prefix,mark,suffix);
  mark.scrollIntoView({block:'center'});
}
async function openFilePreview(link){
  const url=URL.canParse(link.dataset.filePreview,location.origin)?new URL(link.dataset.filePreview,location.origin):null;
  if(!url)return;
  if(!workstationFileUrl(url,'/api/files/download'))return;
  const dialog=$('#filePreview'),status=$('#filePreviewStatus'),content=$('#filePreviewContent');
  const path=link.dataset.fileReference||link.dataset.fileDownload||'';
  const filename=link.getAttribute('download')||path.split(/[\\/]/).at(-1)||t('File preview');
  if(isImageReference(path)){
    url.pathname=url.pathname.replace(/files\/download$/, 'images/local');
    return openImageViewer(url.href,filename,path);
  }
  const lineStart=Number(link.dataset.fileLineStart)||null,lineEnd=Number(link.dataset.fileLineEnd)||null;
  filePreviewRequest?.abort();
  const request=new AbortController();
  filePreviewRequest=request;
  $('#filePreviewTitle').textContent=filename;
  $('#filePreviewPath').textContent=path;
  const download=$('#filePreviewDownload');
  download.href=url.href;
  download.download=filename;
  resetPreviewMode();
  content.className='';
  status.hidden=false;
  status.replaceChildren(skeleton(t('Loading preview…'),'document'));
  if(!dialog.open)dialog.showModal();
  dialog.querySelector('.file-preview-stage').scrollTop=0;
  try{
    const response=await apiFetch(url,{signal:request.signal,cache:'no-store'});
    if(!response.ok){
      if(!request.signal.aborted)status.textContent=fileAccessMessage(response);
      return;
    }
    const html=!lineStart&&/\.html?$/i.test(path);
    const limit=html?MAX_HTML_PREVIEW_BYTES:MAX_FILE_PREVIEW_BYTES;
    const {text,truncated}=await readFilePreview(response,limit);
    if(request.signal.aborted)return;
    if(html&&truncated){
      status.textContent=t('HTML exceeds the 16 MiB preview limit. Download to view it.');
      return;
    }
    if(html&&text){
      status.hidden=true;
      status.textContent='';
      showHtmlPreview(content,text,filename);
      return;
    }
    status.hidden=!truncated&&Boolean(text);
    status.textContent=t(truncated?'Showing the first 512 KiB. Download for the full file.':'This file is empty');
    if(link.hasAttribute('data-file-markdown')&&!lineStart){
      content.className='message-text';
      content.innerHTML=renderFileMarkdown(text);
      for(const anchor of content.querySelectorAll('a[href]')){
        anchor.target='_blank';
        anchor.rel='noopener noreferrer';
      }
    }else showFilePreviewText(content,text,lineStart,lineEnd);
  }catch{
    if(request.signal.aborted)return;
    status.hidden=false;
    status.textContent=t('File preview could not be loaded');
  }
}
$('#filePreview').addEventListener('click',event=>{if(event.target===event.currentTarget)event.currentTarget.close()});
$('#filePreview').addEventListener('close',()=>{
  if($('#filePreview').open)return;
  filePreviewRequest?.abort();
  resetPreviewMode();
});
function currentTerminalCwd(){const path=state.active?.cwd||preferences.getItem('codex-webui-project')||state.config.defaultCwd||$('#projectPath').textContent||'.';return path.startsWith('~')?state.config.home+path.slice(1):path}
function terminalIsVisible(terminalState){const host=$(`#${terminalState.hostId}`),panel=$(`#${terminalState.panelId}`);return host&&!host.hidden&&panel&&!panel.hidden}
function fitTerminal(terminalState){const host=$(`#${terminalState.hostId}`);if(!terminalState.fit||!terminalIsVisible(terminalState)||host.clientWidth<1||host.clientHeight<1)return;try{terminalState.fit.fit()}catch{}}
function sendTerminalResize(terminalState){const ws=terminalState.ws,term=terminalState.term;if(ws?.readyState===WebSocket.OPEN&&term)ws.send(JSON.stringify({type:'resize',cols:term.cols,rows:term.rows}))}
function connectTerminal(terminalState){if(terminalState.ws&&[WebSocket.OPEN,WebSocket.CONNECTING].includes(terminalState.ws.readyState))return;clearTimeout(terminalState.reconnectTimer);const proto=location.protocol==='https:'?'wss:':'ws:',host=$(`#${terminalState.hostId}`),ws=new WebSocket(`${proto}//${location.host}${accountPath('/terminal')}?cwd=${encodeURIComponent(currentTerminalCwd())}`);terminalState.ws=ws;ws.binaryType='arraybuffer';host.dataset.connected='false';ws.onopen=()=>{requestAnimationFrame(()=>{fitTerminal(terminalState);sendTerminalResize(terminalState);terminalState.term?.focus()})};ws.onmessage=async event=>{const data=event.data instanceof Blob?new Uint8Array(await event.data.arrayBuffer()):event.data instanceof ArrayBuffer?new Uint8Array(event.data):String(event.data);if(terminalState.ws!==ws)return;
    terminalState.term?.write(data,()=>{if(terminalState.ws===ws)host.dataset.connected='true'});
    browserToolsView.terminal(data)};ws.onerror=()=>ws.close();ws.onclose=()=>{host.dataset.connected='false';if(terminalState.ws===ws)terminalState.ws=null;if(terminalIsVisible(terminalState))terminalState.reconnectTimer=setTimeout(()=>connectTerminal(terminalState),1000)}}
function initializeTerminal(terminalState){if(terminalState.term){connectTerminal(terminalState);requestAnimationFrame(()=>fitTerminal(terminalState));return}const dark=matchMedia('(prefers-color-scheme:dark)').matches,host=$(`#${terminalState.hostId}`),term=new Terminal({cursorBlink:true,cursorStyle:'block',fontFamily:'ui-monospace, "SFMono-Regular", "SF Mono", Menlo, Consolas, monospace',fontSize:12,lineHeight:1.2,scrollback:5000,theme:dark?{background:'#181818',foreground:'#f2f2f2',cursor:'#f2f2f2',selectionBackground:'#3b4a5a'}:{background:'#ffffff',foreground:'#0d0d0d',cursor:'#0d0d0d',selectionBackground:'#c8dcf4'}}),fit=new FitAddon;term.loadAddon(fit);term.open(host);terminalState.term=term;terminalState.fit=fit;term.onData(data=>{const ws=terminalState.ws;if(ws?.readyState===WebSocket.OPEN)ws.send(new TextEncoder().encode(data))});term.onResize(()=>sendTerminalResize(terminalState));terminalState.resizeObserver=new ResizeObserver(()=>requestAnimationFrame(()=>fitTerminal(terminalState)));terminalState.resizeObserver.observe(host);connectTerminal(terminalState);globalThis.__codexTerminals=terminalStates;if(terminalState===terminalStates.bottom)globalThis.__codexTerminal={term,fit,state:terminalState}}
function setBottomPanelView(kind='launcher'){const launcher=kind==='launcher',terminal=kind==='terminal',labels={browser:['Browser','globe','Open Browser from the right panel to keep it beside the chat.'],files:['Files','folderOpen','Choose or switch the local project folder available to this WebUI.']};$('#bottomPanelLauncher').hidden=!launcher;$('#terminalHost').hidden=!terminal;$('#bottomPanelUtility').hidden=launcher||terminal;$('#bottomPanelTab').textContent=launcher?'New tab':terminal?'Terminal':labels[kind]?.[0]||'New tab';if(launcher)return;bottomPanelLastView=kind;if(terminal){initializeTerminal(terminalStates.bottom);requestAnimationFrame(()=>{fitTerminal(terminalStates.bottom);terminalStates.bottom.term?.focus()});return}const[title,icon,description]=labels[kind];$('#bottomPanelIcon').innerHTML=codexIcon(icon);$('#bottomPanelUtilityTitle').textContent=title;$('#bottomPanelDescription').textContent=description;const action=$('#bottomPanelAction');action.hidden=kind!=='files';action.textContent='Choose project folder';action.onclick=kind==='files'?openFolderPicker:null}
function setBottomPanelOpen(open){const panel=$('#bottomPanel');panel.hidden=!open;document.body.classList.toggle('bottom-panel-open',open);$('#toggleBottomPanel').setAttribute('aria-pressed',String(open));$('#toggleBottomPanel').setAttribute('aria-expanded',String(open));if(open)setBottomPanelView(bottomPanelLastView||'launcher')}
function setMobileSidebarOpen(open){
  if(!document.documentElement.classList.contains('mobile-device'))return;
  const toggle=$('#toggleSidebar');
  document.body.classList.toggle('mobile-sidebar-open',open);
  toggle.setAttribute('aria-expanded',String(open));
  const panelOpen=document.body.matches('.side-panel-open,.summary-panel-open');
  setOverlayBackgroundInert(overlayPanelsEnabled()&&panelOpen);
  if(!open){
    if($('#sidebar').contains(document.activeElement)||$('#sidebarSearchPanel').contains(document.activeElement))toggle.focus();
    setSidebarSearchOpen(false);
    setSidebarHelpOpen(false);
    toggleAccountMenu(false);
  }
}
$('#toggleSidebar').onclick=()=>setMobileSidebarOpen($('#toggleSidebar').getAttribute('aria-expanded')==='false');
$('#sidebarBackdrop').onclick=()=>setMobileSidebarOpen(false);
function setSidebarSearchOpen(open){const panel=$('#sidebarSearchPanel'),input=$('#threadSearch');panel.hidden=!open;$('#sidebarSearchButton').setAttribute('aria-expanded',String(open));if(open){setMobileSidebarOpen(true);requestAnimationFrame(()=>input.focus());return}if(input.value){input.value='';historyPages.change('')}}
function setSidebarHelpOpen(open){$('#sidebarHelpMenu').hidden=!open;$('#sidebarHelpButton').setAttribute('aria-expanded',String(open))}

$('#newTab').onclick=()=>setSidePanelView('launcher','New tab');$('#reviewTab').onclick=()=>openReviewPanel(state.activeReview);$('#utilityTab').onclick=()=>setSidePanelView($('#utilityTab').dataset.sidePanelTab,$('#utilityTab').textContent);$('#openSidePanelTab').onclick=()=>setSidePanelView('launcher','New tab');for(const action of document.querySelectorAll('[data-side-panel-action]'))action.onclick=()=>action.dataset.sidePanelAction==='review'?openReviewPanel():openUtilityPanel(action.dataset.sidePanelAction);$('#browserAddressForm').onsubmit=event=>{event.preventDefault();navigateBrowser($('#browserUrl').value)};$('#browserBack').onclick=()=>moveBrowserHistory(-1);$('#browserForward').onclick=()=>moveBrowserHistory(1);$('#browserRefresh').onclick=()=>browserState.index>=0&&navigateBrowser(browserState.history[browserState.index],{push:false});$('#bottomPanelTab').onclick=()=>setBottomPanelView();for(const action of document.querySelectorAll('[data-bottom-panel-action]'))action.onclick=()=>setBottomPanelView(action.dataset.bottomPanelAction);$('#reviewMode').onclick=()=>{reviewPreferences.mode=reviewPreferences.mode==='unified'?'split':'unified';saveReviewPreferences();renderChanges()};$('#reviewWrap').onclick=()=>{reviewPreferences.wrap=!reviewPreferences.wrap;saveReviewPreferences();renderChanges()};$('#reviewExpand').onclick=()=>{reviewPreferences.expanded=!reviewPreferences.expanded;saveReviewPreferences();renderChanges()};$('#reviewPatch').onclick=applyActiveReviewPatch;$('#composer').addEventListener('submit',submitPrompt);$('#prompt').addEventListener('input',handlePromptInput);$('#prompt').addEventListener('keydown',handlePromptKeydown);$('#threadSearch').addEventListener('input',event=>historyPages.change(event.target.value));$('#modelButton').addEventListener('click',toggleModelMenu);$('#modeButton').onclick=togglePermissionMenu;$('#confirmFullAccess').onclick=()=>{const action=pendingFullAccessAction;$('#fullAccessDialog').close();if(action==='enable')setPermissionVisibility('fullAccess',true);else if(action.key===permissionKey()){
  if(action.inherit){savePermission(action.key,null);syncPermissionControl()}
  else if(action.scoped===(threadPermission()!==null))setPermissionMode('full-access');
}pendingFullAccessAction='select'};$('#fullAccessDialog').addEventListener('close',()=>{pendingFullAccessAction='select';syncPermissionSettings()});document.querySelector('[data-composer-control="dictation"]').onclick=()=>{try{sessionView.voice()}catch(error){toast(error.message)}};$('#projectButton').onclick=()=>openFolderPicker();$('#composerProjectButton').onclick=()=>openFolderPicker();$('#projectlessOption').onclick=useProjectless;$('#accountButton').onclick=e=>{e.stopPropagation();if(state.account?.type==='chatgpt')toggleAccountMenu();else openSettings('general')};$('#folderGo').onclick=()=>loadFolders(typedFolderPath());$('#folderPathInput').onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();loadFolders(typedFolderPath())}};$('#folderUp').onclick=()=>folderBrowse.parent&&loadFolders(folderBrowse.parent);$('#folderConfirm').onclick=useSelectedFolder;$('#toggleSummaryPanel').onclick=()=>setSummaryPanelOpen($('#summaryPanel').hidden);$('#closeImageViewer').onclick=closeImageViewer;$('#imageViewerImage').onload=()=>{imagePlaceholder.remove();$('#imageViewerImage').hidden=false;fitImage();$('#imageViewerError').hidden=true};$('#imageViewerImage').onerror=reportImageError;$('#imageViewer').addEventListener('click',event=>{if(event.target===event.currentTarget)closeImageViewer()});$('#imageViewer').addEventListener('close',()=>{const image=$('#imageViewerImage');imagePlaceholder.remove();image.removeAttribute('src');if(imageViewerReturnFocus?.isConnected)imageViewerReturnFocus.focus();imageViewerReturnFocus=null});
$('#sidebarSearchButton').onclick=event=>{event.stopPropagation();setSidebarSearchOpen($('#sidebarSearchPanel').hidden)};$('#sidebarSearchClose').onclick=()=>setSidebarSearchOpen(false);$('#sidebarHelpButton').onclick=event=>{event.stopPropagation();setSidebarHelpOpen($('#sidebarHelpMenu').hidden)};$('#sidebarHelpSettings').onclick=()=>{setSidebarHelpOpen(false);openSettings('general-settings')};$('#sidebarHelpShortcuts').onclick=()=>{setSidebarHelpOpen(false);openSettings('keyboard-shortcuts')};$('#accountSettings').onclick=()=>openSettings('general-settings');$('#accountProfile').onclick=()=>openSettings('profile');$('#accountUsage').onclick=()=>openSettings('profile');$('#accountShortcuts').onclick=()=>openSettings('keyboard-shortcuts');for(const button of document.querySelectorAll('[data-settings-page]'))button.onclick=()=>{if(allowSettingsChange())setSettingsPage(button.dataset.settingsPage)};$('#settingsAutoReviewToggle').onchange=event=>setPermissionVisibility('autoReview',event.currentTarget.checked);$('#settingsTaskNotifyToggle').onchange=event=>setTaskNotifyEnabled(event.currentTarget.checked);$('#settingsFullAccessToggle').onchange=event=>{if(!event.currentTarget.checked){setPermissionVisibility('fullAccess',false);return}event.currentTarget.checked=false;pendingFullAccessAction='enable';const dialog=$('#fullAccessDialog');if(!dialog.open)dialog.showModal()};$('#accountLogout').onclick=async()=>{if(!confirm('Log out?'))return;try{await rpc('account/logout');await clearHistoryCache();toggleAccountMenu(false);await loadAccount(true)}catch(error){toast(error.message)}};$('#settingsDialog').addEventListener('cancel',event=>{event.preventDefault();closeSettings()});
$('#languageSelect').value=i18n.preference;
$('#languageSelect').onchange=event=>i18n.setPreference(event.currentTarget.value);
function refreshLocalizedRuntime(){
  for(const row of document.querySelectorAll('.context-compaction[data-status]')){
    const label=compactionLabels[row.dataset.status];
    if(label&&row.firstChild?.nodeType===Node.TEXT_NODE)row.firstChild.data=t(label);
  }
  $('#languageSelect').value=i18n.preference;
  renderThreadTitle();
  if(!folderBrowse.selected)$('#folderSelection').textContent=t('No folder selected');
  if(state.account)renderAccount(state.account);else for(const id of ['accountName','accountMenuName','settingsAccountName'])$(`#${id}`).textContent=t('Settings');
  syncPermissionControl();syncModelLabel();refreshComposerPlaceholder();renderContextUsage();renderChanges();
  renderContextTray();syncComposerSubmitState();
  if(!$('#modelMenu').hidden)renderModelMenuMain();
  if($('#settingsDialog').open)void preview.stats();
  if($('#settingsDialog').open){const current=document.querySelector('[data-settings-page].active')?.dataset.settingsPage||settingsRoutePage()||'general-settings';setSettingsPage(current,{updateRoute:false});filterSettingsNavigation($('#settingsSearch').value)}
}
i18n.subscribe(refreshLocalizedRuntime);
i18n.subscribe(renderAccountUsage);
function readVisibleReply(){
  if(conversationViewport.following)showReplyHint(false);
  const thread=state.active;
  if(thread&&viewingThread(thread)&&reading.read(thread,false,displayedReply(thread)))renderThreads();
}
$('#conversation').addEventListener('scroll',readVisibleReply,{passive:true});
document.addEventListener('visibilitychange',()=>{
  if(document.visibilityState==='visible'){refreshQueue();scheduleAccountUsageRefresh();readVisibleReply()}
});
refreshLocalizedRuntime();
$('#toggleSidePanel').onclick=()=>setSidePanelOpen($('#sidePanel').hidden);$('#toggleBottomPanel').onclick=()=>setBottomPanelOpen($('#bottomPanel').hidden);$('#closeBottomPanel').onclick=()=>setBottomPanelOpen(false);$('#closeSidePanel').onclick=()=>setSidePanelOpen(false);$('#closeSummaryPanel').onclick=()=>setSummaryPanelOpen(false);document.addEventListener('click',event=>{
  const target=event.target instanceof Element?event.target:null;
  const image=target?.closest('[data-image-src]');
  if(image){
    event.preventDefault();
    openImageViewer(image.dataset.imageSrc,image.dataset.imageTitle||image.querySelector('img')?.alt||'Image',image.dataset.imagePath||'');
    return;
  }
  const citation=target?.closest('a[data-file-reference]');
  const preview=target?.closest('a[data-file-preview]');
  if(preview){
    event.preventDefault();
    void openFilePreview(preview);
  }
  if(!preview){
    const link=target?.closest('a[download]');
    if(link&&workstationFileUrl(link,'/api/files/download')){
      event.preventDefault();
      void checkedDownload(link,new URL(link.href));
      return;
    }
  }
  if(citation){
    event.preventDefault();
    dispatchEvent(new CustomEvent('codex-webui:file-reference',{detail:{
      path:citation.dataset.fileReference,
      lineStart:Number(citation.dataset.fileLineStart)||null,
      lineEnd:Number(citation.dataset.fileLineEnd)||null,
    }}));
  }
});
document.addEventListener('click',e=>{const path=e.composedPath();if(!path.includes($('#modelPicker')))closeModelMenu();if(!path.includes($('#permissionPicker')))closePermissionMenu();if(!path.includes($('#accountMenu'))&&!path.includes($('#accountButton')))toggleAccountMenu(false);if(!path.includes($('#sidebarSearchPanel'))&&!path.includes($('#sidebarSearchButton'))&&!path.includes($('#markAllRead'))&&!plugins.contains(path))setSidebarSearchOpen(false);if(!path.includes($('#sidebarHelpMenu'))&&!path.includes($('#sidebarHelpButton')))setSidebarHelpOpen(false)});document.addEventListener('visibilitychange',()=>{if(document.visibilityState!=='visible')return;scheduleThreadListRefresh(0);scheduleActiveThreadSync(0)});addEventListener('keydown',event=>{
  if(event.defaultPrevented||event.isComposing||event.target.closest?.('.terminal-host'))return;
  const escape=event.key==='Escape';
  // Leave the topmost dialog in control of its own keyboard and cancel events.
  if(document.querySelector('dialog[open]:not(#settingsDialog)')){
    if(escape&&$('#imageViewer').open){event.preventDefault();closeImageViewer()}
    return;
  }
  if($('#settingsDialog').open){
    if(escape){event.preventDefault();closeSettings()}
    return;
  }
  if(escape){
    for(const [menu,trigger,close] of [
      ['modelMenu','modelButton',closeModelMenu],
      ['permissionMenu','modeButton',closePermissionMenu],
      ['accountMenu','accountButton',()=>toggleAccountMenu(false)],
      ['sidebarSearchPanel','sidebarSearchButton',()=>setSidebarSearchOpen(false)],
      ['sidebarHelpMenu','sidebarHelpButton',()=>setSidebarHelpOpen(false)]
    ]){
      if(!document.getElementById(menu).hidden){
        event.preventDefault();close();document.getElementById(trigger).focus();return;
      }
    }
    if(document.body.classList.contains('mobile-sidebar-open'))setMobileSidebarOpen(false);
    else if(!$('#sidePanel').hidden)setSidePanelOpen(false);
    else if(!$('#summaryPanel').hidden)setSummaryPanelOpen(false);
    else if(activePane){event.preventDefault();activePane.close(true)}
    else if(!$('#bottomPanel').hidden)setBottomPanelOpen(false);
    return;
  }

});
addEventListener('resize',()=>{syncOverlayPanelMode();for(const terminalState of Object.values(terminalStates))requestAnimationFrame(()=>fitTerminal(terminalState))});
globalThis.__codexWebuiDebug={handle,syncActiveThread,notify:onNotification,request:onServerRequest,state,browserState,navigateBrowser,renderChanges,renderAccount,renderHeader,refreshComposerPlaceholder,setProjectless,openImageViewer,openThread,loadInitial,startNewTask,openSettings,closeSettings,settingsRoutePage,selectedPermission,permissionThreadPolicy,permissionTurnPolicy,setPermissionMode,setPermissionProfiles,setPermissionVisibility,renderPermissionMenu,filterAppModels,renderModels,syncTurnSnapshot,recordTurnReview,scrollOpenedThreadToBottom};
const previewOptions={
  scope:remoteHost?'':globalThis.__cageCacheScope,accounts,t,viewport:conversationViewport,
  root:$('#conversation'),list:$('#threadList'),composer:$('#composer'),
  open(id,owner){
    if(state.connected)void openThread(id,null,true,false,false,owner);
    else location.assign(threadAddress(location.href,{id,cageOwner:owner}));
  },
  invalidate(id){
    recentThreads.clear();pendingReads.clear();
    if(!id){location.reload();return}
    const matches=row=>row.id===id||row.cageRoot===id;
    const removed=state.threads.filter(matches);
    for(const row of [...removed,{id}])historyPages.remove(row);
    state.threads=state.threads.filter(row=>!matches(row));
    threadListSignature='';
    if((state.active&&matches(state.active))||loadingReadingId===id||addressThread()===id||
       (!selectedThreadId&&preferences.getItem(ACTIVE_THREAD_STORAGE_KEY)===id))startNewTask(true);
    else renderThreads();
    refreshThreadsSoon();
  }
};
let preview=globalThis.__cageEarlyHistory?.attach(previewOptions,renderThreads)||createHistoryPreview(previewOptions);
async function clearHistoryCache(){
  recentThreads.clear();pendingReads.clear();
  await preview.clear();
}
$('#clearConversationCache').onclick=async()=>{
  recentThreads.clear();pendingReads.clear();
  await preview.clear(true);
};
async function boot(){
  if(!globalThis.__cageEarlyHistory)$('#composer').inert=true;
  if(!globalThis.__cageEarlyHistory)void preview.warm(renderThreads);
  const newProject=requestedProject();
  const id=newProject?null:addressThread()||preferences.getItem(ACTIVE_THREAD_STORAGE_KEY);
  if(!globalThis.__cageEarlyHistory&&id&&location.hash!=='#choose-project'){
    const owner=new URL(location.href).searchParams.get('threadOwner')||preferences.getItem('owner:'+id);
    void preview.show(id,owner);
  }
  if(id&&location.hash!=='#choose-project'&&!state.active&&!draftKey){
    const view=switcher?.takeView(id);
    const owner=new URL(location.href).searchParams.get('threadOwner')||view?.owner||preferences.getItem('owner:'+id)||accounts?.current.id;
    const draft=globalThis.__cageEarlyHistory?.edited?.();
    const prompt=$('#prompt'),focus=prompt===document.activeElement;
    const start=prompt.selectionStart,end=prompt.selectionEnd;
    beginComposerDraft(true);
    bindOpening(id,owner,view);
    opening.initial=true;
    if(draft?.id===id&&draft.text!==prompt.value){
      prompt.value=draft.text;
      resizePrompt();
    }
    if(focus)prompt.setSelectionRange(start,end);
  }
  let config;
  const savedProject=newProject||preferences.getItem('codex-webui-project');syncPermissionControl();try{
  const response=await apiFetch('/api/config',{signal:AbortSignal.timeout(15000)});
  if(response.status===401||response.status===403)await clearHistoryCache();
  if(response.ok)config=await response.json();
}catch{}
if(!config){
  const retry=createControl('button');
  retry.className='cage-action';retry.textContent='重新连接';
  retry.onclick=()=>location.reload();
  const status=document.createElement('div');status.className='empty-state';status.setAttribute('role','alert');
  if(remoteHost){
    const back=document.createElement('a');back.href='/';back.textContent='返回本机';
    status.append('无法连接远端 '+remoteHost.name+'，请检查网络和远端服务。',retry,back);
  }else status.append(accounts?'当前工作站离线。可从侧栏切换账号，或稍后重试。':'无法连接工作站，请检查网络。',retry);
  status.className='list-state history-load-error';
  if(preview.visible){
    $('#conversation .preview-status')?.remove();
    $('#conversation').append(status);
  }else $('#conversation').replaceChildren(status);
  $('#composer').inert=true;
  return;
}
state.config=config;
if(state.config.projectless||savedProject==='~')setProjectless();else setWorkspace(savedProject||state.config.defaultCwd||'.');
if(newProject){
  rememberHint(ACTIVE_THREAD_STORAGE_KEY,null);
  try{finishNewChat()}catch{toast(t('Reading progress could not be saved in this browser.'))}
}
if(!id&&!draftKey)restoreDraft(projectDraft());
refreshComposerPlaceholder();const initialSettingsPage=settingsRoutePage();if(initialSettingsPage)showSettings(initialSettingsPage,{updateRoute:false});connect()}
function canSwitch(){
  const ready=(!opening&&!loadingReadingId)||(opening&&state.active?.cageShared);
  return sharedMode&&state.connected&&ready&&!activePane&&
    !pendingSends.size&&!sendingShared&&!enqueuing&&!commandSaves.size&&!pauseBusy.size&&
    !attachmentsBlocked()&&!document.querySelector('.user-message-edit');
}
function switchWorker({config,bridge,summary,view,previous,newProject}){
  if(view)Object.assign(view,readingPosition(view,state.active,previous.id,accounts.current.id,opening?.view));
  // Invalidate every old callback before binding the new viewer. Closing a
  // socket must not trigger the normal reconnect or replay pending writes.
  workerEpoch++;
  clearWsFallbackTimer();
  state.ws?.close();state.events?.close();
  state.ws=state.events=null;
  rejectWebSocketPending();
  bridgeDisconnected();
  refreshAttention();
  initialListing=initialOptions=false;deferredView=null;
  workspaceContextRequestGate.next();workspaceReads.clear();
  pendingThreadSubscriptions.clear();sidebarActiveTurns.clear();turnNotices=new TurnNotices();
  latestPlans.clear();interruptReceipts.clear();interruptedNotices.clear();
  recentThreads.clear();pendingReads.clear();
  sideFilesController?.abort();sideFilesRoot=null;
  setSidePanelOpen(false);setSidePanelView('launcher');$('#utilityTab').hidden=true;
  setBottomPanelOpen(false);bottomPanelLastView=null;
  for(const terminal of Object.values(terminalStates)){
    clearTimeout(terminal.reconnectTimer);
    terminal.resizeObserver?.disconnect();
    if(terminal.ws){
      terminal.ws.onclose=terminal.ws.onopen=terminal.ws.onmessage=null;
      terminal.ws.close();
    }
    terminal.term?.dispose();
    Object.assign(terminal,createTerminalState(terminal.hostId,terminal.panelId));
  }
  browserToolsView.resetWorker();
  sessionView.resetWorker();
  Object.assign(preferences,tabPreferences());
  workingClock=turnClock(preferences);
  state.config=config;
  state.permissionVisibility.fullAccess=preferences.getItem('codex-webui-permission-full-access')!=='false';
  state.models=[];state.selectedModel='';
  renderAccount(null);setPermissionProfiles([]);syncModelLabel();
  const snapshot=view&&preview.sharedSnapshot?.(state.active);
  preview.close();
  preview=createHistoryPreview(previewOptions);
  historyPages.switchViewer();
  searchGeneration++;$('#threadSearch').value='';
  state.threads=sharedRows(state.threads,accounts.profiles);
  // Only carry the expansion state of shared folders and groups. Otherwise
  // the next click would save private project paths under the new viewer.
  for(const key of Object.keys(sidebarProjectExpansion)){
    if(key!=='__tasks__'&&!key.startsWith('group:')&&!sharedDirectory(key))delete sidebarProjectExpansion[key];
  }
  threadListSignature=threadSummarySignature(state.threads);
  state.active=null;
  goals.select();plugins.select();
  clearConversationRuntime();state.changes.clear();resetReviewState();closeComposerAutocomplete();
  state.turnWindow=null;state.composerMentions=[];
  $('#conversation').replaceChildren();
  $('#threadTitle').textContent='';$('#threadPath').textContent='';
  const row=summary&&state.threads.find(t=>(t.cageRoot||t.id)===(summary.cageRoot||summary.id));
  const project=newProject||row?.cwd||currentSidebarProjectKey();
  if(project==='~'||project==='__tasks__'||config.projectless)setProjectless();
  else if(sharedDirectory(project)&&state.workspaceContext?.cwd===project){
    rememberHint('codex-webui-project',project);
    syncProjectControl();
  }else setWorkspace(sharedDirectory(project)?project:config.defaultCwd||config.home);
  if(bridge.transport==='ws')bindSocket(bridge.source);
  else{state.transport='sse';bindEvents(bridge.source)}
  state.connected=true;setStatus('connected','Codex connected');
  void plugins.connect();
  if(summary){
    const id=summary.cageRoot||summary.id;
    beginComposerDraft(true);
    bindOpening(id,summary.cageOwner,view);
    opening.switching=true;
    opening.snapshot=snapshot;
    if(view&&$('#prompt').value===view.draft)$('#prompt').setSelectionRange(...view.selection);
    void openThread(id,null,true,true,false,summary.cageOwner);
  }else startNewTask(true);
  sidebar.invalidate();
  loadWorkerOptions(false);
  scheduleThreadListRefresh();
}
const switcher=accounts?installAccountSwitcher({canSwitch,switchWorker,clearCache:clearHistoryCache,state,toast,loadInitial,openThread,markedImages,draftScope:()=>composerDraftId}):null;
const autoContinue=installAutoContinue({accounts,state,rpc,switcher,
  busy:()=>sendingCurrentDraft()||sendingShared||attachmentsBlocked()});
installPanelResize();
boot();

if('serviceWorker' in navigator&&window.isSecureContext)navigator.serviceWorker.register('/service-worker.js').catch(()=>{});
