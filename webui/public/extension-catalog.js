import {tr,bar,action,entry,countLabel,detailsButton,searchBar,stateLabel} from './extension-view.js';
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
export function filterSkills(skills,filter,query){
  return skills.filter(s=>(filter==='all'||filter===(s.enabled?'enabled':'disabled'))&&matches(query,s.name,s.description,s.pluginId));
}
const flatten=data=>data.marketplaces.flatMap(m=>m.plugins.map(p=>({market:m.name,path:m.path,plugin:p})));
const key=r=>JSON.stringify([r.market,r.path,r.plugin.id||r.plugin.name]);
function saveReference(market,plugin){
  const a=node('a');
  a.href=URL.createObjectURL(new Blob([JSON.stringify(reference(market,plugin),null,2)],{type:'application/json'}));
  a.download='plugin-reference.json';
  a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
}

function marketEditor(call,refresh){
  const source=field(tr('市场来源','Marketplace source')),body=node('div',null,'tool-stack'),feedback=node('small');
  const report=e=>{feedback.textContent=diagnosticText(e.message)};
  let busy=false,version=0;
  const mutate=async(action,params,prompt)=>{
    if(busy||!confirm(prompt))return;
    busy=true;
    try{
      const result=await call(action,{...params,confirmed:true});
      if(action==='add'){
        feedback.replaceChildren(ui`${result.alreadyAdded?tr('已存在','Already added'):tr('已添加','Added')} ${result.name}`);
        if(source.value.trim()===params.source){source.value='';source.dispatchEvent(new Event('input'))}
      }else feedback.replaceChildren(action==='remove'?tr('已移除市场','Marketplace removed'):tr(ui`升级完成 更新 ${result.updated} 个目录 失败 ${result.failed} 项`,ui`Updated ${result.updated} Failed ${result.failed}`));
      await load();await refresh();
    }finally{busy=false}
  };
  const load=async()=>{
    const ticket=++version;
    body.replaceChildren(skeleton(tr('读取用户市场…','Loading marketplaces…')));
    try{
      const result=await call('markets');
      if(ticket!==version||!body.isConnected)return;
      body.replaceChildren();
      for(const item of result.rows){
        const line=row(node('strong',ui`${item.name}`),node('small',item.locked?tr('配置受限','Restricted'):item.git?tr('Git 仓库','Git repository'):tr('读取本地文件','Local directory')));
        const params={name:item.name,version:result.version};
        if(!item.locked){
          if(item.git)line.append(button(tr('升级','Update'),()=>mutate('upgrade',params,tr('从原仓库升级市场 '+item.name+'？','Update '+item.name+' from its original source?')),report));
          line.append(button(tr('移除市场','Remove marketplace'),()=>mutate('remove',params,tr('移除市场 '+item.name+'？该来源将从用户配置中移除，可能影响后续安装和更新。','Remove '+item.name+' from your configuration? This may affect installations and updates.')),report));
        }
        body.append(line);
      }
      if(!result.rows.length)body.append(tr('尚未添加用户市场','No custom marketplaces'));
    }catch{body.replaceChildren(node('small',tr('无法读取市场','Could not read marketplaces')),button(tr('重试','Retry'),load))}
  };
  const panel=group(tr('管理插件市场','Manage marketplaces'),node('small',tr('填写本地绝对目录、owner/repo 或 HTTPS 仓库。远程来源会下载到当前工作站。','Enter an absolute path, owner/repo or HTTPS repository. Remote sources download to this workstation.')),
    labeled(source),row(button(tr('添加市场','Add marketplace'),()=>{
      const value=source.value.trim();
      if(!value||/[?#@]/.test(value)&&!value.startsWith('/'))throw Error(tr('请填写不含凭据或查询参数的来源','Remove credentials and query parameters from the source.'));
      return mutate('add',{source:value},tr('确认添加可信市场？','Add trusted marketplace?')+'\n'+value);
    },report),button(tr('刷新市场','Refresh marketplaces'),load)),feedback,body);
  source.oninput=()=>source.toggleAttribute('data-unsaved',!!source.value);
  panel.ontoggle=()=>{if(panel.open)void load()};
  return panel;
}

export function renderCatalog(page,list,rpc,cwd){
  const apps=page==='apps-settings';
  const call=(action,params={})=>rpc('host/catalog',{action,...params});
  const search=field(apps?tr('筛选应用','Filter apps'):tr('搜索插件','Search plugins'),'','search'),items=bar('items');
  const feedback=node('small'),status=node('small'),note=node('small');
  feedback.setAttribute('role','status');status.setAttribute('role','status');
  const report=e=>{feedback.textContent=diagnosticText(e.message)||tr('操作失败，请刷新后重试','Refresh and try again.')};
  let generation=0,mode='installed',requested='installed',rows=[],cursor=null,version,query='',busy=false;
  const cursors=new Set();
  const tabs=bar('tabs'),commands=bar('actions');
  const select=next=>button(next==='installed'?tr('已安装','Installed'):apps?tr('应用目录','App directory'):tr('浏览市场','Marketplace'),()=>load(next),report);
  const installed=select('installed'),all=select('all');
  tabs.append(installed,all);
  commands.append(action(tr('刷新','Refresh'),()=>load(mode),'refreshCw','icon',report));
  const searchLine=searchBar(search);
  status.className='ext-count';
  list.append(bar('tools',tabs,commands),searchLine,feedback,note,status,items);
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
      const facts=node('dl',null,'ext-facts');
      const add=(label,value)=>{
        if(value==null||value==='')return;
        const cell=node('dd');
        if(Array.isArray(value)){
          if(!value.length)value=[0];
          for(const item of value)cell.append(uiValue(item));
        }else cell.append(uiValue(value));
        facts.append(node('dt',label),cell);
      };
      add(tr('市场','Marketplace'),market);
      add(tr('来源','Source'),p.source);
      add(tr('版本','Version'),p.version);
      add(tr('安装策略','Install policy'),p.installPolicy);
      add(tr('策略来源','Policy source'),p.installPolicySource);
      add(tr('授权','Authorization'),p.authPolicy);
      add(tr('技能','Skills'),d.skills?.map(s=>s.name));
      add(tr('应用','Apps'),d.apps?.map(a=>a.name));
      add('MCP',d.mcpServers);
      add('Hooks',d.hooks);
      add(tr('定时任务','Schedules'),d.scheduledTasks);
      detail.replaceChildren();
      if(d.description&&d.description!==p.description)detail.append(node('p',ui`${diagnosticText(d.description)}`));
      detail.append(facts,node('small',tr('实际访问取决于工作站配置和授权。','Access depends on workstation settings and permissions.')));
      return d;
    };
    const verb=p.installed?tr('卸载','Uninstall'):tr('安装','Install');
    const toggle=action(verb,()=>mutate(async()=>{
      const d=p.installed?null:await preview();
      if(!live()||!detail.isConnected)return;
      const text=[verb+' '+market+' / '+p.name+'?',p.version];
      if(d){
        detail.hidden=false;expand.setAttribute('aria-expanded','true');
        text.push(tr('技能 ','Skills ')+(d.skills?.length||0)+tr(' 应用 ',' Apps ')+(d.apps?.length||0)+' MCP '+(d.mcpServers?.length||0)+' Hooks '+(d.hooks?.length||0)+tr(' 定时任务 ',' Schedules ')+(d.scheduledTasks||0));
        text.push(tr('来源 ','Source ')+(p.source||tr('未知','Unknown'))+tr(' 授权 ',' Authorization ')+(p.authPolicy||tr('未知','Unknown')));
        if(d.description)text.push(diagnosticText(d.description));
        if(d.apps?.length)text.push(tr('应用 ','Apps ')+d.apps.map(a=>a.name).join(', '));
        if(d.mcpServers?.length)text.push('MCP '+d.mcpServers.join(', '));
        if(d.hooks?.length)text.push('Hooks '+d.hooks.join(', '));
      }
      if(!confirm(text.filter(Boolean).join('\n')))return;
      const result=p.installed?await rpc('plugin/uninstall',{pluginId:p.id,confirmed:true,cwd}):await rpc('plugin/install',{...args,id:p.id,version:p.version,confirmed:true});
      feedback.replaceChildren(p.installed?tr('已卸载 ','Uninstalled '):tr('已安装 ','Installed '),uiValue(p.name),result.appsNeedingAuth?.length?tr(' 有应用需要授权',' Some apps require authorization'):'');
      await load('installed');
    }),p.installed?null:'plus',p.installed?'remove':'primary',report);
    toggle.disabled=pluginBlocked(p);
    const meta=[];
    if(p.installed)meta.push(p.enabled==null?stateLabel(tr('已安装','Installed')):stateLabel(p.enabled?tr('已启用','Enabled'):tr('已停用','Disabled'),p.enabled));
    if(market)meta.push(uiValue(market));
    if(p.version!=null&&p.version!=='')meta.push(uiValue(p.version));
    if(toggle.disabled)meta.push(stateLabel(tr('策略限制','Restricted by policy')));
    const expand=detailsButton(detail,preview,report);
    items.append(entry('plugin',p.name,p.description,meta,[expand,
      action(tr('导出清单','Export manifest'),()=>saveReference(market,p.name),'download','icon',report),toggle],detail));
  }
  function appRow(a){
    const detail=node('div',null,'tool-stack');
    const states=[a.enabled==null?'':a.enabled?tr('已启用','Enabled'):tr('已停用','Disabled'),
      a.callable==null?'':a.callable?tr('可调用','Callable'):tr('不可调用','Not callable'),
      a.accessible==null?'':a.accessible?tr('可访问','Accessible'):tr('不可访问','Not accessible'),
      typeof a.override==='boolean'?a.override?tr('用户设置已开启','User setting on'):tr('用户设置已关闭','User setting off'):''];
    const actions=[detailsButton(detail,async()=>{
      const data=await call('details',{id:a.id});
      const plugins=node('small',tr('关联插件 ','Linked plugins '));
      plugins.append(data.plugins.length?uiList(data.plugins):tr('无','None'));
      detail.replaceChildren(node('p',data.description?ui`${data.description}`:tr('暂无说明','No description')),plugins);
      for(const tool of data.tools)detail.append(group(ui`${tool.name}`,node('small',uiList([tool.enabled?tr('已启用','Enabled'):tr('已停用','Disabled'),tool.readOnly?tr('声明只读','Read only'):tr('可能修改数据','May modify data')])),node('p',ui`${tool.description}`)));
    },report)];
    if(mode==='installed'&&!a.locked&&version){
      const value=!(a.override??a.enabled),receipt=version;
      const verb=value?tr('启用','Enable'):tr('停用','Disable');
      actions.push(button(verb,()=>mutate(async()=>{
        if(!confirm(tr('在当前工作站'+verb+' '+a.name+'？此操作修改用户配置，不会变更外部账号授权。',verb+' '+a.name+' on this workstation? This changes your configuration only. External account authorization is unchanged.')))return;
        await call('setApp',{id:a.id,version:receipt,value,confirmed:true});
        feedback.textContent=tr('已保存用户配置。实际可调用状态以工作站刷新结果为准。','Saved. Check availability after the workstation refreshes.');
        await load('installed');
      }),report));
    }
    const meta=[];
    if(states[0])meta.push(stateLabel(states[0],a.enabled));
    for(const state of states.slice(1))if(state)meta.push(stateLabel(state));
    if(a.locked)meta.push(stateLabel(tr('配置受限','Restricted')));
    items.append(entry('app',a.name,a.description,meta,actions,detail));
  }
  function render(){
    items.replaceChildren();
    const filtered=mode==='search'||mode==='import'?rows:rows.filter(a=>apps?matches(search.value,a.name,a.description,a.id):matches(search.value,a.market,a.plugin.name,a.plugin.description));
    status.replaceChildren(countLabel(filtered.length,!!cursor));
    if(!filtered.length&&!cursor)items.append(node('p',search.value?tr('暂无匹配项','No matches'):mode==='installed'?
      apps?tr('尚未安装应用','No apps installed'):tr('尚未安装插件，可在浏览市场中选择插件。','No plugins installed. Open Marketplace to find plugins.'):tr('暂无匹配项','No matches'),'ext-empty'));
    filtered.forEach(apps?appRow:pluginRow);
    if(cursor)items.append(button(tr('加载更多','Load more'),()=>load(mode,true),report));
  }
  function selectMode(next){
    requested=mode=next;
    searchLine.querySelector('button')?.setAttribute('aria-pressed',String(next==='search'));
    installed.setAttribute('aria-pressed',String(mode==='installed'));
    all.setAttribute('aria-pressed',String(mode==='all'));
  }
  function accept(next,data,more){
    selectMode(next);
    if(!more)cursors.clear();
    rows=pageMerge(more?rows:[],apps?data.rows:flatten(data),apps?a=>a.id:key);
    version=data.version;cursor=data.nextCursor||null;
    if(cursor&&cursors.has(cursor)){cursor=null;note.textContent=tr('分页标识重复，已停止加载','Duplicate cursor. Stopped loading.')}
    if(cursor)cursors.add(cursor);
    if(data.marketplaceLoadErrors?.length)note.textContent=tr('部分市场读取失败，可刷新重试','Some marketplaces failed to load. Refresh to retry.');
    render();
  }
  async function load(next,more=false){
    if(!list.isConnected)return;
    if(next==='import')next='all';
    requested=next;
    if(next!=='search')query='';
    const ticket=++generation;
    note.textContent='';status.textContent=tr('读取中…','Loading…');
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
      status.textContent=tr('读取失败，保留上次结果。','Could not refresh. Showing previous results.');
      note.replaceChildren(button(tr('重试','Retry'),()=>load(next,more),report));
    }
  }
  search.oninput=()=>{
    if(!apps&&(mode==='search'||mode==='import'||query)){
      query='';selectMode('installed');cursor=null;rows=[];items.replaceChildren();void load('installed');return;
    }
    render();
  };
  if(!apps){
    const file=field(tr('导入插件清单','Import plugin manifest'),'','file');file.accept='.json';file.hidden=true;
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
        selectMode('import');rows=found;cursor=null;query='';search.value='';note.replaceChildren();
        feedback.textContent=tr('清单已匹配，请核对来源并手动安装。','Manifest matched. Verify the source before installing.');render();
      }catch{report(Error(tr('清单读取失败，请核对格式以及当前工作站的市场和插件名。','Check the manifest format, marketplace and plugin name.')))}
    };
    const remote=action(tr('远程搜索','Remote search'),()=>{
      query=search.value.trim();
      if(!query)throw Error(tr('请先输入搜索词','Enter a search term first'));
      void load('search');
    },'globe','quiet',report);
    searchLine.append(remote);
    commands.append(action(tr('同步状态','Sync'),()=>mutate(async()=>{
      if(!confirm(tr('同步已安装插件？工作站可能更新插件文件。','Sync installed plugins? This may update plugin files.')))return;
      const data=await call('sync',{confirmed:true});
      feedback.replaceChildren(tr('变更 ','Changed '),uiValue(data.changed),tr(' 个 失败 ',' Failed '),uiValue(data.failed),tr(' 个',''));
      await load('installed');
    }),'switchAccount','quiet',report),action(tr('导入清单','Import manifest'),()=>file.click(),'file','quiet'),file);
    list.append(marketEditor(call,()=>load('all')));
  }
  list.addEventListener('catalog-update',event=>{
    if(!live())return;
    if(apps&&requested==='all'&&Array.isArray(event.detail?.data)){
      ++generation;accept('all',{rows:event.detail.data},false);
    }else if(!busy&&requested==='installed')void load('installed');
    else note.textContent=tr('目录有更新，请刷新查看','Updates available. Refresh the catalog.');
  });
  return load('installed');
}
