import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {readFile,realpath} from 'node:fs/promises';
import {join} from 'node:path';

const run=promisify(execFile);
const digest=data=>createHash('sha256').update(data).digest('hex');
const diffOptions=['--no-ext-diff','--no-textconv','--no-color','--no-renames'];
const shaPattern=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const conflict=/^(?:DD|AU|UD|UA|DU|AA|UU)/;
export const isConflict=row=>conflict.test(row);
export function validatePath(path){
  if(typeof path!=='string'||!path||path.includes('\0')||path.split('/').some(p=>!p||p==='.'||p==='..'))throw Error('请选择项目中的文件');
}
export function splitPatch(text){
  const parts=text.split(/(?=^@@ -\d)/m);
  const header=parts.shift();
  if(!header.startsWith('diff --git ')||/^(?:new file|deleted file|old mode|new mode|rename |copy |GIT binary)/m.test(header))return [];
  return parts.map((body,index)=>({index,body,patch:header+body}));
}
async function apply(options,patch,args){
  await new Promise((resolve,reject)=>{
    const child=execFile('git',['apply','--whitespace=nowarn',...args,'-'],options,error=>error?reject(Error('无法应用变更，请刷新差异后重试。')):resolve());
    child.stdin.on('error',reject);
    child.stdin.end(patch);
  });
}
export function remoteInfo(value){
  const match=/^(?:https?:\/\/|ssh:\/\/(?:git@)?|git@)([\w.-]+)(?::(\d+)\/|[:/])([\w.-]+)\/([\w.-]+?)(?:\.git)?$/.exec(value);
  if(!match)return null;
  const [,host,port,owner,repo]=match;
  if([owner,repo].some(part=>part==='.'||part==='..'))return null;
  const web=(value.startsWith('http:')?'http':'https')+'://'+host+(port&&value.startsWith('http')?':'+port:'')+'/'+owner+'/'+repo;
  return {web,provider:host==='github.com'?'github':'forgejo'};
}
export async function gitTools(params,options,allowed,checkWorktree,treePath){
  const {action,path,staged,branch,sha,target}=params;
  const raw=async(...args)=>(await run('git',args,{...options,maxBuffer:4*1024*1024})).stdout;
  const git=async(...args)=>(await raw(...args)).trimEnd();
  const head=async()=>git('rev-parse','--verify','HEAD').catch(()=>null);
  const status=async()=> (await raw('status','--porcelain=v1','--no-renames','--untracked-files=all','-z')).split('\0').filter(Boolean);
  const refs=async()=> (await git('for-each-ref','--format=%(refname)','refs/heads/','refs/remotes/')).split('\n').filter(x=>x&&!x.endsWith('/HEAD'));
  const trees=async()=> (await raw('worktree','list','--porcelain','-z')).split('\0\0').filter(Boolean).map(block=>{
    const lines=block.split('\0');
    return {path:treePath(lines[0].slice(9)),branch:lines.find(x=>x.startsWith('branch '))?.slice(18),locked:lines.some(x=>x.startsWith('locked'))};
  });
  const requireClean=async()=>{if((await status()).length)throw Error('请先提交或暂存到 Stash，保持工作目录干净。')};
  const requireCommit=async()=>{
    if(!shaPattern.test(sha)||await git('cat-file','-t',sha)!=='commit')throw Error('提交无效');
  };
  if(action==='pulls'||action==='createPull'){
    const remote=remoteInfo(await git('remote','get-url','origin'));
    const [client,...args]=forgeCommand(remote,params,await git('branch','--show-current'));
    try{
      const {stdout}=await run(client,args,{...options,env:{...options.env,GH_PROMPT_DISABLED:'1'}});
      if(action==='createPull')return {ok:true};
      return {pulls:JSON.parse(stdout).map(item=>({
        number:item.number??item.index??item.Index,title:item.title??item.Title,state:item.state??item.State,
        branch:item.headRefName??item.head??item.Head
      }))};
    }catch(e){
      if(e.code==='ENOENT')throw Error('此工作站未安装 '+client+'，可使用下方网页入口。');
      throw Error(client+' 未返回有效结果，请检查登录状态、仓库权限和远端分支，再到网页确认结果。');
    }
  }
  if(action==='stagedPatch'){
    const patch=await raw('diff','--cached',...diffOptions,'--');
    if(!patch)throw Error('请先暂存要提交的文件。');
    return {patch:patch.slice(0,30000),truncated:patch.length>30000};
  }
  if(action==='overview'){
    const oid=await head();
    const offset=params.offset??0;
    if(!Number.isSafeInteger(offset)||offset<0||offset>1000000)throw Error('分页无效');
    const log=oid?(await raw('log','-z','--format=%H%x00%an%x00%at%x00%s','--skip='+offset,'-31',oid,'--')).split('\0'):[];
    const history=[];
    for(let i=0;i+3<log.length;i+=4)history.push({sha:log[i],author:log[i+1],time:Number(log[i+2]),title:log[i+3]});
    const stashes=(await git('stash','list','--format=%H %s')).split('\n').filter(Boolean).map(line=>({sha:line.slice(0,line.indexOf(' ')),title:line.slice(line.indexOf(' ')+1)}));
    let scripts=[];
    try{
      const file=await allowed(join(options.cwd,'package.json'));
      scripts=Object.keys(JSON.parse(await readFile(file,'utf8')).scripts||{}).filter(s=>/^[\w.:-]+$/.test(s));
    }catch{}
    const files=await status();
    return {root:options.cwd,head:oid,branch:await git('branch','--show-current'),files,conflicts:files.filter(isConflict),
      refs:await refs(),trees:await trees(),stashes,scripts,history:history.slice(0,30),more:history.length>30,
      remote:remoteInfo(await git('remote','get-url','origin').catch(()=>''))};
  }
  if(action==='diff'||action==='hunk'){
    validatePath(path);
    const file=(await status()).find(row=>row.slice(3)===path);
    if(!file)throw Error('文件状态已改变，请刷新。');
    const untracked=file.startsWith('??');
    let patch;
    try{
      patch=untracked?await raw('diff',...diffOptions,'--no-index','--','/dev/null',path):
        await raw('--literal-pathspecs','diff',...diffOptions,...(staged?['--cached']:[]),'--',path);
    }catch(error){
      if(untracked&&error.code===1)patch=error.stdout;
      else throw error;
    }
    const hunks=untracked||isConflict(file)||patch.includes('\uFFFD')?[]:splitPatch(patch);
    if(action==='diff')return {patch,revision:digest(patch),hunks:hunks.map(h=>h.body)};
    const selected=Number.isInteger(params.index)&&hunks[params.index];
    if(!selected||params.revision!==digest(patch))throw Error('差异已改变，请刷新。');
    if(params.discard&&staged)throw Error('请先取消暂存');
    await apply(options,selected.patch,params.discard?['--reverse']:staged?['--cached','--reverse']:['--cached']);
    return {ok:true};
  }
  if(action==='compare'){
    if(!(await refs()).includes(branch))throw Error('找不到基准分支');
    return {patch:await raw('diff',...diffOptions,branch+'...HEAD','--')};
  }
  if(action==='commitDiff'){
    await requireCommit();
    return {patch:await raw('show','--format=fuller',...diffOptions,sha,'--')};
  }
  if(action==='stash'){
    if(!(await status()).length)throw Error('没有可保存的修改');
    await git('stash','push','--include-untracked','-m',params.message||'Codex Cage');
  }else if(action==='applyStash'){
    await requireClean();
    if(!shaPattern.test(sha)||!(await git('stash','list','--format=%H')).split('\n').includes(sha))throw Error('找不到该 Stash');
    await git('stash','apply','--index',sha);
  }else if(action==='cherryPick'){
    await requireCommit();await requireClean();await git('cherry-pick',sha);
  }else if(['bring','removeTree','treeCheck'].includes(action)){
    const all=await trees(),tree=all.find(t=>t.path===target);
    if(!tree||target===options.cwd||tree.locked||!tree.branch||await allowed(await realpath(target))!==target)throw Error('请选择其他可用的工作目录');
    const args=['-C',target];
    const dirty=Boolean(await git(...args,'status','--porcelain','--ignored','--untracked-files=normal'));
    const merged=!(await git('rev-list','--max-count=1','HEAD..refs/heads/'+tree.branch));
    const busy=checkWorktree?await checkWorktree(target):false;
    if(action==='treeCheck')return {dirty,merged,busy,main:all[0].path===target};
    if(dirty||busy)throw Error('该目录仍有文件、运行中的任务或待发消息，请先处理。');
    if(action==='bring'){
      await requireClean();await git('merge','--ff-only','refs/heads/'+tree.branch);
    }else{
      if(!merged||all[0].path===target)throw Error('主目录或未合并的工作目录不能移除。');
      await git('worktree','remove','--',target);
    }
  }else return null;
  return {ok:true};
}

// Delegate authentication to the user's installed forge client. Never read its credentials.
export function forgeCommand(remote,params,head){
  if(!remote)throw Error('未找到可用的 origin。');
  const github=remote.provider==='github',client=github?'gh':'tea';
  if(params.action==='pulls')return [client,...(github?
    ['pr','list','--state','all','--limit','30','--json','number,title,state,url,headRefName']:
    ['pulls','list','--state','all','--fields','index,title,state,url,head','--output','json'])];
  const {title,body='',base}=params;
  if(!title?.trim()||title.length>255||body.length>30000||!head||!base||base.startsWith('-')||base===head)
    throw Error('请核对 PR 标题和目标分支。');
  return [client,...(github?['pr','create','--title',title,'--body',body,'--base',base,'--head',head]:
    ['pulls','create','--title',title,'--description',body,'--base',base,'--head',head])];
}
