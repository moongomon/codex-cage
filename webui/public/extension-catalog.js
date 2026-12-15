import {ui,uiValue,uiList} from './ui-values.js';
import {node,button,row,field,labeled,group,skeleton} from './panel-kit.js';
import {diagnosticText} from './protocol-ui.js';

export function reference(market,plugin){
  if(![market,plugin].every(s=>typeof s==='string'&&/^[\p{L}\p{N}_-][\p{L}\p{N}_. -]{0,127}$/u.test(s)))
    throw Error('清单必须包含有效的市场名和插件名');
  return {format:'codex-cage-plugin-v1',market,plugin};
}
export function parseReference(text){
  if(text.length>2048)throw Error('清单过大');
  const data=JSON.parse(text);
  if(data?.format!=='codex-cage-plugin-v1'||Object.keys(data).length!==3)throw Error('插件清单格式无效');
  return reference(data.market,data.plugin);
}
export function pluginBlocked(p){
  return p.installed?p.installPolicy==='INSTALLED_BY_DEFAULT'&&p.installPolicySource==='WORKSPACE_SETTING'
    :p.availability==='DISABLED_BY_ADMIN'||p.installPolicy==='NOT_AVAILABLE';
}
export function pageMerge(previous,next,identity){
  const rows=new Map();
  for(const item of [...previous,...next])rows.set(identity(item),item);
  return [...rows.values()];
}
const matches=(q,...names)=>names.join(' ').toLowerCase().includes(q.trim().toLowerCase());
const flatten=data=>data.marketplaces.flatMap(m=>m.plugins.map(p=>({market:m.name,path:m.path,plugin:p})));
const key=r=>JSON.stringify([r.market,r.path,r.plugin.id||r.plugin.name]);
function saveReference(market,plugin){
  const a=node('a');
  a.href=URL.createObjectURL(new Blob([JSON.stringify(reference(market,plugin),null,2)],{type:'application/json'}));
  a.download='plugin-reference.json';
  a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
}

