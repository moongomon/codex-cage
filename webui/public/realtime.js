import {ui,uiValue} from './ui-values.js';
import captureSource from './pcm-capture.js' with {type:'text'};
import {node,field,button,choice,labeled,group,row,skeleton} from './panel-kit.js';
import {livePanel} from './live-panel.js';

export function encodePcm(samples){
  const data=new DataView(new ArrayBuffer(2*samples.length));
  samples.forEach((x,i)=>data.setInt16(2*i,Math.max(-32768,Math.min(32767,Math.round(x*32768))),true));
  return btoa(String.fromCharCode(...new Uint8Array(data.buffer)));
}
export function decodePcm({data,sampleRate,numChannels,samplesPerChannel}){
  if(typeof data!=='string'||data.length>524288||![1,2].includes(numChannels)||
    !Number.isInteger(sampleRate)||sampleRate<8000||sampleRate>96000)throw Error('不支持的语音格式');
  const raw=atob(data),count=raw.length/2/numChannels;
  if(!Number.isInteger(count)||!count||count>sampleRate*4||samplesPerChannel!=null&&count!==samplesPerChannel)
    throw Error('音频长度无效');
  const view=new DataView(Uint8Array.from(raw,c=>c.charCodeAt(0)).buffer);
  return Array.from({length:numChannels},(_,channel)=>Float32Array.from({length:count},
    (_,i)=>view.getInt16((i*numChannels+channel)*2,true)/32768));
}
export class Captions{
  rows=[];
  active=new Map();
  done=new Set();
  mode='';
  update({event,id,role,text=''}){
    // Some versions emit both a flat and an item stream. Follow the first one.
    const mode=event.startsWith('item/')?'item':'flat';
    if(this.mode&&this.mode!==mode)return;
    const key=mode==='item'?id:role;
    if(!key||this.done.has(key))return;
    let line=this.active.get(key);
    if(!line){
      if(!['user','assistant'].includes(role))return;
      this.mode=mode;
      line={role,text:''};
      this.rows.push(line);
      this.active.set(key,line);
      if(this.rows.length>100){
        const removed=this.rows.shift();
        for(const [k,row] of this.active)if(row===removed)this.active.delete(k);
      }
    }
    if(event.endsWith('/delta'))line.text=(line.text+text).slice(0,32768);
    else if(event.endsWith('/started'))line.text||=text;
    else{
      line.text=text||line.text;
      this.active.delete(key);
      if(id)this.done.add(id);
      if(this.done.size>512)this.done.delete(this.done.values().next().value);
      return line;
    }
  }
}
const caption=r=>(r.role==='user'?'你':'Codex')+' '+r.text;
export function realtime(threadId,rpc,preferences,active){
  let session,captions=new Captions(),cursor,historyTicket=0;
  const call=(action,params={})=>rpc('host/voice',{threadId,action,...params});
  const dialog=livePanel('实时语音','host/voice',receive,()=>{clearInterval(check);void finish()});
  const check=setInterval(()=>{if(active()!==threadId)dialog.close()},250);
  const status=node('p','尚未连接'),log=node('pre','等待转写…','voice-log');
  status.setAttribute('role','status');
  const volume=field('播放音量','80','range'),voices=node('p'),sessions=node('div'),history=node('div');
  const local=window.speechSynthesis;
  const output=choice('语音输出',[['audio','模型原声'],['text','仅转写']]);
  function options(){
    if(session)return;
    const saved=preferences.getItem('realtime-output')||'audio';
    const list=(local?.getVoices()||[]).filter(v=>v.localService);
    output.length=2;
    for(const v of list)output.add(new Option('本地朗读 '+v.name+' '+v.lang,'local:'+v.voiceURI));
    output.value=saved;
    if(!output.value)output.value='audio';
  }
  options();
  local?.addEventListener('voiceschanged',options);
  dialog.addEventListener('close',()=>local?.removeEventListener('voiceschanged',options),{once:true});
  output.onchange=()=>preferences.setItem('realtime-output',output.value);
  volume.oninput=()=>{if(session?.gain)session.gain.gain.value=Number(volume.value)/100};
  const error=e=>{status.textContent=e.message};
  const prompt=field('发送文字到实时通话');prompt.maxLength=4000;
  const send=button('发送文字',async()=>{
    const s=session,text=prompt.value.trim();
    if(!s?.ready||!text)return;
    await call('text',{key:s.key,text});
    if(s===session&&prompt.value.trim()===text)prompt.value='';
  },error);
  const start=button('开始通话'),stop=button('停止通话'),mute=button('静音');
  const update=()=>{
    start.hidden=!!session;output.disabled=!!session;
    stop.hidden=!session;mute.hidden=!session?.stream;send.hidden=prompt.hidden=!session?.ready;
    mute.textContent=session?.muted?'打开麦克风':'静音';
  };
  mute.onclick=()=>{
    const s=session;if(!s?.stream)return;
    s.muted=!s.muted;
    for(const track of s.stream.getAudioTracks())track.enabled=!s.muted;
    update();
  };
  async function finish(message='通话已结束',remote=false){
    const s=session;if(!s)return;
    session=null;
    s.stream?.getTracks().forEach(t=>t.stop());
    s.capture?.port.close();
    s.capture?.disconnect();
    s.input?.disconnect();
    void s.context?.close().catch(()=>{});
    if(s.speaking)local?.cancel();
    update();status.textContent=message;
    if(s.sent&&!remote){
      try{await call('stop',{key:s.key})}
      catch{if(!session)status.replaceChildren(ui`${message} 停止未确认，请刷新通话列表核对。`)}
    }
  }
  stop.onclick=()=>void finish();
  start.onclick=async()=>{
    if(session||active()!==threadId)return;
    if(!navigator.mediaDevices?.getUserMedia||!window.AudioWorkletNode||!crypto.randomUUID)
      return error(Error('请在 HTTPS 或本机地址使用支持麦克风和 AudioWorklet 的浏览器。'));
    const s=session={key:crypto.randomUUID(),output:output.value,pending:0,until:0};
    const valid=()=>s===session&&dialog.open&&active()===threadId;
    update();status.textContent='等待麦克风授权…';
    captions=new Captions();log.textContent='等待转写…';
    try{
      s.context=new AudioContext({sampleRate:24000});
      await s.context.resume();
      if(!valid())return;
      const mic=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true}});
      if(!valid()){mic.getTracks().forEach(t=>t.stop());return}
      s.stream=mic;
      mic.getAudioTracks()[0].onended=()=>{if(valid())void finish('麦克风已断开')};
      const module=URL.createObjectURL(new Blob([captureSource],{type:'text/javascript'}));
      try{await s.context.audioWorklet.addModule(module)}finally{URL.revokeObjectURL(module)}
      if(!valid())return;
      s.gain=s.context.createGain();
      s.gain.connect(s.context.destination);
      volume.oninput();
      s.input=s.context.createMediaStreamSource(mic);
      s.capture=new AudioWorkletNode(s.context,'cage-capture',{numberOfOutputs:0,channelCount:1,channelCountMode:'explicit'});
      s.capture.port.onmessage=({data})=>{
        if(!valid()||s.muted)return;
        if(s.pending>=5)return void finish('网络积压，通话已停止');
        s.pending++;
        call('audio',{key:s.key,data:encodePcm(data)}).catch(()=>{
          if(valid())void finish('音频发送失败，通话已停止');
        }).finally(()=>s.pending--);
      };
      status.textContent='正在建立实时通话…';
      s.sent=true;
      await call('start',{key:s.key,output:s.output==='audio'?'audio':'text'});
      if(!valid())return;
      s.input.connect(s.capture);
      s.ready=true;update();status.textContent='通话中 麦克风已连接';
    }catch(e){
      if(valid())void finish(s.sent?e.message:'麦克风或音频初始化失败，请检查授权和设备。');
    }
  };
  function receive(p){
    const s=session;
    if(!s||s.key!==p.key||threadId!==p.threadId||active()!==threadId)return;
    if(p.event==='closed')return void finish('服务已结束通话',true);
    if(p.event==='error')return void finish('实时语音服务出错');
    if(p.event==='started')return;
    if(p.event==='outputAudio/delta'){
      if(s.output!=='audio')return;
      try{
        const ctx=s.context,channels=decodePcm(p.audio);
        if(s.until>ctx.currentTime+12)throw Error('播放积压');
        const buffer=ctx.createBuffer(channels.length,channels[0].length,p.audio.sampleRate);
        channels.forEach((samples,i)=>buffer.copyToChannel(samples,i));
        const source=ctx.createBufferSource();source.buffer=buffer;source.connect(s.gain);
        const at=Math.max(ctx.currentTime,s.until);source.start(at);s.until=at+buffer.duration;
      }catch{status.textContent='已跳过无效或积压的音频'}
      return;
    }
    const line=captions.update(p);
    log.textContent=captions.rows.map(caption).join('\n');log.scrollTop=log.scrollHeight;
    if(line?.role==='assistant'&&line.text&&s.output.startsWith('local:')){
      const voice=local.getVoices().find(v=>v.localService&&'local:'+v.voiceURI===s.output);
      if(!voice){status.textContent='本地音色已不可用';return}
      const speech=new SpeechSynthesisUtterance(line.text);
      speech.voice=voice;speech.volume=Number(volume.value)/100;s.speaking=true;local.speak(speech);
    }
  }
  async function refresh(){
    const result=await call('sessions');
    sessions.replaceChildren();
    if(!result.rows.length)sessions.append(node('p','暂无 WebUI 通话'));
    for(const entry of result.rows){
      sessions.append(row(node('span',ui`${entry.threadId} ${uiValue(new Date(entry.started),new Date(entry.started).toLocaleTimeString())}${entry.owned?' 本窗口':null}`),
        button('结束此通话',async()=>{
          if(!confirm('结束工作站通话 '+entry.threadId+'？'))return;
          await call('end',{threadId:entry.threadId,started:entry.started,confirmed:true});await refresh();
        },error)));
    }
  }
  async function read(more){
    const ticket=++historyTicket;
    const data=await call('history',{cursor:more?cursor:null});
    if(ticket!==historyTicket)return;
    if(!more)history.replaceChildren();
    if(data.rows.length)history.append(node('pre',data.rows.map(caption).join('\n')));
    else history.append(node('p',data.coverage==='pending'?'历史整理中，请稍后刷新':data.coverage==='unsupported'?'此会话不支持语音历史':'此页没有转写'));
    cursor=data.nextCursor;next.hidden=!cursor;
  }
  const next=button('下一页',()=>read(true),error);next.hidden=true;
  update();
  dialog.append(node('p','开始后，麦克风声音会发送给当前工作站的实时模型，可能产生用量。关闭窗口会结束通话。'),
    row(labeled(output),labeled(volume)),row(start,mute,stop),status,log,row(prompt,send),
    group('服务音色说明',voices,node('small','原声由服务决定。可选择设备提供的本地朗读音色，选择保存在此浏览器。')),
    group('工作站通话',button('刷新通话列表',refresh,error),sessions),
    group('本会话语音历史',row(button('读取历史',()=>read(false),error),next),history));
  voices.append(skeleton('读取音色…','compact'));
  call('voices').then(({voices:v})=>{
    voices.textContent=[...new Set([v.v1,v.v2,v.v3].flat().filter(Boolean))].join('、')||'暂未列出音色';
  }).catch(()=>{voices.textContent='服务音色列表不可用'});
}
