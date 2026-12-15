import {randomUUID,createHash} from 'node:crypto';
import {lstat,realpath,readdir} from 'node:fs/promises';
import {resolve,join,relative,isAbsolute} from 'node:path';
import {sendPrivate} from './live-service.js';
import {diagnosticText} from './public/protocol-ui.js';

const folders={SKILLS:'skills',SUBAGENTS:'agents',COMMANDS:'commands'};
const supported=new Set(['AGENTS_MD','SESSIONS',...Object.keys(folders)]);
const inside=(path,root)=>{
  const name=relative(root,path);
  return !isAbsolute(name)&&name!=='..'&&!name.startsWith('../');
};
async function normal(path,dir=false){
  if(!isAbsolute(path)||await realpath(path)!==path)throw Error('路径无效');
  const stat=await lstat(path);
  if(dir?!stat.isDirectory():!stat.isFile()||stat.nlink!==1)throw Error('不支持的文件');
  return stat;
}
async function safeTarget(path){
  try{await lstat(path)}catch(e){return e.code==='ENOENT'}
  return false;
}
async function targetDir(path,base){
  for(let dir=base,parts=relative(base,path).split('/');parts.length;){
    dir=join(dir,parts.shift());
    if(!await safeTarget(dir))await normal(dir,true);
  }
}
async function signature(path,tree=false){
  const hash=createHash('sha256');
  let n=0;
  async function visit(file,depth){
    if(++n>1000||depth>8)throw Error('条目过多');
    const meta=await lstat(file,{bigint:true});
    if(meta.isSymbolicLink())throw Error();
    hash.update(JSON.stringify([file,String(meta.ino),String(meta.size),String(meta.ctimeNs)]));
    if(meta.isDirectory()&&tree){
      for(const child of (await readdir(file)).sort())await visit(join(file,child),depth+1);
    }else if(!meta.isFile()||meta.nlink!==1n||tree&&!/\.md$/i.test(file))throw Error();
  }
  await normal(path,tree);
  await visit(path,0);
  return hash.digest('hex');
}
const resultRows=results=>(results||[]).filter(r=>supported.has(r.itemType)).map(r=>({
  type:r.itemType,ok:r.successes?.length||0,failed:r.failures?.length||0
}));
export class Migration{
  previews=new WeakMap();
  active=null;
  constructor(request,{home,codexHome,roots}){
    this.call=request;this.home=home;this.codexHome=codexHome;this.roots=roots;
  }
  reset(){this.previews=new WeakMap();this.active=null}
  close(client){this.previews.delete(client)}
  async project(path){
    if(typeof path!=='string'||!this.roots.some(root=>inside(path,root)))throw Error('项目不在工作区内');
    await normal(path,true);
    return path;
  }
  async detect(options){
    const {items}=await this.call('externalAgentConfig/detect',options);
    const rows=[];
    let skipped=0;
    for(const item of items){
      const {itemType:type,cwd,details}=item;
      if(!supported.has(type)||(cwd?!options.cwds.includes(cwd):!options.includeHome)){skipped++;continue}
      const base=cwd||this.home;
      const dir=join(base,'.claude');
      const add=(name,fingerprint,record=item,project=cwd)=>{
        const id=createHash('sha256').update(JSON.stringify([record,fingerprint])).digest('hex');
        rows.push({id,record,display:{type,project,name:diagnosticText(name)}});
      };
      try{
        if(type==='SESSIONS'){
          for(const session of details?.sessions||[]){
            try{
              if(!inside(session.path,join(this.home,'.claude/projects'))||!session.path.endsWith('.jsonl'))throw Error();
              await this.project(session.cwd);
              add(session.title||'无标题会话',await signature(session.path),{...item,details:{...details,sessions:[session]}},session.cwd);
            }catch{skipped++}
          }
        }else if(type==='AGENTS_MD'){
          const target=join(cwd||this.codexHome,'AGENTS.md');
          if(!await safeTarget(target))throw Error();
          await normal(cwd||this.codexHome,true);
          add('CLAUDE.md → AGENTS.md',await signature(join(cwd||dir,'CLAUDE.md')));
        }else{
          const target=type==='SUBAGENTS'?join(cwd?join(cwd,'.codex'):this.codexHome,'agents'):join(base,'.agents/skills');
          await targetDir(target,type==='SUBAGENTS'&&!cwd?this.codexHome:base);
          const values=details?.[type==='SUBAGENTS'?'subagents':folders[type]]||[];
          if(!values.length)throw Error();
          for(const {name} of values){
            if(typeof name!=='string'||!name||/[\/\\\x00-\x1f]/.test(name)||['.','..'].includes(name)||!await safeTarget(join(target,name+(type==='SUBAGENTS'?'.toml':''))))throw Error();
          }
          add(values.map(v=>v.name).join('、'),await signature(join(dir,folders[type]),true));
        }
      }catch{skipped++}
    }
    return {rows,skipped};
  }
  async change(client,p){
    if(client?.readyState!==1)throw Error('迁移需要 WebSocket 连接');
    if(p.action==='preview'){
      const options={includeHome:p.includeHome===true,cwds:p.cwd?[await this.project(p.cwd)]:[],
        maxSessionAgeDays:3650,maxSessions:250,migrationSource:'claude'};
      if(!options.includeHome&&!options.cwds.length)throw Error('请先选择项目或用户目录');
      const preview={options,expires:Date.now()+300000,keys:new Map()};
      this.previews.set(client,preview);
      let data;
      try{data=await this.detect(options)}catch{throw Error('无法检测迁移内容，请核对目录和工作站版本。')}
      if(this.previews.get(client)!==preview)throw Error('预览已过期');
      return {skipped:data.skipped,rows:data.rows.map(({display,id})=>{
        const key=randomUUID();preview.keys.set(key,id);
        return {...display,key};
      })};
    }
    const previous=this.previews.get(client);
    if(p.action!=='import'||!previous||p.confirmed!==true||previous.expires<Date.now()||
      !Array.isArray(p.keys)||!p.keys.length||p.keys.length>250||new Set(p.keys).size!==p.keys.length||
      p.keys.some(k=>!previous.keys.has(k)))throw Error('请重新预览并确认导入项');
    if(this.active)throw Error('工作站正在导入，请稍后再试');
    this.previews.delete(client);
    const active=this.active={client,key:randomUUID(),early:[],id:null};
    try{
      const {rows}=await this.detect(previous.options);
      const records=p.keys.map(k=>{
        const id=previous.keys.get(k);
        const matches=rows.filter(r=>r.id===id);
        if(matches.length!==1)throw Error();
        return matches[0].record;
      });
      if(active!==this.active||client.readyState!==1)throw Error();
      const {importId}=await this.call('externalAgentConfig/import',{migrationSource:'claude',migrationItems:records});
      if(!importId||this.active!==active)throw Error();
      active.id=importId;
      for(const m of active.early)this.observe(m);
      active.early=[];
      return {key:active.key};
    }catch{
      if(this.active===active)this.active=null;
      throw Error('未确认导入结果。请核对目标和来源是否变更，再重新检测。');
    }
  }
  observe(message){
    if(!message.method?.startsWith('externalAgentConfig/import/'))return false;
    const active=this.active;
    if(!active)return true;
    if(!active.id){
      if(active.early.length===100)active.early.shift();
      active.early.push(message);return true;
    }
    if(active.id!==message.params.importId)return true;
    const done=message.method.endsWith('/completed');
    if(done)this.active=null;
    sendPrivate(active.client,'host/migration',{key:active.key,done,rows:resultRows(message.params.itemTypeResults)});
    return true;
  }
}
