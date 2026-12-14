import {skeleton,node,row,field,choice,button,group,link,labeled} from './panel-kit.js';
function canReplace(editor){
  return !editor.querySelector('[data-unsaved]')||confirm('放弃尚未保存的修改？');
}
function trackChanges(container,fields){
  const initial=fields.map(field=>field.value);
  const update=()=>container.toggleAttribute('data-unsaved',fields.some((field,i)=>field.value!==initial[i]));
  fields.forEach(field=>field.addEventListener('input',update));
}
const pretty=value=>node('pre',JSON.stringify(value,null,2));
export async function skillSuggestions(rpc,cwd,query,list=rpc('skills/list',{cwds:cwd?[cwd]:[]})){
  const {data}=await list;
  const needle=query.toLowerCase();
  return data.flatMap(s=>s.skills).filter(s=>s.enabled&&s.name.toLowerCase().includes(needle)).slice(0,20).map(s=>({
    id:'skill:'+s.path,source:'skill',name:s.name,path:s.path,icon:'wrench',title:'$'+s.name,description:s.description
  }));
}
async function skills(list,rpc,cwd,reload){
  const editor=node('div',null,'tool-stack');
  let request=0;
  const edit=async(skill,content)=>{
    const ticket=++request;
    let version,editable=true;
    if(skill)({content,version,editable}=await rpc('host/skill',{cwd,path:skill.path,action:'read'}));
    if(ticket!==request||!editor.isConnected||!canReplace(editor))return;
    const scope=choice('技能范围',[['user','当前账号'],...(cwd?[['repo','当前项目']]:[])]);
    const text=field('SKILL.md',content||'---\nname: my-skill\ndescription: 技能说明\n---\n\n请在这里填写操作步骤。','textarea');
    text.rows=14;text.readOnly=!editable;
    editor.replaceChildren(node('strong',skill?.path||(content?'导入 SKILL.md':'新建 SKILL.md')));
    if(!skill)editor.append(labeled(scope));
    editor.append(text);
    trackChanges(text,[text]);
    if(editable)editor.append(button('保存技能',async()=>{
      const submitted=text.value;
      await rpc('host/skill',{action:skill?'save':'create',scope:scope.value,cwd,path:skill?.path,content:text.value,version});
      if(!editor.contains(text)||text.value!==submitted)return;
      await reload();
    }));
    editor.append(button('关闭',()=>{if(canReplace(editor)){request++;editor.replaceChildren()}}));
    text.focus();
  };
  const install=field('导入 SKILL.md','','file');
  install.accept='.md';install.hidden=true;
  install.onchange=async()=>{
    const file=install.files[0];if(!file)return;
    install.value='';
    if(file.size>180000)return alert('文件超过 180 KB。');
    await edit(null,await file.text());
  };
  const search=field('搜索技能'),items=node('div',null,'tool-stack');
  list.append(row(button('新建技能',()=>edit()),button('从文件安装',()=>install.click()),install),editor,search,items);
  const {data}=await rpc('skills/list',{cwds:cwd?[cwd]:[],forceReload:true});
  const render=()=>{
    items.replaceChildren();
    for(const skill of data.flatMap(s=>s.skills)){
      if(!(skill.name+' '+skill.description).toLowerCase().includes(search.value.toLowerCase()))continue;
      const scope={user:'账号',repo:'项目',system:'系统',admin:'管理员'}[skill.scope]||skill.scope;
      items.append(row(node('strong',skill.name),node('small',skill.pluginId?'插件':scope),
        button('查看文档',()=>edit(skill)),button(skill.enabled?'停用':'启用',async()=>{
          if(!canReplace(editor))return;
          await rpc('skills/config/write',{path:skill.path,enabled:!skill.enabled});await reload();
        })),node('small',skill.description));
    }
    for(const error of data.flatMap(s=>s.errors||[]))items.append(node('small',error.message||String(error)));
    if(!items.childNodes.length)items.append('没有匹配的技能');
  };
  search.oninput=render;render();
}
async function mcp(list,rpc,reload){
  const editor=node('div',null,'tool-stack');
  function edit(item){
    if(!canReplace(editor))return;
    const name=field('服务名称',item?.name),url=field('MCP 地址',item?.url);
    name.readOnly=Boolean(item);
    trackChanges(url,[name,url]);
    editor.replaceChildren(labeled(name),labeled(url),node('small','填写 HTTP 流式服务地址。高级配置请在 config.toml 中编辑。'),
      row(button('保存配置',async()=>{
        await rpc('host/mcp',{action:item?'edit':'add',name:name.value.trim(),url:url.value.trim(),version:item?.version});await reload();
      }),button('取消',()=>{if(canReplace(editor))editor.replaceChildren()})));
    name.focus();
  }
  list.append(row(button('添加 MCP 服务',()=>edit()),button('重新加载',async()=>{if(!canReplace(editor))return;await rpc('config/mcpServer/reload');await reload()}),button('刷新状态',()=>canReplace(editor)&&reload)),editor);
  const configured=await rpc('host/mcp',{action:'list'});
  const servers=new Map(configured.map(s=>[s.name,{config:s}]));
  let cursor;
  do{
    const result=await rpc('mcpServerStatus/list',{cursor,detail:'full'});
    for(const item of result.data)servers.set(item.name,{...servers.get(item.name),item});
    cursor=result.nextCursor;
  }while(cursor);
  for(const [name,{config,item}] of servers){
    const controls=row(node('strong',name),node('small',item?.authStatus||'尚未连接'));
    if(config?.editable)controls.append(button('编辑',()=>edit(config)));
    if(name==='cage_memory')controls.append(node('small','在常规 → 本地共享记忆中切换服务'));
    else if(config)controls.append(button('移除',async()=>{
      if(!canReplace(editor))return;
      if(!confirm('移除 '+name+' 的账号级配置？'))return;
      await rpc('host/mcp',{action:'remove',name,version:config.version});await reload();
    }));
    const auth=node('div');
    if(item&&['notLoggedIn','oAuth','oauth'].includes(item.authStatus)){
      controls.append(button('OAuth 授权',async()=>{
        const {authorizationUrl}=await rpc('mcpServer/oauth/login',{name});
        const url=new URL(authorizationUrl);
        if(url.protocol!=='https:')throw Error('授权地址需要 HTTPS。');
        auth.replaceChildren(link('打开授权页面',url.href),node('small','完成授权后刷新状态。'));
      }));
    }
    list.append(controls,auth);
    if(item?.runtimeStatus)list.append(pretty(item.runtimeStatus));
    if(item?.toolsError)list.append(node('small',item.toolsError));
    const tools=Object.entries(item?.tools||{});
    list.append(group('工具 · '+tools.length,...tools.map(([key,t])=>group(key,node('p',t.description),pretty(t.inputSchema)))));
  }
  if(!servers.size)list.append('尚未配置 MCP 服务');
}
async function plugins(list,rpc,cwd,reload){
  const search=field('搜索插件'),items=node('div',null,'tool-stack');
  let generation=0;
  const catalog=async all=>{
    const ticket=++generation;
    const result=await rpc(all?'plugin/list':'plugin/installed',{cwds:cwd?[cwd]:[]});
    if(ticket!==generation||!list.isConnected)return;
    installed.setAttribute('aria-pressed',String(!all));market.setAttribute('aria-pressed',String(all));
    const render=()=>{
      items.replaceChildren();
      for(const market of result.marketplaces){
        for(const plugin of market.plugins){
          if(!plugin.name.toLowerCase().includes(search.value.toLowerCase()))continue;
          const args={pluginName:plugin.name,...(market.path?{marketplacePath:market.path}:{remoteMarketplaceName:market.name})};
          const details=node('div');
          const load=async()=>{
            const {plugin:p}=await rpc('plugin/read',args);
            details.replaceChildren(node('p',p.description||''),pretty({
              来源:market.name,版本:plugin.version,安装策略:plugin.installPolicy,授权:plugin.authPolicy,
              技能:p.skills?.map(s=>s.name),应用:p.apps?.map(a=>a.name),MCP:p.mcpServers,
              钩子:p.hooks,定时任务:p.scheduledTasks
            }));
          };
          const toggle=button(plugin.installed?'卸载':'安装',async()=>{
            if(!plugin.installed)await load();
            if(!confirm((plugin.installed?'卸载':'安装')+' '+market.name+' / '+plugin.name+'？'))return;
            if(plugin.installed)await rpc('plugin/uninstall',{pluginId:plugin.id});
            else await rpc('plugin/install',args);
            await reload();
          });
          items.append(row(node('strong',plugin.name),node('small',plugin.installed?(plugin.enabled?'已启用':'已停用'):market.name),button('详情',load),toggle),details);
        }
      }
      for(const error of result.marketplaceLoadErrors||[])items.append(node('small',error.message));
      if(!items.childNodes.length)items.append('暂无符合条件的插件');
    };
    search.oninput=render;render();
  };
  const installed=button('已安装',()=>catalog(false)),market=button('浏览市场',()=>catalog(true));
  list.append(row(installed,market),search,items);
  await catalog(false);
}
export async function renderIntegration(page,rows,rpc,cwd){
  if(!['plugins-settings','skills-settings','connections'].includes(page))return;
  const list=node('div',null,'tool-stack extension-list');
  const pending=skeleton('正在读取扩展…');
  rows.replaceChildren(list,pending);
  const reload=()=>list.isConnected&&renderIntegration(page,rows,rpc,cwd);
  try{
    if(page==='skills-settings')await skills(list,rpc,cwd,reload);
    if(page==='connections')await mcp(list,rpc,reload);
    if(page==='plugins-settings')await plugins(list,rpc,cwd,reload);
  }catch(error){list.append(node('p',error.message,'tool-error'),button('重试',reload))}
  finally{pending.remove()}
}
