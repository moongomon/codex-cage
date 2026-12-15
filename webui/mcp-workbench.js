import {randomUUID} from 'node:crypto';
import {realpathSync,statSync} from 'node:fs';
import {isAbsolute} from 'node:path';
import Ajv from 'ajv';
import Ajv2020 from 'ajv/dist/2020.js';
import {projectFolder} from './folder-service.js';

export class SkillRoots{
  constructor(allowed,request){this.allowed=allowed;this.request=request;this.reset()}
  reset(){this.current={version:randomUUID(),paths:[]};this.pending=null}
  async update({action,paths,version}){
    if(action==='roots')return this.current;
    if(this.pending||version!==this.current.version)throw Error('目录列表已变化，请刷新后重试');
    if(!Array.isArray(paths)||paths.length>16)throw Error('最多添加 16 个目录');
    const extraRoots=paths.map(path=>{
      if(typeof path!=='string'||!isAbsolute(path))throw Error('请填写绝对目录路径');
      const real=realpathSync(projectFolder(path,this.allowed).path);
      if(!statSync(real).isDirectory())throw Error('请填写目录路径');
      return real;
    });
    if(new Set(extraRoots).size!==extraRoots.length)throw Error('目录重复');
    this.pending=version;
    try{
      await this.request('skills/extraRoots/set',{extraRoots});
      if(this.pending!==version)throw Error('工作站已重启，请刷新');
      return this.current={version:randomUUID(),paths:extraRoots};
    }finally{if(this.pending===version)this.pending=null}
  }
}

const object=value=>value&&typeof value==='object'&&!Array.isArray(value);
function args(value){
  if(!object(value)||Buffer.byteLength(JSON.stringify(value))>32768)throw Error('参数必须是 32 KiB 以内的 JSON 对象');
  return value;
}
export function validateTool(schema,value){
  args(value);
  if(!object(schema)||JSON.stringify(schema).length>65536)throw Error('工具未提供可验证的参数定义');
  const Validator=typeof schema.$schema==='string'&&schema.$schema.includes('2020-12')?Ajv2020:Ajv;
  let check;
  try{
    check=new Validator({strict:false,ownProperties:true,validateFormats:false,logger:false}).compile(schema);
  }catch{throw Error('无法验证该参数定义，未调用工具')}
  if(check.$async)throw Error('不支持异步参数验证');
  if(!check(value))throw Error('参数不符合工具定义 · '+check.errors[0].instancePath+' '+check.errors[0].message);
}
export function preview(result){
  const lines=[];
  let size=0,truncated=false;
  const append=text=>{
    const remaining=32768-size;
    if(text.length>remaining)truncated=true;
    lines.push(text.slice(0,remaining));size+=text.length+1;
  };
  for(const part of result.contents||result.content||[]){
    if(size>=32768){truncated=true;break}
    append(typeof part?.text==='string'?part.text:'[非文本内容已省略]');
  }
  if(result.structuredContent!=null){
    if(size>=32768)truncated=true;
    else append(JSON.stringify(result.structuredContent,null,2));
  }
  return {text:lines.join('\n'),truncated,isError:result.isError===true};
}

export async function mcpInspect(p,request){
  const {threadId,server,environmentId,tool,uri}=p;
  if(!server||typeof server!=='string'||server.length>512)throw Error('缺少服务名称');
  if(environmentId&&!threadId)throw Error('请打开对应环境的会话');
  const scope={server,...(threadId?{threadId}:{}),...(environmentId?{environmentId}:{})};
  if(p.action==='resource'){
    if(typeof uri!=='string'||!uri||uri.length>4096)throw Error('请检查资源地址');
    return preview(await request('mcpServer/resource/read',{...scope,uri}));
  }
  if(p.action!=='invoke'||!threadId||!tool||p.confirmed!==true)throw Error('请在本工作站会话中确认调用');
  const {data}=await request('mcpServerStatus/list',{serverName:server,threadId,detail:'full',...(environmentId?{environmentId}:{})});
  const matches=data.filter(s=>s.name===server&&(s.environmentId??null)===(environmentId??null));
  if(matches.length!==1||!Object.hasOwn(matches[0].tools||{},tool))throw Error('工具或环境已变化，请刷新');
  validateTool(matches[0].tools[tool].inputSchema,p.arguments);
  return preview(await request('mcpServer/tool/call',{...scope,tool,arguments:p.arguments}));
}

// Event notifications have no thread or workstation field. Keep each native ID private to one socket.
export class McpStreams{
  constructor(request){this.request=request;this.entries=new Map()}
  async start(client,p){
    if(!client||client.readyState!==1)throw Error('事件订阅需要 WebSocket 连接');
    if(!p.threadId||p.server!=='codex_apps'||!p.name||typeof p.name!=='string'||p.name.length>256||p.confirmed!==true||p.environmentId)throw Error('请检查订阅目标');
    if(this.entries.size>=32)throw Error('订阅数量已达上限');
    const subscriptionId=randomUUID(),entry={client,ready:false};
    const params={subscriptionId,threadId:p.threadId,server:p.server,name:p.name,arguments:args(p.arguments)};
    this.entries.set(subscriptionId,entry);
    try{
      await this.request('mcpServer/event/stream/start',params);
      if(!this.entries.has(subscriptionId))throw Error('连接已重置');
      entry.ready=true;
      if(client.readyState!==1||entry.closed){await this.stop(client,subscriptionId);throw Error('连接已关闭')}
      return {subscriptionId};
    }catch(error){
      this.entries.delete(subscriptionId);
      if(/timed out/i.test(error.message))void this.request('mcpServer/event/stream/stop',{subscriptionId}).catch(()=>{});
      throw error;
    }
  }
  async stop(client,subscriptionId){
    const entry=this.entries.get(subscriptionId);
    if(!entry||entry.client!==client)throw Error('此连接没有该订阅');
    if(!entry.ready){entry.closed=true;return {}}
    if(entry.stopping)return entry.stopping;
    entry.stopping=this.request('mcpServer/event/stream/stop',{subscriptionId})
      .then(()=>{this.entries.delete(subscriptionId);return {}})
      .finally(()=>{entry.stopping=null});
    return entry.stopping;
  }
  close(client){
    for(const [id,e] of this.entries)if(e.client===client){
      e.closed=true;
      void this.stop(client,id).catch(()=>this.entries.delete(id));
    }
  }
  forward({subscriptionId,notification}){
    const entry=this.entries.get(subscriptionId);
    if(!entry||entry.closed||entry.client.readyState!==1)return;
    const text=JSON.stringify(notification??null);
    const params={subscriptionId,text:text.slice(0,8192),truncated:text.length>8192};
    entry.client.send(JSON.stringify({type:'codex/notification',payload:{method:'mcpServer/event/stream/notification',params}}));
  }
}

export function inventory(result){
  return {nextCursor:result.nextCursor,data:result.data.map(item=>({
    name:item.name,environmentId:item.environmentId,runtimeStatus:item.runtimeStatus,authStatus:item.authStatus,
    toolsError:item.toolsError,tools:Object.fromEntries(Object.entries(item.tools||{}).map(([key,t])=>[key,{description:t.description,inputSchema:t.inputSchema}])),
    resources:(item.resources||[]).map(({uri,name})=>({uri,name})),
    resourceTemplates:(item.resourceTemplates||[]).map(({uriTemplate,name})=>({uriTemplate,name}))
  }))};
}
