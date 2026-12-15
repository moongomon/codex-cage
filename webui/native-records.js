const id=value=>typeof value==='string'&&value.length>0&&value.length<=200;
export function metadataPatch({threadId,gitInfo,projectId,...unknown}){
  if(!id(threadId)||Object.keys(unknown).length||(!gitInfo&&projectId===undefined))throw Error('无效的元数据更新');
  const patch={threadId};
  if(projectId!==undefined){
    if(typeof projectId!=='string'||projectId.length>160||!/^[A-Za-z0-9_.:-]*$/.test(projectId))throw Error('请核对项目 ID');
    patch.projectId=projectId;
  }
  if(gitInfo!==undefined){
    if(!gitInfo||typeof gitInfo!=='object'||Array.isArray(gitInfo)||!Object.keys(gitInfo).length)throw Error('缺少 Git 记录');
    patch.gitInfo={};
    for(const [key,value] of Object.entries(gitInfo)){
      if(!['branch','sha','originUrl'].includes(key))throw Error('不支持的 Git 字段');
      if(value!==null){
        if(typeof value!=='string'||!value.trim()||value.length>1024||/[\s\x00-\x1f]/.test(value))throw Error('请核对 Git 字段');
        if(key==='sha'&&!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value))throw Error('请输入完整提交哈希');
        if(key==='originUrl'){
          let url;
          try{url=new URL(value)}catch{}
          if(url?.protocol!=='https:'||url.username||url.password||url.search||url.hash)throw Error('仅接受无凭据、无参数的 HTTPS 仓库地址');
        }
      }
      patch.gitInfo[key]=value;
    }
  }
  return patch;
}
export async function nativeProjects(request,cursor){
  const {data,nextCursor}=await request('project/list',{cursor,limit:50});
  return {data:data.map(({id,name})=>({id,name})),nextCursor};
}

// The CLI can immediately start a submitted entry. Coordinate the two user
// interfaces before initiating writes, even for simultaneous browser windows.
export class QueueGuard{
  locks=new Set();
  attempts=new Set();
  constructor(request,webQueue){this.call=request;this.webQueue=webQueue}
  async change(method,p){
    const {threadId,action}=p;
    if(!id(threadId)||this.locks.has(threadId))throw Error('队列正在更新，请刷新后核对。');
    this.locks.add(threadId);
    try{
      if(method==='host/queue'){
        const result=await this.call('thread/queue/list',{threadId,limit:1});
        if(result.data.length)throw Error('请先处理 /queue 中的原生队列。');
        return this.webQueue.change(p);
      }
      if(method!=='host/nativeQueue'||p.confirmed!==true||!['add','start'].includes(action))throw Error('请确认队列操作');
      const local=this.webQueue.list(threadId);
      if(local.busy||local.items.length)throw Error('请先处理 WebUI 待发消息。');
      const {thread}=await this.call('thread/read',{threadId,includeTurns:false});
      if(thread.id!==threadId||thread.cagePreviousCwd)throw Error('请先核对会话或用输入框发送项目变更。');
      if(action==='start'&&thread.status?.type==='active')throw Error('当前回合尚未结束。');
      if(thread.status?.type==='notLoaded')await this.call('thread/resume',{threadId,excludeTurns:true});
      if(action==='add'){
        if(typeof p.text!=='string'||!p.text.trim()||Buffer.byteLength(p.text)>64000||
          typeof p.clientId!=='string'||!/^[0-9a-f-]{36}$/.test(p.clientId))throw Error('请输入有效文本，最多 64000 字节。');
        if(this.attempts.has(p.clientId))throw Error('已尝试提交这条消息，请刷新核对。');
        this.attempts.add(p.clientId);
        if(this.attempts.size>2000)this.attempts.delete(this.attempts.values().next().value);
        const {queuedSubmission}=await this.call('thread/queue/add',{threadId,clientUserMessageId:p.clientId,input:[{type:'text',text:p.text,text_elements:[]}]});
        return {id:queuedSubmission.id};
      }
      if(!id(p.queuedSubmissionId))throw Error('请指定待发消息');
      const {turn}=await this.call('thread/queue/start',{threadId,queuedSubmissionId:p.queuedSubmissionId});
      return {turnId:turn.id};
    }finally{this.locks.delete(threadId)}
  }
}
