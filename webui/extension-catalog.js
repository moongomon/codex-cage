import {isAbsolute} from 'node:path';
import {realpathSync} from 'node:fs';
import {projectFolder,resolveBrowsePath} from './folder-service.js';
import {pluginView} from './settings-catalog.js';
import {diagnosticText} from './public/protocol-ui.js';

const simple=s=>typeof s==='string'&&/^[\w-][\w.-]{0,127}$/.test(s)&&!s.includes('..')&&!(s in Object.prototype);
export function marketSource(input,roots){
  if(typeof input!=='string'||input.length>2048||/[\x00-\x1f]/.test(input))throw Error('请检查市场来源');
  const s=input.trim();
  if(isAbsolute(s)){
    const dir=projectFolder(s,roots);
    if(dir.missing)throw Error('市场目录不存在');
    return realpathSync(dir.path);
  }
  if(s.split('/').length===2&&s.split('/').every(simple))return s;
  let url;
  try{url=new URL(s)}catch{}
  if(!url||url.protocol!=='https:'||url.username||url.password||url.search||url.hash||
    !url.pathname.slice(1).split('/').every(simple))throw Error('请使用本地绝对目录、owner/repo 或不含凭据与参数的 HTTPS 仓库地址');
  return url.href;
}

async function layers(request){
  const {layers=[]}=await request('config/read',{includeLayers:true});
  const user=layers.find(l=>l.name.type==='user'&&!l.disabledReason&&!l.name.profile);
  const locked=(key,id)=>!user?.version||layers.some(l=>l!==user&&!l.disabledReason&&Object.hasOwn(l.config?.[key]||{},id));
  return {user,locked};
}
async function markets(request){
  const {user,locked}=await layers(request);
  return {version:user?.version,rows:Object.entries(user?.config?.marketplaces||{}).map(([name,m])=>({
    name,git:m?.source_type==='git',locked:!simple(name)||locked('marketplaces',name)
  }))};
}

