import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { realpath, mkdtemp, readdir, lstat } from 'node:fs/promises';
import { join, dirname, basename } from 'node:path';
import { projectDirectory, resolveBrowsePath, projectFolder } from './folder-service.js';

import {gitTools,validatePath} from './git-tools.js';
const run=promisify(execFile);
const identities=(process.env.CODEX_GIT_IDENTITIES||'').split(',').filter(id=>/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(id));
const locks=new Set();
export async function projectAction(params,roots,checkWorktree){
  const {cwd,action,branch,identity,message,path}=params;
  const allowed=async dir=>resolveBrowsePath(await realpath(dir),roots);
  if(action==='repositories'){
    // Only enumerate the configured root and direct children, including linked worktrees.
    const root=await allowed(roots[0]),paths=[];
    const entries=await readdir(root,{withFileTypes:true});
    for(const path of [root,...entries.filter(e=>e.isDirectory()).map(e=>join(root,e.name))]){
      const marker=await lstat(join(path,'.git')).catch(()=>null);
      if(marker?.isDirectory()||marker?.isFile())paths.push(path);
    }
    return {root,paths:paths.sort()};
  }
  if(!cwd)throw Error('请先选择 Git 仓库。');
  const options={cwd:await allowed(projectDirectory(cwd,roots[0])),timeout:30000,env:{...process.env,GIT_TERMINAL_PROMPT:'0'}};
  const git=async(...args)=>(await run('git',args,options)).stdout.trimEnd();
  const root=await allowed(await git('rev-parse','--show-toplevel'));
  options.cwd=root;
  if(locks.has(root))throw Error('项目正在执行其他操作。');
  locks.add(root);
  try{
    // Git stores the path used when each worktree was created, including bind aliases.
    const treePath=path=>{
      try{return projectDirectory(path,roots[0])}
      catch{return path} // A missing worktree can still be listed by Git.
    };
    const extra=await gitTools(params,options,allowed,checkWorktree,treePath);
    if(extra)return action==='overview'?{...extra,identities}:extra;
    if(action==='worktree'||action==='branch'||action==='switch'){
      if(!branch||branch.startsWith('-'))throw Error('请填写分支名称');
      await git('check-ref-format','--branch',branch);
      if(action==='worktree'){
        const parent=await allowed(dirname(root));
        const target=await mkdtemp(join(parent,basename(root)+'-work-'));
        await git('worktree','add','-b',branch,target,'HEAD');
        return {target};
      }
      if(action==='switch')await git('switch','--',branch);
      else await git('switch','-c',branch);
    }else if(action==='commit'){
      if(identity&&!identities.includes(identity)||!message?.trim())throw Error('请填写提交信息并选择身份');
      if(identity)await run('gitwho',[identity],options);
      await git('commit','-m',message);
    }else if(action==='stage'||action==='unstage'){
      validatePath(path);
      await git('--literal-pathspecs',...(action==='stage'?['add']:['reset','-q']),'--',path);
    }else if(action==='pull')await git('pull','--ff-only');
    else if(action==='push')await git('push');
    else if(action!=='status')throw Error('不支持此操作');
    const files=(await git('status','--porcelain=v1','--no-renames','--untracked-files=all','-z')).split('\0').filter(Boolean);
    return {root,identities,branch:await git('branch','--show-current'),files,worktrees:await git('worktree','list')};
  }finally{locks.delete(root);}
}

// Clone into a new child of the chosen directory. URLs never carry passwords.
export async function cloneProject({url,name,path},roots,home){
  if(typeof name!=='string'||!name.trim()||name.length>255||/[\\/\x00-\x1f]/.test(name)||['.','..','.git'].includes(name))
    throw Error('请输入有效的项目文件夹名。');
  const invalid='请使用 HTTPS、ssh:// 或 git@主机:路径 格式的仓库地址，不要在地址中填写密码。';
  if(typeof url!=='string'||url.length>4096||/[\s\\?#\x00-\x1f]/.test(url))throw Error(invalid);
  if(!/^git@[a-zA-Z0-9][a-zA-Z0-9._-]*:.+/.test(url)){
    let parsed;
    try{parsed=new URL(url)}catch{throw Error(invalid)}
    if(!/^(https|ssh):\/\//.test(url)||!parsed.hostname||parsed.password||parsed.pathname.length<2||
      (parsed.username&&(parsed.protocol!=='ssh:'||!/^[-.\w]+$/.test(parsed.username))))throw Error(invalid);
  }
  const parent=projectFolder(path,roots,home);
  if(parent.missing)throw Error('请先选择已存在的上级目录。');
  const target=join(await realpath(parent.path),name);
  if(!projectFolder(target,roots,home).missing)throw Error('目标目录已存在，请换一个名称。');
  try{
    await run('git',['-c','protocol.allow=never','-c','protocol.https.allow=always','-c','protocol.ssh.allow=always',
      'clone','--quiet','--',url,target],{cwd:parent.path,timeout:300000,env:{...process.env,
        GIT_TERMINAL_PROMPT:'0',GIT_SSH_COMMAND:'ssh -o BatchMode=yes -o StrictHostKeyChecking=yes'}});
  }catch{
    throw Error('克隆失败，请检查仓库地址、访问权限、目录和网络连接。');
  }
  return {path:join(parent.path,name)};
}
