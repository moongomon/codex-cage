// The gateway owns continuation. Only the first turn of an opted-in draft
// creates a setting. Reads and subsequent sends must never re-enable it.
const explanation='When quota runs out, continue this chat on the shared account with the most available quota.';
const messages={
  stopping:'The new account is having response issues. Waiting for this turn to stop…',
  switching:'The new account had response issues. Looking for another account…',
  checking:'Checking shared accounts for available quota…',
  exhausted:'Auto-switch stopped. No eligible account has quota left.',
  uncertain:'Could not confirm whether the task resumed. Check the latest message before retrying.',
  blocked:'Could not resume automatically. Check this chat before continuing.',
  offline:'Could not confirm the auto-switch setting. Checking again…',
};

export function installAutoContinue({accounts,state,rpc,switcher,busy}){
  if(!accounts?.current.shared)return;
  const button=document.getElementById('autoContinue');
  const notice=document.getElementById('autoContinueStatus');
  button.hidden=false;
  let revision=0,timer,enabled=false;
  function render(status,disabled=false){
    const message=messages[status]||'';
    button.disabled=disabled;
    button.setAttribute('aria-pressed',String(enabled));
    button.title=message||(enabled?'Auto-switch is on for this chat.':explanation);
    notice.hidden=!message;
    notice.textContent=message;
  }
  function schedule(delay=2200){
    clearTimeout(timer);
    timer=setTimeout(()=>update(),delay);
  }
  async function update(value){
    const thread=state.active;
    if(!thread)return;
    clearTimeout(timer);
    const request=++revision,threadId=thread.id,owner=thread.cageOwner||accounts.current.id;
    const current=()=>request===revision&&state.active?.id===threadId;
    const writing=value!==undefined;
    if(writing)button.disabled=true;
    try{
      const result=await rpc('cage/autoContinue',{threadId,owner,...(writing?{enabled:value}:{})},AbortSignal.timeout(12000));
      if(!current())return;
      if(typeof result?.enabled!=='boolean')throw Error('Invalid auto-switch response');
      enabled=result.enabled;
      render(result.status);
      if(!enabled)return;
      if(result.threadId!==threadId||result.owner!==owner){
        // Re-check the view after looking up a newly enrolled workstation.
        const follow=()=>current()&&!busy()&&!document.querySelector('dialog[open]');
        if(follow())await switcher.followWriter(result.owner,follow);
      }
      if(current())schedule();
    }catch{
      if(!current())return;
      // A lost acknowledgment can mean a committed write. Reconcile by
      // reading only, even if the next attempt also loses its response.
      render('offline',writing||button.disabled);
      schedule(writing?0:3000);
    }
  }
  button.onclick=()=>{
    if(state.active)void update(!enabled);
    else{
      enabled=!enabled;
      render();
    }
  };
  function reset(thread,loading=false){
    revision++;
    clearTimeout(timer);
    button.hidden=thread?.cageShared===false;
    enabled=thread?.cageAutoContinue===true;
    render(thread?.cageAutoStatus,loading);
    if(enabled)schedule();
  }
  reset();
  return {
    reset,
    firstTurn(){
      if(!enabled)return;
      const request=revision;
      button.disabled=true;
      return ()=>{
        if(request===revision)void update();
      };
    }
  };
}