export function appInfo(a){
  return {id:a.id,name:a.name||a.runtimeName||a.id,description:diagnosticText(a.description),
    accessible:a.isAccessible,enabled:a.isEnabled??a.enabled,callable:a.callable,
    plugins:(a.pluginDisplayNames||[]).filter(n=>typeof n==='string')};
}
const configurable=id=>simple(id)&&!id.includes('.')&&id!=='_default';
async function installed(request){
  const {apps}=await request('app/installed',{});
  const config=await layers(request).catch(()=>null);
  return {version:config?.user?.version,rows:apps.map(a=>({...appInfo(a),
    locked:!config||!configurable(a.id)||config.locked('apps',a.id),
    override:config?.user?.config?.apps?.[a.id]?.enabled??null
  }))};
}
const checkVersion=(snapshot,p)=>{
  if(!snapshot.version||snapshot.version!==p.version)throw Error('配置已变化，请先刷新');
};
const mutations=new Set(['add','remove','upgrade','sync','setApp']);
let busy=false;
export async function extensionCatalog(request,p,roots){
  const change=mutations.has(p.action);
  if(change){
    if(p.confirmed!==true||busy)throw Error('请确认操作并等待上次修改完成');
    busy=true;
  }
  try{
    if(p.cursor!=null&&(typeof p.cursor!=='string'||p.cursor.length>8192))throw Error('分页标识无效');
    switch(p.action){
      case 'markets':return await markets(request);
      case 'add':{
        const source=marketSource(p.source,roots);
        const {marketplaceName,alreadyAdded}=await request('marketplace/add',{source});
        return {name:marketplaceName,alreadyAdded};
      }
      case 'upgrade':
      case 'remove':{
        const snapshot=await markets(request);
        checkVersion(snapshot,p);
        const row=snapshot.rows.find(r=>r.name===p.name);
        if(!row||row.locked)throw Error('该市场不可修改');
        const params={marketplaceName:row.name};
        if(p.action==='remove'){
          await request('marketplace/remove',params);
          return {removed:true};
        }
        if(!row.git)throw Error('本地目录无需升级');
        const result=await request('marketplace/upgrade',params);
        return {updated:result.upgradedRoots.length,failed:result.errors.length};
      }
      case 'search':{
        const searchTerm=typeof p.query==='string'?p.query.trim():'';
        if(!searchTerm||searchTerm.length>200)throw Error('请输入 1 至 200 字的搜索词');
        const cwds=p.cwd?[resolveBrowsePath(p.cwd,roots)]:[];
        const result=await request('plugin/search',{searchTerm,scope:'global',limit:30,cursor:p.cursor,cwds});
        const marketplaces=result.data.map(r=>({name:r.marketplaceName,path:r.marketplacePath,plugins:[r.plugin]}));
        return {...pluginView({marketplaces}),nextCursor:result.nextCursor};
      }
      case 'sync':{
        const result=await request('plugin/reconcile',{});
        return {changed:result.changedPlugins.length,failed:result.failedRemotePluginIds.length};
      }
      case 'installed':return await installed(request);
      case 'apps':{
        const {data,nextCursor}=await request('app/list',{limit:40,cursor:p.cursor});
        return {rows:data.map(appInfo),nextCursor};
      }
      case 'details':{
        if(typeof p.id!=='string'||!p.id||p.id.length>512)throw Error('无效的应用');
        const {apps}=await request('app/read',{appIds:[p.id],includeTools:true});
        const a=apps.find(a=>a.id===p.id);
        if(!a)throw Error('应用详情暂不可用');
        return {...appInfo(a),tools:(a.toolSummaries||[]).map(t=>({name:t.title||t.name,enabled:t.isEnabled,readOnly:t.isReadOnly,description:diagnosticText(t.description)}))};
      }
      case 'setApp':{
        const snapshot=await installed(request);
        checkVersion(snapshot,p);
        const row=snapshot.rows.find(a=>a.id===p.id);
        if(!row||row.locked||typeof p.value!=='boolean')throw Error('此应用不可修改');
        const result=await request('config/batchWrite',{expectedVersion:p.version,edits:[
          {keyPath:'apps.'+row.id+'.enabled',value:p.value,mergeStrategy:'replace'}
        ]});
        if(result.status!=='ok'||result.overriddenMetadata)throw Error('保存结果未确认，请刷新后核对');
        return {saved:true};
      }
      default:throw Error('未知目录操作');
    }
  }finally{if(change)busy=false}
}

// Re-read policy immediately before changing installation state. Catalog rows can be stale.
export async function changePlugin(request,method,p,roots){
  if(p.confirmed!==true||busy)throw Error('请确认操作并等待上次修改完成');
  busy=true;
  try{
    if(method==='plugin/uninstall'){
      const cwds=p.cwd?[resolveBrowsePath(p.cwd,roots)]:[];
      const {marketplaces}=await request('plugin/installed',{cwds});
      const rows=marketplaces.flatMap(m=>m.plugins).filter(r=>r.installed&&r.id===p.pluginId);
      if(rows.length!==1||rows[0].installPolicy==='INSTALLED_BY_DEFAULT'&&rows[0].installPolicySource==='WORKSPACE_SETTING')
        throw Error('此插件不允许卸载或安装状态已变化');
      await request(method,{pluginId:p.pluginId});
      return {};
    }
    if(method!=='plugin/install'||!p.pluginName||!!p.marketplacePath===!!p.remoteMarketplaceName)throw Error('请检查插件来源');
    const target={pluginName:p.pluginName,...(p.marketplacePath?{marketplacePath:p.marketplacePath}:{remoteMarketplaceName:p.remoteMarketplaceName})};
    const {plugin}=await request('plugin/read',target);
    const meta=plugin?.summary;
    if(!meta||meta.name!==p.pluginName||meta.id!==p.id||meta.installed||meta.availability!=='AVAILABLE'||
      meta.installPolicy==='NOT_AVAILABLE'||(meta.version??meta.localVersion??null)!==(p.version??null))
      throw Error('插件已变化或无法安装，请刷新后核对');
    const result=await request(method,target);
    return {appsNeedingAuth:result.appsNeedingAuth.map(a=>({name:a.name}))};
  }finally{busy=false}
}
