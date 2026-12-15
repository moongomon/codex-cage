import {lstatSync,readFileSync} from 'node:fs';
import {isAbsolute,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';

// Only administrators choose executor destinations. Never take a URL, bearer
// or target directory from a browser or from the current project.
export function executionTargets(file){
  const targets=new Map();
  if(!file)return targets;
  const stat=lstatSync(file);
  if(!stat.isFile()||stat.size>65536||stat.mode&0o077||![0,process.getuid()].includes(stat.uid))throw Error('执行环境文件权限无效');
  const rows=JSON.parse(readFileSync(file,'utf8'));
  if(!Array.isArray(rows)||rows.length>32)throw Error('执行环境数量无效');
  for(const {id,cwd,url,token} of rows){
    const dest=new URL(url);
    if(typeof id!=='string'||!/^[a-zA-Z0-9][\w.-]{0,62}$/.test(id)||targets.has(id)||
       typeof cwd!=='string'||!isAbsolute(cwd)||cwd!==resolve(cwd)||/[\x00-\x1f]/.test(cwd)||
       dest.username||dest.password||dest.search||dest.hash||
       !(dest.protocol==='wss:'||dest.protocol==='ws:'&&['127.0.0.1','[::1]'].includes(dest.hostname))||
       typeof token!=='string'||!(/^[\x21-\x7e]{1,8192}$/).test(token))throw Error('执行环境配置无效');
    targets.set(id,{id,cwd,url:dest.href,token});
  }
  return targets;
}
const projectStatus=({status,environmentId})=>({status,environmentId});
export class NativeRemote{
  pairing=new WeakMap();
  grants=new WeakMap();
  busy=false;
  generation=0;
  constructor(request,file){
    this.call=request;
    try{this.targets=executionTargets(file)}catch{this.targets=new Map();this.invalid=true}
  }
  reset(){
    this.pairing=new WeakMap();this.grants=new WeakMap();this.generation++;
  }
  close(client){this.pairing.delete(client);this.grants.delete(client)}
  observe(message){
    if(message.method==='remoteControl/status/changed'){
      message.params=projectStatus(message.params);
      if(message.params.status!=='connected')this.reset();
    }
  }
  async change(client,p){
    if(client?.readyState!==1)throw Error('远程管理需要 WebSocket');
    const write=['connect','attach','enable','disable','pair','revoke'].includes(p.action);
    if(write&&(p.confirmed!==true||this.busy))throw Error('请核对目标并等待当前操作完成');
    if(write)this.busy=true;
    try{
      if(p.action==='targets')return {invalid:!!this.invalid,rows:[...this.targets.values()].map(({id,cwd})=>({id,cwd}))};
      if(['inspect','connect','attach'].includes(p.action))return await this.environment(p);
      return await this.control(client,p);
    }catch{
      throw Error('远程操作未完成。请检查策略、登录、当前回合和连接状态，刷新核对后再试。');
    }finally{if(write)this.busy=false}
  }
  async environment({action,environmentId,threadId,turnId}){
    const target=this.targets.get(environmentId);
    if(!target)throw Error();
    const {status}=await this.call('environment/status',{environmentId});
    if(action==='inspect'){
      if(status!=='ready')return {status};
      const {shell}=await this.call('environment/info',{environmentId});
      return {status,shell:shell.name};
    }
    if(action==='connect'&&['unknown','disconnected'].includes(status)){
      await this.call('environment/add',{environmentId,execServerUrl:target.url,authBearerToken:target.token,connectTimeoutMs:10000});
      return {};
    }
    if(action!=='attach'||status!=='ready'||!threadId||!turnId)throw Error();
    const {data}=await this.call('thread/turns/list',{threadId,limit:1,sortDirection:'desc',itemsView:'notLoaded'});
    if(data[0]?.id!==turnId||data[0].status!=='inProgress')throw Error();
    await this.call('thread/environment/attach',{environmentId,threadId,turnId,cwd:target.cwd});
    return {};
  }
  async control(client,p){
    const {action}=p;
    const current=projectStatus(await this.call('remoteControl/status/read',{}));
    if(action==='status')return current;
    if(['enable','disable','pair'].includes(action)){
      if(action!=='disable'){
        const {requirements}=await this.call('configRequirements/read',{});
        if(requirements?.allowRemoteControl===false)throw Error();
      }
      if(action!=='pair'){
        if(action==='enable'&&!['disabled','errored'].includes(current.status))throw Error();
        if(action==='disable'&&p.environmentId!==current.environmentId)throw Error();
        const result=await this.call('remoteControl/'+action,{ephemeral:true});
        this.reset();return projectStatus(result);
      }
    }
    const {environmentId}=current;
    if(current.status!=='connected'||!environmentId||environmentId!==p.environmentId)throw Error();
    const generation=this.generation;
    const valid=()=>generation===this.generation&&client.readyState===1;
    if(action==='pair'){
      const r=await this.call('remoteControl/pairing/start',{manualCode:true});
      if(!valid()||r.environmentId!==environmentId)throw Error();
      const expiresAt=Number(r.expiresAt)*(Number(r.expiresAt)<1e12?1000:1);
      if(!Number.isSafeInteger(expiresAt)||expiresAt<=Date.now())throw Error();
      const key=randomUUID(),code=r.manualPairingCode||r.pairingCode;
      if(!code)throw Error();
      this.pairing.set(client,{environmentId,key,expiresAt,params:r.manualPairingCode?{manualPairingCode:code}:{pairingCode:code}});
      return {key,expiresAt,code};
    }
    if(action==='check'){
      const pair=this.pairing.get(client);
      if(!pair||pair.key!==p.key||pair.environmentId!==environmentId||pair.expiresAt<=Date.now())throw Error();
      const {claimed}=await this.call('remoteControl/pairing/status',pair.params);
      if(!valid()||pair!==this.pairing.get(client))throw Error();
      if(claimed)this.pairing.delete(client);
      return {claimed:!!claimed};
    }
    if(action==='clients'){
      const {data,nextCursor}=await this.call('remoteControl/client/list',{environmentId,cursor:p.cursor||null,limit:30,order:'desc'});
      if(!valid())throw Error();
      const grants=p.cursor?this.grants.get(client)||new Map():new Map();
      this.grants.set(client,grants);
      const rows=data.map(({clientId,displayName,platform,deviceType,lastSeenAt})=>{
        const key=randomUUID();
        grants.set(key,{clientId,environmentId,expires:Date.now()+300000});
        if(grants.size>600)grants.delete(grants.keys().next().value);
        return {key,name:displayName||deviceType||'未命名设备',platform,lastSeenAt};
      });
      return {rows,nextCursor};
    }
    if(action==='revoke'){
      const grants=this.grants.get(client),grant=grants?.get(p.key);
      if(!grant||grant.environmentId!==environmentId||grant.expires<Date.now())throw Error();
      grants.delete(p.key);
      await this.call('remoteControl/client/revoke',{environmentId,clientId:grant.clientId});
      return {};
    }
    throw Error();
  }
}
