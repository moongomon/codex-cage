import {hookCatalog,featureCatalog} from './settings-catalog.js';
import {fields,configValue} from './public/config-fields.js';

const scalars=(object,keys)=>Object.fromEntries(keys.filter(key=>['string','number','boolean'].includes(typeof object?.[key])).map(key=>[key,object[key]]));
const origin=layer=>scalars(layer?.name,['type','file','profile','dotCodexFolder','name']);
const scalar=(object,path)=>{
  const value=path.split('.').reduce((obj,key)=>obj?.[key],object);
  return ['string','number','boolean'].includes(typeof value)?value:null;
};
const userLayer=layers=>layers?.find(layer=>layer.name.type==='user'&&!layer.name.profile&&!layer.disabledReason);

function configView({config,origins,layers}){
  const user=userLayer(layers);
  const rows={};
  for(const [path] of fields){
    const legacy=path==='agents.max_concurrent_threads_per_session'?'agents.max_threads':null;
    const key=legacy&&scalar(user?.config,legacy)!=null?legacy:path;
    const source=origins?.[key]||origins?.[path]||origins?.[path.split('.')[0]];
    rows[path]={value:scalar(user?.config,key),effective:scalar(config,path),source:origin(source)};
  }
  return {version:user?.version,rows,layers:(layers||[]).map(layer=>({
    ...origin(layer),disabled:!!layer.disabledReason
  }))};
}

function limitsView({requirements:r}){
  if(!r)return null;
  const result=scalars(r,['modelProvider','defaultPermissions','allowManagedHooksOnly','allowBrowserAndComputerUse','allowRemoteControl','allowLocal','allowLoginShell']);
  for(const key of ['allowedModelProviders','allowedSandboxModes','allowedApprovalsReviewers','allowedWebSearchModes']){
    if(Array.isArray(r[key]))result[key]=r[key].filter(x=>typeof x==='string');
  }
  if(Array.isArray(r.allowedApprovalPolicies))result.allowedApprovalPolicies=r.allowedApprovalPolicies.map(x=>typeof x==='string'?x:'受限自定义策略');
  return result;
}

function providerView(p){
  const row=scalars(p,['name','id','canEdit']);
  row.settings=scalars(p.settings,['type','profile','region','projectId','location']);
  if(p.settings?.auth)row.settings.auth=scalars(p.settings.auth,['mode','envKey']);
  if(p.baseUrl){
    try{
      const url=new URL(p.baseUrl);
      if(!url.username&&!url.password&&!url.search&&!url.hash)row.baseUrl=url.href;
    }catch{}
  }
  return row;
}

export function providerPatch(input,providers){
  if(!input||typeof input!=='object')throw Error('缺少提供商设置');
  const {type,providerId}=input;
  const original=providers.find(p=>p.id===providerId);
  if(providerId&&(!original?.canEdit||original.settings?.type!==type))throw Error('提供商不可编辑');
  const patch={type};
  if(providerId)patch.providerId=original.id;
  const check=(key,pattern,nullable=true)=>{
    if(!Object.hasOwn(input,key))return;
    const v=input[key];
    if(v===null&&nullable)patch[key]=null;
    else if(typeof v==='string'&&pattern.test(v))patch[key]=v;
    else throw Error('请检查 '+key);
  };
  if(type==='customGateway'){
    check('name',/^[^\x00-\x1f]{1,100}$/,false);
    check('envKey',/^[A-Za-z_][A-Za-z_0-9]{0,127}$/);
    if(Object.hasOwn(input,'baseUrl')){
      const url=new URL(input.baseUrl);
      if(url.username||url.password||url.search||url.hash||!(url.protocol==='https:'||
        url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname)))throw Error('请使用不含凭据和参数的 HTTPS 地址或本机 HTTP 地址');
      patch.baseUrl=input.baseUrl;
    }
    if(!providerId&&(!patch.name?.trim()||!patch.baseUrl))throw Error('请填写名称和服务地址');
  }else if(type==='gcp'&&providerId){
    check('projectId',/^[\w.:-]{1,128}$/);
    check('location',/^[\w-]{1,128}$/);
  }else if(type==='bedrock'&&providerId){
    check('region',/^[\w-]{1,128}$/);
    check('profile',/^[\w. -]{1,128}$/);
  }else throw Error('不支持的提供商类型');
  if(Object.keys(input).some(k=>!Object.hasOwn(patch,k)))throw Error('不支持的提供商字段');
  return patch;
}

export async function workspaceConfig(request,params,cwd){
  switch(params.action){
    case 'hooks':return hookCatalog(request,cwd);
    case 'features':
    case 'featureSet':return featureCatalog(request,params,cwd);
    case 'read':{
      const data=await request('config/read',{includeLayers:true,...(cwd?{cwd}:{})});
      return configView(data);
    }
    case 'limits':return limitsView(await request('configRequirements/read',{}));
    case 'write':{
      const {changes,version}=params;
      if(!version||typeof version!=='string'||!changes||typeof changes!=='object'||!Object.keys(changes).length)
        throw Error('缺少配置版本或修改内容，请重新读取');
      const {layers}=await request('config/read',{includeLayers:true});
      const user=userLayer(layers);
      if(!user||user.version!==version)throw Error('配置已在其他窗口变更，请重新读取后核对');
      const edits=Object.entries(changes).map(([path,value])=>{
        const keyPath=path==='agents.max_concurrent_threads_per_session'&&scalar(user.config,'agents.max_threads')!=null?'agents.max_threads':path;
        return {keyPath,value:configValue(path,value),mergeStrategy:'replace'};
      });
      const result=await request('config/batchWrite',{edits,expectedVersion:version});
      return {status:result.status,version:result.version};
    }
    case 'providers':{
      const result=await request('modelProvider/list',{});
      return {data:result.data.map(providerView),defaultProviderId:result.defaultProviderId,canChangeDefault:result.canChangeDefault};
    }
    case 'capabilities':return scalars(await request('modelProvider/capabilities/read',{}),['imageGeneration','webSearch']);
    case 'setProvider':{
      const result=await request('modelProvider/list',{});
      if(!result.canChangeDefault||!result.data.some(p=>p.id===params.providerId))throw Error('无法选择该提供商');
      await request('modelProvider/default/set',{providerId:params.providerId});
      return {};
    }
    case 'editProvider':{
      const {data}=await request('modelProvider/list',{});
      const settings=providerPatch(params.settings,data);
      const {provider}=await request('modelProvider/config/write',{settings});
      return {provider:providerView(provider)};
    }
    default:throw Error('未知工作站配置操作');
  }
}
