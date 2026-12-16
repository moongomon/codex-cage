// Temporary threads are scoped to one worker. Only the initiating browser has
// the random handle. Stored output is bounded to the current answer.
export class TemporaryThreads{
  sessions=new Map();
  byId=new Map();
  retired=new Set();
  opening=0;
  generation=0;
  constructor(request,clock=Date.now){
    this.request=request;
    this.clock=clock;
  }
  has(id){return this.byId.has(id)}
  reset(){this.generation++;this.opening=0;this.sessions.clear();this.byId.clear();this.retired.clear()}
  sweep(){
    for(const [key,session] of this.sessions){
      if(this.clock()-session.last>15*60_000)void this.close(key,session);
    }
  }
  async close(key,s){
    if(s.closing)return;
    s.closing=true;
    try{
      if(s.busy&&s.turn)await this.request('turn/interrupt',{threadId:s.id,turnId:s.turn}).catch(()=>{});
      if(this.generation===s.generation)await this.request('thread/unsubscribe',{threadId:s.id}).catch(()=>{});
    }finally{
      this.sessions.delete(key);
      if(this.byId.get(s.id)===s){
        this.byId.delete(s.id);
        this.retired.add(s.id);
        if(this.retired.size>256)this.retired.delete(this.retired.values().next().value);
      }
    }
  }
  async change({action,key,source,text,model},titleOptions){
    if(action==='open'){
      if(this.sessions.size+this.opening>=8)throw Error('请先关闭不用的临时会话');
      const generation=this.generation;
      this.opening++;
      try{
        const settings={ephemeral:true,sandbox:'read-only',approvalPolicy:'never',
          config:{'features.hooks':false,'features.apps':false,mcp_servers:{
            cage_station:{enabled:false,command:'false'},cage_memory:{enabled:false,command:'false'}
          }}};
        if(titleOptions?.baseInstructions){
          settings.baseInstructions=titleOptions.baseInstructions;
          Object.assign(settings.config,{project_doc_max_bytes:0,web_search:'disabled',
            'features.multi_agent':false,'features.shell_tool':false,'features.skills':false});
        }
        const {thread}=source
          ?await this.request('thread/fork',{...settings,threadId:source,excludeTurns:true})
          :await this.request('thread/start',settings);
        if(generation!==this.generation||!thread?.id||thread.ephemeral!==true||thread.id===source)throw Error('无法建立临时会话');
        const handle=crypto.randomUUID();
        const s={generation,id:thread.id,cwd:thread.cwd,last:this.clock(),busy:false,finished:new Set(),turn:null,text:'',error:''};
        this.sessions.set(handle,s);
        this.byId.set(s.id,s);
        return {key:handle};
      }finally{if(generation===this.generation)this.opening--}
    }
    const s=this.sessions.get(key);
    if(!s||s.closing)throw Error('临时会话不存在或已过期');
    s.last=this.clock();
    if(action==='close'){await this.close(key,s);return {}}
    if(action==='send'){
      if(s.busy)throw Error('请等待回答结束');
      if(typeof text!=='string'||!text.trim()||text.length>32000)throw Error('请输入 1 到 32000 字');
      const attempt=Symbol();
      Object.assign(s,{busy:true,text:'',error:'',attempt,turn:null});
      try{
        const {turn}=await this.request('turn/start',{threadId:s.id,cwd:s.cwd,model,...titleOptions,
          input:[{type:'text',text,text_elements:[]}]});
        if(s.busy&&s.attempt===attempt)s.turn=turn.id;
        if(s.closing&&s.generation===this.generation)await this.request('turn/interrupt',{threadId:s.id,turnId:turn.id}).catch(()=>{});
      }catch(error){
        // A timeout does not establish that submission failed. Never auto-replay.
        if(s.attempt!==attempt||!s.busy)throw error;
        s.error=error.message;
        if(!/timed out/i.test(s.error))s.busy=false;
        throw error;
      }
    }else if(action==='stop'){
      if(s.busy&&s.turn)await this.request('turn/interrupt',{threadId:s.id,turnId:s.turn});
    }else if(action!=='read')throw Error('未知临时会话操作');
    return {busy:s.busy,text:s.text,error:s.error};
  }
  observe({method,params:p},reject){
    if(method==='thread/started'&&p?.thread?.ephemeral)return true;
    if(this.retired.has(p?.threadId)){
      reject?.();
      return true;
    }
    const s=this.byId.get(p?.threadId);
    if(!s)return false;
    if(reject){reject();return true}
    const id=p.turnId||p.turn?.id;
    if(!s.busy||!id||s.finished.has(id)||s.turn&&id!==s.turn)return true;
    if(method==='turn/started')s.turn=id;
    if(method==='item/agentMessage/delta')s.text=(s.text+p.delta).slice(-200000);
    if(method==='item/completed'&&p.item?.type==='agentMessage'&&p.item.text)s.text=p.item.text.slice(-200000);
    if(method==='turn/completed'){
      s.finished.add(id);
      const final=p.turn.items?.findLast(i=>i.type==='agentMessage'&&i.text);
      if(final)s.text=final.text.slice(-200000);
      s.busy=false;
      s.error=p.turn.error?.message||(p.turn.status==='interrupted'?'已停止':'');
    }
    return true;
  }
}
