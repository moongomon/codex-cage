// One app-server stdio connection is shared by many browsers. Private streams
// must be demultiplexed before the general notification broadcaster.
export function sendPrivate(client,method,params){
  if(client?.readyState===1)client.send(JSON.stringify({type:'codex/notification',payload:{method,params}}));
}
export const validKey=value=>typeof value==='string'&&/^[a-f0-9-]{36}$/.test(value);
const prefix='thread/realtime/';
export function transcript(item){
  const segment=item?.type==='frame'?item.channels?.voice_transcript:item?.type==='transcriptSegment'?item:null;
  if(!segment||!['user','assistant'].includes(segment.role)||typeof segment.text!=='string')return null;
  return {id:item.id,session:item.realtimeSessionId,role:segment.role,text:segment.text.slice(0,32768)};
}
export function voiceInput(data){
  if(typeof data!=='string'||!data.length||data.length>16000||!/^[a-zA-Z0-9+/]+={0,2}$/.test(data))throw Error('无效音频');
  const bytes=Buffer.from(data,'base64');
  if(bytes.length%2||bytes.toString('base64')!==data)throw Error('无效音频');
  return {data,sampleRate:24000,numChannels:1,samplesPerChannel:bytes.length/2,itemId:null};
}
export class VoiceSessions{
  sessions=new Map();
  constructor(request){this.call=(action,params)=>request(prefix+action,params)}
  reset(){this.sessions.clear()}
  close(client){
    for(const entry of this.sessions.values())if(entry.client===client)this.stop(entry).catch(()=>{});
  }
  async stop(entry){
    if(entry.closing)return entry.closing;
    const {threadId}=entry;
    entry.closing=(async()=>{
      // Allow a pending start to finish before requesting stop.
      await entry.start.catch(()=>{});
      if(this.sessions.get(threadId)!==entry)return;
      try{
        await this.call('stop',{threadId});
        if(this.sessions.get(threadId)===entry){
          this.sessions.delete(threadId);
          sendPrivate(entry.client,'host/voice',{threadId,key:entry.key,event:'closed'});
        }
      }catch{
        entry.closing=null;
        throw Error('停止未确认，请刷新通话列表后核对。');
      }
    })();
    return entry.closing;
  }
  async change(client,p){
    if(client?.readyState!==1)throw Error('实时通话需要 WebSocket 连接');
    const {threadId,action,key}=p;
    if(action==='sessions')return {rows:Array.from(this.sessions.values(),e=>({
      threadId:e.threadId,started:e.started,owned:e.client===client,stopping:!!e.closing
    }))};
    if(action==='voices')return this.call('listVoices',{});
    if(typeof threadId!=='string'||!threadId||threadId.length>150)throw Error('请先选择会话');
    if(action==='history'){
      const {data,nextCursor,coverage}=await this.call('list',{threadId,cursor:p.cursor||null,limit:50,order:'position'});
      return {rows:data.map(e=>transcript(e.item)).filter(Boolean),nextCursor,coverage};
    }
    const current=this.sessions.get(threadId);
    if(action==='start'){
      if(current||[...this.sessions.values()].some(e=>e.client===client))throw Error('已有通话，请先停止');
      if(!validKey(key)||!['audio','text'].includes(p.output))throw Error('无效通话设置');
      const entry={client,threadId,key,started:Date.now(),pending:0};
      this.sessions.set(threadId,entry);
      try{
        entry.start=this.call('start',{threadId,outputModality:p.output,transport:{type:'websocket'},voiceSessionId:key});
        await entry.start;
        return {};
      }catch(error){
        if(this.sessions.get(threadId)===entry){
          if(/timed? ?out|disconnect/i.test(error.message))void this.stop(entry).catch(()=>{});
          else this.sessions.delete(threadId);
        }
        throw Error('实时语音启动失败，请检查工作站登录、语音支持和通话状态。');
      }
    }
    if(action==='end'&&p.confirmed===true&&current&&p.started===current.started){
      await this.stop(current);return {};
    }
    if(!current||current.client!==client||key!==current.key)throw Error('通话已结束或属于其他窗口');
    if(action==='stop'){await this.stop(current);return {}}
    if(current.closing||current.pending>=6)throw Error('通话正忙或正在关闭');
    current.pending++;
    try{
      if(action==='audio')return await this.call('appendAudio',{threadId,audio:voiceInput(p.data)});
      if(action==='text'&&typeof p.text==='string'&&p.text.trim()&&p.text.length<=4000)
        return await this.call('appendText',{threadId,role:'user',text:p.text});
      throw Error('无效语音操作');
    }finally{current.pending--}
  }
  observe({method,params:p}){
    if(!method?.startsWith(prefix))return false;
    const entry=this.sessions.get(p?.threadId);
    if(!entry)return true;
    const event=method.slice(prefix.length),{threadId,key,client}=entry;
    const msg={event,key,threadId};
    if(event==='closed')this.sessions.delete(threadId);
    else if(entry.closing)return true;
    else if(event==='started')entry.session=p.realtimeSessionId;
    else if(event==='outputAudio/delta')msg.audio=p.audio;
    else if(event==='transcript/delta'||event==='transcript/done'){
      if(!['user','assistant'].includes(p.role))return true;
      msg.role=p.role;msg.text=String(p.delta??p.text??'').slice(0,32768);
    }else if(event==='item/started'||event==='item/completed'){
      const item=transcript(p.item);
      if(!item||entry.session&&item.session!==entry.session)return true;
      Object.assign(msg,item);
    }else if(event==='item/transcript/delta'){
      msg.id=p.itemId;msg.text=String(p.delta||'').slice(0,32768);
    }else if(event!=='error')return true;
    sendPrivate(client,'host/voice',msg);
    return true;
  }
}
