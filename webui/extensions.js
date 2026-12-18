import {managedServers} from './public/plugin-reservations.js';
import {join,resolve,basename,dirname} from 'node:path';
import {mkdirSync,lstatSync,realpathSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {textFile} from './text-files.js';
import {projectDirectory,resolveBrowsePath} from './folder-service.js';

export function skillHeader(content){
  const match=typeof content==='string'&&content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if(!match)throw Error('SKILL.md 缺少 YAML 头部。');
  const {name,description}=Bun.YAML.parse(match[1])||{};
  if(typeof name!=='string'||!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)||name.length>64||typeof description!=='string'||!description.trim())
    throw Error('技能名称请使用小写英文、数字和短横线，并填写描述。');
  return name;
}
function mkdir(root,segments){
  let current=realpathSync(root);
  for(const name of segments){
    current=join(current,name);
    try{mkdirSync(current,{mode:0o700})}catch(error){if(error.code!=='EEXIST')throw error}
    if(!lstatSync(current).isDirectory())throw Error('技能目录无效。');
  }
  return current;
}
export async function skillFile(params,{codexHome,roots,request}){
  const {scope,action,path,content}=params;
  const project=params.cwd?resolveBrowsePath(projectDirectory(params.cwd,roots[0]),roots):null;
  if(action==='create'){
    const name=skillHeader(content);
    if(scope!=='user'&&!(scope==='repo'&&project))throw Error('请先选择项目。');
    const base=scope==='repo'?project:codexHome;
    const dir=mkdir(base,[...(scope==='repo'?['.agents']:[]),'skills',name]);
    return textFile({...params,path:join(dir,'SKILL.md')},[base]);
  }
  const {data}=await request('skills/list',{cwds:project?[project]:[],forceReload:true});
  const skill=data.flatMap(d=>d.skills).find(s=>s.path===path);
  if(!skill||basename(path)!=='SKILL.md')throw Error('找不到已安装的技能。');
  const editable=['user','repo'].includes(skill.scope)&&!skill.pluginId&&
    [join(codexHome,'skills'),...(project?[join(project,'.agents','skills'),join(project,'.codex','skills')]:[])].some(root=>{
      try{return dirname(dirname(resolve(path)))===root&&realpathSync(dirname(path))===join(realpathSync(root),basename(dirname(path)))}
      catch{return false}
    });
  if(action!=='read'){
    if(!editable)throw Error('此技能由系统、插件或其他目录管理。');
    if(skillHeader(content)!==skill.name)throw Error('编辑时请保留原名称。');
  }
  return {...textFile(params,[dirname(path)]),editable};
}

const checksum=value=>createHash('sha256').update(JSON.stringify(value??null)).digest('hex');
export function mcpValue(url){
  let parsed;
  try{parsed=new URL(url)}catch{throw Error('请输入完整的 MCP 地址。')}
  if(parsed.username||parsed.password||parsed.search||parsed.hash||
    !(parsed.protocol==='https:'||parsed.protocol==='http:'&&['127.0.0.1','[::1]','localhost'].includes(parsed.hostname)))
    throw Error('请使用 HTTPS 或本机 HTTP 地址，不要在地址中填写凭证或查询参数。');
  return {url:parsed.href};
}
export async function mcpAction({action,name,url,version},request){
  if(action!=='list'&&managedServers.includes(name))throw Error('默认本地服务由工作站管理');
  const snapshot=await request('config/read',{includeLayers:true});
  const current=snapshot.config.mcp_servers||{};
  const user=snapshot.layers?.find(l=>l.name.type==='user'&&!l.name.profile&&!l.disabledReason);
  if(action==='list')return Object.entries(current).map(([name,value])=>{
    const entry={name,version:checksum(value),editable:false};
    if(managedServers.includes(name))return entry;
    try{
      if(Object.keys(value).every(k=>k==='url'))Object.assign(entry,mcpValue(value.url),{editable:true});
    }catch{}
    return entry;
  });
  if(!/^[a-zA-Z0-9_-]{1,64}$/.test(name)||name in Object.prototype)throw Error('服务名称无效。');
  if(action==='add'?Object.hasOwn(current,name):!Object.hasOwn(current,name)||checksum(current[name])!==version)
    throw Error('配置重复或已更改，请刷新。');
  if(!['add','edit','remove'].includes(action))throw Error('操作无效。');
  if(action==='edit'&&Object.keys(current[name]).some(key=>key!=='url'))throw Error('请在配置文件中编辑高级选项。');
  const value=action==='remove'?null:mcpValue(url);
  const result=await request('config/value/write',{keyPath:'mcp_servers.'+name,value,mergeStrategy:'replace',...(user?.version?{expectedVersion:user.version}:{})});
  if(result.overriddenMetadata)throw Error('配置已保存，但被其他配置覆盖。');
  await request('config/mcpServer/reload',{});
  return {ok:true};
}