function marketEditor(call,refresh){
  const source=field('市场来源'),body=node('div',null,'tool-stack'),feedback=node('small');
  const report=e=>{feedback.textContent=diagnosticText(e.message)};
  let busy=false,version=0;
  const mutate=async(action,params,prompt)=>{
    if(busy||!confirm(prompt))return;
    busy=true;
    try{
      const result=await call(action,{...params,confirmed:true});
      if(action==='add'){
        feedback.replaceChildren(ui`${result.alreadyAdded?'已存在':'已添加'} ${result.name}`);
        if(source.value.trim()===params.source){source.value='';source.dispatchEvent(new Event('input'))}
      }else feedback.replaceChildren(action==='remove'?'已移除市场':ui`升级完成 更新 ${result.updated} 个目录 失败 ${result.failed} 项`);
      await load();await refresh();
    }finally{busy=false}
  };
  const load=async()=>{
    const ticket=++version;
    body.replaceChildren(skeleton('读取用户市场…'));
    try{
      const result=await call('markets');
      if(ticket!==version||!body.isConnected)return;
      body.replaceChildren();
      for(const item of result.rows){
        const line=row(node('strong',item.name),node('small',item.locked?'配置受限':item.git?'Git 仓库':'读取本地文件'));
        const params={name:item.name,version:result.version};
        if(!item.locked){
          if(item.git)line.append(button('升级',()=>mutate('upgrade',params,'从原仓库升级市场 '+item.name+'？'),report));
          line.append(button('移除市场',()=>mutate('remove',params,'移除市场 '+item.name+'？该来源将从用户配置中移除，可能影响后续安装和更新。'),report));
        }
        body.append(line);
      }
      if(!result.rows.length)body.append('尚未添加用户市场');
    }catch{body.replaceChildren(node('small','无法读取市场'),button('重试',load))}
  };
  const panel=group('管理插件市场',node('small','填写本地绝对目录、owner/repo 或 HTTPS 仓库。远程来源会下载到当前工作站。'),
    labeled(source),row(button('添加市场',()=>{
      const value=source.value.trim();
      if(!value||/[?#@]/.test(value)&&!value.startsWith('/'))throw Error('请填写不含凭据或查询参数的来源');
      return mutate('add',{source:value},'确认添加可信市场？\n'+value);
    },report),button('刷新市场',load)),feedback,body);
  source.oninput=()=>source.toggleAttribute('data-unsaved',!!source.value);
  panel.ontoggle=()=>{if(panel.open)void load()};
  return panel;
}

export function renderCatalog(page,list,rpc,cwd){
  const apps=page==='apps-settings';
  const call=(action,params={})=>rpc('host/catalog',{action,...params});
  const search=field(apps?'筛选应用':'搜索插件'),items=node('div',null,'tool-stack');
  const feedback=node('small'),status=node('small'),note=node('small');
  feedback.setAttribute('role','status');status.setAttribute('role','status');
  const report=e=>{feedback.textContent=diagnosticText(e.message)||'操作失败，请刷新后重试'};
  let generation=0,mode='installed',requested='installed',rows=[],cursor=null,version,query='',busy=false;
  const cursors=new Set();
  const tabs=row();
  const select=next=>button(next==='installed'?'已安装':apps?'应用目录':'浏览市场',()=>load(next),report);
  const installed=select('installed'),all=select('all');
  tabs.append(installed,all,button('刷新',()=>load(mode),report));
  list.append(tabs,search,feedback,note,status,items);
  const live=()=>list.isConnected&&list.closest('dialog')?.open;
  const mutate=async op=>{
    if(busy)return;
    busy=true;
    try{await op()}finally{busy=false}
  };
  function pluginRow({market,path,plugin:p}){
    const args={pluginName:p.name,...(path?{marketplacePath:path}:{remoteMarketplaceName:market})};
    const detail=node('div');
    const preview=async()=>{
      const {plugin:d}=await rpc('plugin/read',args);
      detail.replaceChildren(node('p',diagnosticText(d.description)),node('small','下列为插件声明与安装策略，实际访问取决于工作站配置和授权。'),node('pre',JSON.stringify({
        市场:market,来源:p.source,版本:p.version,安装策略:p.installPolicy,策略来源:p.installPolicySource,授权:p.authPolicy,
        技能:d.skills?.map(s=>s.name),应用:d.apps?.map(a=>a.name),MCP:d.mcpServers,钩子:d.hooks,定时任务:d.scheduledTasks
      },null,2)));
      return d;
    };
    const toggle=button(p.installed?'卸载':'安装',()=>mutate(async()=>{
      const d=p.installed?null:await preview();
      if(!live()||!detail.isConnected)return;
      const text=[(p.installed?'卸载':'安装')+' '+market+' / '+p.name+'？',p.version,
        d?'技能 '+(d.skills?.length||0)+' 应用 '+(d.apps?.length||0)+' MCP '+(d.mcpServers?.length||0)+' Hooks '+(d.hooks?.length||0)+' 定时任务 '+(d.scheduledTasks||0):''].filter(Boolean);
      if(d){
        text.push('来源 '+(p.source||'未知')+' 授权 '+(p.authPolicy||'未知'));
        if(d.description)text.push(diagnosticText(d.description));
        if(d.apps?.length)text.push('应用 '+d.apps.map(a=>a.name).join('、'));
        if(d.mcpServers?.length)text.push('MCP '+d.mcpServers.join('、'));
        if(d.hooks?.length)text.push('Hooks '+d.hooks.join('、'));
      }
      if(!confirm(text.join('\n')))return;
      const result=p.installed?await rpc('plugin/uninstall',{pluginId:p.id,confirmed:true,cwd}):await rpc('plugin/install',{...args,id:p.id,version:p.version,confirmed:true});
      feedback.replaceChildren(p.installed?'已卸载 ':'已安装 ',uiValue(p.name),result.appsNeedingAuth?.length?' 有应用需要授权':'');
      await load('installed');
    }),report);
    toggle.disabled=pluginBlocked(p);
    items.append(row(node('strong',p.name),node('small',uiList([market,p.installed?p.enabled?'已启用':'已停用':'',toggle.disabled?'策略限制':''])),
      button('详情',preview,report),button('导出清单',()=>saveReference(market,p.name),report),toggle),detail);
  }
  function appRow(a){
    const detail=node('div',null,'tool-stack');
    const states=[a.enabled==null?'':a.enabled?'已启用':'已停用',a.callable==null?'':a.callable?'可调用':'不可调用',
      a.accessible==null?'':a.accessible?'可访问':'不可访问',typeof a.override==='boolean'?'用户设置已'+(a.override?'开启':'关闭'):''];
    const line=row(node('strong',a.name),node('small',uiList(states)),button('详情',async()=>{
      const data=await call('details',{id:a.id});
      detail.replaceChildren(node('p',data.description||'暂无说明'),node('small',ui`关联插件 ${data.plugins.length?uiList(data.plugins):'无'}`));
      for(const tool of data.tools)detail.append(group(tool.name,node('small',uiList([tool.enabled?'已启用':'已停用',tool.readOnly?'声明只读':'可能修改数据'])),node('p',tool.description)));
    },report));
    if(mode==='installed'&&!a.locked&&version){
      const value=!(a.override??a.enabled),receipt=version;
      line.append(button(value?'启用':'停用',()=>mutate(async()=>{
        if(!confirm('在当前工作站'+(value?'启用':'停用')+' '+a.name+'？此操作修改用户配置，不会变更外部账号授权。'))return;
        await call('setApp',{id:a.id,version:receipt,value,confirmed:true});
        feedback.textContent='已保存用户配置。实际可调用状态以工作站刷新结果为准。';
        await load('installed');
      }),report));
    }
    items.append(line,detail);
  }
  function render(){
    items.replaceChildren();
    const filtered=mode==='search'||mode==='import'?rows:rows.filter(a=>apps?matches(search.value,a.name,a.description,a.id):matches(search.value,a.market,a.plugin.name));
    status.replaceChildren(filtered.length?ui`显示 ${filtered.length} 项${cursor?' 还有更多':null}`:'暂无匹配项');
    filtered.forEach(apps?appRow:pluginRow);
    if(cursor)items.append(button('加载更多',()=>load(mode,true),report));
  }
  function accept(next,data,more){
    requested=mode=next;
    installed.setAttribute('aria-pressed',String(mode==='installed'));
    all.setAttribute('aria-pressed',String(mode==='all'));
    if(!more)cursors.clear();
    rows=pageMerge(more?rows:[],apps?data.rows:flatten(data),apps?a=>a.id:key);
    version=data.version;cursor=data.nextCursor||null;
    if(cursor&&cursors.has(cursor)){cursor=null;note.textContent='分页标识重复，已停止加载'}
    if(cursor)cursors.add(cursor);
    if(data.marketplaceLoadErrors?.length)note.textContent='部分市场读取失败，可刷新重试';
    render();
  }
  async function load(next,more=false){
    if(!list.isConnected)return;
    if(next==='import')next='all';
    requested=next;
    if(next!=='search')query='';
    const ticket=++generation;
    note.textContent='';status.textContent='读取中…';
    const params={cursor:more?cursor:null};
    try{
      const data=apps?await call(next==='installed'?'installed':'apps',params):
        next==='search'?await call('search',{...params,query,cwd}):
        await rpc(next==='installed'?'plugin/installed':'plugin/list',{cwds:cwd?[cwd]:[]});
      if(ticket!==generation||!list.isConnected)return;
      accept(next,data,more);
    }catch{
      if(ticket!==generation||!list.isConnected)return;
      requested=mode;
      status.textContent='读取失败，保留上次结果。';
      note.replaceChildren(button('重试',()=>load(next,more),report));
    }
  }
  search.oninput=()=>{
    if(!apps&&(mode==='search'||mode==='import'||query)){
      query='';mode='installed';cursor=null;rows=[];items.replaceChildren();void load('installed');return;
    }
    render();
  };
  if(!apps){
    const file=field('导入插件清单','','file');file.accept='.json';file.hidden=true;
    file.onchange=async()=>{
      const source=file.files[0];file.value='';
      if(!source)return;
      try{
        if(source.size>2048)throw Error('清单过大');
        const ticket=++generation,ref=parseReference(await source.text());
        if(ticket!==generation||!live())return;
        const data=await rpc('plugin/list',{cwds:cwd?[cwd]:[]});
        if(ticket!==generation||!live())return;
        const found=flatten(data).filter(r=>r.market===ref.market&&r.plugin.name===ref.plugin);
        if(found.length!==1)throw Error('当前目录没有唯一匹配项，请核对市场和插件名');
        requested=mode='import';rows=found;cursor=null;query='';search.value='';
        installed.setAttribute('aria-pressed','false');all.setAttribute('aria-pressed','false');
        feedback.textContent='清单已匹配，请核对来源并手动安装。';render();
      }catch{report(Error('清单读取失败，请核对格式以及当前工作站的市场和插件名。'))}
    };
    tabs.append(button('远程搜索',()=>{
      query=search.value.trim();
      if(!query)throw Error('请先输入搜索词');
      void load('search');
    },report),button('同步状态',()=>mutate(async()=>{
      if(!confirm('同步已安装插件？工作站可能更新插件文件。'))return;
      const data=await call('sync',{confirmed:true});
      feedback.replaceChildren(ui`变更 ${data.changed} 个 失败 ${data.failed} 个`);
      await load('installed');
    }),report),button('导入清单',()=>file.click()),file);
    list.append(marketEditor(call,()=>load('all')));
  }
  list.addEventListener('catalog-update',event=>{
    if(!live())return;
    if(apps&&requested==='all'&&Array.isArray(event.detail?.data)){
      ++generation;accept('all',{rows:event.detail.data},false);
    }else if(!busy&&requested==='installed')void load('installed');
    else note.textContent='目录有更新，请刷新查看';
  });
  return load('installed');
}
