import {test,expect} from 'bun:test';
import {temporary} from './resilience/support.js';
import {Migration} from '../migration.js';
import {writeFileSync,mkdirSync,symlinkSync} from 'node:fs';
import {localSummary,issueText} from '../public/local-report.js';
import {isAllowedBrowserRpcMethod} from '../server-security.js';
test('diagnostic export is a projection, feedback redacts common credentials and private paths',()=>{
  const report=localSummary({models:[{name:'secret'}],active:{id:'secret'},config:{desktopUrl:'secret'},transport:'secret'},['配置警告 secret','模型切换 secret']);
  expect(report.warnings).toEqual({model:1,config:1});
  expect(JSON.stringify(report)).not.toContain('secret');
  expect(issueText('hello\nBearer hidden\n/home/hidden/file user@hidden.org https://hidden.example\napi_key=hidden')).not.toContain('hidden');
});
test('detected sessions are individually selected; private fields never enter events',()=>temporary(async home=>{
  mkdirSync(home+'/.claude/projects',{recursive:true});
  const sessions=['one','two'].map(title=>{
    const path=home+'/.claude/projects/'+title+'.jsonl';writeFileSync(path,'{}');
    return {path,title,cwd:home};
  });
  const events=[],client={readyState:1,send:raw=>events.push(JSON.parse(raw).payload.params)};
  const api=new Migration(async(method,p)=>{
    if(method.endsWith('/detect'))return {items:[{itemType:'SESSIONS',cwd:null,details:{sessions}},{itemType:'MEMORY',cwd:null}]};
    expect(p.migrationItems[0].details.sessions).toEqual([sessions[1]]);
    for(const suffix of ['progress','completed'])api.observe({method:'externalAgentConfig/import/'+suffix,params:{importId:'a',itemTypeResults:[
      {itemType:'SESSIONS',successes:[],failures:[{message:'secret'}]}]}});
    return {importId:'a'};
  },{home,codexHome:home,roots:[home]});
  const preview=await api.change(client,{action:'preview',includeHome:true});
  expect(preview.skipped).toBe(1);
  expect(preview.rows.length).toBe(2);
  const submit={action:'import',confirmed:true,keys:[preview.rows[1].key]};
  await expect(api.change({...client},submit)).rejects.toThrow(/重新预览/);
  const {key}=await api.change(client,submit);
  expect(events).toEqual([false,true].map(done=>({key,done,rows:[{type:'SESSIONS',ok:0,failed:1}]})));
  expect(api.active).toBeNull();
  await expect(api.change(client,submit)).rejects.toThrow(/重新预览/);
  for(const name of ['externalAgentConfig/import','externalAgentConfig/detect','feedback/upload'])expect(isAllowedBrowserRpcMethod(name)).toBe(false);
}));
test('existing destinations, symlinks, non-markdown skills and unavailable roots are skipped',()=>temporary(async home=>{
  mkdirSync(home+'/.claude/skills/ok',{recursive:true});
  writeFileSync(home+'/.claude/skills/ok/script.sh','text');writeFileSync(home+'/AGENTS.md','existing');
  symlinkSync('AGENTS.md',home+'/CLAUDE.md');
  const client={readyState:1};
  const api=new Migration(async()=>({items:['SKILLS','AGENTS_MD'].map(itemType=>({itemType,cwd:home,details:{skills:[{name:'ok'}]}}))}),{home,codexHome:home,roots:[home]});
  expect(await api.change(client,{action:'preview',cwd:home})).toEqual({rows:[],skipped:2});
  await expect(api.change(client,{action:'preview',cwd:'/'})).rejects.toThrow(/项目不在工作区/);
}));
