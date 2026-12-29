import {diagnosticText} from './public/protocol-ui.js';
// Deliberately exclude metrics, memory, network, authentication and permission changes.
const switches=new Map([
  ['step_model_switching','运行中调整模型设置'],
  ['cwd_relative_turn_diffs','差异路径相对于工作目录'],
  ['apply_patch_streaming_events','实时显示补丁事件'],
  ['image_resize_notice','提示图片尺寸调整'],
  ['skill_catalog_deltas','增量更新技能目录'],
  ['mcp_tool_list_changed','接收 MCP 工具列表变化'],
  ['tui_extensions_statusline','终端自定义状态栏'],
  ['tui_multi_backend','终端多后端界面']
]);
const stages=new Set(['beta','underDevelopment']);
const word=value=>typeof value==='string'&&/^[a-zA-Z0-9_-]{1,64}$/.test(value)?value:'unknown';

export async function hookCatalog(request,cwd){
  if(!cwd)throw Error('请先选择工作目录');
  const {data}=await request('hooks/list',{cwds:[cwd]});
  const entry=data.find(row=>row.cwd===cwd);
  if(!entry)throw Error('当前目录的 Hook 列表不可用');
  const hooks=entry.hooks.map(h=>({
    event:word(h.eventName),kind:word(h.handlerType),source:word(h.source),trust:word(h.trustStatus),
    managed:h.isManaged===true,enabled:h.enabled===true,timeout:Number.isSafeInteger(h.timeoutSec)?h.timeoutSec:null
  }));
  return {hooks,warnings:entry.warnings.length,errors:entry.errors.length};
}

export async function featureCatalog(request,params,cwd){
  const write=params.action==='featureSet';
  if(write&&(!switches.has(params.name)||(typeof params.value!=='boolean'&&params.value!==null)))
    throw Error('未开放该开关或值无效');
  const seen=new Set(),found=new Map();
  let cursor;
  do{
    if(seen.has(cursor)||seen.size>=20)throw Error('实验功能分页异常，请刷新');
    seen.add(cursor);
    const result=await request('experimentalFeature/list',{limit:100,cursor});
    for(const item of result.data){
      if(switches.has(item.name)&&stages.has(item.stage)&&typeof item.enabled==='boolean')found.set(item.name,item);
    }
    cursor=result.nextCursor;
  }while(cursor);
  const {requirements}=await request('configRequirements/read',{});
  const {layers}=await request('config/read',{includeLayers:true,...(cwd?{cwd}:{})});
  const user=layers?.find(l=>l.name.type==='user'&&!l.name.profile&&!l.disabledReason);
  const rows=[];
  for(const [name,item] of found){
    const value=user?.config?.features?.[name];
    const locked=!user?.version||requirements===undefined||Object.hasOwn(requirements?.featureRequirements??{},name)||layers.some(l=>!l.disabledReason&&l!==user&&l.config?.features?.[name]!=null);
    rows.push({name,label:switches.get(name),stage:item.stage,enabled:item.enabled,
      value:typeof value==='boolean'?value:null,locked});
  }
  if(!write)return {version:user?.version,rows};
  const row=rows.find(r=>r.name===params.name);
  if(!row||row.locked)throw Error('该功能已不可用或由其他配置层管理');
  if(params.version!==user.version)throw Error('配置已变更，请刷新后核对');
  const result=await request('config/batchWrite',{expectedVersion:user.version,edits:[
    {keyPath:'features.'+row.name,value:params.value,mergeStrategy:'replace'}
  ]});
  if(result.status!=='ok')throw Error('未确认生效，请重新读取配置');
  return {status:'ok'};
}

// Plugin descriptions can contain arbitrary prose. Return only fields used by the preview.
export function pluginView(result){
  const names=rows=>(rows||[]).map(item=>({name:item.name}));
  if(result.plugin){
    const p=result.plugin;
    return {plugin:{description:diagnosticText(p.description),skills:names(p.skills),apps:names(p.apps),
      mcpServers:(p.mcpServers||[]).filter(s=>typeof s==='string'),
      hooks:(p.hooks||[]).map(h=>word(h.eventName)),scheduledTasks:p.scheduledTasks?.length??0}};
  }
  return {marketplaces:result.marketplaces.map(m=>({name:m.name,path:m.path,
    plugins:m.plugins.map(p=>({name:p.name,id:p.id,description:diagnosticText(p.interface?.shortDescription),version:p.version??p.localVersion,availability:p.availability,installed:p.installed,enabled:p.enabled,
      source:word(p.source?.type),installPolicy:p.installPolicy,installPolicySource:p.installPolicySource,authPolicy:p.authPolicy}))})),
    marketplaceLoadErrors:(result.marketplaceLoadErrors||[]).map(()=>({message:'有插件市场未能加载，请稍后重试。'}))};
}
