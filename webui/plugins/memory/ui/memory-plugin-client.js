import {pluginClient,pluginTransport} from '../../../public/plugin-client.js';
const id='cage.memory';
const operations={organizationSwitch:'organization-switch',organizationUndo:'organization-undo',candidateSave:'candidate-save',candidateReject:'candidate-reject',candidateClear:'candidate-clear',
  autoUndo:'auto-undo',historyReview:'history-review',switch:'provider-switch'};
function destination({scope,target,text,pinned,enabled,priorityWhen},thread){
  const item={scope,text};
  if(pinned!=null)item.pinned=pinned;
  if(priorityWhen!==undefined)item.priorityWhen=priorityWhen;
  if(enabled!=null)item.enabled=enabled;
  if(scope!=='global'){
    item.target=target;
    item.threadId=thread?.id;
  }
  return item;
}

// One client per dialog or command. A catalog refresh must never silently
// advance the revision of an open editor or a similarity confirmation.
export function memoryAccess({rpc,plugins,thread,current=()=>true}){
  let api;
  const generation=plugins?.entry?.generation;
  const writable=plugins?.writable;
  const valid=()=>current()&&generation&&generation===plugins.entry?.generation&&writable===plugins.writable;
  const t=key=>globalThis.__codexWebuiI18n.t(key);
  const stale=()=>Error(t('Memory settings changed. Refresh and try again.'));
  let snapshot,dataRevision;
  const candidates=new Map();
  function rememberView(data){
    dataRevision=data.dataRevision;
    candidates.clear();
    for(const {id,scope,target} of data.learning?.candidates??[])candidates.set(id,{scope,target});
    return data;
  }
  async function load(candidate){
    const {entry,config}=candidate;
    if(config.mode==='off'||entry.reason==='providerUnavailable'){
      snapshot=candidate;
      return {provider:config.mode,enabled:false,items:[],capture:config.settings.capture,
        error:config.mode==='off'?undefined:t('Memory service unavailable.')};
    }
    const first=await api.read(entry,'list',{limit:100});
    let cursor=first.nextCursor;
    const seen=new Set();
    while(cursor){
      if(!current()||seen.has(cursor))throw stale();
      seen.add(cursor);
      const next=await api.read(entry,'list',{cursor,limit:100});
      if(next.dataRevision!==first.dataRevision)throw stale();
      first.items.push(...next.items);
      cursor=next.nextCursor;
    }
    if(!valid())throw stale();
    // A failed refresh leaves the previous form on screen. Do not grant that
    // form a newer revision until the entire replacement has loaded.
    const data=rememberView(first);
    snapshot=candidate;
    return data;
  }
  return async params=>{
    // Older hosts only publish views and commands. Never downgrade a request
    // after dispatch or after losing its acknowledgement.
    if(!valid())throw stale();
    if(!writable){
      const reply=await rpc('host/memory',params);
      if(!valid())throw stale();
      return reply;
    }
    const {action,pluginGuard,expectedEpoch,...input}=params;
    api??=pluginClient(pluginTransport(rpc),pluginGuard?.source);
    const candidate=!snapshot||action==='list'?await api.get(id):snapshot;
    const {entry,config}=candidate;
    const live=pluginGuard&&plugins.guard(pluginGuard.source);
    if(!valid()||entry.generation!==generation||pluginGuard&&(
      live?.generation!==pluginGuard.generation||live?.revision!==pluginGuard.revision||pluginGuard.revision!==entry.revision||pluginGuard.generation!==entry.generation||
      pluginGuard.source==='center'&&!entry.views.includes('center')||
      pluginGuard.source==='remember'&&!entry.commands.includes('remember')))throw stale();
    if(action==='list')return load(candidate);
    snapshot??=candidate;
    const write={requestId:crypto.randomUUID(),confirmed:true};
    const update=['provider','capture','learningSwitch','thresholds'].includes(action)||action==='switch'&&config.mode==='builtin';
    let operation=operations[action]||action;
    const next=structuredClone(config);
    if(update){
      if(action==='provider')next.mode=input.provider;
      if(action==='capture')next.settings.capture=input.capture;
      if(action==='switch')next.settings.recall=input.enabled;
      if(action==='learningSwitch')next.settings.learning=input.enabled;
      if(action==='thresholds'){
        const {recall,similar,related,conversations}=input;
        next.settings.thresholds={recallPermille:recall*10,similarPermille:similar*10,relatedPermille:related*10,conversations};
        if(input.recallLimits!==undefined)next.settings.recallLimits=input.recallLimits;
      }
    }else{
      if(!entry.operations.includes(operation))throw stale();
      if(['add','candidateSave'].includes(action)){
        const original=action==='candidateSave'&&candidates.get(input.id);
        // Approving the original suggestion does not retarget it to whichever
        // project happens to be open in the browser.
        if(original&&original.scope===input.scope&&original.target===input.target){
          delete input.scope;
          delete input.target;
        }else if(input.scope==='global')delete input.target;
        else input.threadId=thread?.id;
      }
      if(action==='import')input.items=input.items.map(item=>destination(item,thread));
      if(operation.startsWith('candidate-')||operation.startsWith('organization-'))input.dataRevision=dataRevision;
    }
    let reply;
    try{
      reply=update?await api.configure(snapshot,next,write):await api.run(entry,operation,input,write);
    }catch(e){
      if(e.code==='plugin_stale'&&e.message!=='记忆已变化，请刷新后重试。')throw stale();
      if(e.code?.startsWith('plugin_'))throw e;
      const receipt=await api.receipt(id,write.requestId).catch(()=>null);
      if(!receipt||receipt.outcome!=='committed')throw Error(t('Save status unknown. Refresh before trying again.'));
      reply={receipt};
    }
    const {receipt,output}=reply;
    if(receipt.outcome==='rejected'&&output?.similarId)return output;
    if(receipt.outcome!=='committed')throw Error(t('Save status unknown. Refresh before trying again.'));
    if(receipt.jobId){
      let completed=false;
      for(let i=0;i<60&&current();i++){
        const job=await api.job(id,receipt.jobId);
        if(job.state==='completed'){completed=true;break}
        if(!['running','queued'].includes(job.state))throw Error(t('History review did not finish. Refresh to check the results.'));
        await new Promise(resolve=>setTimeout(resolve,500));
      }
      if(current()&&!completed)throw Error(t('History review is still pending. Refresh later to check the results.'));
    }
    if(!valid())return;
    if(update||!output||operation==='candidate-clear'){
      const fresh=await api.get(id);
      if(fresh.entry.revision!==receipt.revision||fresh.entry.generation!==entry.generation)throw stale();
      return load(fresh);
    }
    return rememberView(output);
  };
}
