import { test, expect } from 'bun:test';
import { projectAction } from '../project-service.js';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('Git actions only modify selected paths inside the project root',async()=>{
  const root=mkdtempSync(join(tmpdir(),'cage-project-')),cwd=join(root,'demo');
  mkdirSync(cwd);
  try{
    const git=(...args)=>{
      const r=Bun.spawnSync(['git',...args],{cwd,env:{...process.env,GIT_CONFIG_GLOBAL:'/dev/null'}});
      if(r.exitCode)throw Error(r.stderr.toString());
    };
    git('init','-b','main');
    writeFileSync(join(cwd,'a [1].txt'),'hello');
    const act=(action,params={})=>projectAction({cwd,action,...params},[root]);
    expect((await act('status')).files).toEqual(['?? a [1].txt']);
    expect((await act('stage',{path:'a [1].txt'})).files).toEqual(['A  a [1].txt']);
    git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','fixture');
    expect((await act('branch',{branch:'work'})).branch).toBe('work');
    expect((await act('switch',{branch:'main'})).branch).toBe('main');
    const {target}=await act('worktree',{branch:'independent'});
    expect((await act('status',{cwd:target})).branch).toBe('independent');
    await expect(act('status',{cwd:tmpdir()})).rejects.toThrow('outside allowed roots');
  }finally{rmSync(root,{recursive:true,force:true});}
});

import {projectDirectory,resolveBrowsePath} from '../folder-service.js';
import {symlinkSync} from 'node:fs';
test('canonicalize a matching projects mount only, preserving the review boundary',()=>{
  const home=mkdtempSync(join(tmpdir(),'cage-mount-'));
  try{
    const root=join(home,'workspace'),alias=join(home,'projects');
    mkdirSync(root);mkdirSync(join(root,'demo'));
    symlinkSync(root,alias);
    expect(projectDirectory(join(alias,'demo'),root,home)).toBe(join(root,'demo'));
    const other=join(home,'other');
    mkdirSync(other);
    expect(projectDirectory(alias,other,home)).toBe(alias);
    symlinkSync(other,join(root,'escape'));
    const outside=projectDirectory(join(alias,'escape'),root,home);
    expect(()=>resolveBrowsePath(outside,[root])).toThrow('outside allowed roots');
    expect(projectDirectory(join(home,'projects-private'),root,home)).toBe(join(home,'projects-private'));
  }finally{rmSync(home,{recursive:true,force:true});}
});

import {cloneProject} from '../project-service.js';
test('clone validates target, address and existing content before calling Git',async()=>{
  const root=mkdtempSync(join(tmpdir(),'cage-clone-'));
  try{
    const params={path:root,name:'project',url:'https://example.invalid/team/repo.git'};
    for(const url of ['file:///tmp/repo','-bad','https://user:password@example.invalid/repo','ext::command']){
      await expect(cloneProject({...params,url},[root],root)).rejects.toThrow('仓库地址');
    }
    await expect(cloneProject({...params,name:'../other'},[root],root)).rejects.toThrow('文件夹名');
    mkdirSync(join(root,params.name));
    await expect(cloneProject(params,[root],root)).rejects.toThrow('已存在');
  }finally{rmSync(root,{recursive:true})}
});

test('list repositories and linked worktrees only in the configured root',async()=>{
  const root=mkdtempSync(join(tmpdir(),'cage-repos-'));
  try{
    const repo=join(root,'repo'),tree=join(root,'tree');
    mkdirSync(join(repo,'.git'),{recursive:true});
    mkdirSync(tree);writeFileSync(join(tree,'.git'),'gitdir: ../repo/.git/worktrees/tree');
    mkdirSync(join(root,'empty'));
    symlinkSync(repo,join(root,'alias'));
    expect(await projectAction({cwd:tmpdir(),action:'repositories'},[root])).toEqual({root,paths:[repo,tree]});
    await expect(projectAction({cwd:tmpdir(),action:'status'},[root])).rejects.toThrow('outside allowed roots');
  }finally{rmSync(root,{recursive:true,force:true})}
});
