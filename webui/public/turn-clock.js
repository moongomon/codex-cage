// Codex v2 uses Unix seconds. Some older adapters supply milliseconds.
export function turnStartMs(turn){
  if(Number.isFinite(turn?.startedAtMs)&&turn.startedAtMs>0)return turn.startedAtMs;
  const seconds=turn?.startedAt;
  return Number.isFinite(seconds)&&seconds>0?seconds*1000:null;
}

export function elapsedSeconds(start,now=Date.now()){
  return Math.max(0,Math.floor((now-start)/1000));
}

// Remember at most one turn per thread. preferences already scopes keys by account.
export function turnClock(preferences){
  const key=thread=>'turn-start:'+thread;
  let last;
  function read(thread){
    if(last&&last.thread===thread)return last;
    try{return JSON.parse(preferences.getItem(key(thread)))}catch{return null}
  }
  return {
    start(thread,turn,fallback=Date.now()){
      const old=read(thread);
      const known=old?.id===turn.id&&Number.isFinite(old.start)&&old.start>0;
      const start=turnStartMs(turn)??(known?old.start:fallback);
      if(!known||start!==old.start){
        last={thread,id:turn.id,start};
        try{preferences.setItem(key(thread),JSON.stringify(last))}catch{}
      }
      return start;
    },
    finish(thread,id){
      if(!id||read(thread)?.id!==id)return;
      if(last?.thread===thread)last=null;
      try{preferences.removeItem(key(thread))}catch{}
    },
  };
}
