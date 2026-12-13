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
      const r=Bun.spawnSync(['git',...args],{cwd});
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
