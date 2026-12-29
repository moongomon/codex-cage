import {views as pluginViews} from './bundled-views.js';
import {managedServers} from './plugin-reservations.js';
import {ui,uiValue} from './ui-values.js';
import {tr,bar,action,prepareExtensions,searchBar,countLabel,stateLabel,entry} from './extension-view.js';
import {renderCatalog,filterSkills} from './extension-catalog.js';
import {registration,skillRoots,connectionView,authLabel,connectionStatus,resources,manualCall} from './mcp-workbench.js';
import {diagnosticText} from './protocol-ui.js';
import {skeleton,node,row,field,choice,button,group,labeled} from './panel-kit.js';
function canReplace(editor){
  return !editor.querySelector('[data-unsaved]')||confirm(tr('放弃尚未保存的修改？','Discard unsaved changes?'));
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
  const editor=node('div',null,'tool-stack ext-editor');
  let request=0;
  const edit=async(skill,content)=>{
    const ticket=++request;
    let version,editable=true;
    if(skill)({content,version,editable}=await rpc('host/skill',{cwd,path:skill.path,action:'read'}));
    if(ticket!==request||!editor.isConnected||!canReplace(editor))return;
    const scope=choice(tr('技能范围','Skill scope'),[['user',tr('当前账号','Current account')],...(cwd?[['repo',tr('当前项目','Current project')]]:[])]);
    const text=field('SKILL.md',content??tr('---\nname: my-skill\ndescription: 技能说明\n---\n\n请在这里填写操作步骤。','---\nname: my-skill\ndescription: Skill description\n---\n\nWrite the instructions here.'),'textarea');
    text.rows=14;text.readOnly=!editable;
    const heading=node('strong');
    heading.append(skill?uiValue(skill.path):content!=null?tr('导入 SKILL.md','Import SKILL.md'):tr('新建 SKILL.md','New SKILL.md'));
    editor.replaceChildren(heading);
    if(!skill)editor.append(labeled(scope));
    editor.append(text);
    trackChanges(text,[text]);
    const actions=bar('actions');
    if(editable)actions.append(action(tr('保存技能','Save skill'),async()=>{
      const submitted=text.value;
      await rpc('host/skill',{action:skill?'save':'create',scope:scope.value,cwd,path:skill?.path,content:text.value,version});
      if(!editor.contains(text)||text.value!==submitted)return;
      await reload();
    },'save','primary'));
    actions.append(button(tr('关闭','Close'),()=>{if(canReplace(editor)){request++;editor.replaceChildren()}}));
    editor.append(actions);
    text.focus({preventScroll:true});
    editor.scrollIntoView({block:'nearest'});
  };
  const install=field(tr('导入 SKILL.md','Import SKILL.md'),'','file');
  install.accept='.md';install.hidden=true;
  install.onchange=async()=>{
    const file=install.files[0];if(!file)return;
    install.value='';
    if(file.size>180000)return alert(tr('文件超过 180 KB。','File exceeds 180 KB.'));
    await edit(null,await file.text());
  };
  const search=field(tr('搜索技能','Search skills'),'','search'),items=bar('items');
  const status=node('small',null,'ext-count');
  status.setAttribute('role','status');
  const tabs=bar('tabs');
  let filter='all',data=[],busy=false;
  for(const [id,label] of [['all',tr('全部','All')],['enabled',tr('已启用','Enabled')],['disabled',tr('已停用','Disabled')]]){
    const tab=button(label,()=>{filter=id;render()});
    tab.dataset.filter=id;tabs.append(tab);
  }
  list.append(bar('tools',tabs,bar('actions',action(tr('从文件安装','Import file'),()=>install.click(),'file','quiet'),
    action(tr('新建技能','New skill'),()=>edit(),'plus','primary'),install)),editor,searchBar(search),status,items);
  list.append(skillRoots(rpc,reload,()=>canReplace(editor)));
  const read=async()=>{
    ({data}=await rpc('skills/list',{cwds:cwd?[cwd]:[],forceReload:true}));
    render();
  };
  // A confirmed config write must not leave the old switch actionable if
  // reading back the updated list fails. Only retry the read.
  async function reconcile(){
    try{await read()}catch{
      data=null;
      status.replaceChildren();
      const warning=node('div',null,'ext-warning');
      warning.setAttribute('role','alert');
      warning.append(tr('设置已保存，无法确认最新技能状态。','Settings saved. Could not refresh skill status.'),button(tr('重试','Retry'),reconcile));
      items.replaceChildren(warning);
    }
  }
  function render(){
    for(const tab of tabs.children)tab.setAttribute('aria-pressed',String(tab.dataset.filter===filter));
    // Keep the in-flight retry button mounted (and disabled) across filter changes.
    if(!data)return;
    items.replaceChildren();
    const matches=filterSkills(data.flatMap(s=>s.skills),filter,search.value);
    status.replaceChildren(countLabel(matches.length));
    for(const skill of matches){
      const scope=skill.pluginId?tr('插件','Plugin'):({user:tr('账号','Account'),repo:tr('项目','Project'),system:tr('系统','System'),admin:tr('管理员','Admin')})[skill.scope]||skill.scope;
      const toggle=button(skill.enabled?tr('停用','Disable'):tr('启用','Enable'),async()=>{
        if(busy||!canReplace(editor))return;
        busy=true;
        const ticket=++request;
        const draft=editor.querySelector('textarea')?.value;
        try{
          await rpc('skills/config/write',{path:skill.path,enabled:!skill.enabled});
          if(ticket===request&&draft===editor.querySelector('textarea')?.value)editor.replaceChildren();
          if(list.isConnected)await reconcile();
        }finally{
          busy=false;
          for(const control of items.querySelectorAll('[role=switch]'))control.disabled=false;
        }
      });
      toggle.disabled=busy;
      toggle.classList.add('ext-switch');
      toggle.title=toggle.textContent;
      toggle.setAttribute('role','switch');
      toggle.setAttribute('aria-checked',String(!!skill.enabled));
      toggle.setAttribute('aria-label',skill.name);
      toggle.dataset.i18nIgnore='';
      const meta=[stateLabel(skill.enabled?tr('已启用','Enabled'):tr('已停用','Disabled'),!!skill.enabled)];
      if(scope)meta.push(uiValue(scope));
      if(skill.pluginId)meta.push(uiValue(skill.pluginId));
      const item=entry('skill',skill.name,skill.description,meta,[
        action(tr('查看文档','View document'),()=>edit(skill),'file','quiet'),toggle]);
      items.append(item);
    }
    if(!matches.length)items.append(node('p',tr('没有匹配的技能','No matching skills'),'ext-empty'));
    for(const error of data.flatMap(s=>s.errors||[])){
      const el=node('small',null,'tool-error');el.append(uiValue(error.message||String(error)));items.append(el);
    }
  }
  search.oninput=render;
  await read();
}
async function mcp(list,rpc,reload,threadId){
  const context=connectionView(rpc,threadId);
  const connectionNote=node('small');
  context.listeners.add(method=>{
    if(method==='closed'&&list.isConnected){
      connectionNote.textContent=tr('连接已关闭。重新连接后请刷新状态，订阅不会自动恢复。','Disconnected. Refresh after reconnecting. Subscriptions will not resume automatically.');
      for(const section of list.querySelectorAll('details'))section.inert=true;
    }
  });
  list.append(connectionNote);
  const editor=node('div',null,'tool-stack ext-editor');
  function edit(item){
    if(!canReplace(editor))return;
    const name=field(tr('服务名称','Server name'),item?.name),url=field(tr('MCP 地址','MCP URL'),item?.url);
    name.readOnly=Boolean(item);
    trackChanges(url,[name,url]);
    editor.replaceChildren(labeled(name),labeled(url),node('small',tr('填写 HTTP 流式服务地址。高级配置请在 config.toml 中编辑。','Enter a streaming HTTP endpoint. Edit advanced options in config.toml.')),
      row(button(tr('保存配置','Save configuration'),async()=>{
        await rpc('host/mcp',{action:item?'edit':'add',name:name.value.trim(),url:url.value.trim(),version:item?.version});await reload();
      }),button(tr('取消','Cancel'),()=>{if(canReplace(editor))editor.replaceChildren()})));
    name.focus();editor.scrollIntoView({block:'nearest'});
  }
  const refresh=action(tr('刷新状态','Refresh status'),()=>canReplace(editor)&&reload(),'refreshCw','quiet');
  const restart=button(tr('重新加载','Reload'),async()=>{
    if(!canReplace(editor))return;
    await rpc('config/mcpServer/reload');await reload();
  });
  list.append(bar('tools',action(tr('添加 MCP 服务','Add MCP server'),()=>edit(),'plus','primary'),bar('actions',refresh,restart)),editor);
  const configured=await rpc('host/mcp',{action:'list'});
  const servers=new Map(configured.map(s=>[registration(s.name),{config:s}]));
  const seen=new Set();
  let cursor;
  do{
    if(seen.has(cursor)||seen.size>=100)throw Error(tr('服务列表分页异常，请刷新','Invalid server pagination. Refresh the list.'));
    seen.add(cursor);
    const result=await rpc('mcpServerStatus/list',{cursor,detail:'full',...(threadId?{threadId}:{})});
    for(const item of result.data){
      const key=registration(item.name,item.environmentId);
      servers.set(key,{...servers.get(key),item});
    }
    cursor=result.nextCursor;
  }while(cursor);
  if(!list.isConnected)return;
  for(const {config,item} of servers.values()){
    const name=item?.name||config.name;
    const scope={server:name,...(threadId?{threadId}:{}),...(item?.environmentId?{environmentId:item.environmentId}:{})};
    const controls=row(),meta=bar('meta',node('small',authLabel(item?.authStatus)));
    if(item?.environmentId)meta.append(uiValue(item.environmentId));
    if(config?.editable&&!managedServers.includes(name))controls.append(button(tr('编辑','Edit'),()=>edit(config)));
    const hint=pluginViews.find(v=>v.manifest.contributes.mcp?.name===name)?.serviceHint;if(hint)meta.append(node('small',name==='cage_memory'?tr(hint,'Change the service in General under Shared local memory.'):hint));
    else if(name==='cage_station')meta.append(node('small',tr('工作站内置服务','Built-in server')));
    else if(config)controls.append(button(tr('移除','Remove'),async()=>{
      if(!canReplace(editor))return;
      if(!confirm(tr('移除 '+name+' 的账号级配置？','Remove account configuration for '+name+'?')))return;
      await rpc('host/mcp',{action:'remove',name,version:config.version});await reload();
    }));
    const auth=node('div');
    if(item)connectionStatus(context,item,controls,auth,meta);
    const server=entry('server',name,null,[meta],[controls]);
    list.append(server);server.append(auth);
    if(item?.toolsError)server.append(node('small',diagnosticText(item.toolsError)));
    const tools=Object.entries(item?.tools||{});
    server.append(group(tr(ui`工具 ${tools.length}`,ui`Tools ${tools.length}`),...tools.map(([key,t])=>{
      const detail=group(ui`${key}`,node('p',ui`${t.description}`),pretty(t.inputSchema));
      detail.ontoggle=()=>{
        if(detail.open&&!detail.dataset.loaded){
          detail.dataset.loaded='yes';
          detail.append(manualCall(context,scope,key));
        }
      };
      return detail;
    })));
    if(item)server.append(resources(item,scope,rpc));
    if(item&&name==='codex_apps'&&!item.environmentId)
      server.append(group(tr('托管应用事件','Managed app events'),node('small',tr('填写应用支持的事件名称与参数。离开连接页面时停止。','Enter a supported event and its arguments. Leaving this page stops the subscription.')),manualCall(context,scope)));
  }
  if(!servers.size)list.append(node('p',tr('尚未配置 MCP 服务','No MCP servers configured'),'ext-empty'));
}
export async function renderIntegration(page,rows,rpc,cwd,threadId){
  if(!['plugins-settings','apps-settings','skills-settings','connections'].includes(page))return;
  const list=node('div',null,'tool-stack extension-list');
  prepareExtensions(list);
  const pending=skeleton(tr('正在读取扩展…','Loading extensions…'));
  rows.replaceChildren(list,pending);
  const reload=()=>list.isConnected&&renderIntegration(page,rows,rpc,cwd,threadId);
  try{
    if(page==='skills-settings')await skills(list,rpc,cwd,reload);
    if(page==='connections')await mcp(list,rpc,reload,threadId);
    if(['plugins-settings','apps-settings'].includes(page))await renderCatalog(page,list,rpc,cwd);
  }catch(error){list.append(node('p',diagnosticText(error.message),'tool-error'),button(tr('重试','Retry'),reload))}
  finally{pending.remove()}
}
