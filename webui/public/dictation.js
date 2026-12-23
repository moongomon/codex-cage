// One non-continuous utterance owns the microphone and its draft until the
// first final result, error or end. Browsers may omit end or deliver it late.
export function speechError(code){
  switch(code){
    case 'network':case 'NetworkError':
      return 'The browser could not reach its speech service. Check your network or use system dictation in the text box.';
    case 'not-allowed':case 'NotAllowedError':case 'SecurityError':
      return 'Allow microphone access for this site in your browser and system settings.';
    case 'audio-capture':case 'NotFoundError':case 'NotReadableError':
      return 'Microphone unavailable. Check the selected input device and try again.';
    case 'no-speech':
      return 'No speech detected. Try speaking closer to the microphone.';
    case 'language-not-supported':
      return 'This speech language is unavailable. Choose another in General settings.';
    case 'service-not-allowed':case 'unsupported':
      return 'Browser speech recognition is unavailable. Use system dictation in the text box.';
    case 'timeout':
      return 'Speech recognition timed out. Try again or use system dictation.';
    default:
      return 'Speech recognition stopped. Try again or use system dictation.';
  }
}

export function browserDictation({scope,draft,notify,changed,clock=globalThis}){
  let current;
  function release(attempt,abort=true){
    if(current!==attempt)return;
    current=null;
    clock.clearTimeout(attempt.timer);
    changed(false);
    // Invalidate handlers first. abort() can synchronously dispatch events.
    if(abort)try{attempt.speech?.abort()}catch{}
  }
  function cancel(){if(current)release(current)}
  function toggle(Recognition,lang){
    if(current){
      const attempt=current;
      if(attempt.stopping)return cancel();
      attempt.stopping=true;
      clock.clearTimeout(attempt.timer);
      attempt.timer=clock.setTimeout(()=>attempt.fail('timeout'),8000);
      try{attempt.speech.stop()}catch(error){attempt.fail(error.name)}
      return;
    }
    const owner=scope();
    if(owner==null)return;
    if(!Recognition)return notify(speechError('unsupported'));
    const attempt=current={};
    const valid=()=>{
      if(current!==attempt)return false;
      if(owner===scope())return true;
      release(attempt);
      return false;
    };
    const fail=attempt.fail=code=>{
      if(!valid())return;
      release(attempt);
      notify(speechError(code));
    };
    try{
      const speech=attempt.speech=new Recognition();
      speech.lang=lang;
      speech.interimResults=false;
      speech.continuous=false;
      speech.onresult=event=>{
        if(!valid())return;
        const text=Array.from(event.results||[]).filter(r=>r?.isFinal!==false)
          .map(r=>r?.[0]?.transcript).join(' ').trim();
        if(!text)return;
        release(attempt);
        draft(text);
      };
      speech.onerror=event=>fail(event.error);
      speech.onend=()=>{if(valid()){release(attempt,false);notify(speechError('no-speech'))}};
      attempt.timer=clock.setTimeout(()=>fail('timeout'),60000);
      changed(true);
      speech.start();
    }catch(error){fail(error.name)}
  }
  return {toggle,cancel,get active(){return Boolean(current)}};
}
