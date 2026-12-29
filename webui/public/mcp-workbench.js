import {tr} from './extension-view.js';
import {ui,uiList} from './ui-values.js';
import {node,field,labeled,button,row,group,link} from './panel-kit.js';
import {diagnosticText} from './protocol-ui.js';

export const registration=(name,environmentId)=>JSON.stringify([name,environmentId??null]);
export function parseArgs(text){
  if(new TextEncoder().encode(text).length>32768)throw Error(tr('参数不能超过 32 KiB','Arguments cannot exceed 32 KiB'));
  let data;
  try{data=JSON.parse(text)}catch{throw Error(tr('请检查 JSON 格式','Check the JSON syntax'))}
  if(!data||Array.isArray(data)||typeof data!=='object')throw Error(tr('请输入 JSON 对象','Enter a JSON object'));
  return data;
}
export function expandTemplate(template,values){
  const uri=template.replace(/\{([a-zA-Z0-9_.-]+)\}/g,(_,name)=>{
    if(!Object.hasOwn(values,name)||!values[name])throw Error(tr('请填写 ','Required field ')+name);
    return encodeURIComponent(values[name]);
  });
  if(/[{}]/.test(uri))throw Error(tr('此模板使用了暂不支持的 URI 表达式','Unsupported URI expression'));
  return uri;
}
export function skillRoots(rpc,reload,canChange){
  const body=node('div',null,'tool-stack'),panel=group(tr('额外技能目录','Additional skill directories'),body);
  const error=node('small');error.setAttribute('role','alert');
  async function load(){
    body.replaceChildren(node('small',tr('正在读取目录…','Loading directories…')));
    try{
      const {paths,version}=await rpc('host/skill',{action:'roots'});
      const path=field(tr('绝对目录路径','Absolute directory path'));
      const save=async next=>{
        if(!canChange())return;
        await rpc('host/skill',{action:'setRoots',version,paths:next});
        await reload();
      };
      const report=e=>{error.textContent=e.message};
      body.replaceChildren(node('small',tr('仅作用于当前工作站的 Codex 进程，重启后清除。请仅添加可信目录。','Only add trusted folders. These paths apply to this Codex process until restart.')));
      for(const current of paths)body.append(row(node('span',ui`${current}`),button(tr('移除目录','Remove directory'),()=>save(paths.filter(p=>p!==current)),report)));
      body.append(row(labeled(path),button(tr('添加目录','Add directory'),()=>save([...paths,path.value.trim()]),report)),error,button(tr('刷新目录','Refresh directories'),load));
    }catch{body.replaceChildren(node('small',tr('目录读取失败','Could not read directories')),button(tr('重试','Retry'),load))}
  }
  panel.ontoggle=()=>{if(panel.open)void load()};
  return panel;
}

