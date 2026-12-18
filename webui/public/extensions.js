import {views as pluginViews} from './bundled-views.js';
import {managedServers} from './plugin-reservations.js';
import {ui} from './ui-values.js';
import {renderCatalog} from './extension-catalog.js';
import {registration,skillRoots,connectionView,connectionStatus,resources,manualCall} from './mcp-workbench.js';
import {diagnosticText} from './protocol-ui.js';
import {skeleton,node,row,field,choice,button,group,labeled} from './panel-kit.js';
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
  list.append(skillRoots(rpc,reload,()=>canReplace(editor)));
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
async function mcp(list,rpc,reload,threadId){
  const context=connectionView(rpc,threadId);
  const connectionNote=node('small');
  context.listeners.add(method=>{
    if(method==='closed'&&list.isConnected){
      connectionNote.textContent='连接已关闭。重新连接后请刷新状态，订阅不会自动恢复。';
      for(const section of list.querySelectorAll('details'))section.inert=true;
    }
  });
  list.append(connectionNote);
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
  list.append(row(button('添加 MCP 服务',()=>edit()),button('重新加载',async()=>{if(!canReplace(editor))return;await rpc('config/mcpServer/reload');await reload()}),button('刷新状态',()=>canReplace(editor)&&reload())),editor);
  const configured=await rpc('host/mcp',{action:'list'});
  const servers=new Map(configured.map(s=>[registration(s.name),{config:s}]));
  const seen=new Set();
  let cursor;
  do{
    if(seen.has(cursor)||seen.size>=100)throw Error('服务列表分页异常，请刷新');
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
    const controls=row(node('strong',name),node('small',item?.authStatus||'尚未连接'));
    if(item?.environmentId)controls.append(node('small',item.environmentId));
    if(config?.editable&&!managedServers.includes(name))controls.append(button('编辑',()=>edit(config)));
    const hint=pluginViews.find(v=>v.manifest.contributes.mcp?.name===name)?.serviceHint;if(hint)controls.append(node('small',hint));
    else if(name==='cage_station')controls.append(node('small','工作站内置服务'));
    else if(config)controls.append(button('移除',async()=>{
      if(!canReplace(editor))return;
      if(!confirm('移除 '+name+' 的账号级配置？'))return;
      await rpc('host/mcp',{action:'remove',name,version:config.version});await reload();
    }));
    const auth=node('div');
    if(item)connectionStatus(context,item,controls,auth);
    list.append(controls,auth);
    if(item?.toolsError)list.append(node('small',diagnosticText(item.toolsError)));
    const tools=Object.entries(item?.tools||{});
    list.append(group(ui`工具 ${tools.length}`,...tools.map(([key,t])=>{
      const detail=group(key,node('p',t.description),pretty(t.inputSchema));
      detail.ontoggle=()=>{
        if(detail.open&&!detail.dataset.loaded){
          detail.dataset.loaded='yes';
          detail.append(manualCall(context,scope,key));
        }
      };
      return detail;
    })));
    if(item)list.append(resources(item,scope,rpc));
    if(item&&name==='codex_apps'&&!item.environmentId)
      list.append(group('托管应用事件',node('small','填写应用支持的事件名称与参数。离开连接页面时停止。'),manualCall(context,scope)));
  }
  if(!servers.size)list.append('尚未配置 MCP 服务');
}
export async function renderIntegration(page,rows,rpc,cwd,threadId){
  if(!['plugins-settings','apps-settings','skills-settings','connections'].includes(page))return;
  const list=node('div',null,'tool-stack extension-list');
  const pending=skeleton('正在读取扩展…');
  rows.replaceChildren(list,pending);
  const reload=()=>list.isConnected&&renderIntegration(page,rows,rpc,cwd,threadId);
  try{
    if(page==='skills-settings')await skills(list,rpc,cwd,reload);
    if(page==='connections')await mcp(list,rpc,reload,threadId);
    if(['plugins-settings','apps-settings'].includes(page))await renderCatalog(page,list,rpc,cwd);
  }catch(error){list.append(node('p',diagnosticText(error.message),'tool-error'),button('重试',reload))}
  finally{pending.remove()}
}
