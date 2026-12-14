import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { realpath, mkdtemp } from 'node:fs/promises';
import { join, dirname, basename } from 'node:path';
import { projectDirectory, resolveBrowsePath } from './folder-service.js';

import {gitTools,validatePath} from './git-tools.js';
const run=promisify(execFile);
const identities=(process.env.CODEX_GIT_IDENTITIES||'').split(',').filter(id=>/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(id));
const locks=new Set();
export async function projectAction(params,roots,checkWorktree){
  const {cwd,action,branch,identity,message,path}=params;
  const allowed=async dir=>resolveBrowsePath(await realpath(dir),roots);
  const options={cwd:await allowed(projectDirectory(cwd,roots[0])),timeout:30000,env:{...process.env,GIT_TERMINAL_PROMPT:'0'}};
  const git=async(...args)=>(await run('git',args,options)).stdout.trimEnd();
  const root=await allowed(await git('rev-parse','--show-toplevel'));
  options.cwd=root;
  if(locks.has(root))throw Error('项目正在执行其他操作。');
  locks.add(root);
  try{
    const extra=await gitTools(params,options,allowed,checkWorktree);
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
    return {identities,branch:await git('branch','--show-current'),files,worktrees:await git('worktree','list')};
  }finally{locks.delete(root);}
}