let view;
export function leaveConnections(){
  const old=view;view=null;old?.close();
}
export function mcpNotification(method,p){view?.notify(method,p)}
export function connectionView(rpc,threadId){
  leaveConnections();
  const listeners=new Set(),subscriptions=new Map(),early=new Map(),startup=new Map();
  let pending=0;
  const stop=subscriptionId=>rpc('host/mcp',{action:'unsubscribe',subscriptionId});
  const context={
    rpc,threadId,listeners,startup,
    notify(method,p){
      if(method==='mcpServer/event/stream/notification'){
        const emit=subscriptions.get(p.subscriptionId);
        if(emit)emit(p);
        else if(pending&&early.size<16){
          const events=early.get(p.subscriptionId)||[];
          events.push(p);
          if(events.length>10)events.shift();
          early.set(p.subscriptionId,events);
        }
        return;
      }
      if(p.threadId&&p.threadId!==threadId)return;
      if(method==='mcpServer/startupStatus/updated'){
        const key=registration(p.name,p.environmentId);
        if(startup.size>=256)startup.delete(startup.keys().next().value);
        startup.set(key,p);
      }
      for(const fn of listeners)fn(method,p);
    },
    async subscribe(target,emit){
      pending++;
      try{
        const {subscriptionId:id}=await rpc('host/mcp',target);
        if(view!==context){await stop(id);return}
        subscriptions.set(id,emit);
        for(const event of early.get(id)||[])emit(event);
        return async()=>{await stop(id);subscriptions.delete(id)};
      }finally{if(!--pending)early.clear()}
    },
    close(){
      for(const id of subscriptions.keys())void stop(id).catch(()=>{});
      subscriptions.clear();
      for(const fn of listeners)fn('closed',{});
      listeners.clear();
    }
  };
  return view=context;
}
const labels=()=>({starting:tr('启动中','Starting'),ready:tr('已就绪','Ready'),connected:tr('已连接','Connected'),authenticationRequired:tr('需要授权','Authorization required'),failed:tr('启动失败','Startup failed'),cancelled:tr('已取消','Canceled'),disabled:tr('已禁用','Disabled'),notStarted:tr('未启动','Not started')});
export function authMatch(attempt,p){
  return !!attempt&&attempt.name===p.name&&(attempt.threadId??null)===(p.threadId??null)&&
    (attempt.loginId??null)===(p.loginId??null);
}
export function authLabel(status){
  if(!status)return tr('尚未连接','Not connected');
  if(status==='notLoggedIn')return tr('未登录','Not signed in');
  if(status==='oAuth'||status==='oauth')return 'OAuth';
  if(status==='bearerToken')return 'Bearer';
  if(status==='unsupported')return tr('不支持登录','Sign-in unsupported');
  return status;
}
export function connectionStatus(context,item,controls,auth,meta){
  const {name,environmentId}=item,{threadId,rpc}=context;
  const scope={name,...(threadId?{threadId}:{}),...(environmentId?{environmentId}:{})};
  let attempt,timer,closed=false,serial=0,waiting=false,early=[];
  const line=node('small',labels()[item.runtimeStatus]||'');
  line.setAttribute('role','status');meta.append(line);
  const finish=async p=>{
    if(!authMatch(attempt,p))return;
    clearTimeout(timer);attempt=null;
    const ticket=serial;
    auth.textContent=p.success?tr('授权成功，正在刷新…','Authorized. Refreshing…'):tr('授权未完成，可重试','Authorization incomplete. Try again.');
    if(!p.success)return;
    try{
      const result=await rpc('mcpServerStatus/list',{serverName:name,detail:'full',...(threadId?{threadId,environmentId}:{})});
      const current=result.data.find(s=>registration(s.name,s.environmentId)===registration(name,environmentId));
      if(!closed&&ticket===serial){
        if(current)meta.querySelector('small').textContent=authLabel(current.authStatus);
        auth.textContent=current?tr('授权成功','Authorized'):tr('已授权，请刷新服务列表','Authorized. Refresh the server list.');
      }
    }catch{if(!closed&&ticket===serial)auth.textContent=tr('已授权，状态刷新失败','Authorized. Could not refresh status.')}
  };
  const observe=(method,p)=>{
    if(method==='closed'){closed=true;clearTimeout(timer);auth.replaceChildren();return}
    if(p.name!==name)return;
    if(method==='mcpServer/startupStatus/updated'&&(environmentId??null)===(p.environmentId??null)){
      line.replaceChildren(uiList([labels()[p.status],Number.isFinite(p.durationMs)?ui`${p.durationMs} ms`:null,diagnosticText(p.error)]));
    }
    if(method==='mcpServer/oauthLogin/completed'){
      if(waiting&&early.length<8)early.push(p);
      else void finish(p);
    }
  };
  context.listeners.add(observe);
  const initial=context.startup.get(registration(name,environmentId));
  if(initial)observe('mcpServer/startupStatus/updated',initial);
  if(['notLoggedIn','oAuth','oauth'].includes(item.authStatus)){
    controls.append(button(tr('OAuth 授权','Authorize OAuth'),async()=>{
      if(closed)throw Error(tr('请刷新服务状态','Refresh server status'));
      if(attempt)return;
      waiting=true;early=[];serial++;
      try{
        const {authorizationUrl,loginId}=await rpc('mcpServer/oauth/login',scope);
        if(closed)return;
        const url=new URL(authorizationUrl);
        if(url.protocol!=='https:'||url.username||url.password)throw Error(tr('授权地址需要 HTTPS。','Authorization requires HTTPS.'));
        attempt={name,threadId,loginId};
        auth.replaceChildren(link(tr('打开授权页面','Open authorization page'),url.href),node('small',tr('等待授权结果…','Waiting for authorization…')));
        timer=setTimeout(()=>{attempt=null;auth.textContent=tr('等待超时，请刷新状态后重试','Timed out. Refresh status and try again.')},180000);
        for(const event of early)void finish(event);
      }finally{waiting=false;early=[]}
    },()=>{auth.textContent=tr('无法启动授权，请刷新后重试','Could not start authorization. Refresh and try again.')}));
  }
}
function output(container,result){
  container.textContent=[result.isError?tr('工具返回错误','Tool returned an error'):'',result.text||tr('无文本内容','No text returned'),result.truncated?tr('… 预览已截断','… Preview truncated'):''].filter(Boolean).join('\n');
}
export function resources(item,scope,rpc){
  const all=[...(item.resources||[]),...(item.resourceTemplates||[])];
  const body=node('div',null,'tool-stack'),box=group(tr(ui`资源和模板 ${all.length}`,ui`Resources and templates ${all.length}`),body);
  if(!all.length)return box;
  let start=0;
  const render=()=>{
    body.replaceChildren();
    for(const r of all.slice(start,start+20)){
      const template=r.uriTemplate||r.uri,preview=node('pre'),inputs=new Map();
      const info=group(ui`${r.name||template}`,node('small',ui`${template}`));
      if(r.uriTemplate)for(const [,key] of template.matchAll(/\{([a-zA-Z0-9_.-]+)\}/g)){
        if(inputs.has(key))continue;
        const input=field(key),label=labeled(input);label.dataset.i18nIgnore='';inputs.set(key,input);info.append(label);
      }
      info.append(button(tr('读取资源','Read resource'),async()=>{
        const uri=r.uriTemplate?expandTemplate(template,Object.fromEntries([...inputs].map(([k,v])=>[k,v.value]))):r.uri;
        preview.textContent=tr('正在读取…','Loading…');
        output(preview,await rpc('host/mcp',{action:'resource',...scope,uri}));
      },e=>{preview.textContent=diagnosticText(e.message)}),preview);
      body.append(info);
    }
    if(start)body.append(button(tr('上一页','Previous'),()=>{start-=20;render()}));
    if(start+20<all.length)body.append(button(tr('下一页','Next'),()=>{start+=20;render()}));
  };
  box.ontoggle=()=>{if(box.open&&!body.childNodes.length)render()};
  return box;
}
export function manualCall(context,scope,tool){
  const stream=tool===null||tool===undefined;
  if(!scope.threadId)return node('small',tr('请打开本工作站会话后再操作','Open a conversation on this workstation to continue.'));
  const target=stream?field(tr('事件名称','Event name')):null;
  const args=field(tr('JSON 参数','JSON arguments'),'{}','textarea'),result=node('pre'),body=node('div',null,'tool-stack');
  let stop;
  if(target)body.append(labeled(target));
  const report=e=>{result.textContent=diagnosticText(e.message)||tr('操作失败，未自动重试','Failed. No automatic retry.')};
  const run=button(stream?tr('开始订阅','Subscribe'):tr('手动调用','Run tool'),async()=>{
    if(stop){await stop();stop=null;target.disabled=args.disabled=false;run.textContent=tr('开始订阅','Subscribe');result.textContent=tr('已停止','Stopped');return}
    const name=tool||target.value.trim();
    if(!name)throw Error(tr('请填写事件名称','Enter an event name'));
    const data=parseArgs(args.value);
    if(!confirm([stream?tr('确认订阅事件？','Subscribe to this event?'):tr('确认调用工具？可能修改数据或访问外部服务。','Run this tool? It may change data or access external services.'),scope.server,name,scope.environmentId,scope.threadId,JSON.stringify(data,null,2)].filter(Boolean).join('\n')))return;
    const params={...scope,confirmed:true,arguments:data};
    result.textContent=tr('等待结果…','Waiting for result…');
    if(!stream)return output(result,await context.rpc('host/mcp',{...params,action:'invoke',tool}));
    const events=[];
    result.textContent=tr('等待事件…','Waiting for events…');
    stop=await context.subscribe({...params,action:'subscribe',name},event=>{
      events.unshift(event.text+(event.truncated?'…':''));
      if(events.length>10)events.pop();
      result.textContent=events.join('\n');
    });
    if(stop){run.textContent=tr('停止订阅','Unsubscribe');target.disabled=args.disabled=true}
  },report);
  body.append(labeled(args),run,result);
  return body;
}
