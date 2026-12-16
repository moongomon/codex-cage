import {fc,check,generated,rules,fault,matrix,temporary} from './support.js';
import {splitPatch,isConflict} from '../../git-tools.js';
import {projectAction} from '../../project-service.js';
import {writeFileSync,readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
generated('hunk sequence reconstructs its patch without duplication',fc.array(fc.string().filter(s=>!/[\r\n]/.test(s)),{minLength:1,maxLength:10}),lines=>{
  const header='diff --git a/x b/x\n--- a/x\n+++ b/x\n';
  const text=header+lines.map((x,i)=>'@@ -'+(i+1)+' +'+(i+1)+' @@\n-old\n+'+x+'\n').join('');
  const hunks=splitPatch(text);
  check.equal(hunks.length,lines.length);
  check.equal(header+hunks.map(h=>h.body).join(''),text);
  for(const [index,h] of hunks.entries())check.equal(h.patch,header+hunks[index].body);
});
rules('unmerged Git status pairs',()=>{
  const states=[...' MADURC'];
  for(const [x,y] of matrix(states,states))
    check.equal(isConflict(x+y+' file'),['DD','AU','UD','UA','DU','AA','UU'].includes(x+y));
});
fault('stale diff cannot stage a file changed after preview',()=>temporary(async cwd=>{
  const git=(...args)=>execFileSync('git',args,{cwd,encoding:'utf8',env:{...process.env,GIT_CONFIG_GLOBAL:'/dev/null'}});
  const path='demo.txt',write=text=>writeFileSync(cwd+'/'+path,text+'\n');
  git('init','-q','-b','main');
  git('config','core.hooksPath',cwd+'/empty-hooks');
  write('one');git('add',path);
  git('-c','user.name=Fixture','-c','user.email=test@example.invalid','commit','-q','-m','initial');
  write('two');
  const run=(action,extra={})=>projectAction({cwd,path,...extra,action},[cwd],async()=>false);
  const old=await run('diff');
  write('three');
  await check.rejects(run('hunk',{...old,index:0}),/差异/);
  check.equal(git('diff','--cached'),'');
  check.equal(readFileSync(cwd+'/'+path,'utf8'),'three\n');
}));

import {branchPrefix,prefixFor} from '../../public/git-defaults.js';
generated('branch prefixes round trip within their repository',fc.integer({min:0,max:999999}),n=>{
  const value='topic-'+n+'/';
  check.equal(branchPrefix(value),value);
});
rules('repository and worktree defaults do not overlap',()=>{
  for(const [repo,tree] of matrix(['a','b'],[true,false])){
    const storage={getItem:key=>key.endsWith('["a",true]')?'test/':null};
    check.equal(prefixFor(repo,tree,storage),repo==='a'&&tree?'test/':'');
  }
  for(const s of ['-bad','a//','../','x'.repeat(65),'@{','space here'])check.throws(()=>branchPrefix(s),/分支前缀/);
});
fault('storage outage and malformed defaults fall back to an empty prompt',()=>{
  for(const getItem of [()=>{throw Error('blocked')},()=>'-invalid'])check.equal(prefixFor('a',false,{getItem}),'');
});
