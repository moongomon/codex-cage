import {ui,plain} from './ui-values.js';
function add(parent,tag,text=''){
  const node=document.createElement(tag);
  node.append(text??'');
  parent.append(node);
  return node;
}

export function diagnosticText(value){
  if(typeof value!=='string')return '';
  if(/(?:authorization|bearer\s|password|passwd|secret|token|cookie|api[_ -]?key|sk-[\w-]{8,}|:\/\/\S+@|[?&]\w+=|私钥|密钥|密码|令牌)/i.test(value))
    return '已隐藏可能含凭据的内容';
  return value.replace(/[\x00-\x1f]/g,' ').slice(0,400);
}
export function safeNotification(message){
  const fields=message.method==='configWarning'?['summary','details','path']:
    message.method==='model/rerouted'?['fromModel','toModel','reason']:
    message.method==='warning'?['message']:null;
  if(!fields)return message;
  const params={};
  for(const key of ['threadId','turnId',...fields]){
    if(typeof message.params?.[key]==='string')params[key]=message.params[key];
  }
  for(const field of fields)if(params[field]!=null)params[field]=diagnosticText(params[field]);
  return {method:message.method,params};
}

// Startup warnings can arrive before the first browser connects. Keep only
// configuration diagnostics, never thread or model activity, in this process.
export class StartupWarnings{
  #rows=new Map();
  #started=false;
  observe(message){
    if(this.#started||message.method!=='configWarning'||message.params?.threadId||message.params?.turnId)return;
    const payload=safeNotification(message);
    if(!payload.params.summary)return;
    const key=JSON.stringify(payload);
    this.#rows.set(key,JSON.stringify({type:'codex/notification',payload}));
    if(this.#rows.size>8)this.#rows.delete(this.#rows.keys().next().value);
  }
  connect(send){
    this.#started=true;
    for(const text of this.#rows.values())send(text);
  }
  clear(){this.#rows.clear();this.#started=false}
}
export function rememberWarning(list,line){
  if(list[0]===line)return false;
  const index=list.indexOf(line);
  if(index>=0)list.splice(index,1);
  list.unshift(line);
  if(list.length>30)list.length=30;
  return true;
}
// The WebUI enables this feature for questions in default mode. Keep the
// CLI notice in diagnostics, without muting other experiments or failures.
export function diagnosticsOnly(method,p){
  if(method!=='warning'||typeof p?.message!=='string')return false;
  const message=p.message.replace(/Under-\s+development/g,"Under-development").replace(/\s+/g,' ').trim();
  return /^Under-development features enabled: default_mode_request_user_input\. Under-development features are incomplete and may behave unpredictably\.(?: To suppress this warning, set `suppress_unstable_features_warning = true` in .+config\.toml\.)?$/.test(message);
}
export function notice(method,p={},format=plain){
  if(method==='warning'&&typeof p?.message==='string'&&p.message.trim())return format`工作站提示 ${diagnosticText(p.message)}`;
  if(method==='model/rerouted')return format`模型切换 ${diagnosticText(p.fromModel)} → ${diagnosticText(p.toModel)}${p.reason?format` ${diagnosticText(p.reason)}`:null}`;
  if(method==='configWarning'){
    const fields=[p.summary,p.details,p.path].map(diagnosticText).filter(Boolean);
    return fields.reduce((line,value)=>format`${line} ${value}`,'配置警告');
  }
}

function field(form,key,s,required){
  const label=add(form,'label', (s.title||key)+(required?' * ':' '));
  label.style.display='block';
  if(s.description)add(label,'small',s.description);
  const multi=s.type==='array', source=multi?s.items:s;
  const options=source?.oneOf||source?.anyOf||source?.enum?.map((value,i)=>({const:value,title:source.enumNames?.[i]}));
  const bool=s.type==='boolean',numeric=['integer','number'].includes(s.type);
  const input=add(label,options||bool?'select':'input');
  input.required=required;
  if(options||bool){
    input.multiple=multi;
    if(!multi)input.add(new Option('请选择',''));
    for(const o of options||[{const:true,title:'是'},{const:false,title:'否'}]){
      input.add(new Option(o.title??o.const,String(o.const),false,multi?s.default?.includes(o.const):s.default===o.const));
    }
  }else{
    if(!numeric&&s.type!=='string')throw Error('不支持的字段 '+key);
    input.type=numeric?'number':s.format==='email'?'email':s.format==='date'?'date':'text';
    if(numeric)input.step=s.type==='integer'?'1':'any';
    for(const [a,b] of Object.entries({min:'minimum',max:'maximum',minLength:'minLength',maxLength:'maxLength'}))
      if(s[b]!=null)input[a]=s[b];
    input.value=s.default??'';
  }
  return ()=>{
    if(multi){
      const values=Array.from(input.selectedOptions,o=>o.value);
      if(!values.length&&!required)return;
      if(values.length<(s.minItems??0)||values.length>(s.maxItems??Infinity))throw Error(key+' 选择数量有误');
      return values;
    }
    if(input.value==='')return;
    return bool?input.value==='true':numeric?input.valueAsNumber:input.value;
  };
}

export function requestForm(req,send){
  const p=req.params||{},mcp=req.method==='mcpServer/elicitation/request';
  const form=document.createElement('form');
  form.className='approval-card';
  add(form,'strong',mcp?ui`MCP ${p.serverName}`:ui`未支持的请求 ${req.method}`);
  const error=add(form,'p');
  error.setAttribute('role','alert');
  const fields=[];
  let busy=false;
  async function respond(result,failure){
    if(busy)return;
    busy=true;
    try{
      await send(result,failure);
      form.remove();
    }catch(e){error.textContent=e.message;busy=false}
  }
  function action(title,fn){
    const button=add(form,'button',title);
    button.type='button';
    button.onclick=fn;
  }
  form.onsubmit=e=>e.preventDefault();
  if(!mcp){
    action('拒绝请求',()=>respond(null,{code:-32601,message:'Unsupported request'}));
    return form;
  }
  add(form,'p',p.message||p.description);
  try{
    if(p.mode==='url'){
      const url=new URL(p.url);
      if(url.protocol!=='https:'||url.username||url.password)throw Error('仅允许 HTTPS 授权链接');
      const link=add(form,'a',ui`打开授权页面 ${url.host}`);
      Object.assign(link,{href:url.href,target:'_blank',rel:'noopener noreferrer'});
    }else if(['form','openai/form','openaiForm'].includes(p.mode)&&p.requestedSchema?.type==='object'){
      const schema=p.requestedSchema;
      for(const [key,s] of Object.entries(schema.properties||{}))fields.push([key,field(form,key,s,schema.required?.includes(key)??false)]);
    }else throw Error('暂不支持这种验证方式');
    add(form,'button',p.mode==='url'?'已完成授权':'提交').type='submit';
    form.onsubmit=e=>{
      e.preventDefault();
      try{
        const content=p.mode==='url'?null:Object.fromEntries(fields.map(([k,get])=>[k,get()]).filter(([,v])=>v!==undefined));
        respond({action:'accept',content,_meta:null});
      }catch(e){error.textContent=e.message}
    };
  }catch(e){error.textContent=e.message}
  for(const [key,title] of [['decline','拒绝'],['cancel','取消']])action(title,()=>respond({action:key,content:null,_meta:null}));
  return form;
}

export function terminals(threadId,rpc){
  const dialog=add(document.body,'dialog');
  dialog.style.cssText='max-width:min(90vw,720px);max-height:80vh;border-radius:14px;padding:20px;background:Canvas;color:CanvasText';
  dialog.onclose=()=>dialog.remove();
  add(dialog,'button','关闭').onclick=()=>dialog.close();
  add(dialog,'h3','当前会话的后台终端');
  const body=add(dialog,'div');
  dialog.showModal();
  async function load(method='list',processId){
    body.replaceChildren('处理中…');
    try{
      const call=(name,params)=>rpc('thread/backgroundTerminals/'+name,{threadId,...params});
      if(method!=='list')await call(method,method==='terminate'?{processId}:{});
      const rows=[],seen=new Set();
      let cursor;
      do{
        if(!dialog.open)return;
        const page=await call('list',{cursor,limit:50});
        rows.push(...page.data);
        cursor=page.nextCursor;
        if(cursor&&seen.has(cursor))throw Error('分页游标重复');
        seen.add(cursor);
      }while(cursor);
      body.replaceChildren();
      add(body,'button','刷新').onclick=()=>load();
      if(!rows.length)add(body,'p','暂无后台终端');
      else add(body,'button','全部清理').onclick=()=>confirm('终止此会话全部后台进程，包括刚启动的进程？')&&load('clean');
      for(const r of rows){
        const line=add(body,'p',ui`${r.processId} ${r.cwd} ${r.command} `);
        line.style.overflowWrap='anywhere';
        add(line,'button','终止').onclick=()=>confirm('终止进程 '+r.processId+'？')&&load('terminate',r.processId);
      }
    }catch(e){body.replaceChildren(e.message);add(body,'button','重新读取').onclick=()=>load()}
  }
  load();
}

export function installMatches(panel,hits,focus){
  const bar=add(panel,'div');
  bar.id='threadHits';
  let index=0;
  const count=add(bar,'span');
  function move(delta){
    index=(index+delta+hits.length)%hits.length;
    count.replaceChildren(ui`${index+1} / ${hits.length} `);
    focus(hits[index]);
  }
  for(const [title,direction] of [['上一条',-1],['下一条',1]]){
    const button=add(bar,'button',title);
    button.type='button';
    button.onclick=()=>move(direction);
  }
  move(0);
}

export function warningLog(warnings){
  const dialog=add(document.body,'dialog');
  dialog.onclose=()=>dialog.remove();
  add(dialog,'button','关闭').onclick=()=>dialog.close();
  add(dialog,'h3','本次打开页面以来的提示');
  for(const line of warnings.length?warnings:['暂无提示'])add(dialog,'p',line);
  dialog.style.cssText='max-width:min(90vw,640px);max-height:80vh;overflow-wrap:anywhere;padding:20px;border-radius:14px;background:Canvas;color:CanvasText';
  dialog.showModal();
}
