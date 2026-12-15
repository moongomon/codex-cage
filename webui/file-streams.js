import {realpathSync,statSync} from 'node:fs';
import {isAbsolute,resolve,relative,dirname} from 'node:path';
import {randomUUID} from 'node:crypto';
import {sendPrivate,validKey} from './live-service.js';

function child(path,root){
  const name=relative(root,path);
  return name!=='..'&&!name.startsWith('../')&&!isAbsolute(name);
}
function canonical(path,roots){
  if(typeof path!=='string'||!isAbsolute(path)||path!==resolve(path))throw Error('请选择绝对路径');
  const real=realpathSync(path);
  if(!roots.some(root=>{
    try{return child(path,root)&&child(real,realpathSync(root))}catch{return false}
  }))throw Error('路径超出范围');
  return real;
}

export class FileStreams{
  entries=new Map();
  constructor(request,roots){this.call=request;this.roots=roots}
  reset(){this.entries.clear()}
  close(client){
    for(const e of this.entries.values())if(e.client===client)void this.stop(e).catch(()=>{});
  }
  async stop(e){
    if(!this.entries.delete(e.id))return;
    return e.kind==='watch'?this.call('fs/unwatch',{watchId:e.id}):this.call('fuzzyFileSearch/sessionStop',{sessionId:e.id});
  }
  async change(client,{action,key,path,query}){
    if(client?.readyState!==1||!validKey(key))throw Error('文件实时功能需要 WebSocket 连接');
    const owned=[...this.entries.values()].filter(e=>e.client===client);
    const old=owned.find(e=>e.key===key);
    if(action==='stop'){
      if(old)await this.stop(old);
      return {};
    }
    if(action==='query'){
      if(old?.kind!=='search'||typeof query!=='string'||!query.trim()||query.length>256)throw Error('请重新打开搜索');
      old.query=query;
      return this.call('fuzzyFileSearch/sessionUpdate',{sessionId:old.id,query});
    }
    if(!['watch','search'].includes(action)||old||owned.length>=8||this.entries.size>=128)throw Error('请先关闭其他文件监听或搜索');
    const real=canonical(path,this.roots),meta=statSync(real);
    const file=action==='watch'&&meta.isFile()?real:null;
    if(!file&&!meta.isDirectory())throw Error('需要有效目录');
    // Watch the containing folder so atomic editor saves keep working.
    const root=file?dirname(file):real;
    const id=randomUUID(),entry={client,key,id,kind:action,root,file,query:null};
    this.entries.set(id,entry);
    try{
      if(action==='watch')await this.call('fs/watch',{watchId:id,path:root});
      else await this.call('fuzzyFileSearch/sessionStart',{sessionId:id,roots:[root]});
      return {};
    }catch(error){
      if(this.entries.has(id))void this.stop(entry).catch(()=>{});
      throw Error('无法开启文件监听或搜索，请检查路径及工作站版本');
    }
  }
  observe({method,params:p}){
    const watch=method==='fs/changed';
    if(!watch&&!method?.startsWith('fuzzyFileSearch/session'))return false;
    const e=this.entries.get(watch?p.watchId:p.sessionId);
    if(!e||watch!==(e.kind==='watch'))return true;
    const {client,root,file,key}=e;
    if(watch){
      const paths=new Set();
      for(const path of p.changedPaths||[]){
        if(typeof path!=='string'||!isAbsolute(path)||!child(path,root)||file&&file!==path)continue;
        paths.add(relative(root,path)||'.');
        if(paths.size===50)break;
      }
      if(paths.size)sendPrivate(client,'host/files',{key,event:'changed',paths:[...paths]});
    }else if(method==='fuzzyFileSearch/sessionUpdated'&&p.query===e.query){
      const rows=[];
      for(const f of (p.files||[]).slice(0,100)){
        if(f.root!==root||typeof f.path!=='string'||!f.path||isAbsolute(f.path)||f.path.split('/').some(s=>!s||s==='..'||s==='.'))continue;
        try{
          if(!child(realpathSync(resolve(root,f.path)),root))continue;
        }catch{continue}
        rows.push({path:f.path,directory:f.match_type==='directory'});
        if(rows.length===50)break;
      }
      sendPrivate(client,'host/files',{key,event:'results',query:p.query,rows});
    }
    return true;
  }
}
