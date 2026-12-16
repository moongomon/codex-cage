import {test,expect} from 'bun:test';
import {mkdtempSync,rmSync,writeFileSync,mkdirSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {projectAction} from '../project-service.js';
import {remoteInfo,forgeCommand} from '../git-tools.js';
import {patchLines,reviewTarget} from '../public/git-panel.js';

async function fixture(run){
  const root=mkdtempSync(join(tmpdir(),'git-panel-')),cwd=join(root,'demo');
  mkdirSync(cwd);
  const git=(...args)=>{
    const result=Bun.spawnSync(['git',...args],{cwd,env:{...process.env,LC_ALL:'C',GIT_CONFIG_GLOBAL:'/dev/null'}});
    if(result.exitCode)throw Error(result.stderr.toString() + result.stdout.toString());
    return result.stdout.toString().trim();
  };
  const action=(action,params={},busy=async()=>false)=>projectAction({action,cwd,...params},[root],busy);
  try{
    git('init','-b','main');
    git('config','user.name','Fixture');git('config','user.email','test@example.invalid');
    git('config','core.hooksPath',join(root,'fixture-hooks'));
    await run({cwd,git,action,write:(name,text)=>writeFileSync(join(cwd,name),text)});
  }finally{rmSync(root,{recursive:true,force:true})}
}
test('new repositories, literal file paths, branch log and comparisons',()=>fixture(async({git,write,action})=>{
  const path='[a] b';
  expect((await action('overview')).history).toEqual([]);
  write(path,'ok\n');
  expect((await action('diff',{path})).patch).toContain('+ok');
  await action('stage',{path});await action('unstage',{path});
  expect((await action('overview')).files[0]).toBe('?? '+path);
  await action('stage',{path});
  expect((await action('stagedPatch')).patch).toContain('+ok');
  await action('commit',{message:'first'});
  await action('branch',{branch:'test'});
  write(path,'next\n');git('commit','-am','next');
  const info=await action('overview');
  expect(info.history.map(h=>h.title)).toEqual(['next','first']);
  expect((await action('compare',{branch:'refs/heads/main'})).patch).toContain('+next');
  expect((await action('commitDiff',{sha:info.head})).patch).toContain('+next');
  await expect(action('diff',{path:'../oops'})).rejects.toThrow(/项目中的文件/);
  await expect(action('commitDiff',{sha:'--all'})).rejects.toThrow(/提交无效/);
  await expect(action('compare',{branch:'HEAD'})).rejects.toThrow(/找不到基准分支/);
}));
test('hunk operations recheck content and leave unrelated changes in place',()=>fixture(async({git,write,action})=>{
  const path='long.txt',lines=Array.from({length:28},(_,i)=>String(i)).join('\n')+'\n';
  write(path,lines);git('add',path);git('commit','-m','base');
  write(path,lines.replace('0','start').replace('27','end'));
  const get=async(staged=false)=>({path,staged,index:0,...await action('diff',{path,staged})});
  const change=await get();
  expect(change.hunks).toHaveLength(2);
  await action('hunk',change);
  expect(git('diff','--cached')).toContain('+start');
  expect(git('diff')).toContain('+end');
  await expect(action('hunk',change)).rejects.toThrow('差异');
  await action('hunk',await get(true));
  expect(git('diff','--cached')).toBe('');
  await action('hunk',{...await get(),discard:true});
  expect(git('diff')).not.toContain('+start');
  expect(git('diff')).toContain('+end');
}));
test('worktree bring, cleanup checks, stash and cherry-pick',()=>fixture(async({git,cwd,write,action})=>{
  write('file','base');git('add','.');git('commit','-m','base');
  const {target}=await action('worktree',{branch:'side'});
  writeFileSync(join(target,'file'),'side');
  await expect(action('removeTree',{target})).rejects.toThrow('文件');
  git('-C',target,'commit','-am','side');
  await expect(action('removeTree',{target})).rejects.toThrow('未合并');
  await action('bring',{target});expect(readFileSync(join(cwd,'file'),'utf8')).toBe('side');
  await expect(action('removeTree',{target},async()=>true)).rejects.toThrow('运行');
  await action('removeTree',{target});
  write('untracked','save');
  await action('stash');
  const info=await action('overview');
  expect(info.files.length).toBe(0);
  await action('applyStash',{sha:info.stashes[0].sha});
  expect(readFileSync(join(cwd,'untracked'),'utf8')).toBe('save');
  git('switch','-c','extra');git('add','.');git('commit','-m','extra');
  const sha=git('rev-parse','HEAD');git('switch','main');await action('cherryPick',{sha});
  expect(git('log','-1','--format=%s')).toBe('extra');
}));
test('merge conflict flags identify affected file',()=>fixture(async({git,write,action})=>{
  write('a','initial');git('add','.');git('commit','-m','base');
  git('switch','-c','side');write('a','left');git('commit','-am','left');
  git('switch','main');write('a','right');git('commit','-am','right');
  expect(()=>git('merge','side')).toThrow(/CONFLICT|Automatic merge failed/);
  expect((await action('overview')).conflicts).toEqual(['UU a']);
}));
test('forge command, review target and line markers',()=>{
  const info=remoteInfo('git@github.com:owner/name.git');
  expect(info.web).toBe('https://github.com/owner/name');
  expect(forgeCommand(info,{action:'pulls'})[0]).toBe('gh');
  const forge=remoteInfo('https://git.example.org/group/repo.git');
  expect(forgeCommand(forge,{title:'title',base:'main'},'topic')).toContain('tea');
  expect(remoteInfo('https://user:pass@host.com/a/b')).toBeNull();
  expect(reviewTarget('commit','x')).toEqual({type:'commit',sha:'x',title:null});
  expect(reviewTarget('custom','check')).toEqual({type:'custom',instructions:'check'});
  expect(reviewTarget('baseBranch','main').branch).toBe('main');
  expect(reviewTarget('uncommittedChanges').type).toBe('uncommittedChanges');
  expect(patchLines('@@ -4 +9 @@\n-old\n+new\n same').map(l=>l.number)).toEqual([undefined,4,9,10]);
});
