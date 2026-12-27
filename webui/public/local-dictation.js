import captureSource from './pcm-capture.js' with {type:'text'};
import {speechError} from './dictation.js';

const rate=16000,limit=60*rate;
const unavailable='Local dictation is unavailable. Check your connection and try again.';
export const localLabels={
  idle:'Start local dictation',
  opening:'Starting microphone. Click to cancel.',
  listening:'Stop recording',
  transcribing:'Transcribing locally. Click to cancel.'
};

// The audio graph belongs to this attempt, even if permission is granted
// after cancellation. No microphone data goes to a playback destination.
async function openMic(signal,samples,lost){
  if(!navigator.mediaDevices?.getUserMedia||!globalThis.AudioWorkletNode)
    throw new DOMException('No microphone API','NotSupportedError');
  const context=new AudioContext({sampleRate:rate});
  let stream,input,node;
  signal.addEventListener('abort',()=>{
    stream?.getTracks().forEach(t=>t.stop());
    input?.disconnect();
    node?.port.close();
    node?.disconnect();
    void context.close().catch(()=>{});
  },{once:true});
  const url=URL.createObjectURL(new Blob([captureSource],{type:'text/javascript'}));
  try{
    await Promise.all([context.resume(),context.audioWorklet.addModule(url)]);
  }finally{URL.revokeObjectURL(url)}
  if(signal.aborted)return;
  stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1}});
  if(signal.aborted){stream.getTracks().forEach(t=>t.stop());return}
  const track=stream.getAudioTracks()[0];
  if(!track||track.readyState==='ended')return lost();
  track.onended=lost;
  input=context.createMediaStreamSource(stream);
  node=new AudioWorkletNode(context,'cage-capture',{numberOfOutputs:0,channelCount:1,
    channelCountMode:'explicit',processorOptions:{blockSize:320}});
  node.onprocessorerror=lost;
  // Chromium maps onprocessorerror to an error event. Also accept the named event.
  node.addEventListener('processorerror',lost);
  node.port.onmessage=event=>samples(event.data);
  input.connect(node);
}

async function transcribe(body,lang,signal){
  const response=await fetch('/api/dictation',{
    method:'POST',body,signal,mode:'same-origin',credentials:'same-origin',
    cache:'no-store',redirect:'error',
    headers:{'Content-Type':'application/octet-stream','X-Cage-Language':lang}
  });
  if(!response.ok)throw Error('Unavailable');
  const {text}=await response.json();
  if(typeof text!=='string')throw Error('Invalid transcript');
  return text.trim();
}

export function localDictation({scope,draft,notify,changed,clock=globalThis,open=openMic,send=transcribe}){
  let current;
  function cancel(){
    const attempt=current;
    if(!attempt)return;
    current=null;
    clock.clearTimeout(attempt.timer);
    attempt.mic.abort();
    attempt.request.abort();
    changed(false,'idle');
  }
  function toggle(lang){
    if(current)return current.stage==='listening'?current.finish():cancel();
    const owner=scope();
    if(owner==null)return;
    const attempt=current={mic:new AbortController(),request:new AbortController()};
    const valid=()=>{
      if(attempt!==current)return false;
      if(owner===scope())return true;
      cancel();
      return false;
    };
    const fail=message=>{if(valid()){cancel();notify(message)}};
    const stage=(name,ms,timeout)=>{
      attempt.stage=name;
      clock.clearTimeout(attempt.timer);
      attempt.timer=clock.setTimeout(timeout,ms);
      changed(true,name);
    };
    const pcm=new DataView(new ArrayBuffer(limit*2));
    let length=0,voiced=0,lastVoice=0;
    attempt.finish=async()=>{
      if(!valid()||attempt.stage!=='listening')return;
      if(length<rate/5)return fail(speechError('no-speech'));
      stage('transcribing',30000,()=>fail(unavailable));
      attempt.mic.abort();
      let text;
      try{text=await send(pcm.buffer.slice(0,length*2),lang,attempt.request.signal)}
      catch{return fail(unavailable)}
      if(!valid())return;
      cancel();
      if(text)draft(text);
      else notify(speechError('no-speech'));
    };
    function capture(samples){
      if(!valid()||attempt.stage!=='listening')return;
      let energy=0;
      for(const sample of samples){
        energy+=sample*sample;
        pcm.setInt16(2*length++,Math.max(-32768,Math.min(32767,Math.round(sample*32768))),true);
        if(length===limit)return void attempt.finish();
      }
      // Use silence only for endpointing. Quiet speech can still be
      // submitted manually, without clipping the beginning of the recording.
      if(energy>samples.length*0.008**2){
        voiced+=samples.length;
        lastVoice=length;
      }
      if((voiced>=rate*0.12&&length-lastVoice>=rate*1.5)||(!lastVoice&&length>=rate*10))
        void attempt.finish();
    }
    const lost=()=>{if(!attempt.mic.signal.aborted)fail(speechError('audio-capture'))};
    stage('opening',20000,()=>fail(speechError('timeout')));
    open(attempt.mic.signal,capture,lost).then(()=>{
      if(valid())stage('listening',60000,attempt.finish);
    },error=>fail(error.name==='NotAllowedError'||error.name==='SecurityError'?
      speechError('not-allowed'):speechError('audio-capture')));
  }
  return {toggle,cancel,get active(){return Boolean(current)},get stage(){return current?.stage||'idle'}};
}
