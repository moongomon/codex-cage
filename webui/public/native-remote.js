import {node,row,button,skeleton} from './panel-kit.js';
import {livePanel} from './live-panel.js';

export function nativeRemote(rpc,active){
  let current,timer,generation=0,cursor,reading=false;
  const dialog=livePanel('远程连接','remoteControl/status/changed',update,clearPair);
  const status=node('p'),targets=node('div'),panel=node('div'),pair=node('div'),clients=node('div'),feedback=node('p');
  feedback.setAttribute('role','status');
  const call=(action,params={})=>rpc('host/remote',{action,...params});
  const error=e=>{feedback.textContent=e.message};
  const action=(name,fn)=>button(name,async()=>{feedback.textContent='';await fn()},error);
  function clearPair(){clearTimeout(timer);pair.replaceChildren()}
  function update(data){
    generation++;clearPair();clients.replaceChildren();panel.replaceChildren();
    current=data;
    const {environmentId,status:state}=data;
    const label={disabled:'未开启',connecting:'连接中',connected:'已连接',errored:'连接失败'};
    status.textContent='远程控制 · '+(label[state]||'未知');
    const enable=state==='disabled'||state==='errored';
    panel.append(action(enable?'临时开启':'关闭远程控制',async()=>{
      if(!confirm(enable?'允许通过官方服务远程控制当前工作站？可能向该服务注册此设备。':'关闭当前工作站的远程控制？'))return;
      const ticket=generation;
      const response=await call(enable?'enable':'disable',{confirmed:true,environmentId});
      if(ticket===generation)update(response);
    }));
    if(state!=='connected'||!environmentId)return;
    panel.append(action('生成配对码',async()=>{
      if(!confirm('仅与可信设备配对。生成此工作站的配对码？'))return;
      clearPair();
      const ticket=generation;
      const result=await call('pair',{environmentId,confirmed:true});
      if(ticket!==generation||!dialog.open)return;
      const {code,key,expiresAt}=result;
      const expire=()=>{clearPair();pair.textContent='配对码已过期'};
      timer=setTimeout(expire,Math.max(0,expiresAt-Date.now()));
      pair.append(node('pre',code),node('small','失效时间 · '+new Date(expiresAt).toLocaleString()),
        row(action('检查配对状态',async()=>{
          if(Date.now()>=expiresAt)return expire();
          const r=await call('check',{environmentId,key});
          if(ticket!==generation||Date.now()>=expiresAt)return;
          if(r.claimed){clearPair();pair.textContent='配对已完成'}else feedback.textContent='等待设备使用配对码';
        }),action('隐藏配对码',clearPair)));
    }),action('查看客户端',()=>list(false)));
  }
  async function list(more){
    if(reading)return;
    reading=true;
    const ticket=generation,{environmentId}=current;
    const pending=skeleton('读取客户端…','compact');
    clients.append(pending);
    try{
      const data=await call('clients',{environmentId,cursor:more?cursor:null});
      if(ticket!==generation)return;
      if(!more)clients.replaceChildren();
      next.remove();
      for(const c of data.rows){
        const last=c.lastSeenAt?new Date(Number(c.lastSeenAt)*(c.lastSeenAt<1e12?1000:1)).toLocaleString():'';
        clients.append(row(node('span',[c.name,c.platform,last].filter(Boolean).join(' · ')),action('撤销',async()=>{
          if(!confirm('撤销设备「'+c.name+'」的远程访问权限？'))return;
          await call('revoke',{environmentId,key:c.key,confirmed:true});
          if(ticket===generation){feedback.textContent='已撤销访问';await list(false)}
        })));
      }
      if(!more&&!data.rows.length)clients.append(node('p','暂无客户端'));
      if(data.nextCursor&&data.nextCursor!==cursor)clients.append(next);
      cursor=data.nextCursor;
    }finally{pending.remove();reading=false}
  }
  const next=action('更多客户端',()=>list(true));
  async function refresh(){
    const ticket=++generation;
    const data=await call('status');
    if(ticket===generation)update(data);
  }
  async function inspect(target,box){
    const environmentId=target.id;
    const {status:state,shell}=await call('inspect',{environmentId});
    const labels={pending:'连接中',ready:'就绪',disconnected:'已断开',unknown:'未连接'};
    box.replaceChildren(node('span',[labels[state],shell].filter(Boolean).join(' · ')),action('检查状态',()=>inspect(target,box)));
    if(['unknown','disconnected'].includes(state))box.append(action('连接环境',async()=>{
      if(!confirm('连接执行环境 '+environmentId+'？'))return;
      await call('connect',{environmentId,confirmed:true});await inspect(target,box);
    }));
    if(state==='ready')box.append(action('附加到当前回合',async()=>{
      const context=active();
      if(!context?.turnId)throw Error('请选择本工作站正在运行的回合');
      if(!confirm('允许回合 '+context.turnId+' 使用执行环境 '+environmentId+' 内的 '+target.cwd+'？'))return;
      await call('attach',{...context,environmentId,confirmed:true});
      feedback.textContent='已提交环境附加请求';
    }));
  }
  dialog.append(node('h3','执行环境'),targets,node('h3','官方远程控制'),row(status,action('刷新状态',refresh)),panel,pair,clients,feedback);
  targets.append(skeleton('读取环境…','compact'));
  call('targets').then(({rows,invalid})=>{
    targets.replaceChildren();
    if(!rows.length)targets.append(node('p',invalid?'执行环境配置或权限无效':'未配置执行环境。可在工作站配置 CAGE_EXEC_ENVIRONMENTS_FILE。'));
    for(const target of rows){
      const box=row(action('检查状态',()=>inspect(target,box)));
      targets.append(node('strong',target.id+' · '+target.cwd),box);
    }
  }).catch(e=>{targets.textContent=e.message});
  refresh().catch(error);
}
